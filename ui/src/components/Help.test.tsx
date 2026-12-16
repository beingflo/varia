import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setNoteDates, setRailVisible, setVimMode } from '../lib/settings';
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

afterEach(() => {
  vi.unstubAllGlobals();
  setRailVisible(true);
  setNoteDates(true);
  setVimMode(false);
  localStorage.clear();
});

describe('help and settings overlay', () => {
  it('[CLNT-013] opens on help and lists the app shortcuts from the binding table', () => {
    open(fakeEngine());

    expect(screen.getByRole('tab', { name: 'help' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('help and settings')).toBeTruthy();
    expect(screen.getByText('⌘/')).toBeTruthy(); // the help chord itself is listed
    expect(screen.getByText('sync now')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'export' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'import' })).toBeTruthy();
  });

  it('[CLNT-012] offers appearance second and toggles the rail setting', () => {
    open(fakeEngine());
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'help',
      'appearance',
      'sync',
      'export',
      'import',
    ]);

    fireEvent.click(screen.getByRole('tab', { name: 'appearance' }));
    const rail = screen.getByRole('checkbox', { name: 'show button rail' }) as HTMLInputElement;
    const dates = screen.getByRole('checkbox', { name: 'show note creation date' }) as HTMLInputElement;
    const vim = screen.getByRole('checkbox', { name: 'vim keybindings' }) as HTMLInputElement;
    expect(rail.checked).toBe(true);
    expect(dates.checked).toBe(true);
    expect(vim.checked).toBe(false); // off by default

    fireEvent.click(rail);
    expect(rail.checked).toBe(false);
    expect(localStorage.getItem('varia:rail')).toBe('0');

    fireEvent.click(dates);
    expect(dates.checked).toBe(false);
    expect(localStorage.getItem('varia:dates')).toBe('0');

    fireEvent.click(vim);
    expect(vim.checked).toBe(true);
    expect(localStorage.getItem('varia:vim')).toBe('1');
  });

  it('[CLNT-012] drops the appearance tab on a touch screen', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    open(fakeEngine());

    expect(screen.queryByRole('tab', { name: 'appearance' })).toBeNull();
  });

  it('[CLNT-013] shows the export and import sections on their tabs', async () => {
    open(fakeEngine(), 'export');
    expect(await screen.findByRole('button', { name: 'download markdown zip' })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'import' }));
    expect(await screen.findByLabelText('account export file')).toBeTruthy();
    expect(screen.getByLabelText('import file')).toBeTruthy();
  });

  it('[SYNC-011 SYNC-001] switches to the sync tab, which shows the enrol form without syncing', async () => {
    const engine = fakeEngine();
    open(engine);

    fireEvent.click(screen.getByRole('tab', { name: 'sync' }));
    expect(await screen.findByLabelText('account token')).toBeTruthy();
    expect(screen.getByText(/sync is off/)).toBeTruthy();
    expect(engine.run).not.toHaveBeenCalled();
  });

  it('[CLNT-013] starts on the sync tab when that is what opened it', () => {
    open(fakeEngine(), 'sync');
    expect(screen.getByRole('tab', { name: 'sync' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByText('help and settings')).toBeNull();
  });

  it('[CLNT-014] closes on Escape', async () => {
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

  it('[CLNT-017] takes focus on open so the arrows work without a click', async () => {
    open(fakeEngine());
    const help = screen.getByRole('tab', { name: 'help' });
    await waitFor(() => expect(document.activeElement).toBe(help));

    fireEvent.keyDown(help, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'appearance' }).getAttribute('aria-selected')).toBe('true');
  });

  it('[CLNT-017] down from a tab drops into the panel', () => {
    open(fakeEngine());
    const appearance = screen.getByRole('tab', { name: 'appearance' });
    fireEvent.click(appearance);
    appearance.focus();

    fireEvent.keyDown(appearance, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'show button rail' }));
    fireEvent.keyDown(screen.getByRole('checkbox', { name: 'show button rail' }), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'vim keybindings' }));
  });

  it('[CLNT-017] keeps the sync token field focused on open', async () => {
    open(fakeEngine(), 'sync');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('account token')));
  });

  it('[CLNT-017] walks the tabs with left/right and Home/End', () => {
    open(fakeEngine());
    const tabNamed = (name: string) => screen.getByRole('tab', { name });

    tabNamed('help').focus();
    fireEvent.keyDown(tabNamed('help'), { key: 'ArrowRight' });
    expect(tabNamed('appearance').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabNamed('appearance'));

    fireEvent.keyDown(tabNamed('appearance'), { key: 'ArrowLeft' });
    expect(tabNamed('help').getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(tabNamed('help'), { key: 'ArrowLeft' });
    expect(tabNamed('import').getAttribute('aria-selected')).toBe('true'); // wraps

    fireEvent.keyDown(tabNamed('import'), { key: 'Home' });
    expect(tabNamed('help').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tabNamed('help'), { key: 'End' });
    expect(tabNamed('import').getAttribute('aria-selected')).toBe('true');
  });

  it('[CLNT-017] walks the tabs with ctrl+h/l, including from the sync token field', () => {
    open(fakeEngine(), 'sync');
    const tabNamed = (name: string) => screen.getByRole('tab', { name });
    const token = screen.getByLabelText('account token');
    token.focus();

    fireEvent.keyDown(token, { key: 'l', ctrlKey: true });
    expect(tabNamed('export').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabNamed('export'));

    fireEvent.keyDown(tabNamed('export'), { key: 'h', ctrlKey: true });
    expect(tabNamed('sync').getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(tabNamed('sync'), { key: 'h', ctrlKey: true });
    expect(tabNamed('appearance').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tabNamed('appearance'), { key: 'h', ctrlKey: true });
    expect(tabNamed('help').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tabNamed('help'), { key: 'h', ctrlKey: true });
    expect(tabNamed('import').getAttribute('aria-selected')).toBe('true'); // wraps
    fireEvent.keyDown(tabNamed('import'), { key: 'l', ctrlKey: true });
    expect(tabNamed('help').getAttribute('aria-selected')).toBe('true');
  });

  it('[CLNT-017 CLNT-012] walks the open panel with up/down and wraps', () => {
    open(fakeEngine());
    fireEvent.click(screen.getByRole('tab', { name: 'appearance' }));
    const rail = screen.getByRole('checkbox', { name: 'show button rail' });
    const dates = screen.getByRole('checkbox', { name: 'show note creation date' });
    const vim = screen.getByRole('checkbox', { name: 'vim keybindings' });

    rail.focus();
    fireEvent.keyDown(rail, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(dates);
    fireEvent.keyDown(dates, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(vim);
    fireEvent.keyDown(vim, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rail); // wraps around
    fireEvent.keyDown(rail, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(vim);
  });

  it('[CLNT-017] leaves the arrows to a text field', () => {
    open(fakeEngine(), 'sync');
    const token = screen.getByLabelText('account token');
    token.focus();
    fireEvent.keyDown(token, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(token);
  });
});
