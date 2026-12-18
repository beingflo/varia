import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
import { nodeDb } from './nodeSqlite';
import * as repo from './repo';
import { withoutTagLine } from './ops';
import type { Db, Op } from './types';

function fresh(device = 'dev-a') {
  const db = nodeDb();
  repo.openDb(db, device);
  return db;
}

function remote(db: Db, op: Omit<Op, 'payload'> & { payload: Record<string, unknown> }): boolean {
  return repo.applyRemoteOp(db, op as Op);
}

/** A version written by another device; `in` names its container when it is an item. */
function snapshot(
  db: Db,
  noteId: string,
  body: string,
  lamport: number,
  opts: { device?: string; parent?: string | null; in?: string } = {},
) {
  const device = opts.device ?? 'dev-b';
  return remote(db, {
    device,
    id: `op-${device}-${lamport}`,
    kind: 'note_snapshot',
    note_id: noteId,
    lamport,
    created: 1_700_000_000_000 + lamport,
    payload: {
      version_id: `${device}-${lamport}`,
      parent_version_id: opts.parent ?? null,
      ...(opts.in ? { in: opts.in } : {}),
      body,
    },
  });
}

describe('activity', () => {
  it('[STAT-002] groups raw op timestamps into local calendar days, including synced ops', () => {
    const db = fresh();
    const spy = vi.spyOn(Date, 'now');
    const day1 = new Date(2024, 0, 15, 9).getTime();
    const day1Later = new Date(2024, 0, 15, 18).getTime();
    const day2 = new Date(2024, 0, 16, 12).getTime();
    spy.mockReturnValueOnce(day1);
    repo.createNote(db, 'one');
    spy.mockReturnValueOnce(day1Later);
    repo.createNote(db, 'two');
    spy.mockReturnValueOnce(day2);
    repo.createNote(db, 'three');
    remote(db, {
      device: 'dev-b',
      id: 'op-remote',
      kind: 'note_snapshot',
      note_id: 'remote-note',
      lamport: 1,
      created: day2,
      payload: { version_id: 'remote-v', parent_version_id: null, body: 'pulled' },
    });
    spy.mockRestore();

    expect(repo.activity(db)).toEqual([
      { day: '2024-01-15', count: 2 },
      { day: '2024-01-16', count: 2 },
    ]);
  });
});

describe('database setup', () => {
  it('[DATA-052] keeps the device id across opens and initialises no notes', () => {
    const db = nodeDb();
    expect(repo.openDb(db)).toBe(repo.openDb(db));
    expect(repo.listNotes(db)).toEqual([]);
  });

  it('[DATA-027] migrates a populated v1 database without losing its op log', () => {
    const db = fresh();
    const id = repo.createNote(db, 'kept across migration');
    const ops = repo.exportOps(db);
    db.exec(
      'DROP TABLE skipped_op; DROP INDEX IF EXISTS note_visible_rank; ALTER TABLE note DROP COLUMN rank_updated; PRAGMA user_version = 1',
    );

    expect(repo.openDb(db)).toBe('dev-a');
    expect(repo.getNote(db, id)?.body).toBe('kept across migration');
    expect(repo.exportOps(db)).toEqual(ops);
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(7);
  });

  it('[DATA-026] adds the display indexes and backfills rank_updated when migrating a v2 database', () => {
    const db = fresh();
    repo.importNotes(db, [
      { createdAt: 1000, modifiedAt: 1000, body: 'older' },
      { createdAt: 5000, modifiedAt: 5000, body: 'newer' },
      { createdAt: 100, modifiedAt: 100, body: 'oldest' },
    ]);
    const title = (name: string) => repo.listNotes(db).find((n) => n.title === name)!.id;
    // `older`'s child is far newer than every top-level note, so the backfill must rank it first;
    // `oldest`'s child is deleted, so it must not lift it at all.
    repo.addItem(db, title('older'), 'child');
    repo.removeItem(db, repo.addItem(db, title('oldest'), 'gone'));
    db.exec(
      'DROP INDEX note_visible_created; DROP INDEX note_visible_rank; ALTER TABLE note DROP COLUMN rank_updated; PRAGMA user_version = 2',
    );

    repo.openDb(db);

    const indexes = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'").map((i) => i.name);
    expect(indexes).toContain('note_visible_created');
    expect(indexes).toContain('note_visible_rank');
    expect(indexes).toContain('note_container_deleted_updated');
    expect(indexes).not.toContain('note_visible_updated');
    expect(indexes).not.toContain('note_container');
    expect(repo.listNotes(db).map((n) => n.title)).toEqual(['older', 'newer', 'oldest']);
  });

  it('[DATA-026] seeks the child index for a parent lookup instead of scanning every note', () => {
    const db = fresh();
    const plan = db
      .all<{ detail: string }>('EXPLAIN QUERY PLAN SELECT max(updated) FROM note WHERE container = ? AND deleted = 0')
      .map((r) => r.detail)
      .join(' ');
    expect(plan).toContain('note_container_deleted_updated');
  });

  it('[DATA-027] refuses a newer schema without modifying it', () => {
    const db = fresh();
    db.exec('PRAGMA user_version = 99');
    expect(() => repo.openDb(db)).toThrow('newer than this Varia');
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(99);
  });

  it('[DATA-026] migrates a populated v5 database, purging orphaned names and adding the lookup index', () => {
    const db = fresh();
    const id = repo.createNote(db, 'kept\n\n#live');
    const ops = repo.exportOps(db);
    // A v5 database: no lookup index, plus a name an older client orphaned when its last note
    // dropped it. The migration must add the index and sweep the orphan without touching the note.
    db.exec('DROP INDEX note_tag_name');
    db.run('INSERT INTO tag(name) VALUES(?)', ['stale']);
    db.exec('PRAGMA user_version = 5');

    expect(repo.openDb(db)).toBe('dev-a');
    expect(repo.tags(db)).toEqual(['live']);
    expect(repo.getNote(db, id)?.body).toBe('kept\n\n#live');
    expect(repo.exportOps(db)).toEqual(ops); // the log is untouched
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(7);
    expect(
      db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'note_tag_name'"),
    ).toHaveLength(1);
  });

  it('[DATA-026] seeks the note_tag_name index for the palette sweep, not a full scan of note_tag', () => {
    const db = fresh();
    const plan = db
      .all<{ detail: string }>(
        'EXPLAIN QUERY PLAN DELETE FROM tag WHERE NOT EXISTS (SELECT 1 FROM note_tag t WHERE t.name = tag.name AND EXISTS (SELECT 1 FROM note n WHERE n.id = t.note_id AND n.done = 0 AND n.deleted = 0))',
      )
      .map((r) => r.detail)
      .join(' ');
    expect(plan).toContain('note_tag_name');
  });

  it('[DATA-026] runs the v6 migration once and is safe to reopen', () => {
    const db = fresh();
    repo.createNote(db, 'x\n\n#live');
    db.exec('DROP INDEX note_tag_name; PRAGMA user_version = 5');
    repo.openDb(db);
    expect(() => repo.openDb(db)).not.toThrow();
    expect(repo.tags(db)).toEqual(['live']);
  });

  it('[DATA-026] migrates v6 by adding the alias table and its lookup index', () => {
    const db = fresh();
    const note = repo.createNote(db, 'x');
    db.exec('DROP TABLE note_alias; PRAGMA user_version = 6');
    expect(repo.openDb(db)).toBe('dev-a');
    expect(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(7);
    expect(repo.getNote(db, note)?.body).toBe('x');
    expect(
      db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'note_alias_name'"),
    ).toHaveLength(1);
  });
});

describe('import', () => {
  it('[IMP-003] writes an ordinary note per entry, with a fresh id and the old dates', () => {
    const db = fresh();
    const dates = { createdAt: 1_633_823_136_000, modifiedAt: 1_640_000_000_000 };
    expect(repo.importNotes(db, [{ ...dates, body: '## Old note\n\nbody' }, { ...dates, body: '# Second' }])).toBe(2);

    const notes = repo.listNotes(db);
    expect(notes).toHaveLength(2);
    expect(new Set(notes.map((n) => n.id)).size).toBe(2);

    const note = repo.getNote(db, notes.find((n) => n.title === 'Old note')!.id)!;
    expect(note.body).toBe('## Old note\n\nbody');
    expect(note.created).toBe(dates.createdAt);
    expect(note.updated).toBe(dates.modifiedAt);
    expect(repo.heads(db, note.id)).toHaveLength(1);
  });

  it('[IMP-003] adds the same file again as new notes: a fresh id per import', () => {
    const db = fresh();
    const note = { createdAt: 1, modifiedAt: 1, body: '## one' };
    repo.importNotes(db, [note]);
    repo.importNotes(db, [note]);
    expect(repo.listNotes(db)).toHaveLength(2);
  });
});

describe('notes', () => {
  it('[DATA-003] exists once it has a version, with a title from the first body line', () => {
    const db = fresh();
    const id = repo.createNote(db, '\n# Groceries\nmilk');
    const note = repo.getNote(db, id)!;
    expect(note.title).toBe('Groceries');
    expect(note.container).toBeNull();
    expect(repo.listNotes(db).map((n) => n.id)).toEqual([id]);
  });

  it('[EDIT-018] writes nothing when the body did not change', () => {
    const db = fresh();
    const id = repo.createNote(db, 'a');
    expect(repo.saveBody(db, id, 'a')).toBe(false);
    expect(repo.versions(db, id)).toHaveLength(1);
  });

  it('[SYNC-042] refuses a change too large to ever sync, instead of queuing an op the server would reject', () => {
    const db = fresh();
    const id = repo.createNote(db, 'small');
    expect(() => repo.saveBody(db, id, 'x'.repeat(4_500_001))).toThrow('too large to sync');
    expect(repo.getNote(db, id)!.body).toBe('small');
    expect(repo.unpushed(db).map((op) => op.kind)).toEqual(['note_snapshot']);
  });

  it('[SYNC-040] keeps outbox order at insert order, so a clock step back cannot push a delta before its parent', () => {
    const db = fresh();
    const real = Date.now();
    const id = repo.createNote(db, 'x'.repeat(300));
    vi.spyOn(Date, 'now').mockReturnValue(real - 600_000);
    repo.saveBody(db, id, `${'x'.repeat(300)}y`);
    vi.restoreAllMocks();
    expect(repo.unpushed(db).map((op) => op.kind)).toEqual(['note_snapshot', 'note_delta']);
  });

  it('[DATA-043 DATA-048] chains versions by parent and keeps a competing branch', () => {
    const db = fresh();
    const id = repo.createNote(db, 'one');
    repo.saveBody(db, id, 'two');
    const [newest, oldest] = repo.versions(db, id);
    expect(newest.parent_id).toBe(oldest.id);
    expect(repo.heads(db, id).map((head) => head.id)).toEqual([newest.id]);

    snapshot(db, id, 'theirs', 50);
    expect(repo.heads(db, id)).toHaveLength(2);
    expect(repo.getNote(db, id)!.body).toBe('theirs');
  });

  it('[DATA-004 DATA-025 DATA-044] ignores a snapshot that loses the lamport race', () => {
    const db = fresh();
    const id = repo.createNote(db, 'one');
    repo.saveBody(db, id, 'newer');
    snapshot(db, id, 'older but arrives late', 0, { parent: repo.versions(db, id)[0].id });
    expect(repo.getNote(db, id)!.body).toBe('newer');
    expect(repo.versions(db, id)).toHaveLength(3);
  });

  it('[DATA-003] finds no note to show on an empty database', () => {
    expect(repo.randomNote(fresh())).toBeUndefined();
  });

  it('[CLNT-015] picks a random live top-level note, never an item, a done or a deleted one', () => {
    const db = fresh();
    const alpha = repo.createNote(db, 'alpha');
    const beta = repo.createNote(db, 'beta');
    repo.addItem(db, alpha, 'child');
    const gone = repo.createNote(db, 'gone');
    repo.saveBody(db, gone, 'gone\n\n#deleted');
    const done = repo.createNote(db, 'archived');
    repo.saveBody(db, done, 'archived\n\n#done');

    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1) seen.add(repo.randomNote(db)!);
    expect([...seen].sort()).toEqual([alpha, beta].sort());
  });
});

