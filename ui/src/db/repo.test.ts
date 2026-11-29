import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.restoreAllMocks());
import { nodeDb } from './nodeSqlite';
import * as repo from './repo';
import type { Db, Op } from './types';

function fresh(device = 'dev-a') {
  const db = nodeDb();
  repo.openDb(db, device);
  return db;
}

function remote(db: Db, op: Omit<Op, 'payload'> & { payload: Record<string, unknown> }): boolean {
  return repo.applyRemoteOp(db, op as Op);
}

function snapshot(db: Db, noteId: string, body: string, lamport: number, opts: { device?: string; parent?: string | null } = {}) {
  const device = opts.device ?? 'dev-b';
  return remote(db, {
    device,
    id: `op-${lamport}`,
    kind: 'note_snapshot',
    note_id: noteId,
    lamport,
    created: 1_700_000_000_000 + lamport,
    payload: { version_id: `${device}-${lamport}`, parent_version_id: opts.parent ?? null, body },
  });
}

function itemOp(db: Db, noteId: string, itemId: string, fields: Record<string, unknown>, lamport: number, device = 'dev-b') {
  return remote(db, {
    device,
    id: `op-${lamport}`,
    kind: 'todo_item',
    note_id: noteId,
    lamport,
    created: 1_700_000_000_000 + lamport,
    payload: { item_id: itemId, note_id: noteId, fields },
  });
}

describe('database setup', () => {
  it('keeps the device id across opens and initialises no notes', () => {
    const db = nodeDb();
    expect(repo.openDb(db)).toBe(repo.openDb(db));
    expect(repo.listNotes(db)).toEqual([]);
  });
});

describe('import', () => {
  it('writes an ordinary note per entry, with a fresh id and the old dates', () => {
    const db = fresh();
    const dates = { createdAt: 1_633_823_136_000, modifiedAt: 1_640_000_000_000 };
    expect(repo.importNotes(db, [{ ...dates, body: '## Old note\n\nbody' }, { ...dates, body: '# Second' }])).toBe(2);

    const notes = repo.listNotes(db);
    expect(notes).toHaveLength(2);
    expect(new Set(notes.map((n) => n.id)).size).toBe(2); // one fresh id per note

    const note = repo.getNote(db, notes.find((n) => n.title === 'Old note')!.id)!;
    expect(note.body).toBe('## Old note\n\nbody');
    expect(note.created).toBe(dates.createdAt);
    expect(note.updated).toBe(dates.modifiedAt);
    expect(repo.heads(db, note.id)).toHaveLength(1);
  });

  it('adds the same file again as new notes: a fresh id per import', () => {
    const db = fresh();
    const note = { createdAt: 1, modifiedAt: 1, body: '## one' };
    repo.importNotes(db, [note]);
    repo.importNotes(db, [note]);
    expect(repo.listNotes(db)).toHaveLength(2);
  });
});

