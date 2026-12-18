const UNITS: [limit: number, div: number, label: string][] = [
  [60, 1, 's'],
  [3600, 60, 'm'],
  [86400, 3600, 'h'],
  [86400 * 30, 86400, 'd'],
  [86400 * 365, 86400 * 30, 'mo'],
  [Infinity, 86400 * 365, 'y'],
];

/** Compact age: "now", "3m", "2d". Display only — ordering never uses wall clocks. */
export function ago(timestamp: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 10) return 'now';
  const [, div, label] = UNITS.find(([limit]) => seconds < limit)!;
  return `${Math.floor(seconds / div)}${label}`;
}

/** The day alone, for a list where the time of day is not the point. */
export function day(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Absolute local time, for a journal where "3d ago" is less useful than when it happened. */
export function stamp(timestamp: number): string {
  return new Date(timestamp).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * The device's local calendar day as `YYYY-MM-DD`: the form a due-date tag is compared in. Read
 * from the local getters, never `toISOString`, so no UTC offset and no DST boundary can shift it.
 */
export function localDay(now = new Date()): string {
  const pad = (n: number) => `${n}`.padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