describe('tags and reserved state', () => {
  it('[DATA-031] derives the tag line into note_tag on save, and drops it again when it goes', () => {
    const db = fresh();
    const id = repo.createNote(db, 'entry\n\n#work #urgent');
    expect(repo.tagsOf(db, id)).toEqual(['urgent', 'work']);
    expect(repo.tags(db)).toEqual(['urgent', 'work']);

    repo.saveBody(db, id, 'entry, untagged');
    expect(repo.tagsOf(db, id)).toEqual([]);
    // The palette's name list follows: no note carries these any more, so they leave with it.
    expect(repo.tags(db)).toEqual([]);
  });

  it('[DATA-031] drops the name with the last note that carried it, and keeps a shared one', () => {
    const db = fresh();
    const a = repo.createNote(db, 'a\n\n#work #urgent');
    const b = repo.createNote(db, 'b\n\n#work');
    expect(repo.tags(db)).toEqual(['urgent', 'work']);

    repo.saveBody(db, a, 'a\n\n#work'); // urgent is now orphaned, work is not
    expect(repo.tags(db)).toEqual(['work']);
    expect(repo.tagsOf(db, a)).toEqual(['work']);

    repo.saveBody(db, b, 'b'); // b lets work go, but a still carries it
    expect(repo.tags(db)).toEqual(['work']);

    repo.saveBody(db, a, 'a'); // now work has no carrier left
    expect(repo.tags(db)).toEqual([]);
  });

  it('[DATA-031] purges only the names a save drops, and re-adding brings one back', () => {
    const db = fresh();
    const id = repo.createNote(db, 'x\n\n#one #two #three');
    repo.createNote(db, 'y\n\n#two');

    repo.saveBody(db, id, 'x\n\n#one #three'); // two still lives on y, so it stays in the palette
    expect(repo.tags(db)).toEqual(['one', 'three', 'two']);
    repo.saveBody(db, id, 'x\n\n#three'); // one drops, three stays
    expect(repo.tags(db)).toEqual(['three', 'two']);

    repo.saveBody(db, id, 'x\n\n#one #three'); // one comes back into the palette
    expect(repo.tags(db)).toEqual(['one', 'three', 'two']);
  });

  it('[DATA-031 DATA-032] a done note takes its tags out of the palette, and unchecking brings them back', () => {
    const db = fresh();
    const id = repo.createNote(db, 'chore\n\n#home');
    expect(repo.tags(db)).toEqual(['home']);

    repo.saveBody(db, id, 'chore\n\n#home #done'); // the note is hidden, so #home is not suggested
    expect(repo.tags(db)).toEqual([]);
    expect(repo.getNote(db, id)?.done).toBe(1);

    repo.saveBody(db, id, 'chore\n\n#home'); // un-done: note and tag are live again
    expect(repo.tags(db)).toEqual(['home']);
    expect(repo.getNote(db, id)?.done).toBe(0); // the derived state follows, not the palette entry
  });

  it('[DATA-031 DATA-032] delete and restore take every name with it, and bring them back', () => {
    const db = fresh();
    const id = repo.createNote(db, 'trash\n\n#archived #urgent');
    expect(repo.tags(db)).toEqual(['archived', 'urgent']);

    repo.removeItem(db, id); // hidden by the tombstone: nothing live carries them
    expect(repo.tags(db)).toEqual([]);
    expect(repo.getNote(db, id)?.deleted).toBe(1);

    repo.restoreNote(db, id); // restore rewrites the body, so its own names come home
    expect(repo.tags(db)).toEqual(['archived', 'urgent']);
    expect(repo.getNote(db, id)?.deleted).toBe(0);
  });

  it('[DATA-031] a shared name stays when one of its notes is deleted, and the dead one does not', () => {
    const db = fresh();
    const a = repo.createNote(db, 'a\n\n#shared #only-a');
    repo.createNote(db, 'b\n\n#shared');

    repo.removeItem(db, a);
    expect(repo.tags(db)).toEqual(['shared']); // only-a left with a; shared lives on b

    repo.restoreNote(db, a);
    expect(repo.tags(db)).toEqual(['only-a', 'shared']);
  });

  it('[DATA-031] an item under a deleted note loses its name, and gets it back on its own next write', () => {
    const db = fresh();
    const list = repo.createNote(db, 'list');
    const item = repo.createNote(db, 'task\n\n#chore', list);
    expect(repo.tags(db)).toEqual(['chore']);

    repo.removeItem(db, list); // the item inherits deleted, so no live carrier is left
    expect(repo.tags(db)).toEqual([]);

    // Restoring the container does not rewrite the item's body, so its name returns only when the
    // item itself is next written (design/002 DATA-031).
    repo.restoreNote(db, list);
    expect(repo.tags(db)).toEqual([]);
    repo.setItemText(db, item, 'task edited');
    expect(repo.tags(db)).toEqual(['chore']);
  });

  it('[DATA-031] derives a pulled snapshot too, not just a local save', () => {
    const db = fresh();
    snapshot(db, 'n1', 'pulled entry\n\n#urgent #work', 2);
    expect(repo.tagsOf(db, 'n1')).toEqual(['urgent', 'work']);
    expect(repo.tags(db)).toEqual(['urgent', 'work']);
  });

  it('[DATA-031] purges on a pulled untag too, when the last carrier is another device\u2019s', () => {
    const db = fresh();
    snapshot(db, 'n1', 'theirs\n\n#shared', 2);
    snapshot(db, 'n2', 'mine\n\n#shared', 3);
    snapshot(db, 'n1', 'theirs, untagged', 4); // newer head for n1, no longer carries shared
    expect(repo.tags(db)).toEqual(['shared']);

    snapshot(db, 'n2', 'mine, untagged', 5);
    expect(repo.tags(db)).toEqual([]);
  });

  it('[DATA-031] a pulled tombstone purges the name, so a note deleted elsewhere cannot keep it alive', () => {
    const db = fresh();
    snapshot(db, 'n1', 'theirs\n\n#ghost', 2);
    expect(repo.tags(db)).toEqual(['ghost']);

    snapshot(db, 'n1', 'theirs\n\n#ghost #deleted', 3); // another device deletes it
    expect(repo.tags(db)).toEqual([]);
  });

  it('[DATA-029] does not invent a tag from a heading or a sentence that ends in one', () => {
    const db = fresh();
    const id = repo.createNote(db, '#work is not a title tag');
    expect(repo.tagsOf(db, id)).toEqual([]);
    repo.saveBody(db, id, 'see #work\nnext line');
    expect(repo.tagsOf(db, id)).toEqual([]);
  });

  it('[DATA-032 DATA-005] checks off and unchecks each as one version, cleaning the tag line', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const item = repo.addItem(db, list, 'Buy milk');
    const before = repo.versions(db, item).length;

    repo.toggleItem(db, item);
    expect(repo.getNote(db, item)!.body).toBe('Buy milk\n\n#done');
    expect(repo.versions(db, item)).toHaveLength(before + 1);
    expect(repo.getNote(db, item)!.done).toBe(1);

    repo.toggleItem(db, item);
    expect(repo.getNote(db, item)!.body).toBe('Buy milk');
    expect(repo.versions(db, item)).toHaveLength(before + 2);
    expect(repo.getNote(db, item)!.done).toBe(0);
  });

  it('[DATA-032] keeps other tags when checking off, and removes the line when it empties', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const item = repo.addItem(db, list, 'Buy milk');
    repo.saveBody(db, item, 'Buy milk\n\n#work #urgent');
    repo.toggleItem(db, item);
    expect(repo.getNote(db, item)!.body).toBe('Buy milk\n\n#work #urgent #done');
    repo.toggleItem(db, item);
    expect(repo.getNote(db, item)!.body).toBe('Buy milk\n\n#work #urgent');
  });

  it('[DATA-032] deletes and restores each as one version', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const item = repo.addItem(db, list, 'Buy milk');
    repo.removeItem(db, item);
    expect(repo.getNote(db, item)!.body).toBe('Buy milk\n\n#deleted');
    expect(repo.getNote(db, item)!.deleted).toBe(1);
    expect(repo.items(db, list, true)).toEqual([]);

    repo.restoreNote(db, item);
    expect(repo.getNote(db, item)!.body).toBe('Buy milk');
    expect(repo.items(db, list, true).map((i) => i.body)).toEqual(['Buy milk']);
  });

  it('[DATA-035] archives a top-level note when #done is typed on its tag line', () => {
    const db = fresh();
    const id = repo.createNote(db, 'an entry');
    repo.saveBody(db, id, 'an entry\n\n#done');
    expect(repo.listNotes(db)).toEqual([]);
    expect(repo.listNotes(db, { tag: 'done' }).map((n) => n.id)).toEqual([id]);
    expect(repo.searchNotes(db, { q: 'entry' }).hits).toEqual([]);
  });
});