describe('notes', () => {
  it('creates a note with a title derived from the first body line', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, '\n# Groceries\nmilk');
    const note = repo.getNote(db, id)!;
    expect(note.title).toBe('Groceries');
    expect(repo.listNotes(db).map((n) => n.id)).toEqual([id]);
  });

  it('writes no snapshot when the body did not change', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    expect(repo.saveBody(db, id, 'a')).toBe(true);
    expect(repo.saveBody(db, id, 'a')).toBe(false);
    expect(repo.versions(db, id)).toHaveLength(1);
  });

  it('refuses a change too large to ever sync, instead of queuing an op the server would reject', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, 'small');
    expect(() => repo.saveBody(db, id, 'x'.repeat(4_500_001))).toThrow('too large to sync');
    // Nothing was queued and the note is untouched.
    expect(repo.saveBody(db, id, 'small')).toBe(false);
    expect(repo.getNote(db, id)!.body).toBe('small');
    expect(repo.unpushed(db).map((op) => op.kind)).toEqual(['note_meta', 'note_snapshot']);
  });

  it('keeps outbox order at insert order, so a clock step back cannot push a child before its parent', () => {
    const db = fresh();
    const real = Date.now();
    const id = repo.createNote(db, 'note'); // meta created = real
    vi.spyOn(Date, 'now').mockReturnValue(real - 600_000);
    repo.saveBody(db, id, 'written after the clock stepped back'); // snapshot created = real - 10 min
    vi.restoreAllMocks();
    expect(repo.unpushed(db).map((op) => op.kind)).toEqual(['note_meta', 'note_snapshot']);
  });

  it('skips a remote op that cannot apply instead of failing the whole page', () => {
    const db = fresh();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A snapshot whose note never arrived: previously this threw and pinned the cursor.
    expect(() =>
      remote(db, {
        device: 'dev-b',
        id: 'orphan',
        kind: 'note_snapshot',
        note_id: 'never-seen',
        lamport: 1,
        created: 1,
        payload: { version_id: 'v', parent_version_id: null, body: 'lost' },
      }),
    ).not.toThrow();
    expect(repo.getNote(db, 'never-seen')).toBeUndefined();
    expect(warn).toHaveBeenCalledWith('skipped an op that failed to apply', 'note_snapshot', 'never-seen', expect.any(Error));
    // It stays out of the log, so a repair retries it once the note exists.
    expect(db.get('SELECT 1 FROM op WHERE id = ?', ['orphan'])).toBeUndefined();
  });

  it('chains snapshots by parent', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, 'one');
    repo.saveBody(db, id, 'two');
    const [newest, oldest] = repo.versions(db, id);
    expect(newest.parent_id).toBe(oldest.id);
    expect(repo.heads(db, id).map((head) => head.id)).toEqual([newest.id]);
  });

  it('keeps a competing branch from another device instead of overwriting it', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, 'mine');
    snapshot(db, id, 'theirs', 50);

    expect(repo.heads(db, id)).toHaveLength(2);
    expect(repo.getNote(db, id)!.body).toBe('theirs');
    expect(repo.versions(db, id).map((v) => repo.versionPair(db, id, v.id)?.body)).toEqual(['theirs', 'mine']);
  });

  it('ignores a snapshot that loses the lamport race', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, 'newer');

    snapshot(db, id, 'older but arrives late', 0, { parent: repo.versions(db, id)[0].id });

    expect(repo.getNote(db, id)!.body).toBe('newer');
    expect(repo.versions(db, id)).toHaveLength(2);
  });

  it('tombstones a deleted note', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.setNoteMeta(db, id, { deleted: true });
    expect(repo.listNotes(db)).toEqual([]);
    expect(repo.getNote(db, id)!.deleted).toBe(1);
  });

  it('refuses to save a body for a todo list', () => {
    const db = fresh();
    const id = repo.createNote(db, 'todo');
    expect(() => repo.saveBody(db, id, 'x')).toThrow(/is a todo/);
  });
});

