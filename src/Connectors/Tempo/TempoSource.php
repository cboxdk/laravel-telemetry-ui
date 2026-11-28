<?php

declare(strict_types=1);

namespace Cbox\TelemetryUi\Connectors\Tempo;

use Cbox\TelemetryUi\Connectors\ApiClient;
use Cbox\TelemetryUi\Connectors\BackendStatus;
use Cbox\TelemetryUi\Connectors\ProbeResult;
use Cbox\TelemetryUi\Connectors\SourceException;
use Cbox\TelemetryUi\Contracts\LimitsSearchWindow;
use Cbox\TelemetryUi\Contracts\LocatesTracesInTime;
use Cbox\TelemetryUi\Contracts\ProbesConnection;
use Cbox\TelemetryUi\Contracts\TracesSource;
use Cbox\TelemetryUi\Queries\Compilers\TraceqlCompiler;
use Cbox\TelemetryUi\Queries\Ir\TraceQuery;
use Cbox\TelemetryUi\Queries\Results\MatchedSpan;
use Cbox\TelemetryUi\Queries\Results\Span;
use Cbox\TelemetryUi\Queries\Results\SpanEvent;
use Cbox\TelemetryUi\Queries\Results\SpanKind;
use Cbox\TelemetryUi\Queries\Results\Trace;
use Cbox\TelemetryUi\Queries\Results\TraceSummary;
use DateTimeImmutable;
use DateTimeInterface;

/**
 * Grafana Tempo driver: TraceQL search plus OTLP-JSON trace retrieval.
 */
