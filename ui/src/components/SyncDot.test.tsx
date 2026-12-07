import { render } from '@solidjs/testing-library';
import { describe, expect, it } from 'vitest';
import type { Engine, SyncStatus } from '../sync/engine';
import { SyncProvider } from '../sync/context';
import SyncDot from './SyncDot';

const fake = (status: Partial<SyncStatus>, enrolled = true) =>
  ({
    status: () => ({ state: 'off', pending: 0, last: 0, usage: 0, cap: 0, oversized: 0, skipped: 0, error: '', ...status }),
    enrolled: () => enrolled,
  }) as unknown as Engine;

const dot = (engine: Engine) => {
  const { container } = render(() => (
    <SyncProvider engine={engine}>
      <SyncDot />
    </SyncProvider>
  ));
  return container.querySelector('.sync-dot');
};

describe('sync dot', () => {
  it('[SYNC-007] is green after a good sync', () => {
    const el = dot(fake({ state: 'idle', last: Date.now() - 60_000 }))!;
    expect(el.classList.contains('ok')).toBe(true);
    expect(el.getAttribute('aria-label')).toBe('synced');
    expect(el.getAttribute('title')).toBeNull();
  });

  it('[SYNC-007] pulses while a sync runs', () => {
    const el = dot(fake({ state: 'syncing' }))!;
    expect(el.classList.contains('syncing')).toBe(true);
  });

  it('[SYNC-007] goes hollow when the last attempt failed, and names the reason', () => {
    const el = dot(fake({ state: 'error', error: 'offline' }))!;
    expect(el.classList.contains('failed')).toBe(true);
    expect(el.getAttribute('aria-label')).toBe('sync failed: offline');
  });

  it('[SYNC-007] is not green or synced while remote ops are quarantined', () => {
    const el = dot(fake({ state: 'idle', last: Date.now(), skipped: 2 }))!;
    expect(el.classList.contains('ok')).toBe(false);
    expect(el.classList.contains('failed')).toBe(true);
    expect(el.getAttribute('aria-label')).toBe('sync incomplete: 2 ops need repair');
  });

  it('[SYNC-007] is absent when sync is off', () => {
    expect(dot(fake({}, false))).toBeNull();
  });
});