describe('todo items', () => {
  it('adds items in order and hides done ones by default', () => {
    const db = fresh();
    const list = repo.createNote(db, 'todo', 'work');
    const a = repo.addItem(db, list, 'first');
    repo.addItem(db, list, 'second');
    repo.toggleItem(db, a);

    expect(repo.items(db, list).map((i) => i.text)).toEqual(['second']);
    expect(repo.items(db, list, true).map((i) => i.text)).toEqual(['first', 'second']);
    expect(repo.listNotes(db)[0].open_items).toBe(1);
  });

  it('edits and deletes items', () => {
    const db = fresh();
    const list = repo.createNote(db, 'todo');
    const id = repo.addItem(db, list, 'typo');
    repo.setItemText(db, id, 'fixed');
    expect(repo.items(db, list)[0].text).toBe('fixed');

    repo.removeItem(db, id);
    expect(repo.items(db, list, true)).toEqual([]);
  });

  it('applies last-writer-wins per field, not per item', () => {
    const db = fresh();
    const list = repo.createNote(db, 'todo');
    const id = repo.addItem(db, list, 'milk'); // lamport 2

    itemOp(db, list, id, { done: true }, 7, 'dev-b');
    itemOp(db, list, id, { text: 'oat milk' }, 5, 'dev-b');
    itemOp(db, list, id, { done: false }, 3, 'dev-b'); // older than the done it lost to

    const item = repo.items(db, list, true)[0];
    expect(item.text).toBe('oat milk');
    expect(item.done).toBe(1);
  });

  it('breaks lamport ties by device id and stays idempotent', () => {
    const db = fresh();
    const list = repo.createNote(db, 'todo');
    const id = repo.addItem(db, list, 'x');

    itemOp(db, list, id, { text: 'from b' }, 4, 'dev-b');
    itemOp(db, list, id, { text: 'from a' }, 4, 'dev-a'); // same lamport, lower device id: loses
    expect(repo.items(db, list)[0].text).toBe('from b');

    // The same op twice is a no-op, not a duplicate row in the log.
    expect(itemOp(db, list, id, { text: 'from b' }, 4, 'dev-b')).toBe(false);
  });

  it('moves the list timestamp with its items', async () => {
    const db = fresh();
    const list = repo.createNote(db, 'todo', 'work');
    const created = repo.getNote(db, list)!.updated;

    await new Promise((r) => setTimeout(r, 20));
    const item = repo.addItem(db, list, 'x');
    const afterAdd = repo.getNote(db, list)!.updated;
    expect(afterAdd).toBeGreaterThan(created);

    await new Promise((r) => setTimeout(r, 20));
    repo.toggleItem(db, item);
    expect(repo.getNote(db, list)!.updated).toBeGreaterThan(afterAdd);
  });

  it('keeps a change history per item', () => {
    const db = fresh();
    const list = repo.createNote(db, 'todo');
    const id = repo.addItem(db, list, 'x');
    repo.toggleItem(db, id);
    repo.setItemText(db, id, 'y');

    const history = repo.itemHistory(db, id);
    expect(history).toHaveLength(3);
    expect(JSON.parse(history[0].fields)).toEqual({ text: 'y' });
  });
});

describe('search', () => {
  it('matches every term of the query, wherever it sits in the note', () => {
    const db = fresh();
    const note = repo.createNote(db, 'note');
    repo.saveBody(db, note, 'hello world bye');
    const list = repo.createNote(db, 'todo', 'groceries');
    repo.addItem(db, list, 'buy 100% cacao');

    expect(repo.searchNotes(db, { q: 'hello bye' }).hits.map((n) => n.id)).toEqual([note]);
    expect(repo.searchNotes(db, { q: 'bye hello' }).hits.map((n) => n.id)).toEqual([note]);
    // One term in the title, the other in an item: still one note.
    expect(repo.searchNotes(db, { q: 'groceries cacao' }).hits.map((n) => n.id)).toEqual([list]);
    expect(repo.searchNotes(db, { q: 'hello cacao' }).hits).toEqual([]);
  });

  it('matches word prefixes, and punctuation only ever splits terms', () => {
    const db = fresh();
    const note = repo.createNote(db, 'note');
    repo.saveBody(db, note, 'about the coalesce operator');
    const list = repo.createNote(db, 'todo');
    repo.addItem(db, list, 'buy 100% cacao');

    expect(repo.searchNotes(db, { q: 'coa' }).hits.map((n) => n.id)).toEqual([note]);
    // Inside a word there is nothing to find: the index holds tokens, not substrings.
    expect(repo.searchNotes(db, { q: 'alesc' }).hits).toEqual([]);
    // `100%` is the token `100`, so both spellings are the same prefix.
    expect(repo.searchNotes(db, { q: '100%' }).hits.map((n) => n.id)).toEqual([list]);
    expect(repo.searchNotes(db, { q: '10%' }).hits.map((n) => n.id)).toEqual([list]);
  });

  it('leaves out deleted notes and a tag the asker already holds', () => {
    const db = fresh();
    const tagged = repo.createNote(db, 'note');
    repo.saveBody(db, tagged, '# Tagged\n\n#hidden');
    const gone = repo.createNote(db, 'note');
    repo.saveBody(db, gone, 'tagged notes');
    repo.setNoteMeta(db, gone, { deleted: true });

    expect(repo.searchNotes(db, { q: 'tagged' }).hits.map((n) => n.id)).toEqual([tagged]);
    expect(repo.searchNotes(db, { q: 'tagged', excludeTag: 'hidden' }).hits).toEqual([]);
    // No terms is the picker's "everything": the palette opens with the list, not with nothing.
    expect(repo.searchNotes(db, {}).hits.map((n) => n.id)).toEqual([tagged]);
  });

  it('splits notes from log entries by their first character', () => {
    const db = fresh();
    const titled = repo.createNote(db, 'note');
    repo.saveBody(db, titled, '# Heading\n\ntext about coalesce');
    const entry = repo.createNote(db, 'note');
    repo.saveBody(db, entry, 'a line about coalesce\n\n#work');
    const list = repo.createNote(db, 'todo', 'coalesce list');

    const ids = (section: 'notes' | 'log') =>
      repo.searchNotes(db, { q: 'coalesce', section }).hits.map((n) => n.id).sort();
    // A heading says note, anything else is an entry — and a list is always a note.
    expect(ids('notes')).toEqual([titled, list].sort());
    expect(ids('log')).toEqual([entry]);
  });

  it('caps the list but says how many matched', () => {
    const db = fresh();
    for (let i = 0; i < 3; i++) {
      const id = repo.createNote(db, 'note');
      repo.saveBody(db, id, `note ${i} about coalesce`);
    }

    const page = repo.searchNotes(db, { q: 'coalesce', limit: 2 });
    expect(page.hits).toHaveLength(2);
    expect(page.total).toBe(3);
  });
});

