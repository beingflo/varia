import { afterEach, describe, expect, it } from 'vitest';
import { streamDashboard, toggleStreamView } from './settings';

afterEach(() => localStorage.clear());

describe('per-stream view', () => {
  it('[TAG-013] opens as the reader by default and remembers the dashboard per stream', () => {
    expect(streamDashboard('work')).toBe(false);

    toggleStreamView('work');
    expect(streamDashboard('work')).toBe(true);
    expect(localStorage.getItem('varia:stream-view:work')).toBe('dashboard');
    // The choice is per stream, not global.
    expect(streamDashboard('home')).toBe(false);

    toggleStreamView('work');
    expect(streamDashboard('work')).toBe(false);
    expect(localStorage.getItem('varia:stream-view:work')).toBe('stream');
  });
});
