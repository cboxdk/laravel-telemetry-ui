<?php

declare(strict_types=1);

use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Http;

/*
 * Why a span failed, on the span: the exception the log store recorded
 * against it (by its span id), and what the span carries itself — OTel
 * records an exception as a span event and the reason as the status
 * description, neither of which is an attribute.
 */

const FAILURE_TRACE = 'abc123abc123abc123abc123abc123ab';

/**
 * A request that queued a job; the job's first two attempts threw. Tempo's
 * trace API answers span ids in base64, as the real one does.
 *
 * @param  list<array<string, mixed>>  $records  Loki streams for the trace
 */
function failingTrace(array $records = []): void
{
    $span = fn (string $id, ?string $parent, string $name, int $at, array $extra = []): array => [
        'spanId' => $id, 'parentSpanId' => $parent, 'name' => $name, 'kind' => 'SPAN_KIND_CONSUMER',
        'startTimeUnixNano' => (string) (1735689600000000000 + $at * 1_000_000), 'endTimeUnixNano' => (string) (1735689600000000000 + ($at + 30) * 1_000_000),
        'attributes' => [['key' => 'laravel.job.class', 'value' => ['stringValue' => 'App\\Jobs\\ChargeCard']]],
        ...$extra,
    ];

    Http::fake([
        'tempo.test:3200/api/traces/*' => Http::response(['batches' => [[
            'resource' => ['attributes' => [['key' => 'service.name', 'value' => ['stringValue' => 'shop']]]],
            'scopeSpans' => [['spans' => [
                [...$span('EREiIjMzREQ=', null, 'POST /checkout', 0), 'kind' => 'SPAN_KIND_SERVER'],
                // Attempt 1: the emitter recorded the exception as a span event.
                $span('t61rcWkgMzE=', 'EREiIjMzREQ=', 'App\\Jobs\\ChargeCard process', 100, [
                    'status' => ['code' => 'STATUS_CODE_ERROR', 'message' => 'Card declined'],
                    'events' => [['name' => 'exception', 'timeUnixNano' => '1735689600120000000', 'attributes' => [
                        ['key' => 'exception.type', 'value' => ['stringValue' => 'App\\Payments\\CardDeclined']],
                        ['key' => 'exception.message', 'value' => ['stringValue' => 'Card declined']],
                        ['key' => 'exception.stacktrace', 'value' => ['stringValue' => "#0 app/Payments/Charge.php(42)\n#1 {main}"]],
                    ]]],
                ]),
                // Attempt 2: only a status description.
                $span('APBnqgupArc=', 'EREiIjMzREQ=', 'App\\Jobs\\ChargeCard process', 300, [
                    'status' => ['code' => 'STATUS_CODE_ERROR', 'message' => 'released for retry'],
                ]),
            ]]],
        ]]]),
        'prometheus.test:9090/*' => Http::response(['status' => 'success', 'data' => ['resultType' => 'matrix', 'result' => []]]),
        'loki.test:3100/*' => Http::response(['status' => 'success', 'data' => ['resultType' => 'streams', 'result' => $records]]),
    ]);
}

/** @return array<string, mixed> */
function declined(string $spanHex, string $at): array
{
    return [
        'stream' => ['service_name' => 'shop', 'trace_id' => FAILURE_TRACE, 'span_id' => $spanHex, 'exception_group' => '0f3a9c2b1d4e', 'exception_type' => 'App\\Payments\\CardDeclined', 'exception_message' => 'Card declined', 'exception_stacktrace' => '#0 app/Payments/Charge.php(42)'],
        'values' => [[$at, 'exception']],
    ];
}

it('names the spans that threw each exception, in the trace\'s own span id form', function (): void {
    failingTrace([declined('b7ad6b7169203331', '1735689600120000000'), declined('00f067aa0ba902b7', '1735689600320000000')]);

    $this->getJson(apiUrl('traces/'.FAILURE_TRACE))
        ->assertOk()
        ->assertJsonCount(1, 'exceptions')
        ->assertJsonPath('exceptions.0.spans', ['t61rcWkgMzE=', 'APBnqgupArc='])
        ->assertJsonPath('exceptions.0.stacktrace', '#0 app/Payments/Charge.php(42)');
});

it('leaves an exception\'s spans empty when the record carries no usable span id', function (): void {
    failingTrace([declined('', '1735689600120000000'), declined('not-a-span-id', '1735689600320000000')]);

    $this->getJson(apiUrl('traces/'.FAILURE_TRACE))
        ->assertOk()
        ->assertJsonPath('exceptions.0.spans', []);
});

it('folds a span\'s exception event and status description into its attributes', function (): void {
    failingTrace();

    $rows = collect($this->getJson(apiUrl('traces/'.FAILURE_TRACE))->assertOk()->json('waterfall'))->keyBy('span.spanId');

    expect($rows['t61rcWkgMzE=']['span']['attributes'])
        ->toMatchArray([
            'exception.type' => 'App\\Payments\\CardDeclined',
            'exception.message' => 'Card declined',
            'exception.stacktrace' => "#0 app/Payments/Charge.php(42)\n#1 {main}",
            'otel.status_description' => 'Card declined',
        ])
        ->and($rows['APBnqgupArc=']['span']['attributes'])
        ->toHaveKey('otel.status_description', 'released for retry')
        ->not->toHaveKey('exception.type')
        ->and($rows['EREiIjMzREQ=']['span']['attributes'])
        ->not->toHaveKey('otel.status_description');
});

