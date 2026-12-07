// @vitest-environment node
// Note deltas end to end through the sync client and engine: the wire carries them, a fresh device
// rebuilds them, forks converge, old kinds skip and heal, and an account export restores them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testRepo, repoOf } from '../db/inProcess';
import * as repo from '../db/repo';
import type { Repo } from '../db/api';
import { buildAccountFile, parseAccountFile } from '../lib/accountFile';
import { syncNow } from './client';
import { createEngine, type Engine } from './engine';
import { auditServer, freshAccount, memoryStore, testRepoWithDb, waitFor, type AuditServer } from './testing';

type Browser = { repo: Repo; engine: Engine };

function browser(server: AuditServer, device: string): Browser {
  const repo = testRepo(device);
  return { repo, engine: createEngine({ repo, store: memoryStore(), transport: server.transport }) };
}

async function drain(b: Browser): Promise<void> {
  await b.engine.run('manual');
  await waitFor(async () => (await b.repo.unpushed()).length === 0, 'the outbox to drain');
}

async function settle(...browsers: Browser[]): Promise<void> {
  for (let round = 0; round < 3; round += 1) for (const b of browsers) await drain(b);
}

describe('note deltas across sync', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('[DATA-013] a fresh device rebuilds a chain of deltas exactly', async () => {
    const server = auditServer();
    const account = await freshAccount('t');
    const a = browser(server, 'a');
    await a.engine.enrol(account.token, account.keyText);
    const note = await a.repo.createNote('note');
    let body = 'x'.repeat(2000);
    await a.repo.saveBody(note, body);
    for (let i = 0; i < 15; i += 1) {
      body += ` edit ${i}`;
      await a.repo.saveBody(note, body);
    }
    await drain(a);

    const b = browser(server, 'b');
    await b.engine.enrol(account.token, account.keyText);
    expect((await b.repo.getNote(note))?.body).toBe(body);
    expect(await b.repo.versions(note)).toHaveLength(17); // create + snapshot + 15 deltas
  });

  it('[SYNC-055] two devices writing deltas from one parent converge after a full exchange', async () => {
    const server = auditServer();
    const account = await freshAccount('t');
    const a = browser(server, 'a');
    const b = browser(server, 'b');
    await a.engine.enrol(account.token, account.keyText);
    await b.engine.enrol(account.token, account.keyText);

    const note = await a.repo.createNote('note');
    const parent = 'x'.repeat(2000);
    await a.repo.saveBody(note, parent);
    await drain(a);
    await b.engine.run('manual'); // b pulls the parent

    await a.repo.saveBody(note, parent + 'A');
    await b.repo.saveBody(note, parent + 'B');
    await settle(a, b);

    expect((await a.repo.getNote(note))?.body).toBe((await b.repo.getNote(note))?.body);
    expect((await a.repo.versions(note)).map((v) => v.id).sort()).toEqual(
      (await b.repo.versions(note)).map((v) => v.id).sort(),
    );
    expect((await a.repo.heads(note)).map((h) => h.id).sort()).toEqual(
      (await b.repo.heads(note)).map((h) => h.id).sort(),
    );
  });

  it('[SYNC-041] a delta and its parent split across pulled pages still apply', async () => {
    const server = auditServer({ pageSize: 2 });
    const account = await freshAccount('t');
    const a = browser(server, 'a');
    await a.engine.enrol(account.token, account.keyText);
    const note = await a.repo.createNote('note');
    let body = 'x'.repeat(2000);
    await a.repo.saveBody(note, body);
    for (let i = 0; i < 3; i += 1) {
      body += ` ${i}`;
      await a.repo.saveBody(note, body);
    }
    await drain(a);

    const b = browser(server, 'b');
    await b.engine.enrol(account.token, account.keyText);
    expect((await b.repo.getNote(note))?.body).toBe(body);
    expect(await b.repo.versions(note)).toHaveLength(5);
  });

  it('[DATA-006] an old client skips deltas and heals when it upgrades', async () => {
    const server = auditServer();
    const account = await freshAccount('t');
    const a = browser(server, 'a');
    await a.engine.enrol(account.token, account.keyText);
    const note = await a.repo.createNote('note');
    const first = 'x'.repeat(2000);
    await a.repo.saveBody(note, first);
    const latest = first + ' latest';
    await a.repo.saveBody(note, latest);
    await drain(a);

    const { repo: oldRepo, db } = testRepoWithDb('b', ['note_snapshot']);
    await syncNow({ repo: oldRepo, key: account.key, token: account.token, transport: server.transport });
    expect((await oldRepo.getNote(note))?.body).toBe(first); // the snapshot, deltas skipped

    // Upgrade: the kinds stamp changed, so the cursor rewinds and the log is re-pulled.
    const upgraded = repoOf(db, repo.KINDS);
    await syncNow({ repo: upgraded, key: account.key, token: account.token, transport: server.transport });
    expect((await upgraded.getNote(note))?.body).toBe(latest);
  });

  it('[DATA-008] an account export holding deltas restores into a fresh device', async () => {
    const server = auditServer();
    const account = await freshAccount('t');
    const a = browser(server, 'a');
    await a.engine.enrol(account.token, account.keyText);
    const note = await a.repo.createNote('note');
    let body = 'x'.repeat(2000);
    await a.repo.saveBody(note, body);
    for (let i = 0; i < 5; i += 1) {
      body += ` v${i}`;
      await a.repo.saveBody(note, body);
    }
    await drain(a);
    expect((await a.repo.exportOps()).some((op) => op.kind === 'note_delta')).toBe(true);

    const file = buildAccountFile(await a.repo.exportOps(), await a.repo.deviceId());
    const restored = parseAccountFile(JSON.stringify(file));
    const fresh = testRepo('z');
    const result = await fresh.importAccount(restored);
    expect(result.applied).toBe(restored.length);
    expect((await fresh.getNote(note))?.body).toBe(body);
    expect(await fresh.versions(note)).toHaveLength(7);
  });
});
