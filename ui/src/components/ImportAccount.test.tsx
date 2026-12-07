import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testRepo } from '../db/inProcess';
import { buildAccountFile } from '../lib/accountFile';
import { SyncProvider } from '../sync/context';
import type { Engine, SyncStatus } from '../sync/engine';
import { renderWithRepo } from '../test-utils';
import ImportAccount from './ImportAccount';

const restores: (() => void)[] = [];
afterEach(() => restores.splice(0).forEach((fn) => fn()));

const empty = (): SyncStatus => ({ state: 'off', pending: 0, last: 0, usage: 0, cap: 0, oversized: 0, skipped: 0, error: '' });

const fakeEngine = (enrolled = false, token = '') =>
  ({ status: () => empty(), enrolled: () => enrolled, token: () => token }) as unknown as Engine;

function stubReload(): ReturnType<typeof vi.fn> {
  const reload = vi.fn();
  const actual = window.location;
  Object.defineProperty(window, 'location', { configurable: true, value: { ...actual, reload } });
  restores.push(() => Object.defineProperty(window, 'location', { configurable: true, value: actual }));
  return reload;
}

function pick(input: HTMLInputElement, content: string) {
  Object.defineProperty(input, 'files', { value: [new File([content], 'account.json')], configurable: true });
  fireEvent.change(input);
}

const accountFile = async () => {
  const source = testRepo('dev-a');
  const id = await source.createNote('note');
  await source.saveBody(id, '# Restored');
  return { id, json: JSON.stringify(buildAccountFile(await source.exportOps(), 'dev-a')) };
};

const open = (repo: ReturnType<typeof testRepo>, engine: Engine) =>
  renderWithRepo(() => <SyncProvider engine={engine}><ImportAccount /></SyncProvider>, repo);

describe('import account section', () => {
  it('[IMP-001] restores an exported log into the database', async () => {
    const { id, json } = await accountFile();
    const repo = testRepo('dev-b');
    const reload = stubReload();
    open(repo, fakeEngine());

    pick(screen.getByLabelText('account export file') as HTMLInputElement, json);
    await screen.findByText(/operations ready to import/);
    fireEvent.click(screen.getByRole('button', { name: /import \d+ operations/ }));

    await waitFor(async () => expect((await repo.getNote(id))?.body).toBe('# Restored'));
    // A restore reloads so no view stays stale; the delay lets the summary paint first.
    await waitFor(() => expect(reload).toHaveBeenCalled(), { timeout: 2500 });
  });

  it('[IMP-001] reports a file that is not an account export', async () => {
    const repo = testRepo('dev-b');
    open(repo, fakeEngine());
    pick(screen.getByLabelText('account export file') as HTMLInputElement, '{"format":"other"}');
    expect(await screen.findByText(/not a varia account/)).toBeTruthy();
  });

  it('[IMP-002] asks before pushing a restored log into an already-linked account', async () => {
    const { json } = await accountFile();
    const repo = testRepo('dev-b');
    stubReload();
    open(repo, fakeEngine(true, 'abcdef0123456789'));

    pick(screen.getByLabelText('account export file') as HTMLInputElement, json);
    await screen.findByText(/operations ready to import/);

    fireEvent.click(screen.getByRole('button', { name: /import \d+ operations/ }));
    const confirm = await screen.findByRole('button', { name: /click again to import into abcdef01/ });
    // The first click only asks; nothing is written yet.
    expect(await repo.listNotes()).toHaveLength(0);

    fireEvent.click(confirm);
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
  });
});