it('retains individual exception events, exact times, chains and the resource of each span', function (): void {
    $attributes = fn (array $values): array => array_map(
        fn (string $key, string $value): array => ['key' => $key, 'value' => ['stringValue' => $value]],
        array_keys($values), array_values($values),
    );
    $chain = '{"version":1,"exceptions":[{"type":"RequestException","frames":[{"index":0,"file":"app/Charge.php","line":42}]},{"type":"ConnectException","frames":[]}],"truncated":false,"fields_omitted":0}';
    $stack = str_repeat("#0 app/Charge.php(42)\n", 500);
    $event = fn (string $host, string $message): array => [
        'name' => 'exception', 'timeUnixNano' => '1735689600123456789', 'droppedAttributesCount' => 2,
        'attributes' => $attributes([
            'exception.type' => 'RequestException', 'exception.group' => 'same-old-fingerprint',
            'exception.message' => $message, 'exception.chain' => $chain,
            'exception.stacktrace' => $stack, 'server.address' => $host,
        ]),
    ];
    $span = [
        'spanId' => '1111111111111111', 'name' => 'request', 'kind' => 'SPAN_KIND_CLIENT',
        'startTimeUnixNano' => '1735689600000000000', 'endTimeUnixNano' => '1735689601000000000',
        'status' => ['code' => 'STATUS_CODE_ERROR'], 'droppedEventsCount' => 3,
        'attributes' => $attributes(['http.request.method' => 'POST']),
        'events' => [
            ['name' => 'retry.scheduled', 'timeUnixNano' => '1735689600000000001'],
            $event('payments.test', 'DNS failed'),
            $event('inventory.test', 'Connection timed out'),
        ],
    ];
    Http::fake([
        'tempo.test:3200/api/traces/*' => Http::response(['resourceSpans' => [
            [
                'resource' => ['attributes' => $attributes(['service.name' => 'shop', 'host.name' => 'web-1', 'service.version' => 'sha-old', 'deployment.id' => 'rollout-1'])],
                'scopeSpans' => [['spans' => [$span]]],
            ],
            [
                'resource' => ['attributes' => $attributes(['service.name' => 'shop', 'host.name' => 'worker-7', 'service.version' => 'sha-new', 'deployment.id' => 'rollout-2'])],
                'scopeSpans' => [['spans' => [[
                    ...$span, 'spanId' => '2222222222222222', 'events' => [],
                    'attributes' => $attributes(['exception.type' => 'LegacyException', 'exception.message' => 'Recorded on span']),
                ]]]],
            ],
        ]]),
        '*' => Http::response(lokiStreams([])),
    ]);

    $response = $this->getJson(apiUrl('traces/'.FAILURE_TRACE).'?without=context')->assertOk()
        ->assertJsonCount(3, 'exceptionOccurrences')
        ->assertJsonPath('exceptionOccurrences.0.id', FAILURE_TRACE.':1111111111111111:event:1')
        ->assertJsonPath('exceptionOccurrences.1.id', FAILURE_TRACE.':1111111111111111:event:2')
        ->assertJsonPath('exceptionOccurrences.0.timestampNano', '1735689600123456789')
        ->assertJsonPath('exceptionOccurrences.1.timestampNano', '1735689600123456789')
        ->assertJsonPath('exceptionOccurrences.0.droppedAttributesCount', 2)
        ->assertJsonPath('exceptionOccurrences.2.source', 'span-attributes')
        ->assertJsonPath('exceptionOccurrences.2.timestampNano', null)
        ->assertJsonPath('waterfall.0.span.droppedEventsCount', 3);

    $rows = $response->json('exceptionOccurrences');
    expect($rows[0]['attributes'])->toMatchArray(['exception.chain' => $chain, 'exception.stacktrace' => $stack, 'server.address' => 'payments.test', 'exception.message' => 'DNS failed'])
        ->and($rows[1]['attributes'])->toMatchArray(['server.address' => 'inventory.test', 'exception.message' => 'Connection timed out'])
        ->and($rows[0]['resource'])->toMatchArray(['host.name' => 'web-1', 'service.version' => 'sha-old', 'deployment.id' => 'rollout-1'])
        ->and($rows[2]['resource'])->toMatchArray(['host.name' => 'worker-7', 'service.version' => 'sha-new', 'deployment.id' => 'rollout-2'])
        ->and($rows[1]['spanAttributes'])->toHaveKey('http.request.method', 'POST')->not->toHaveKey('exception.message');

    // The slow context endpoint exposes the same observations, not log-window guesses.
    $this->getJson(apiUrl('traces/'.FAILURE_TRACE.'/context'))->assertOk()->assertJsonPath('exceptionOccurrences', $rows);
});

it('does not turn status-only failures into exceptions or expose new occurrence detail without its gate', function (): void {
    failingTrace();
    $this->getJson(apiUrl('traces/'.FAILURE_TRACE).'?without=context')->assertOk()->assertJsonCount(1, 'exceptionOccurrences');

    Gate::define('viewTelemetryUi', fn (?object $user = null, ?string $page = null): bool => $page !== 'exceptions');
    $this->getJson(apiUrl('traces/'.FAILURE_TRACE).'?without=context')->assertOk()->assertJsonPath('exceptionOccurrences', null);
    $this->getJson(apiUrl('traces/'.FAILURE_TRACE.'/context'))->assertOk()->assertJsonPath('exceptionOccurrences', null);
});