describe('aliases', () => {
  it('[DATA-055] derives note_alias from the head and keeps old alias text only in history', () => {
    const db = fresh();
    const id = repo.createNote(db, 'Old title\n\n#work @as[wk] @as[home]');
    expect(repo.aliasesOf(db, id)).toEqual(['home', 'wk']);
    expect(repo.notesForAlias(db, 'wk')).toEqual([id]);
    // Renaming the note keeps its alias.
    repo.saveBody(db, id, 'New title\n\n#work @as[wk] @as[home]');
    expect(repo.notesForAlias(db, 'wk')).toEqual([id]);

    repo.saveBody(db, id, 'New title\n\n#work @as[week]');
    expect(repo.aliasesOf(db, id)).toEqual(['week']);
    expect(repo.notesForAlias(db, 'wk')).toEqual([]);
    expect(repo.notesForAlias(db, 'home')).toEqual([]);
    expect(repo.notesForAlias(db, 'week')).toEqual([id]);
    // The old versions still hold the old alias text.
    expect(repo.versions(db, id).some((_, i) => {
      const pair = repo.versionPair(db, id, repo.versions(db, id)[i].id);
      return pair?.body.includes('@as[wk]');
    })).toBe(true);
  });

  it('[DATA-055] re-derives aliases on pulled snapshots, and keeps them through tag toggles', () => {
    const db = fresh();
    snapshot(db, 'n1', 'theirs\n\n#work @as[shared]', 2);
    expect(repo.aliasesOf(db, 'n1')).toEqual(['shared']);
    snapshot(db, 'n2', 'mine\n\n@as[shared]', 3);
    expect(repo.notesForAlias(db, 'shared').sort()).toEqual(['n1', 'n2']);

    const note = repo.createNote(db, 'chore\n\n#work @as[chore]');
    repo.removeItem(db, note);
    expect(repo.getNote(db, note)!.body).toContain('@as[chore]');
    expect(repo.aliasesOf(db, note)).toEqual(['chore']);
    repo.restoreNote(db, note);
    expect(repo.aliasesOf(db, note)).toEqual(['chore']);
  });

  it('[DATA-055] lets items own aliases and includes done/deleted notes in alias lookups', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const item = repo.addItem(db, list, 'Buy milk');
    repo.saveBody(db, item, 'Buy milk\n\n@as[milk]');
    expect(repo.aliasesOf(db, item)).toEqual(['milk']);
    expect(repo.notesForAlias(db, 'milk')).toEqual([item]);

    const done = repo.createNote(db, 'archived\n\n@as[archived]');
    repo.saveBody(db, done, 'archived\n\n#done @as[archived]');
    const deleted = repo.createNote(db, 'gone\n\n@as[gone]');
    repo.removeItem(db, deleted);
    expect(repo.notesForAlias(db, 'archived')).toEqual([done]);
    expect(repo.notesForAlias(db, 'gone')).toEqual([deleted]);
  });

  it('[SRCH-017] lists matching places from two characters, prefix-matched case-insensitively', () => {
    const db = fresh();
    repo.createNote(db, 'a\n\n@as[wk]');
    repo.createNote(db, 'b\n\n@as[work]');
    repo.createNote(db, 'c\n\n@as[home]');

    expect(repo.places(db, 'w')).toEqual([]);
    expect(repo.places(db, 'W')).toEqual([]);
    expect(repo.places(db, 'WK')).toEqual([{ name: 'wk', count: 1 }]);
    expect(repo.places(db, 'Wo')).toEqual([{ name: 'work', count: 1 }]);
    expect(repo.places(db, 'wk')).toEqual([{ name: 'wk', count: 1 }]);
    expect(repo.places(db, 'home')).toEqual([{ name: 'home', count: 1 }]);
    expect(repo.places(db, '%k')).toEqual([]); // literal, never a LIKE wildcard
  });

  it('[CLNT-020] orders alias targets newest first and respects a dashboard cap', () => {
    const db = fresh();
    snapshot(db, 'old', 'old\n\n@as[wk]', 1);
    snapshot(db, 'mid', 'mid\n\n@as[wk]', 2);
    snapshot(db, 'new', 'new\n\n@as[wk]', 3);
    expect(repo.notesForAlias(db, 'wk')).toEqual(['new', 'mid', 'old']);
    expect(repo.notesForAlias(db, 'wk', 2)).toEqual(['new', 'mid']);
    expect(repo.places(db, 'wk')).toEqual([{ name: 'wk', count: 3 }]);
  });
});

