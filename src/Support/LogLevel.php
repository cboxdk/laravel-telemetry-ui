<?php

declare(strict_types=1);

namespace Cbox\TelemetryUi\Support;

use Cbox\TelemetryUi\Queries\Results\LogEntry;

/**
 * A log line's level and the tone it is drawn in: the level label the
 * emitter set, else one guessed from the line itself.
 */
final class LogLevel
{
    public static function of(LogEntry $entry): string
    {
        return strtolower($entry->labels['level'] ?? $entry->labels['detected_level'] ?? $entry->labels['severity_text'] ?? self::infer($entry->line));
    }

    public static function tone(string $level): string
    {
        return match (true) {
            in_array($level, ['error', 'err', 'critical', 'crit', 'alert', 'emergency', 'fatal'], true) => 'danger',
            in_array($level, ['warn', 'warning'], true) => 'warn',
            in_array($level, ['debug', 'trace'], true) => 'dim',
            default => 'info',
        };
    }

    private static function infer(string $line): string
    {
        $line = strtolower(substr($line, 0, 200));

        return match (true) {
            str_contains($line, 'error') || str_contains($line, 'exception') || str_contains($line, 'critical') => 'error',
            str_contains($line, 'warn') => 'warning',
            str_contains($line, 'debug') => 'debug',
            default => 'info',
        };
    }
}
