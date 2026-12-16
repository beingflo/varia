// @vitest-environment node
// Integration: a delta is applied, stored and repaired like any other op (design/002, 003).
import { describe, expect, it, vi } from 'vitest';
import { nodeDb } from './nodeSqlite';
import * as repo from './repo';
import { deltaHash, writeDelta } from './delta';
import type { Db, Op } from './types';

function fresh(device = 'dev-a') {
  const db = nodeDb();
  repo.openDb(db, device);
  return db;
}

function remote(db: Db, op: Omit<Op, 'payload'> & { payload: Record<string, unknown> }, kinds?: readonly string[]): boolean {
  return repo.applyRemoteOp(db, op as Op, kinds);
}

function snapshot(db: Db, noteId: string, versionId: string, body: string, lamport: number, device = 'dev-b', parent: string | null = null): void {
  remote(db, {
    device, id: `snap-${versionId}`, kind: 'note_snapshot', note_id: noteId, lamport, created: lamport,
    payload: { version_id: versionId, parent_version_id: parent, body },
  });
}

const depthOf = (db: Db, versionId: string): number =>
  db.get<{ depth: number }>('SELECT depth FROM version WHERE id = ?', [versionId])!.depth;

describe('note_delta apply', () => {
  it('[DATA-013] rebuilds the body, stores the version depth and re-derives tags, aliases and title', () => {
    const db = fresh();
    const note = 'n1';
    const parent = 'x'.repeat(1100) + '\n\n#work';
    snapshot(db, note, 'v1', parent, 2);
    const next = 'x'.repeat(1100) + '\n\n#work #urgent @as[wk]';
    const ops = writeDelta(parent, next, 0)!;
    expect(remote(db, {
      device: 'dev-b', id: 'd1', kind: 'note_delta', note_id: note, lamport: 3, created: 3,
      payload: { note_id: note, version_id: 'v2', parent_version_id: 'v1', ops, hash: deltaHash(next) },
    })).toBe(true);

    expect(repo.getNote(db, note)!.body).toBe(next);
    expect(repo.tagsOf(db, note)).toEqual(['urgent', 'work']);
    expect(repo.aliasesOf(db, note)).toEqual(['wk']);
    expect(depthOf(db, 'v2')).toBe(1);
  });

  it('[SYNC-041 DATA-017] keeps a delta out of the log when its parent has not arrived, then applies on repair', () => {
    const db = fresh();
    const note = 'n1';
    const parent = 'a'.repeat(2000);
    const next = parent + 'tail';
    const ops = writeDelta(parent, next, 0)!;
    const op: Op = {
      device: 'dev-b', id: 'd1', kind: 'note_delta', note_id: note, lamport: 3, created: 3,
      payload: { note_id: note, version_id: 'v2', parent_version_id: 'v1', ops, hash: deltaHash(next) },
    };
    // The parent snapshot never arrived: the delta is skipped, not stored, not applied.
    expect(remote(db, op)).toBe(false);
    expect(db.get('SELECT 1 FROM op WHERE id = ?', ['d1'])).toBeUndefined();
    expect(repo.getNote(db, note)).toBeUndefined();

    // A repair re-pulls; the parent arrives in the same transaction, then the delta applies.
    snapshot(db, note, 'v1', parent, 2);
    expect(remote(db, op)).toBe(true);
    expect(repo.getNote(db, note)!.body).toBe(next);
  });

  it('[DATA-012] refuses a hash mismatch and never writes the version', () => {
    const db = fresh();
    const note = 'n1';
    const parent = 'a'.repeat(2000);
    const next = parent + 'tail';
    const ops = writeDelta(parent, next, 0)!;
    snapshot(db, note, 'v1', parent, 2);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(remote(db, {
      device: 'dev-b', id: 'd1', kind: 'note_delta', note_id: note, lamport: 3, created: 3,
      payload: { note_id: note, version_id: 'v2', parent_version_id: 'v1', ops, hash: 'deadbeef' },
    })).toBe(false);
    expect(db.get('SELECT 1 FROM version WHERE id = ?', ['v2'])).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('[SYNC-041] applies a delta whose parent is in the same page, in order', () => {
    const db = fresh();
    const note = 'n1';
    const parent = 'a'.repeat(2000);
    const next = parent + 'tail';
    const ops = writeDelta(parent, next, 0)!;
    const page: Op[] = [
      { device: 'dev-b', id: 's1', kind: 'note_snapshot', note_id: note, lamport: 2, created: 2, payload: { version_id: 'v1', parent_version_id: null, body: parent } },
      { device: 'dev-b', id: 'd1', kind: 'note_delta', note_id: note, lamport: 3, created: 3, payload: { note_id: note, version_id: 'v2', parent_version_id: 'v1', ops, hash: deltaHash(next) } },
    ];
    expect(repo.applyRemotePage(db, page, 3, 'acct')).toBe(2);
    expect(repo.getNote(db, note)!.body).toBe(next);
  });

  it('[DATA-006] skips a delta for a client that does not know the kind, and heals when it does', () => {
    const db = fresh();
    const note = 'n1';
    const parent = 'a'.repeat(2000);
    const next = parent + 'tail';
    const ops = writeDelta(parent, next, 0)!;
    snapshot(db, note, 'v1', parent, 2);
    const delta: Op = {
      device: 'dev-b', id: 'd1', kind: 'note_delta', note_id: note, lamport: 3, created: 3,
      payload: { note_id: note, version_id: 'v2', parent_version_id: 'v1', ops, hash: deltaHash(next) },
    };
    expect(remote(db, delta, ['note_snapshot'])).toBe(false);
    expect(db.get('SELECT 1 FROM op WHERE id = ?', ['d1'])).toBeUndefined();
    expect(remote(db, delta)).toBe(true);
    expect(repo.getNote(db, note)!.body).toBe(next);
  });

  it('[DATA-013] refuses a delta whose parent version belongs to another note', () => {
    const db = fresh();
    const parent = 'a'.repeat(2000);
    snapshot(db, 'n1', 'v1', parent, 2);
    snapshot(db, 'n2', 'other', 'b'.repeat(2000), 2);
    const next = parent + 'tail';
    const ops = writeDelta(parent, next, 0)!;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(remote(db, {
      device: 'dev-b', id: 'd1', kind: 'note_delta', note_id: 'n1', lamport: 3, created: 3,
      payload: { note_id: 'n1', version_id: 'v2', parent_version_id: 'other', ops, hash: deltaHash(next) },
    })).toBe(false);
    expect(db.get('SELECT 1 FROM version WHERE id = ?', ['v2'])).toBeUndefined();
    warn.mockRestore();
  });

  it('[DATA-004] a losing-lamport delta stores its version but cannot overwrite the note body', () => {
    const db = fresh();
    const note = 'n1';
    const parent = 'a'.repeat(2000);
    snapshot(db, note, 'v1', parent, 5);
    snapshot(db, note, 'v2', parent + 'winner', 9);
    const next = parent + 'loser';
    const ops = writeDelta(parent, next, 0)!;
    expect(remote(db, {
      device: 'dev-b', id: 'd1', kind: 'note_delta', note_id: note, lamport: 3, created: 3,
      payload: { note_id: note, version_id: 'v3', parent_version_id: 'v1', ops, hash: deltaHash(next) },
    })).toBe(true);
    expect(depthOf(db, 'v3')).toBe(1);
    expect(repo.getNote(db, note)!.body).toBe(parent + 'winner');
  });

  it('[DATA-016] does not apply the same delta twice', () => {
    const db = fresh();
    const note = 'n1';
    const parent = 'a'.repeat(2000);
    snapshot(db, note, 'v1', parent, 2);
    const next = parent + 'tail';
    const ops = writeDelta(parent, next, 0)!;
    const delta: Op = {
      device: 'dev-b', id: 'd1', kind: 'note_delta', note_id: note, lamport: 3, created: 3,
      payload: { note_id: note, version_id: 'v2', parent_version_id: 'v1', ops, hash: deltaHash(next) },
    };
    expect(remote(db, delta)).toBe(true);
    expect(remote(db, delta)).toBe(false);
    expect(db.all('SELECT id FROM version WHERE note_id = ?', [note])).toHaveLength(2);
  });

  it('[SYNC-041] skips a delta that arrives before its parent inside one page, then applies on repair', () => {
    const db = fresh();
    const note = 'n1';
    const parent = 'a'.repeat(2000);
    const next = parent + 'tail';
    const ops = writeDelta(parent, next, 0)!;
    const child: Op = { device: 'dev-b', id: 'd1', kind: 'note_delta', note_id: note, lamport: 3, created: 3, payload: { note_id: note, version_id: 'v2', parent_version_id: 'v1', ops, hash: deltaHash(next) } };
    const snapOp: Op = { device: 'dev-b', id: 's1', kind: 'note_snapshot', note_id: note, lamport: 2, created: 2, payload: { version_id: 'v1', parent_version_id: null, body: parent } };
    // Deliberately out of causal order: the page is applied as received.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(repo.applyRemotePage(db, [child, snapOp], 3, 'acct')).toBe(1);
    expect(repo.getNote(db, note)!.body).toBe(parent);
    warn.mockRestore();
    // A re-pull sees the unapplied child against the now-present parent.
    expect(remote(db, child)).toBe(true);
    expect(repo.getNote(db, note)!.body).toBe(next);
  });
});

describe('note_delta chains', () => {
  it('[DATA-014] caps at 20 deltas and resets depth with a snapshot', () => {
    const db = fresh();
    let body = 'x'.repeat(2000);
    const note = repo.createNote(db, body);
    for (let i = 0; i < 20; i += 1) {
      body += 'a';
      expect(repo.saveBody(db, note, body)).toBe(true);
    }
    // The twenty-first save sees a parent at the cap and writes a snapshot.
    body += '!';
    expect(repo.saveBody(db, note, body)).toBe(true);

    const kinds = repo.exportOps(db).map((op) => op.kind);
    expect(kinds).toEqual(['note_snapshot', ...Array(20).fill('note_delta'), 'note_snapshot']);
    const versions = db.all<{ id: string; depth: number }>('SELECT id, depth FROM version ORDER BY lamport');
    expect(versions.map((v) => v.depth)).toEqual([0, ...Array.from({ length: 20 }, (_, i) => i + 1), 0]);
  });

  it('[DATA-014] starts a fresh delta chain after the resetting snapshot', () => {
    const db = fresh();
    let body = 'x'.repeat(2000);
    const note = repo.createNote(db, body);
    for (let i = 0; i < 20; i += 1) {
      body += 'a';
      repo.saveBody(db, note, body);
    }
    body += '!';
    repo.saveBody(db, note, body); // the resetting snapshot
    body += 'b';
    expect(repo.saveBody(db, note, body)).toBe(true);
    body += 'c';
    expect(repo.saveBody(db, note, body)).toBe(true);

    const kinds = repo.exportOps(db).map((op) => op.kind);
    expect(kinds.slice(-3)).toEqual(['note_snapshot', 'note_delta', 'note_delta']);
    const depths = db.all<{ depth: number }>('SELECT depth FROM version ORDER BY lamport').map((v) => v.depth);
    expect(depths.slice(-3)).toEqual([0, 1, 2]);
  });

  it('[DATA-014] two deltas from one parent are one depth each, and a snapshot resets', () => {
    const db = fresh();
    const note = 'n1';
    const parent = 'a'.repeat(2000);
    snapshot(db, note, 'v1', parent, 2);
    for (const [device, id, lamport] of [['dev-a', 'da', 3], ['dev-b', 'db', 4]] as const) {
      const next = parent + device;
      const ops = writeDelta(parent, next, 0)!;
      remote(db, {
        device, id, kind: 'note_delta', note_id: note, lamport, created: lamport,
        payload: { note_id: note, version_id: `v-${id}`, parent_version_id: 'v1', ops, hash: deltaHash(next) },
      });
    }
    expect(depthOf(db, 'v-da')).toBe(1);
    expect(depthOf(db, 'v-db')).toBe(1);
    const reset = parent + 'reset';
    const ops = writeDelta(parent, reset, 0)!;
    remote(db, {
      device: 'dev-c', id: 'dc', kind: 'note_delta', note_id: note, lamport: 5, created: 5,
      payload: { note_id: note, version_id: 'v-reset', parent_version_id: 'v1', ops, hash: deltaHash(reset) },
    });
    // A snapshot on top of a delta branch is depth 0.
    snapshot(db, note, 'v-snap', reset, 6, 'dev-c', 'v-reset');
    expect(depthOf(db, 'v-snap')).toBe(0);
  });

  it('[SYNC-055] two devices converge on the same tree from one parent', () => {
    const a = fresh('dev-a');
    const b = fresh('dev-b');
    const note = 'n1';
    const parent = 'a'.repeat(2000);
    for (const db of [a, b]) snapshot(db, note, 'v1', parent, 2);
    const fromA = parent + 'A';
    const fromB = parent + 'B';
    const opsA = writeDelta(parent, fromA, 0)!;
    const opsB = writeDelta(parent, fromB, 0)!;
    const opA: Op = { device: 'dev-a', id: 'da', kind: 'note_delta', note_id: note, lamport: 3, created: 3, payload: { note_id: note, version_id: 'va', parent_version_id: 'v1', ops: opsA, hash: deltaHash(fromA) } };
    const opB: Op = { device: 'dev-b', id: 'db', kind: 'note_delta', note_id: note, lamport: 4, created: 4, payload: { note_id: note, version_id: 'vb', parent_version_id: 'v1', ops: opsB, hash: deltaHash(fromB) } };
    for (const db of [a, b]) {
      remote(db, opA);
      remote(db, opB);
    }
    expect(repo.getNote(a, note)!.body).toBe(repo.getNote(b, note)!.body);
    expect(repo.heads(a, note).map((h) => h.id).sort()).toEqual(repo.heads(b, note).map((h) => h.id).sort());
    expect(repo.heads(a, note).map((h) => h.id).sort()).toEqual(['va', 'vb']);
  });
});

describe('note_delta export/import', () => {
  it('[DATA-008] round-trips a log containing deltas', () => {
    const source = fresh('dev-a');
    let body = 'start ' + 'x'.repeat(2000);
    const note = repo.createNote(source, body);
    body += ' one';
    repo.saveBody(source, note, body);
    body += ' two';
    repo.saveBody(source, note, body);

    const target = fresh('dev-z');
    const log = repo.exportOps(source);
    expect(log.some((op) => op.kind === 'note_delta')).toBe(true);
    const result = repo.importAccount(target, log);
    expect(result.applied).toBe(log.length);
    expect(repo.getNote(target, note)!.body).toBe(body);
    expect(repo.versions(target, note)).toHaveLength(3);
  });
});