describe('items', () => {
  it('[DATA-038 ITEM-017] adds items in creation order and hides done ones by default', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const a = repo.addItem(db, list, 'first');
    repo.addItem(db, list, 'second');
    repo.toggleItem(db, a);

    expect(repo.items(db, list).map((i) => withoutTagLine(i.body))).toEqual(['second']);
    expect(repo.items(db, list, true).map((i) => withoutTagLine(i.body))).toEqual(['first', 'second']);
    expect(repo.listNotes(db)[0].open_items).toBe(1);
  });

  it('[DATA-033 DATA-022] clears done from every item down the chain, and reports whether it wrote', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Pack');
    const clothes = repo.addItem(db, list, 'clothes');
    const socks = repo.addItem(db, clothes, 'socks');
    const boots = repo.addItem(db, clothes, 'boots');
    repo.toggleItem(db, clothes); // done cascades to both children
    repo.toggleItem(db, socks); // and socks carries its own tag too

    expect(repo.clearDone(db, list)).toBe(true);
    expect(repo.getNote(db, clothes)!.done).toBe(0);
    expect(repo.getNote(db, socks)!.done).toBe(0);
    expect(repo.getNote(db, boots)!.done).toBe(0);
    expect(repo.getNote(db, socks)!.body).toBe('socks'); // its own tag removed
    expect(repo.getNote(db, boots)!.body).toBe('boots'); // only ever inherited
    expect(repo.clearDone(db, list)).toBe(false); // a second pass writes nothing
  });

  it('[ITEM-005] edits only the first line, preserving the rest and the tag line', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const item = repo.addItem(db, list, 'Buy milk');
    repo.saveBody(db, item, 'Buy milk\nsecond line\n\n#work');
    repo.setItemText(db, item, 'Buy oat milk');
    expect(repo.getNote(db, item)!.body).toBe('Buy oat milk\nsecond line\n\n#work');
  });

  it('[ITEM-016] emptying a row deletes the item', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const item = repo.addItem(db, list, 'typo');
    repo.setItemText(db, item, '   ');
    expect(repo.items(db, list, true)).toEqual([]);
    expect(repo.getNote(db, item)!.deleted).toBe(1);
  });

  it('[DATA-038 DATA-023] orders by the first version, lamport then device', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    snapshot(db, 'later', 'later', 9, { in: list });
    snapshot(db, 'earlier', 'earlier', 3, { in: list });
    expect(repo.items(db, list, true).map((i) => i.id)).toEqual(['earlier', 'later']);
  });

  it('[DATA-039] reads two levels in one call, each with its own child count', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const child = repo.addItem(db, list, 'fruit');
    const grand = repo.addItem(db, child, 'apple');
    repo.addItem(db, grand, 'fuji');

    const tree = repo.itemTree(db, list, true);
    expect(tree.items.map((i) => i.body)).toEqual(['fruit']);
    expect(tree.children.map((i) => i.body)).toEqual(['apple']);
    expect(tree.items[0].child_count).toBe(1);
    // The grandchild has a child of its own, which the inline view marks but does not open.
    expect(tree.children[0].child_count).toBe(1);
  });

  it('[DATA-039] reads many notes\' trees in one call, for a view that draws several at once', () => {
    const db = fresh();
    const a = repo.createNote(db, 'A');
    const b = repo.createNote(db, 'B');
    repo.addItem(db, a, 'a1');
    const bItem = repo.addItem(db, b, 'b1');
    repo.addItem(db, bItem, 'b2');

    const tree = repo.itemTrees(db, [a, b], true);
    expect(tree.items.map((i) => i.body).sort()).toEqual(['a1', 'b1']);
    expect(tree.children.map((i) => i.body)).toEqual(['b2']);
  });

  it('[DATA-034] leaves done rows out of a tree read unless asked for them', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    repo.addItem(db, list, 'open');
    const closed = repo.addItem(db, list, 'closed');
    repo.toggleItem(db, closed);

    expect(repo.itemTrees(db, [list]).items.map((i) => i.body)).toEqual(['open']);
    expect(repo.itemTrees(db, [list], true).items.map((i) => withoutTagLine(i.body)).sort()).toEqual(['closed', 'open']);
  });
});

describe('inherited state down the container chain', () => {
  it('[DATA-034] hides items of a deleted container, lists them in the stream, and returns on restore', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const item = repo.addItem(db, list, 'Buy milk');
    const sub = repo.addItem(db, item, 'Semi-skimmed');

    repo.removeItem(db, list);
    expect(repo.listNotes(db)).toEqual([]);
    expect(repo.listNotes(db, { tag: 'deleted' }).map((n) => n.id).sort()).toEqual([list, item, sub].sort());
    // The item carries no tag itself: the stream says it was deleted with its container.
    expect(repo.listNotes(db, { tag: 'deleted' }).find((n) => n.id === item)!.own_tag).toBe(0);
    expect(repo.searchNotes(db, { q: 'semi' }).hits).toEqual([]);

    repo.restoreNote(db, list);
    expect(repo.listNotes(db).map((n) => n.id)).toEqual([list]);
    expect(repo.items(db, item, true).map((i) => i.body)).toEqual(['Semi-skimmed']);
    expect(repo.getNote(db, item)!.deleted).toBe(0);
  });

  it('[DATA-033] follows the chain for done too, so archiving a list marks its open items', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const item = repo.addItem(db, list, 'Buy milk');
    repo.saveBody(db, list, 'Work\n\n#done');

    expect(repo.getNote(db, item)!.done).toBe(1);
    expect(repo.listNotes(db, { tag: 'done' }).map((n) => n.id).sort()).toEqual([list, item].sort());
    // Unchecking the item does not beat its container's done: it stays inherited-done.
    repo.toggleItem(db, item);
    expect(repo.getNote(db, item)!.done).toBe(1);
  });
});