describe('op log', () => {
  it('grows monotonically and queues unpushed ops', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, 'a');
    repo.setNoteMeta(db, id, { title: 'x' });

    const ops = repo.unpushed(db);
    expect(ops.map((o) => o.kind)).toEqual(['note_meta', 'note_snapshot', 'note_meta']);
    expect(ops.map((o) => o.lamport)).toEqual([1, 2, 3]);
    expect(ops).toHaveLength(3);

    repo.markPushed(db, ops);
    expect(repo.unpushed(db)).toEqual([]);
  });

  it('replays a foreign log into a fresh database', () => {
    const source = fresh('dev-a');
    const list = repo.createNote(source, 'todo', 'shared');
    repo.addItem(source, list, 'one');
    repo.addItem(source, list, 'two');

    const target = fresh('dev-b');
    const log = repo.unpushed(source);
    for (const op of log) repo.applyRemoteOp(target, op);

    expect(repo.listNotes(target).map((n) => n.title)).toEqual(['shared']);
    expect(repo.items(target, list, true).map((i) => i.text)).toEqual(['one', 'two']);

    // The pulled ops are part of the log, marked as the account already holding them: replaying it
    // into another account is what makes a history follow a device.
    expect(repo.debugRows(target, 'op').rows.map((row) => [row.id, row.pushed]).sort()).toEqual(
      log.map((op) => [op.id, 1]).sort(),
    );
    expect(repo.unpushed(target)).toEqual([]); // nothing to push back to where it came from
    for (const op of log) repo.applyRemoteOp(target, op); // a re-pull is a no-op
    expect(repo.debugRows(target, 'op').total).toBe(log.length);
  });
});

