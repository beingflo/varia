import { afterEach, describe, expect, it } from 'vitest';
import { tagDashboard, toggleTagView } from './settings';

afterEach(() => localStorage.clear());

describe('per-tag view', () => {
  it('[TAG-013] opens as the reader by default and remembers the dashboard per tag', () => {
    expect(tagDashboard('work')).toBe(false);

    toggleTagView('work');
    expect(tagDashboard('work')).toBe(true);
    expect(localStorage.getItem('varia:tag-view:work')).toBe('dashboard');
    // The choice is per tag, not global.
    expect(tagDashboard('home')).toBe(false);

    toggleTagView('work');
    expect(tagDashboard('work')).toBe(false);
    expect(localStorage.getItem('varia:tag-view:work')).toBe('stream');
  });
});