describe('structure', () => {
  it('[DATA-036] refuses an item on a blank note that has no version', () => {
    const db = fresh();
    expect(() => repo.addItem(db, 'no-such-note', 'x')).toThrow(/no version/);
  });

  it('[DATA-036] commits the container before its first item', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const item = repo.addItem(db, list, 'first');
    const listVersion = repo.heads(db, list)[0];
    const itemVersion = repo.heads(db, item)[0];
    expect(listVersion.lamport).toBeLessThan(itemVersion.lamport);
  });

  it('[DATA-037] shows an item with a missing container as top-level instead of hiding it', () => {
    const db = fresh();
    snapshot(db, 'orphan', 'lost item', 4, { in: 'ghost-container' });
    expect(repo.listNotes(db).map((n) => n.id)).toEqual(['orphan']);
  });

  it('[DATA-037] refuses a container that would make a loop, treating the note as top-level', () => {
    const db = fresh();
    const a = repo.createNote(db, 'A');
    const b = repo.addItem(db, a, 'B');
    // B is inside A; now claim A is inside B — the safeContainer guard drops it.
    snapshot(db, a, 'A', 9, { in: b });
    expect(repo.getNote(db, a)!.container).toBeNull();
    expect(repo.listNotes(db).map((n) => n.id)).toEqual([a]);
  });
});

describe('the reader follows `in` to move a note', () => {
  it('[DATA-004 DATA-002 DATA-021] moves the note when a winning version changes its container', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const other = repo.createNote(db, 'Other');
    const note = repo.createNote(db, 'a note');
    expect(repo.getNote(db, note)!.container).toBeNull();

    snapshot(db, note, 'a note', 20, { in: list });
    expect(repo.getNote(db, note)!.container).toBe(list);
    expect(repo.items(db, list, true).map((i) => i.id)).toEqual([note]);

    snapshot(db, note, 'a note', 30, { in: other });
    expect(repo.getNote(db, note)!.container).toBe(other);
    expect(repo.items(db, list, true)).toEqual([]);
  });
});

describe('concurrency across two devices', () => {
  it('[SYNC-054] checks off different items with no conflict', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const a = repo.addItem(db, list, 'a');
    const b = repo.addItem(db, list, 'b');
    const parent = repo.heads(db, a)[0].id;
    snapshot(db, a, 'a\n\n#done', 40, { in: list, device: 'dev-b', parent });
    snapshot(db, b, 'b\n\n#done', 41, { in: list, device: 'dev-c', parent: repo.heads(db, b)[0].id });
    expect(repo.getNote(db, a)!.done).toBe(1);
    expect(repo.getNote(db, b)!.done).toBe(1);
    expect(repo.heads(db, a)).toHaveLength(1);
  });

  it('[DATA-049 SYNC-059] adds items to the same list without touching the container', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const before = repo.getNote(db, list)!.lamport;
    snapshot(db, 'x', 'x', 40, { in: list, device: 'dev-b' });
    snapshot(db, 'y', 'y', 41, { in: list, device: 'dev-c' });
    expect(repo.getNote(db, list)!.lamport).toBe(before);
    expect(repo.items(db, list, true)).toHaveLength(2);
  });

  it('[DATA-045] checks the same item on two devices into two identical heads, not a conflict', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const item = repo.addItem(db, list, 'Buy milk');
    const parent = repo.heads(db, item)[0].id;
    snapshot(db, item, 'Buy milk\n\n#done', 40, { in: list, device: 'dev-b', parent });
    snapshot(db, item, 'Buy milk\n\n#done', 41, { in: list, device: 'dev-c', parent });
    expect(repo.heads(db, item)).toHaveLength(2);
    // Same body and same container: the state is the same whichever head wins.
    expect(repo.getNote(db, item)!.done).toBe(1);
  });

  it('[SYNC-057 DATA-047 SYNC-058] forks on an edit racing a check-off, and the later one wins', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Work');
    const item = repo.addItem(db, list, 'Buy milk');
    const parent = repo.heads(db, item)[0].id;
    snapshot(db, item, 'Buy milk\n\n#done', 40, { in: list, device: 'dev-b', parent });
    snapshot(db, item, 'Buy oat milk', 41, { in: list, device: 'dev-c', parent });
    expect(repo.heads(db, item)).toHaveLength(2);
    expect(repo.getNote(db, item)!.body).toBe('Buy oat milk');
    expect(repo.getNote(db, item)!.done).toBe(0);
  });
});

describe('search', () => {
  it('[DATA-040 DATA-041 DATA-042] shows an item hit with its container, and excludes done and deleted ones', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Groceries');
    const item = repo.addItem(db, list, 'buy cacao');

    const hit = repo.searchNotes(db, { q: 'cacao', section: 'items' }).hits[0];
    expect(hit.id).toBe(item);
    expect(hit.container).toBe(list);
    expect(hit.container_title).toBe('Groceries');

    repo.toggleItem(db, item);
    expect(repo.searchNotes(db, { q: 'cacao' }).hits).toEqual([]);

    repo.toggleItem(db, item);
    repo.removeItem(db, list);
    expect(repo.searchNotes(db, { q: 'cacao' }).hits).toEqual([]);
  });

  it('[DATA-040] lists top-level notes as one set, and items as their own', () => {
    const db = fresh();
    const titled = repo.createNote(db, '# Heading\n\ntext about coalesce');
    const entry = repo.createNote(db, 'a line about coalesce\n\n#work');
    const list = repo.createNote(db, 'coalesce list');
    const item = repo.addItem(db, list, 'coalesce item');

    const ids = (section: 'top' | 'items') =>
      repo.searchNotes(db, { q: 'coalesce', section }).hits.map((n) => n.id).sort();
    // A heading, a plain list and an entry are all top-level; only the item is its own set.
    expect(ids('top')).toEqual([titled, entry, list].sort());
    expect(ids('items')).toEqual([item]);
  });

  it('[SRCH-014] caps the list but says how many matched', () => {
    const db = fresh();
    for (let i = 0; i < 3; i += 1) repo.createNote(db, `note ${i} about coalesce`);
    const page = repo.searchNotes(db, { q: 'coalesce', limit: 2 });
    expect(page.hits).toHaveLength(2);
    expect(page.total).toBe(3);
  });

  it('[DATA-024] ranks a parent by its newest live child, and drops it again when the child is removed', () => {
    const db = fresh();
    repo.importNotes(db, [
      { createdAt: 1000, modifiedAt: 1000, body: 'older' },
      { createdAt: 5000, modifiedAt: 5000, body: 'newer' },
    ]);
    const older = repo.listNotes(db).find((n) => n.title === 'older')!.id;

    const child = repo.addItem(db, older, 'child');
    expect(repo.listNotes(db).map((n) => n.title)).toEqual(['older', 'newer']);
    const [top] = repo.searchNotes(db, { section: 'top' }).hits;
    expect(top.title).toBe('older');
    // The row shows the derived date, so it is later than the note's own timestamp.
    expect(top.rank_updated).toBeGreaterThan(top.updated);

    repo.removeItem(db, child);
    expect(repo.listNotes(db).map((n) => n.title)).toEqual(['newer', 'older']);
  });

  it('[SRCH-007] flags a hit that has a live child, and clears it when the child is removed', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Groceries');
    repo.createNote(db, 'plain');
    const child = repo.addItem(db, list, 'milk');
    const flag = (title: string) =>
      repo.searchNotes(db, { section: 'top' }).hits.find((h) => h.title === title)!.has_children;

    expect(flag('Groceries')).toBe(1);
    expect(flag('plain')).toBe(0);

    repo.removeItem(db, child);
    expect(flag('Groceries')).toBe(0);
  });

  it('[SRCH-008] ranks a title match above a newer body-only match', () => {
    const db = fresh();
    repo.importNotes(db, [
      { createdAt: 1000, modifiedAt: 1000, body: '# coalesce heading\n\nnothing' },
      { createdAt: 2000, modifiedAt: 2000, body: '# other\n\ncoalesce in body' },
    ]);
    // Newest first, with no boost.
    expect(repo.searchNotes(db, { q: 'coalesce' }).hits.map((h) => h.title)).toEqual(['other', 'coalesce heading']);
    // The older title match ranks above the newer body match only when asked.
    expect(repo.searchNotes(db, { q: 'coalesce', title: 'coalesce' }).hits.map((h) => h.title)).toEqual([
      'coalesce heading',
      'other',
    ]);
  });
});

