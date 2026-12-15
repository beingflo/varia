import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testRepo } from '../db/inProcess';
import { SyncProvider } from '../sync/context';
import type { Engine, SyncStatus } from '../sync/engine';
import { renderWithRepo } from '../test-utils';
import SyncSettings from './SyncSettings';

const restores: (() => void)[] = [];
const onTestDone = (fn: () => void) => restores.push(fn);
afterEach(() => restores.splice(0).forEach((fn) => fn()));

const TOKEN = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const KEY = 'A'.repeat(52);

/** A stand-in for the real engine: the view is what is under test here. */
function fakeEngine(overrides: Partial<Engine> = {}, initial: Partial<SyncStatus> = {}) {
  const [status, setStatus] = createSignal<SyncStatus>({
    state: 'off',
    pending: 0,
    last: 0,
    usage: 0,
    cap: 0,
    oversized: 0,
    skipped: 0,
    error: '',
    ...initial,
  });
  const [enrolled, setEnrolled] = createSignal(false);
  const [token, setToken] = createSignal('');
  const engine = {
    status,
    enrolled,
    token,
    endpoint: () => 'https://varia.example',
    start: vi.fn(),
    stop: vi.fn(),
    run: vi.fn(async () => setStatus({ ...status(), state: 'idle', last: Date.now() })),
    signup: vi.fn(async () => {
      setToken(TOKEN);
      setEnrolled(true);
      return { token: TOKEN, key: KEY };
    }),
    enrol: vi.fn(async (given: string) => {
      setToken(given);
      setEnrolled(true);
      setStatus({ ...status(), state: 'idle', last: Date.now() });
    }),
    unlink: vi.fn(async () => {
      setEnrolled(false);
      setToken('');
    }),
    refreshPending: vi.fn(),
    ...overrides,
  } as unknown as Engine;
  return { engine, setStatus, setEnrolled, setToken };
}

const open = (engine: Engine) =>
  renderWithRepo(() => <SyncProvider engine={engine}><SyncSettings /></SyncProvider>, testRepo());

const joinButton = () => screen.getByRole('button', { name: 'join this device' });
const createButton = () => screen.getByRole('button', { name: 'create a new account' });

describe('sync overlay', () => {
  it('[SYNC-011] keeps join disabled until both secrets are pasted, then enrols', async () => {
    const { engine } = fakeEngine();
    open(engine);

    expect(joinButton()).toHaveProperty('disabled', true);
    fireEvent.input(screen.getByLabelText('account token'), { target: { value: TOKEN } });
    await waitFor(() => expect(joinButton()).toHaveProperty('disabled', true)); // key still missing

    const key = screen.getByLabelText('account key');
    fireEvent.input(key, { target: { value: KEY } });
    await waitFor(() => expect(joinButton()).toHaveProperty('disabled', false));
    fireEvent.keyDown(key, { key: 'Enter' });

    await waitFor(() => expect(engine.enrol).toHaveBeenCalledWith(TOKEN, KEY));
    expect(engine.signup).not.toHaveBeenCalled();
  });

  it('[SYNC-012] shows token and key separately after signup, and never the key again', async () => {
    const { engine } = fakeEngine();
    open(engine);

    fireEvent.click(createButton());
    await waitFor(() => expect(engine.signup).toHaveBeenCalledTimes(1));

    expect(await screen.findByText(TOKEN)).toBeTruthy();
    expect(screen.getByText(KEY)).toBeTruthy();
    const note = screen.getByText('note the key');
    expect(note.tagName).toBe('STRONG'); // bold and red: the one line nobody should skim past
    expect(note.className).toBe('danger');
    expect(screen.getByText(/it will not be shown again/)).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toContain(encodeURIComponent(KEY));

    // Dismissing the key view leaves the enrolled view, which shows the token only.
    fireEvent.click(screen.getByRole('button', { name: 'I have saved the key' }));
    await waitFor(() => expect(screen.queryByText(KEY)).toBeNull());
    expect(screen.getByText(TOKEN)).toBeTruthy();
  });

  it('[SYNC-013] returns to the form after unlinking, in two steps', async () => {
    const { engine, setEnrolled, setToken } = fakeEngine();
    setEnrolled(true);
    setToken(TOKEN);
    open(engine);

    fireEvent.click(await screen.findByRole('button', { name: 'unlink this device' }));
    expect(engine.unlink).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'click again to unlink' }));

    await waitFor(() => expect(engine.unlink).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('button', { name: 'join this device' })).toBeTruthy();
  });

  it('[SYNC-014] purges the local database in two steps, after stopping sync', async () => {
    const { engine, setEnrolled } = fakeEngine();
    setEnrolled(true);
    // jsdom's location is not configurable: replace the whole object for the length of the test.
    const reload = vi.fn();
    const actual = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...actual, reload } });
    onTestDone(() => Object.defineProperty(window, 'location', { configurable: true, value: actual }));
    const repo = testRepo();
    await repo.createNote('note', 'test data');
    renderWithRepo(() => <SyncProvider engine={engine}><SyncSettings /></SyncProvider>, repo);

    fireEvent.click(await screen.findByRole('button', { name: 'purge local data' }));
    expect(engine.unlink).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'click again to delete everything' }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(engine.unlink).toHaveBeenCalledTimes(1);
    expect(await repo.listNotes({})).toEqual([]);
  });

  it('[SYNC-002] does not start a sync just because the settings tab opened', async () => {
    const { engine, setEnrolled, setToken } = fakeEngine({}, { state: 'idle', last: Date.now(), pending: 3 });
    setEnrolled(true);
    setToken(TOKEN);
    open(engine);

    expect(await screen.findByText(TOKEN)).toBeTruthy();
    // Syncing is ⌘⇧S, not opening settings: this screen must not start a request on its own.
    expect(engine.run).not.toHaveBeenCalled();
  });
});
