<?php

declare(strict_types=1);

namespace Cbox\TelemetryUi\Queries\Results;

/** An event's position is its identity within the stored span, not its fingerprint. */
final readonly class SpanEvent
{
    /** @param array<string, mixed> $attributes */
    public function __construct(
        public int $index,
        public string $name,
        public ?int $timestampNano,
        public array $attributes,
        public int $droppedAttributesCount = 0,
    ) {}
}