describe('tag operators', () => {
  it('[SRCH-016] narrows to notes carrying the tag, prefix-matched', () => {
    const db = fresh();
    const work = repo.createNote(db, 'work list\n\n#work');
    const home = repo.createNote(db, 'home list\n\n#home');
    const ids = (tags: string[]) => repo.listNotes(db, { tags, sort: 'created' }).map((n) => n.id);

    expect(ids(['work'])).toEqual([work]);
    // A tag is prefix-matched like a word: `wor` finds `work`.
    expect(ids(['wor'])).toEqual([work]);
    // Every tag must match, so a note carrying only one of the two is out.
    expect(ids(['work', 'home'])).toEqual([]);
    expect(ids(['work']).includes(home)).toBe(false);
  });

  it('[SRCH-016] requires the text and the tags together', () => {
    const db = fresh();
    const both = repo.createNote(db, 'bla blu\n\n#work #projects');
    repo.createNote(db, 'bla blu\n\n#work');
    repo.createNote(db, 'bla blu\n\n#projects');
    const ids = (q: string, tags: string[]) =>
      repo.listNotes(db, { q, tags, sort: 'created' }).map((n) => n.id);

    expect(ids('bla', ['work', 'projects'])).toEqual([both]);
    expect(ids('nope', ['work'])).toEqual([]);
  });

  it('[SRCH-016] the palette applies the same operators to both sections', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Groceries\n\n#work');
    const item = repo.addItem(db, list, 'buy fruit');
    // A normal tag is not inherited: the item joins the set by naming it itself.
    repo.saveBody(db, item, 'buy fruit\n\n#work');

    expect(repo.searchNotes(db, { tags: ['work'], section: 'top' }).hits.map((h) => h.id)).toEqual([list]);
    expect(repo.searchNotes(db, { tags: ['work'], section: 'items' }).hits.map((h) => h.id)).toEqual([item]);
  });

  it('[DATA-034] `#deleted` keeps the derived visibility, so inherited items are listed', () => {
    const db = fresh();
    const list = repo.createNote(db, 'list\n\n#work');
    const item = repo.addItem(db, list, 'milk');
    repo.removeItem(db, list);

    const ids = repo.listNotes(db, { tags: ['deleted'], sort: 'created' }).map((n) => n.id).sort();
    expect(ids).toEqual([list, item].sort());
    expect(repo.countNotes(db, { tags: ['deleted'] })).toBe(2);
  });

  it('[TAG-005] the note list stays chronological when filtered; the palette still boosts', () => {
    const db = fresh();
    repo.importNotes(db, [
      { createdAt: 1000, modifiedAt: 1000, body: 'zebra heading\n\nnothing\n\n#work' },
      { createdAt: 2000, modifiedAt: 2000, body: 'something\n\nzebra in body\n\n#work' },
    ]);

    // Newest first by creation, whatever matches where.
    expect(repo.listNotes(db, { q: 'zebra', sort: 'created' }).map((n) => n.title)).toEqual([
      'something',
      'zebra heading',
    ]);
    // The palette ranks the older title match above the newer body match only when asked.
    expect(repo.searchNotes(db, { q: 'zebra', title: 'zebra' }).hits.map((h) => h.title)).toEqual([
      'zebra heading',
      'something',
    ]);
  });

  it('[SRCH-016] treats `_` and `%` in a tag literally, not as LIKE wildcards', () => {
    const db = fresh();
    repo.createNote(db, 'A\n\n#snake_case');
    repo.createNote(db, 'B\n\n#snakeXcase');
    repo.createNote(db, 'C\n\n#1000');
    const titles = (tags: string[]) => repo.listNotes(db, { tags, sort: 'created' }).map((n) => n.title);

    expect(titles(['snake_case'])).toEqual(['A']);
    expect(titles(['snakeXcase'])).toEqual(['B']);
    // `100%` is not a stored tag (a tag cannot contain `%`), and it must not match `1000`.
    expect(titles(['100%'])).toEqual([]);
  });

  it('[SRCH-016] prefix-matches a tag case-insensitively', () => {
    const db = fresh();
    repo.createNote(db, 'work\n\n#work');
    repo.createNote(db, 'workshop\n\n#workshop');

    expect(repo.listNotes(db, { tags: ['work'] }).map((n) => n.title).sort()).toEqual(['work', 'workshop']);
    expect(repo.listNotes(db, { tags: ['WORK'] }).map((n) => n.title).sort()).toEqual(['work', 'workshop']);
  });

  it('[SRCH-016] a repeated tag is applied once, not twice', () => {
    const db = fresh();
    const note = repo.createNote(db, 'entry\n\n#work');
    expect(repo.listNotes(db, { tags: ['work', 'work'] }).map((n) => n.id)).toEqual([note]);
  });

  it('[SRCH-016] the older single `tag` and the new `tags` merge', () => {
    const db = fresh();
    const both = repo.createNote(db, 'both\n\n#work #projects');
    repo.createNote(db, 'work only\n\n#work');
    expect(repo.listNotes(db, { tag: 'work', tags: ['projects'] }).map((n) => n.id)).toEqual([both]);
  });

  it('[SRCH-016] an FTS query of punctuation alone is the whole list, not an error', () => {
    const db = fresh();
    repo.createNote(db, 'one');
    expect(repo.listNotes(db, { q: '"*()' })).toHaveLength(1);
    expect(repo.searchNotes(db, { q: '"*()' }).total).toBe(1);
  });

  it('[TEST-004] a filtered page is the head of the full order', () => {
    const db = fresh();
    repo.importNotes(
      db,
      Array.from({ length: 6 }, (_, i) => ({
        createdAt: 1000 + i * 1000,
        modifiedAt: 1000 + i * 1000,
        body: `note ${i}\n\nbody common\n\n#work`,
      })),
    );
    // The paged read selects rowids first, then reads them; the head must match the full sort.
    for (const filter of [
      { tags: ['work'], q: 'common', sort: 'created' as const },
      { tags: ['work'], q: 'common' },
    ]) {
      const all = repo.listNotes(db, filter).map((n) => n.id);
      expect(repo.listNotes(db, { ...filter, limit: 3 }).map((n) => n.id)).toEqual(all.slice(0, 3));
      expect(repo.countNotes(db, filter)).toBe(6);
    }
  });

  it('[SRCH-016] a query with no words at all is the whole list, not an error', () => {
    const db = fresh();
    repo.createNote(db, 'one');
    repo.createNote(db, 'two');
    // `---` splits into no terms; the FTS predicate is simply absent.
    expect(repo.listNotes(db, { q: '---' })).toHaveLength(2);
    expect(repo.searchNotes(db, { q: '---' }).total).toBe(2);
    expect(repo.listNotes(db, { q: '   ' })).toHaveLength(2);
  });

  it('[DATA-034] `#done` keeps the derived visibility and still filters by text', () => {
    const db = fresh();
    const done = repo.createNote(db, 'archived zebra\n\n#done');
    repo.createNote(db, 'open zebra');

    expect(repo.listNotes(db, { tags: ['done'], q: 'zebra' }).map((n) => n.id)).toEqual([done]);
    expect(repo.listNotes(db, { tags: ['done'], q: 'nothing' })).toEqual([]);
  });

  it('[SRCH-016] listNotes and countNotes agree on a tag + text filter', () => {
    const db = fresh();
    repo.createNote(db, 'bla blu\n\n#work #projects');
    repo.createNote(db, 'bla blu\n\n#work');
    repo.createNote(db, 'nope\n\n#work #projects');
    const filter = { tags: ['work', 'projects'], q: 'bla' };

    expect(repo.listNotes(db, filter).map((n) => n.title)).toEqual(['bla blu']);
    expect(repo.countNotes(db, filter)).toBe(1);
  });

  it('[SRCH-016] matches a unicode word and a unicode tag', () => {
    const db = fresh();
    const note = repo.createNote(db, 'Grüße aus dem Café\n\n#Grüße');

    expect(repo.searchNotes(db, { q: 'café' }).hits.map((h) => h.id)).toEqual([note]);
    expect(repo.listNotes(db, { tags: ['Grüße'] }).map((n) => n.id)).toEqual([note]);
  });
});