describe('debug reads', () => {
  it('lists every table with a count', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, 'body');

    const tables = repo.debugTables(db);
    expect(tables.map((t) => t.name)).toContain('op');
    expect(tables.find((t) => t.name === 'version')?.count).toBe(1);
    expect(tables.find((t) => t.name === 'note')?.count).toBe(1);
  });

  it('pages rows and reports columns', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, 'one');
    repo.saveBody(db, id, 'two');
    repo.saveBody(db, id, 'three');

    const first = repo.debugRows(db, 'version', 0, 2);
    expect(first.total).toBe(3);
    expect(first.rows).toHaveLength(2);
    expect(first.columns).toContain('parent_id');
    expect(first.rows[0].body).toBe('three'); // newest first

    const second = repo.debugRows(db, 'version', 2, 2);
    expect(second.rows).toHaveLength(1);
    expect(second.rows[0].body).toBe('one');
  });

  // The counter this replaced was guessable: a token holder could squat a device's next sequence
  // number and the server's dedupe would swallow the real op. A cloned database collided too.
  it('identifies ops by a random id, so twins with the same device id cannot collide', () => {
    const twinA = fresh('same-device');
    const twinB = fresh('same-device'); // a restored backup of the same profile
    const noteA = repo.createNote(twinA, 'note');
    const noteB = repo.createNote(twinB, 'note');

    const [opA] = repo.unpushed(twinA);
    const [opB] = repo.unpushed(twinB);
    expect(opA.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(opA.id).not.toBe(opB.id);

    // A third database applies both: neither is mistaken for the other.
    const target = fresh('device-c');
    expect(repo.applyRemoteOps(target, [opA, opB])).toBe(2);
    expect(repo.listNotes(target).map((note) => note.id).sort()).toEqual([noteA, noteB].sort());
    // ...and re-applying either is still a no-op.
    expect(repo.applyRemoteOps(target, [opA, opB])).toBe(0);
  });

  it('records the pull cursor with the account it belongs to, in one call with the ops', () => {
    const db = fresh();
    const op: Op = {
      id: 'op-r1',
      device: 'dev-b',
      kind: 'note_meta',
      note_id: 'n1',
      lamport: 1,
      created: 1_700_000_000_000,
      payload: { note_id: 'n1', kind: 'note', title: 'T', deleted: false },
    } as Op;

    expect(repo.applyRemotePage(db, [op], 7, 'acct-a')).toBe(1);
    expect(repo.syncCursor(db, 'acct-a')).toBe(7);
    // A different account's cursor is not this account's: the value is useless, so it reads as 0.
    expect(repo.syncCursor(db, 'acct-b')).toBe(0);
    // The cursor never moves backwards within an account.
    expect(repo.applyRemotePage(db, [], 3, 'acct-a')).toBe(0);
    expect(repo.syncCursor(db, 'acct-a')).toBe(7);
  });

  it('skips an op kind it does not know, and does not mark it seen', () => {
    const db = fresh();
    const noteId = repo.createNote(db, 'note', 'future');
    const fromTheFuture = {
      id: 'op-future',
      device: 'dev-z',
      kind: 'note_patch',
      note_id: noteId,
      lamport: 9,
      created: 1_700_000_000_000,
      payload: { note_id: noteId, base_version_id: 'v1', patch: '@@ -1 +1 @@' },
    } as unknown as Op;

    expect(repo.applyRemotePage(db, [fromTheFuture], 1, 'acct-a')).toBe(0);
    expect(repo.syncCursor(db, 'acct-a')).toBe(1); // the cursor moved past it, sync is not wedged
    expect(db.get('SELECT 1 FROM op WHERE id = ?', ['op-future'])).toBeUndefined(); // out of the log, so a repair applies it later
    expect(repo.listNotes(db, {})).toHaveLength(1); // nothing else disturbed
  });

  it('forgets the pull position once when the client knows kinds the last one did not', () => {
    const db = fresh();
    const older = ['note_meta', 'note_snapshot'];
    const newer = [...older, 'todo_item'];
    const pull = (cursor: number) => repo.applyRemotePage(db, [], cursor, 'acct-a');

    // A device that has synced carries the stamp of the client it last ran.
    expect(repo.syncCursor(db, 'acct-a', older)).toBe(0);
    pull(5);
    expect(repo.syncCursor(db, 'acct-a', older)).toBe(5); // same vintage: the position stands
    expect(repo.syncCursor(db, 'acct-a', newer)).toBe(0); // upgrade: the position is forgotten, once
    pull(3);
    // A stale tab on the older client neither clobbers the newer stamp nor repairs again.
    expect(repo.syncCursor(db, 'acct-a', older)).toBe(3);
    expect(repo.syncCursor(db, 'acct-a', newer)).toBe(3);
  });

  it('returns a version with its parent body, and null for a root', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, 'first');
    repo.saveBody(db, id, 'second');
    const [second, first] = repo.versions(db, id);

    expect(repo.versionPair(db, id, second.id)).toEqual({ body: 'second', parentBody: 'first' });
    expect(repo.versionPair(db, id, first.id)).toEqual({ body: 'first', parentBody: null });
    expect(repo.versionPair(db, id, 'nope')).toBeUndefined();
  });

  it('purges every note and its history, keeping the device and the schema', () => {
    const db = fresh('dev-keep');
    const note = repo.createNote(db, 'note', 'test');
    repo.saveBody(db, note, 'a body');
    const list = repo.createNote(db, 'todo', 'chores');
    repo.addItem(db, list, 'milk');
    expect(repo.debugTables(db).find((t) => t.name === 'op')!.count).toBeGreaterThan(0);

    repo.purge(db);

    const counts = Object.fromEntries(repo.debugTables(db).map((t) => [t.name, t.count]));
    expect(counts).toMatchObject({ note: 0, version: 0, op: 0, todo_item: 0 });
    // `meta` keeps the device id: the installation survives, its content does not.
    expect(repo.deviceId(db)).toBe('dev-keep');
    expect(repo.syncCursor(db, 'acct-a')).toBe(0);
    expect(repo.listNotes(db, {})).toEqual([]);
    expect(repo.versions(db, note)).toEqual([]);
  });

  it('shows the op log newest first', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, 'x');

    const ops = repo.debugRows(db, 'op', 0, 10).rows;
    expect(ops).toHaveLength(2);
    expect(ops[0].kind).toBe('note_snapshot');
  });

  it('refuses tables it does not know', () => {
    const db = fresh();
    expect(() => repo.debugRows(db, 'sqlite_master')).toThrow(/unknown table/);
  });
});

