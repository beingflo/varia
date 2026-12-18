import { describe, expect, it } from 'vitest';
import { ago, localDay } from './time';

const t0 = 1_000_000_000_000;

describe('ago', () => {
  const now = t0;

  it('[HIST-004] is compact at every scale', () => {
    expect(ago(now - 5_000, now)).toBe('now');
    expect(ago(now - 90_000, now)).toBe('1m');
    expect(ago(now - 3 * 3600_000, now)).toBe('3h');
    expect(ago(now - 5 * 86400_000, now)).toBe('5d');
    expect(ago(now - 400 * 86400_000, now)).toBe('1y');
  });

  it('[HIST-004] does not show negative time for clock skew', () => {
    expect(ago(now + 60_000, now)).toBe('now');
  });
});

describe('localDay', () => {
  it('[CLNT-023] is the local calendar day, zero-padded, with no DST shift', () => {
    expect(localDay(new Date(2026, 0, 5, 12))).toBe('2026-01-05');
    expect(localDay(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31');
    // A spring-forward morning is still that local day: no epoch, no offset is involved.
    expect(localDay(new Date(2026, 2, 29, 2, 30))).toBe('2026-03-29');
    // A fall-back evening is still that local day.
    expect(localDay(new Date(2026, 9, 25, 23, 30))).toBe('2026-10-25');
  });
});