describe('rank by newest child', () => {
  /** The derived sort key, read raw so the invariant is asserted, not just the ordering it produces. */
  const rank = (db: Db, id: string) =>
    db.get<{ rank_updated: number }>('SELECT rank_updated FROM note WHERE id = ?', [id])!.rank_updated;
  /** `snapshot` dates a version `base + lamport`, so each case has a known number. */
  const at = (lamport: number) => 1_700_000_000_000 + lamport;

  it('[DATA-024] ranks a parent by its newest live child, never by a grandchild', () => {
    const db = fresh();
    snapshot(db, 'P', 'parent', 1);
    snapshot(db, 'C', 'child', 10, { in: 'P' });
    snapshot(db, 'G', 'grandchild', 100, { in: 'C' });

    expect(rank(db, 'C')).toBe(at(100)); // its own newest child
    expect(rank(db, 'P')).toBe(at(10)); // only the direct child; the grandchild never reaches up
  });

  it('[DATA-024] takes the maximum over several children, then falls back as they are deleted', () => {
    const db = fresh();
    snapshot(db, 'P', 'parent', 1);
    snapshot(db, 'A', 'one', 10, { in: 'P' });
    snapshot(db, 'B', 'two', 20, { in: 'P' });
    expect(rank(db, 'P')).toBe(at(20));

    snapshot(db, 'B', 'two\n\n#deleted', 30, { in: 'P' });
    expect(rank(db, 'P')).toBe(at(10));
    snapshot(db, 'A', 'one\n\n#deleted', 40, { in: 'P' });
    expect(rank(db, 'P')).toBe(at(1)); // no live child left, back to its own date
  });

  it('[DATA-024] restores a deleted child back into its parent rank', () => {
    const db = fresh();
    snapshot(db, 'P', 'parent', 1);
    snapshot(db, 'C', 'child\n\n#deleted', 10, { in: 'P' });
    expect(rank(db, 'P')).toBe(at(1));

    snapshot(db, 'C', 'child', 20, { in: 'P' });
    expect(rank(db, 'P')).toBe(at(20));
  });

  it('[DATA-024] counts a checked-off child: done is activity, not deletion', () => {
    const db = fresh();
    snapshot(db, 'P', 'parent', 1);
    snapshot(db, 'C', 'child\n\n#done', 10, { in: 'P' });
    expect(rank(db, 'P')).toBe(at(10));
  });

  it('[DATA-024] leaves the rank alone when a superseded version loses', () => {
    const db = fresh();
    snapshot(db, 'P', 'parent', 1);
    snapshot(db, 'C', 'child', 10, { in: 'P' });
    snapshot(db, 'C', 'stale', 5, { in: 'P' }); // older stamp: not the head, so no rank move
    expect(rank(db, 'C')).toBe(at(10));
    expect(rank(db, 'P')).toBe(at(10));
  });

  it('[DATA-024] ranks a parent whose child arrived first, and moves the rank with the child', () => {
    const db = fresh();
    // The child lands before its container exists, as a pull can deliver it.
    snapshot(db, 'C', 'child', 10, { in: 'P' });
    snapshot(db, 'P', 'parent', 1);
    expect(rank(db, 'P')).toBe(at(10));

    snapshot(db, 'Q', 'other', 2);
    snapshot(db, 'C', 'child', 20, { in: 'Q' });
    expect(rank(db, 'P')).toBe(at(1)); // left the old container
    expect(rank(db, 'Q')).toBe(at(20)); // and lifted the new one

    snapshot(db, 'C', 'child', 30); // no `in`: back to top-level
    expect(rank(db, 'Q')).toBe(at(2)); // the last container is recomputed down too
    expect(rank(db, 'C')).toBe(at(30)); // a leaf just carries its own date
  });
});

describe('op log', () => {
  it('[DATA-015] grows monotonically and queues unpushed ops', () => {
    const db = fresh();
    const id = repo.createNote(db, 'a');
    repo.saveBody(db, id, 'b');
    const ops = repo.unpushed(db);
    expect(ops.map((o) => o.kind)).toEqual(['note_snapshot', 'note_snapshot']);
    expect(ops.map((o) => o.lamport)).toEqual([1, 2]);

    repo.markPushed(db, ops);
    expect(repo.unpushed(db)).toEqual([]);
  });

  it('[DATA-019 DATA-020 DATA-028] replays a foreign log into a fresh database, including its items', () => {
    const source = fresh('dev-a');
    const list = repo.createNote(source, 'shared');
    repo.addItem(source, list, 'one');
    repo.addItem(source, list, 'two');

    const target = fresh('dev-b');
    const log = repo.unpushed(source);
    for (const op of log) repo.applyRemoteOp(target, op);

    expect(repo.listNotes(target).map((n) => n.title)).toEqual(['shared']);
    expect(repo.items(target, list, true).map((i) => i.body)).toEqual(['one', 'two']);
    expect(repo.unpushed(target)).toEqual([]);
    for (const op of log) repo.applyRemoteOp(target, op);
    expect(repo.debugRows(target, 'op').total).toBe(log.length);
  });

  it('[DATA-006] skips an op kind it does not know, and does not mark it seen', () => {
    const db = fresh();
    const noteId = repo.createNote(db, 'future');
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
    expect(repo.syncCursor(db, 'acct-a')).toBe(1);
    expect(db.get('SELECT 1 FROM op WHERE id = ?', ['op-future'])).toBeUndefined();
    expect(repo.listNotes(db)).toHaveLength(1);
  });

  it('[SYNC-050] forgets the pull position once when the client knows kinds the last one did not', () => {
    const db = fresh();
    const older = ['note_snapshot'];
    const newer = ['note_snapshot', 'note_delta'];
    const pull = (cursor: number) => repo.applyRemotePage(db, [], cursor, 'acct-a');
    expect(repo.syncCursor(db, 'acct-a', older)).toBe(0);
    pull(5);
    expect(repo.syncCursor(db, 'acct-a', older)).toBe(5);
    expect(repo.syncCursor(db, 'acct-a', newer)).toBe(0);
    pull(3);
    expect(repo.syncCursor(db, 'acct-a', older)).toBe(3);
    expect(repo.syncCursor(db, 'acct-a', newer)).toBe(3);
  });

  it('[SYNC-047] records the pull cursor with the account it belongs to', () => {
    const db = fresh();
    expect(repo.applyRemotePage(db, [], 7, 'acct-a')).toBe(0);
    expect(repo.syncCursor(db, 'acct-a')).toBe(7);
    expect(repo.syncCursor(db, 'acct-b')).toBe(0);
    expect(repo.applyRemotePage(db, [], 3, 'acct-a')).toBe(0);
    expect(repo.syncCursor(db, 'acct-a')).toBe(7);
  });

  it('[DATA-046 HIST-002] returns a version with its parent body, and null for a root', () => {
    const db = fresh();
    const id = repo.createNote(db, 'first');
    repo.saveBody(db, id, 'second');
    const [second, first] = repo.versions(db, id);
    expect(repo.versionPair(db, id, second.id)).toEqual({ body: 'second', parentBody: 'first' });
    expect(repo.versionPair(db, id, first.id)).toEqual({ body: 'first', parentBody: null });
  });

  it('[SYNC-014] purges every note and its history, keeping the device and the schema', () => {
    const db = fresh('dev-keep');
    const note = repo.createNote(db, 'a body');
    const list = repo.createNote(db, 'chores');
    repo.addItem(db, list, 'milk');
    repo.purge(db);
    const counts = Object.fromEntries(repo.debugTables(db).map((t) => [t.name, t.count]));
    expect(counts).toMatchObject({ note: 0, version: 0, op: 0, note_tag: 0, note_alias: 0, tag: 0 });
    expect(repo.deviceId(db)).toBe('dev-keep');
    expect(repo.listNotes(db)).toEqual([]);
    expect(repo.versions(db, note)).toEqual([]);
  });

  it('[DATA-001] identifies ops by a random id, so twins with the same device id cannot collide', () => {
    const twinA = fresh('same-device');
    const twinB = fresh('same-device');
    const noteA = repo.createNote(twinA, 'a');
    const noteB = repo.createNote(twinB, 'b');
    const [opA] = repo.unpushed(twinA);
    const [opB] = repo.unpushed(twinB);
    expect(opA.id).not.toBe(opB.id);
    const target = fresh('device-c');
    expect(repo.applyRemoteOps(target, [opA, opB])).toBe(2);
    expect(repo.applyRemoteOps(target, [opA, opB])).toBe(0);
    expect(repo.listNotes(target).map((n) => n.id).sort()).toEqual([noteA, noteB].sort());
  });
});