describe('tags are an index over the body', () => {
  it('derives the last line into note_tag on save, and drops it again when it goes', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, 'entry\n\n#work #urgent');
    expect(repo.tagsOf(db, id)).toEqual(['urgent', 'work']);
    expect(repo.tags(db)).toEqual(['urgent', 'work']);

    repo.saveBody(db, id, 'entry, untagged');
    expect(repo.tagsOf(db, id)).toEqual([]);
  });

  it('does not read a heading or a sentence ending in a tag', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, '#work is not a title tag');
    expect(repo.tagsOf(db, id)).toEqual([]);
    repo.saveBody(db, id, 'see #work\nnext line');
    expect(repo.tagsOf(db, id)).toEqual([]);
  });

  it('derives a pulled snapshot too, not just a local save', () => {
    const db = fresh();
    repo.applyRemoteOp(db, {
      device: 'dev-b', id: 'op-meta', kind: 'note_meta', note_id: 'n1', lamport: 1, created: 1,
      payload: { kind: 'note', title: 'pulled', deleted: false },
    } as Op);
    snapshot(db, 'n1', 'pulled entry\n\n#urgent #work', 2);
    expect(repo.tagsOf(db, 'n1')).toEqual(['urgent', 'work']);
  });

  it('backfills notes that were on disk before tags were indexed', () => {
    const db = fresh();
    const id = repo.createNote(db, 'note');
    repo.saveBody(db, id, 'old entry\n\n#work');
    // Simulate the world before the index: rows written, flag unset, note_tag empty.
    db.run('DELETE FROM note_tag');
    db.run('DELETE FROM tag');
    db.run('DELETE FROM meta WHERE key = ?', ['tags_indexed']);
    repo.openDb(db, 'dev-a');
    expect(repo.tagsOf(db, id)).toEqual(['work']);
  });

  it('filters by tag, by exclusion and by kind, and can sort by creation', () => {
    const db = fresh();
    const pinned = repo.createNote(db, 'note');
    repo.saveBody(db, pinned, 'pinned entry\n\n#pinned #work');
    const note = repo.createNote(db, 'note');
    repo.saveBody(db, note, 'a real note\n\n#work');
    const list = repo.createNote(db, 'todo');

    // Same millisecond for all three: the order is the tiebreak, so compare as a set.
    const work = repo.listNotes(db, { tag: 'work', kind: 'note', sort: 'created' }).map((n) => n.id).sort();
    expect(work).toEqual([note, pinned].sort());
    const withoutPinned = repo.listNotes(db, { excludeTag: 'pinned' }).map((n) => n.id);
    expect(withoutPinned).toContain(note);
    expect(withoutPinned).not.toContain(pinned);
    expect(repo.listNotes(db, { tag: 'pinned', limit: 1 }).map((n) => n.id)).toEqual([pinned]);
    expect(repo.listNotes(db, { sort: 'created' }).map((n) => n.id)).toContain(list);
  });
});