readonly class TempoSource implements LimitsSearchWindow, LocatesTracesInTime, ProbesConnection, TracesSource
{
    /**
     * @param  int  $maxSearchSeconds  the longest window Tempo searches at once
     *                                 (its `search.max_duration`); 0 for no limit
     * @param  int  $spansPerTrace  matching spans returned per trace when a
     *                              search selects fields (Tempo's `spss`)
     */
    public function __construct(private ApiClient $client, private int $maxSearchSeconds = 0, private int $spansPerTrace = 100) {}

    public function maxSearchSeconds(): ?int
    {
        return $this->maxSearchSeconds > 0 ? $this->maxSearchSeconds : null;
    }

    /**
     * The newest part of the window that one search may cover: Tempo answers
     * a longer one with a 400.
     */
    private function within(?DateTimeInterface $start, ?DateTimeInterface $end): ?DateTimeInterface
    {
        if ($start === null || $this->maxSearchSeconds <= 0) {
            return $start;
        }

        $earliest = ($end ?? new DateTimeImmutable)->getTimestamp() - $this->maxSearchSeconds;

        return $start->getTimestamp() < $earliest ? new DateTimeImmutable('@'.$earliest) : $start;
    }

    public function probe(): ProbeResult
    {
        try {
            $response = $this->client->get('/api/search/tags');
        } catch (SourceException $exception) {
            return ProbeResult::fromException($exception);
        }

        // Any JSON server answers 200; only Tempo answers this path with a tag
        // envelope. Without this check a Loki URL pasted into the traces field
        // would probe green and then fail on every card.
        if (! isset($response['tagNames']) && ! isset($response['scopes'])) {
            return ProbeResult::fail(
                BackendStatus::UnexpectedApi,
                'The URL answered, but not with a Tempo trace API.',
            );
        }

        return ProbeResult::pass();
    }

    public function search(
        TraceQuery $query,
        DateTimeInterface $start,
        DateTimeInterface $end,
        int $limit = 20,
    ): array {
        $start = $this->within($start, $end) ?? $start;

        $response = $this->client->get('/api/search', [
            'q' => (new TraceqlCompiler)->compile($query),
            'start' => $start->getTimestamp(),
            'end' => $end->getTimestamp(),
            'limit' => $limit,
            // A search that selects fields reads the matching spans
            // themselves, row by row. Tempo returns only 3 per trace unless
            // told otherwise, so a request with ten sends showed three.
            ...($query->hasSelect() ? ['spss' => $this->spansPerTrace] : []),
        ]);

        $traces = is_array($response['traces'] ?? null) ? $response['traces'] : [];

        $summaries = [];

        foreach ($traces as $trace) {
            if (! is_array($trace) || ! isset($trace['traceID'])) {
                continue;
            }

            $startNano = (int) ($trace['startTimeUnixNano'] ?? 0);

            $summaries[] = new TraceSummary(
                traceId: (string) $trace['traceID'],
                rootServiceName: (string) ($trace['rootServiceName'] ?? ''),
                rootTraceName: (string) ($trace['rootTraceName'] ?? ''),
                startedAt: (new DateTimeImmutable('@'.intdiv($startNano, 1_000_000_000))),
                durationMs: (float) ($trace['durationMs'] ?? 0),
                matchedSpans: $this->parseMatchedSpans($trace),
            );
        }

        return $summaries;
    }

    public function trace(string $traceId): Trace
    {
        return $this->fetchTrace($traceId);
    }

    public function traceBetween(string $traceId, DateTimeInterface $start, DateTimeInterface $end): Trace
    {
        try {
            return $this->fetchTrace($traceId, ['start' => $start->getTimestamp(), 'end' => $end->getTimestamp()]);
        } catch (SourceException $exception) {
            // Tempo answers a trace that isn't in the window with a 404: that is
            // "not here", which the caller turns into a full lookup.
            if ($exception->httpStatus === 404) {
                return new Trace($traceId, [], []);
            }

            throw $exception;
        }
    }

    /**
     * @param  array<string, int>  $query
     */
    private function fetchTrace(string $traceId, array $query = []): Trace
    {
        $path = '/api/traces/'.rawurlencode($traceId);

        $response = $this->client->get($path, $query);

        // Tempo v1 returns the tempopb Trace directly ({"batches": [...]}),
        // v2 wraps it ({"trace": {"resourceSpans": [...]}}).
        $body = is_array($response['trace'] ?? null) ? $response['trace'] : $response;

        $batches = $body['batches'] ?? $body['resourceSpans'] ?? null;

        if (! is_array($batches)) {
            throw SourceException::unexpectedPayload($path, 'no batches/resourceSpans in trace body');
        }

        $spans = [];
        $services = [];

        foreach ($batches as $batch) {
            if (! is_array($batch)) {
                continue;
            }

            $resource = $this->resourceAttributes($batch);

            $serviceName = is_scalar($resource['service.name'] ?? null) ? (string) $resource['service.name'] : '';

            if ($serviceName !== '') {
                $services[$serviceName] = array_merge($services[$serviceName] ?? [], $resource);
            }

            foreach ($this->scopeSpans($batch) as $span) {
                $spans[] = $this->parseSpan($span, $serviceName, $resource);
            }
        }

        usort($spans, static fn (Span $a, Span $b): int => $a->startNano <=> $b->startNano);

        return new Trace($traceId, $spans, $services);
    }

    public function tagValues(
        string $tag,
        ?TraceQuery $filter = null,
        ?DateTimeInterface $start = null,
        ?DateTimeInterface $end = null,
        int $limit = 0,
    ): array {
        $params = [];

        if ($filter !== null) {
            $params['q'] = (new TraceqlCompiler)->compile($filter);
        }

        // Bound the scan to a time window + limit so it doesn't enumerate the
        // whole retention (Tempo defaults to all blocks otherwise).
        $start = $this->within($start, $end);

        if ($start !== null) {
            $params['start'] = $start->getTimestamp();
        }

        if ($end !== null) {
            $params['end'] = $end->getTimestamp();
        }

        if ($limit > 0) {
            $params['limit'] = $limit;
        }

        $response = $this->client->get('/api/v2/search/tag/'.rawurlencode($tag).'/values', $params);

        $tagValues = is_array($response['tagValues'] ?? null) ? $response['tagValues'] : [];

        $values = [];

        foreach ($tagValues as $value) {
            // v2 returns {type, value} objects; older Tempo returns plain strings.
            if (is_array($value) && isset($value['value'])) {
                $values[] = (string) $value['value'];
            } elseif (is_string($value)) {
                $values[] = $value;
            }
        }

        return $values;
    }

    /**
     * Spans matched by the TraceQL expression, from spanSets (v2) or the
     * legacy singular spanSet.
     *
     * @param  array<array-key, mixed>  $trace
     * @return list<MatchedSpan>
     */
    private function parseMatchedSpans(array $trace): array
    {
        $sets = is_array($trace['spanSets'] ?? null) ? $trace['spanSets'] : [];

        if ($sets === [] && is_array($trace['spanSet'] ?? null)) {
            $sets = [$trace['spanSet']];
        }

        $matched = [];

        foreach ($sets as $set) {
            if (! is_array($set) || ! is_array($set['spans'] ?? null)) {
                continue;
            }

            foreach ($set['spans'] as $span) {
                if (! is_array($span)) {
                    continue;
                }

                $matched[] = new MatchedSpan(
                    spanId: (string) ($span['spanID'] ?? $span['spanId'] ?? ''),
                    name: (string) ($span['name'] ?? ''),
                    startNano: (int) ($span['startTimeUnixNano'] ?? 0),
                    durationMs: ((int) ($span['durationNanos'] ?? 0)) / 1_000_000,
                    attributes: OtlpAttributes::parse(is_array($span['attributes'] ?? null) ? $span['attributes'] : []),
                );
            }
        }

        return $matched;
    }

    /**
     * @param  array<array-key, mixed>  $batch
     * @return array<string, mixed>
     */
    private function resourceAttributes(array $batch): array
    {
        $resource = is_array($batch['resource'] ?? null) ? $batch['resource'] : [];

        return OtlpAttributes::parse(is_array($resource['attributes'] ?? null) ? $resource['attributes'] : []);
    }

    /**
     * @param  array<array-key, mixed>  $batch
     * @return list<array<array-key, mixed>>
     */
    private function scopeSpans(array $batch): array
    {
        $groups = $batch['scopeSpans'] ?? $batch['instrumentationLibrarySpans'] ?? [];

        if (! is_array($groups)) {
            return [];
        }

        $spans = [];

        foreach ($groups as $group) {
            if (! is_array($group) || ! is_array($group['spans'] ?? null)) {
                continue;
            }

            foreach ($group['spans'] as $span) {
                if (is_array($span)) {
                    $spans[] = $span;
                }
            }
        }

        return $spans;
    }

    /**
     * @param  array<array-key, mixed>  $span
     * @param  array<string, mixed>  $resource
     */
    private function parseSpan(array $span, string $serviceName, array $resource): Span
    {
        $status = is_array($span['status'] ?? null) ? $span['status'] : [];
        $statusCode = $status['code'] ?? null;

        $parentSpanId = $span['parentSpanId'] ?? null;
        $parentSpanId = is_string($parentSpanId) && $parentSpanId !== '' ? $parentSpanId : null;

        $kind = $span['kind'] ?? null;

        return new Span(
            spanId: (string) ($span['spanId'] ?? ''),
            parentSpanId: $parentSpanId,
            name: (string) ($span['name'] ?? ''),
            serviceName: $serviceName,
            kind: SpanKind::fromOtlp(is_int($kind) || is_string($kind) ? $kind : null),
            startNano: (int) ($span['startTimeUnixNano'] ?? 0),
            endNano: (int) ($span['endTimeUnixNano'] ?? 0),
            attributes: $this->withFailure(
                OtlpAttributes::parse(is_array($span['attributes'] ?? null) ? $span['attributes'] : []),
                is_array($span['events'] ?? null) ? $span['events'] : [],
                is_string($status['message'] ?? null) ? $status['message'] : '',
            ),
            hasError: $statusCode === 'STATUS_CODE_ERROR' || $statusCode === 2,
            links: $this->parseLinks(is_array($span['links'] ?? null) ? $span['links'] : []),
            events: $this->parseEvents(is_array($span['events'] ?? null) ? $span['events'] : []),
            resource: $resource,
            droppedEventsCount: (int) ($span['droppedEventsCount'] ?? 0),
        );
    }

    /**
     * @param  array<array-key, mixed>  $events
     * @return list<SpanEvent>
     */
    private function parseEvents(array $events): array
    {
        $parsed = [];

        foreach (array_values($events) as $index => $event) {
            if (! is_array($event)) {
                continue;
            }

            $timestamp = (int) ($event['timeUnixNano'] ?? 0);
            $parsed[] = new SpanEvent(
                index: $index,
                name: (string) ($event['name'] ?? ''),
                timestampNano: $timestamp > 0 ? $timestamp : null,
                attributes: OtlpAttributes::parse(is_array($event['attributes'] ?? null) ? $event['attributes'] : []),
                droppedAttributesCount: (int) ($event['droppedAttributesCount'] ?? 0),
            );
        }

        return $parsed;
    }

    /**
     * What a failed span says about why, folded into its attributes: the
     * `exception` event's type, message and stacktrace (OTel records an
     * exception as a span event, not as attributes), and the status
     * description as `otel.status_description`. An attribute the span set
     * itself wins.
     *
     * @param  array<string, mixed>  $attributes
     * @param  array<array-key, mixed>  $events
     * @return array<string, mixed>
     */
    private function withFailure(array $attributes, array $events, string $statusMessage): array
    {
        foreach ($events as $event) {
            if (! is_array($event) || ($event['name'] ?? null) !== 'exception') {
                continue;
            }

            $exception = OtlpAttributes::parse(is_array($event['attributes'] ?? null) ? $event['attributes'] : []);

            foreach (['exception.type', 'exception.message', 'exception.stacktrace'] as $key) {
                if (! isset($attributes[$key]) && isset($exception[$key])) {
                    $attributes[$key] = $exception[$key];
                }
            }

            break;
        }

        if ($statusMessage !== '' && ! isset($attributes['otel.status_description'])) {
            $attributes['otel.status_description'] = $statusMessage;
        }

        return $attributes;
    }

    /**
     * OTel span links (causal, non-hierarchical references — e.g. a queue
     * retry linking back to the failed attempt's span).
     *
     * @param  array<array-key, mixed>  $links
     * @return list<array{traceId: string, spanId: string}>
     */
    private function parseLinks(array $links): array
    {
        $parsed = [];

        foreach ($links as $link) {
            if (! is_array($link)) {
                continue;
            }

            $traceId = $link['traceId'] ?? '';
            $spanId = $link['spanId'] ?? '';

            if (is_string($traceId) && $traceId !== '' && is_string($spanId)) {
                $parsed[] = ['traceId' => $traceId, 'spanId' => $spanId];
            }
        }

        return $parsed;
    }
}
