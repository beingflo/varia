import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { testRepo } from '../db/inProcess';
import { SyncProvider } from '../sync/context';
import type { Engine, SyncStatus } from '../sync/engine';
import { renderWithRepo } from '../test-utils';
import Help from './Help';

const empty = (): SyncStatus => ({ state: 'off', pending: 0, last: 0, usage: 0, cap: 0, oversized: 0, skipped: 0, error: '' });

function fakeEngine(inital: Partial<SyncStatus> = {}) {
  const [status] = createSignal<SyncStatus>({ ...empty(), ...inital });
  const [enrolled] = createSignal(false);
  return {
    status,
    enrolled,
    token: () => '',
    endpoint: () => 'https://varia.example',
    run: vi.fn(),
    signup: vi.fn(),
    enrol: vi.fn(),
    unlink: vi.fn(),
    repair: vi.fn(),
    refreshPending: vi.fn(),
  } as unknown as Engine;
}

const open = (engine: Engine, initialTab?: 'help' | 'sync' | 'export' | 'import') =>
  renderWithRepo(
    () => (
      <SyncProvider engine={engine}>
        <Help initialTab={initialTab} onClose={() => {}} />
      </SyncProvider>
    ),
    testRepo(),
  );

describe('help and settings overlay', () => {
  it('opens on help and lists the app shortcuts from the binding table', () => {
    open(fakeEngine());

    expect(screen.getByRole('tab', { name: 'help' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('help and settings')).toBeTruthy();
    expect(screen.getByText('⌘/')).toBeTruthy(); // the help chord itself is listed
    expect(screen.getByText('sync now')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'export' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'import' })).toBeTruthy();
  });

  it('shows the export and import sections on their tabs', async () => {
    open(fakeEngine(), 'export');
    expect(await screen.findByRole('button', { name: 'download markdown zip' })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'import' }));
    expect(await screen.findByLabelText('account export file')).toBeTruthy();
    expect(screen.getByLabelText('import file')).toBeTruthy();
  });

  it('switches to the sync tab, which shows the enrol form without syncing', async () => {
    const engine = fakeEngine();
    open(engine);

    fireEvent.click(screen.getByRole('tab', { name: 'sync' }));
    expect(await screen.findByLabelText('account token')).toBeTruthy();
    expect(screen.getByText(/sync is off/)).toBeTruthy();
    expect(engine.run).not.toHaveBeenCalled();
  });

  it('starts on the sync tab when that is what opened it', () => {
    open(fakeEngine(), 'sync');
    expect(screen.getByRole('tab', { name: 'sync' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByText('help and settings')).toBeNull();
  });

  it('closes on Escape', async () => {
    const onClose = vi.fn();
    renderWithRepo(
      () => (
        <SyncProvider engine={fakeEngine()}>
          <Help onClose={onClose} />
        </SyncProvider>
      ),
      testRepo(),
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});
