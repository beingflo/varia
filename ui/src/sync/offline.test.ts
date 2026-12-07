// @vitest-environment node
// Offline is the point: a sync that cannot reach the network — or is stalled on a socket that
// never answers — must never hold up the local database. These pin the engine and the repo apart.
import { afterEach, describe, expect, it } from 'vitest';
import { testRepo } from '../db/inProcess';
import { createEngine, type Engine } from './engine';
import type { SyncResponse, Transport } from './client';
import { auditServer, freshAccount, memoryStore, waitFor } from './testing';

describe('offline', () => {
  const engines: Engine[] = [];
  afterEach(() => engines.splice(0).forEach((engine) => engine.stop()));

  it('[SYNC-036] a failed sync leaves local reads working', async () => {
    const server = auditServer();
    let online = true;
    const transport: Transport = (token, body) =>
      online ? server.transport(token, body) : Promise.reject(new Error('offline'));
    const repo = testRepo('a');
    const engine = createEngine({ repo, store: memoryStore(), transport });
    engines.push(engine);

    const account = await freshAccount('t');
    await engine.enrol(account.token, account.keyText);
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'offline note about coalesce');

    online = false;
    const failed = engine.run('manual');
    // The read must not wait on the failed sync.
    const hits = await repo.searchNotes({ q: 'coalesce' });
    expect(hits.hits.map((hit) => hit.id)).toEqual([id]);

    await failed;
    await waitFor(() => engine.status().state === 'error', 'the sync to report the failure');
    expect((await repo.listNotes()).map((note) => note.id)).toEqual([id]);
  });

  it('[SYNC-036] a sync stalled on the network leaves local reads working', async () => {
    const server = auditServer();
    let mode: 'online' | 'held' = 'online';
    const transport: Transport = (token, body) =>
      mode === 'held' ? new Promise<SyncResponse>(() => {}) : server.transport(token, body);
    const repo = testRepo('a');
    const engine = createEngine({ repo, store: memoryStore(), transport });
    engines.push(engine);

    const account = await freshAccount('t');
    await engine.enrol(account.token, account.keyText);
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'note while the network hangs');

    mode = 'held';
    void engine.run('manual'); // never resolves; something must still answer
    await waitFor(() => engine.status().state === 'syncing', 'the sync to stall');
    const hits = await repo.searchNotes({ q: 'hangs' });
    expect(hits.hits.map((hit) => hit.id)).toEqual([id]);
    expect((await repo.listNotes()).map((note) => note.id)).toEqual([id]);
  });
});