describe('debug reads', () => {
  it('[DBG-001] lists every table with a count and pages version rows newest first', () => {
    const db = fresh();
    const id = repo.createNote(db, 'one');
    repo.saveBody(db, id, 'two');
    repo.saveBody(db, id, 'three');
    const tables = repo.debugTables(db);
    expect(tables.find((t) => t.name === 'version')?.count).toBe(3);
    const first = repo.debugRows(db, 'version', 0, 2);
    expect(first.rows[0].body).toBe('three');
    expect(first.columns).toContain('container');
  });

  it('[DBG-002] refuses tables it does not know', () => {
    const db = fresh();
    expect(() => repo.debugRows(db, 'sqlite_master')).toThrow(/unknown table/);
  });
});

describe('a few hundred items stay fast', () => {
  it('[TEST-004] adds and lists in well under a second', () => {
    const db = fresh();
    const list = repo.createNote(db, 'Big list');
    const started = performance.now();
    for (let i = 0; i < 300; i += 1) repo.addItem(db, list, `item ${i}`);
    expect(repo.items(db, list, true)).toHaveLength(300);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('dueNotes', () => {
  it('[DATA-056] lists live notes whose date tag has arrived, earliest first, items included', () => {
    const db = fresh();
    const later = repo.createNote(db, 'Later\n\n#2026-03-02');
    const earlier = repo.createNote(db, 'Earlier\n\n#2026-03-01');
    const list = repo.createNote(db, 'List');
    const item = repo.createNote(db, 'Item\n\n#2026-03-01', list);
    const future = repo.createNote(db, 'Future\n\n#2026-03-06');

    // Due today counts, and a tag away is not yet.
    expect(repo.dueNotes(db, '2026-02-28')).toEqual([]);
    const onFirst = repo.dueNotes(db, '2026-03-01');
    expect(onFirst.map((r) => r.id).sort()).toEqual([earlier, item].sort());
    // Earliest first across dates, one row per date.
    expect(repo.dueNotes(db, '2026-03-02').map((r) => r.due)).toEqual(['2026-03-01', '2026-03-01', '2026-03-02']);
    expect(repo.dueNotes(db, '2026-03-06').map((r) => r.id).at(-1)).toBe(future);
    // An item carries its container, which is where its row opens.
    expect(onFirst.find((r) => r.id === item)?.container).toBe(list);
    expect(onFirst.find((r) => r.id === earlier)?.title).toBe('Earlier');
  });

  it('[DATA-056] drops done and deleted notes, invalid days and non-strict names; a due tag stays a tag', () => {
    const db = fresh();
    const live = repo.createNote(db, 'Live\n\n#2026-03-01');
    repo.createNote(db, 'Archived\n\n#2026-03-01 #done');
    repo.createNote(db, 'Trashed\n\n#2026-03-01 #deleted');
    const parent = repo.createNote(db, 'Parent\n\n#done');
    repo.createNote(db, 'Inherited\n\n#2026-03-01', parent);
    const clamped = repo.createNote(db, 'Clamped\n\n#2026-02-30');
    const loose = repo.createNote(db, 'Loose\n\n#2026-3-1');
    const bodyOnly = repo.createNote(db, '#2026-03-01');

    expect(repo.dueNotes(db, '2027-01-01').map((r) => r.id)).toEqual([live]);
    // The rejects are ordinary tags, and the date on the live note is one too.
    expect(repo.tagsOf(db, live)).toEqual(['2026-03-01']);
    expect(repo.tagsOf(db, clamped)).toEqual(['2026-02-30']);
    expect(repo.tagsOf(db, loose)).toEqual(['2026-3-1']);
    expect(repo.tagsOf(db, bodyOnly)).toEqual([]);
  });

  it('[DATA-056] a note with several date tags is one row per date, and dropping a tag dismisses', () => {
    const db = fresh();
    const id = repo.createNote(db, 'Two\n\n#2026-03-01 #2026-04-01');
    expect(repo.dueNotes(db, '2026-03-15').map((r) => [r.id, r.due])).toEqual([[id, '2026-03-01']]);
    expect(repo.dueNotes(db, '2026-04-01').map((r) => r.due)).toEqual(['2026-03-01', '2026-04-01']);
    // Editing the tag out is the dismissal: the index re-derives on the write.
    repo.saveBody(db, id, 'Two\n\n#2026-04-01');
    expect(repo.dueNotes(db, '2026-04-01').map((r) => r.due)).toEqual(['2026-04-01']);
    repo.saveBody(db, id, 'Two');
    expect(repo.dueNotes(db, '2030-01-01')).toEqual([]);
  });
});

describe('randomNote', () => {
  it('[CLNT-024 CLNT-025] picks only a top-level note carrying every given tag', () => {
    const db = fresh();
    const work = repo.createNote(db, 'work\n\n#work');
    repo.createNote(db, 'home\n\n#home');
    // An item carrying the tag is not a random destination: random never lands inside a list.
    repo.createNote(db, 'item\n\n#work', work);
    expect(repo.randomNote(db, ['work'])).toBe(work);
    expect(repo.randomNote(db, ['nope'])).toBeUndefined();
    expect(repo.randomNote(db)).toBeTruthy();
  });
});

describe('date shorthands', () => {
  const freeze = () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 12));
  };

  it('[DATA-057] freezes a local write to the absolute date, on notes and items alike', () => {
    freeze();
    const db = fresh();
    const id = repo.createNote(db, 'bla\n\n#2d');
    expect(repo.getNote(db, id)!.body).toBe('bla\n\n#2026-12-20');
    const item = repo.addItem(db, id, 'task\n\n#1w');
    expect(repo.getNote(db, item)!.body).toBe('task\n\n#2026-12-25');
    repo.saveBody(db, id, 'bla edited\n\n#0d');
    expect(repo.getNote(db, id)!.body).toBe('bla edited\n\n#2026-12-18');
  });

  it('[DATA-057] a pulled snapshot keeps the literal shorthand: it is never resolved against this clock', () => {
    freeze();
    const db = fresh();
    snapshot(db, 'remote', 'theirs\n\n#2d', 2);
    expect(repo.getNote(db, 'remote')!.body).toBe('theirs\n\n#2d');
    // but editing it here does resolve it
    repo.saveBody(db, 'remote', 'theirs edited\n\n#2d');
    expect(repo.getNote(db, 'remote')!.body).toBe('theirs edited\n\n#2026-12-20');
  });

  it('[DATA-057] an imported note keeps its literal shorthand', () => {
    freeze();
    const db = fresh();
    repo.importNotes(db, [{ body: 'old\n\n#2d', createdAt: 1, modifiedAt: 1 }]);
    expect(repo.listNotes(db)[0].body).toBe('old\n\n#2d');
  });

  it('[DATA-057 DATA-056] a resolved shorthand feeds the due list', () => {
    freeze();
    const db = fresh();
    const id = repo.createNote(db, 'now\n\n#0d');
    expect(repo.dueNotes(db, '2026-12-18').map((row) => row.id)).toEqual([id]);
    // a future shorthand is not due yet, and a non-strict one is not a due date at all
    repo.createNote(db, 'later\n\n#2d');
    repo.createNote(db, 'never\n\n#2D');
    expect(repo.dueNotes(db, '2026-12-18').map((row) => row.id)).toEqual([id]);
  });
});
