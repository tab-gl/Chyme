/**
 * Time formatting matching the Go service's JSON output.
 *
 * Go emits `time.Time` as RFC3339Nano, which drops a zero fraction and
 * keeps sub-second precision when present. Worker Dates are formatted the
 * same way so payloads are byte-identical across the two backends.
 */

export function formatTime(value: Date): string {
  const iso = value.toISOString();
  return iso.replace(/\.000Z$/, 'Z');
}

/** Seconds-precision RFC3339, the format used for list payloads and expires_at. */
export function formatTimeSeconds(value: Date): string {
  const iso = value.toISOString();
  return iso.replace(/\.\d{3}Z$/, 'Z');
}

/** Parse an RFC3339 timestamp, tolerating the nanosecond fractions Go emits. */
export function parseTime(value: string | undefined | null): Date | null {
  if (!value) return null;
  const normalized = value.replace(/(\.\d{3})\d+Z$/, '$1Z');
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
