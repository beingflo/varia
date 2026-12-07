import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { describe, expect, it, vi } from 'vitest';
import { testRepo } from '../db/inProcess';
import { download } from '../lib/download';
import { SyncProvider } from '../sync/context';
import type { Engine, SyncStatus } from '../sync/engine';
import { renderWithRepo } from '../test-utils';
import Export from './Export';

vi.mock('../lib/download', () => ({ download: vi.fn() }));

const empty = (): SyncStatus => ({ state: 'off', pending: 0, last: 0, usage: 0, cap: 0, oversized: 0, skipped: 0, error: '' });

const fakeEngine = (over: Partial<SyncStatus> = {}, enrolled = false) =>
  ({
    status: () => ({ ...empty(), ...over }),
    enrolled: () => enrolled,
  }) as unknown as Engine;

const open = (repo: ReturnType<typeof testRepo>, engine: Engine) =>
  renderWithRepo(() => <SyncProvider engine={engine}><Export /></SyncProvider>, repo);

describe('export tab', () => {
  it('[EXP-001] downloads a zip of markdown files', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, '# Lab\n\ncoalesce');
    open(repo, fakeEngine());

    fireEvent.click(screen.getByRole('button', { name: 'download markdown zip' }));
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));

    const [filename, data, type] = vi.mocked(download).mock.calls[0];
    expect(filename).toMatch(/^varia-notes-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(type).toBe('application/zip');
    expect((data as Uint8Array).length).toBeGreaterThan(0);
    expect(await screen.findByText('1 note exported')).toBeTruthy();
  });

  it('[EXP-002] downloads the plaintext account envelope', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, '# Lab');
    open(repo, fakeEngine());

    fireEvent.click(screen.getByRole('button', { name: 'download account file' }));
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));

    const [filename, data] = vi.mocked(download).mock.calls[0];
    expect(filename).toMatch(/^varia-account-\d{4}-\d{2}-\d{2}\.json$/);
    const file = JSON.parse(data as string);
    expect(file.format).toBe('varia-account');
    expect(file.ops.length).toBeGreaterThan(0);
  });

  it('[EXP-002] refuses an account export while remote ops are quarantined', async () => {
    const repo = testRepo();
    await repo.applyRemotePage([], 1, 'acct', [
      { id: 'bad', device: 'd', kind: 'note_snapshot', note_id: 'n', created: 1, ciphertext: 'AAAA' },
    ]);
    open(repo, fakeEngine({ skipped: 1 }, true));

    fireEvent.click(screen.getByRole('button', { name: 'download account file' }));
    expect(await screen.findByText(/sync is incomplete/)).toBeTruthy();
    expect(download).not.toHaveBeenCalled();
  });

  it('[EXP-002] warns that an unsynced account file is incomplete', async () => {
    open(testRepo(), fakeEngine({ state: 'error', error: 'offline', pending: 3 }, true));
    expect(await screen.findByText(/3 changes have not synced/)).toBeTruthy();
  });
});
