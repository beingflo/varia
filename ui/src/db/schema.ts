import type { Db } from './types';

// The client owns the schema: the server keeps only an encrypted log (design/002).
// v0 is the pre-versioned shape. Every migration runs in a transaction and preserves the op log.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- One primitive. \`container\` is the note an item hangs off; \`done\`/\`deleted\` are the effective
-- state (own reserved tag or inherited down the chain), derived from note_tag and the log, never
-- written by an op. \`created_lamport\`/\`created_device\` are the first version's stamp: an item is
-- ordered by creation, never a wall clock or a fractional position.
CREATE TABLE IF NOT EXISTS note(
  id TEXT PRIMARY KEY,
  container TEXT,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  created_lamport INTEGER NOT NULL,
  created_device TEXT NOT NULL,
  updated INTEGER NOT NULL,
  lamport INTEGER NOT NULL,
  device TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS note_container ON note(container);
CREATE INDEX IF NOT EXISTS note_visible ON note(deleted, done);

-- \`container\` is the container at this version, so a head's \`in\` and a move are readable here.
-- \`depth\` is the note-delta chain length since the last snapshot: 0 for a snapshot, parent+1 for
-- a delta. It is derivable from no other row, because a snapshot names its parent for history.
CREATE TABLE IF NOT EXISTS version(
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL REFERENCES note(id),
  parent_id TEXT,
  body TEXT NOT NULL,
  container TEXT,
  depth INTEGER NOT NULL DEFAULT 0,
  lamport INTEGER NOT NULL,
  device TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS version_note ON version(note_id, lamport DESC, device DESC);
CREATE INDEX IF NOT EXISTS version_parent ON version(parent_id);

CREATE TABLE IF NOT EXISTS tag(name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS note_tag(
  note_id TEXT NOT NULL REFERENCES note(id),
  name TEXT NOT NULL,
  PRIMARY KEY (note_id, name)
);

-- Append-only log: this device's own ops plus everything pulled from the account. The pushed
-- column is the outbox flag, so an account switch turns the whole log into the outbox again.
CREATE TABLE IF NOT EXISTS op(
  id TEXT PRIMARY KEY,
  device TEXT NOT NULL,
  kind TEXT NOT NULL,
  note_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  lamport INTEGER NOT NULL,
  created INTEGER NOT NULL,
  pushed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS op_note ON op(note_id, lamport, device);
CREATE INDEX IF NOT EXISTS op_unpushed ON op(pushed, created);

-- Pull position, valid only for the account it was pulled under.
CREATE TABLE IF NOT EXISTS sync_state(
  device TEXT PRIMARY KEY,
  server_cursor INTEGER NOT NULL DEFAULT 0,
  last_sync_at INTEGER
);

-- One searchable document per note: an item is a note, so it is indexed on its own. Contentless
-- because the text already lives in note, and detail=none because the query only ANDs prefixes.
CREATE VIRTUAL TABLE IF NOT EXISTS note_fts USING fts5(doc, content='', detail=none, contentless_delete=1,
  tokenize='unicode61');
CREATE TRIGGER IF NOT EXISTS note_fts_ai AFTER INSERT ON note BEGIN
  INSERT INTO note_fts(rowid, doc) VALUES (new.rowid, new.title || char(10) || new.body);
END;
CREATE TRIGGER IF NOT EXISTS note_fts_ad AFTER DELETE ON note BEGIN
  DELETE FROM note_fts WHERE rowid = old.rowid;
END;
CREATE TRIGGER IF NOT EXISTS note_fts_au AFTER UPDATE OF title, body ON note BEGIN
  DELETE FROM note_fts WHERE rowid = old.rowid;
  INSERT INTO note_fts(rowid, doc) VALUES (new.rowid, new.title || char(10) || new.body);
END;
`;

const MIGRATIONS = [
  (db: Db) => db.exec(SCHEMA),
  (db: Db) => db.exec(`CREATE TABLE skipped_op(
    account TEXT NOT NULL,
    id TEXT NOT NULL,
    wire TEXT NOT NULL,
    PRIMARY KEY(account, id)
  )`),
  // The visible rows in display order: a stream or list stops after its limit instead of sorting
  // every note and materialising each row's item counts first.
  (db: Db) => db.exec(`
    CREATE INDEX IF NOT EXISTS note_visible_created ON note(deleted, done, created);
    CREATE INDEX IF NOT EXISTS note_visible_updated ON note(deleted, done, updated)`),
  // `rank_updated` is the note's own `updated`, or its newest live child's when that is later, so a
  // list ranks a parent by a child without the child's write moving the parent's own timestamp. It
  // is derived state like done/deleted, backfilled here from the already-materialised rows. The
  // child index goes in first: the backfill and every later child lookup ask `container = ? AND
  // deleted = 0`, and without it the planner scans every live note for each row.
  (db: Db) => db.exec(`
    CREATE INDEX IF NOT EXISTS note_container_deleted_updated ON note(container, deleted, updated);
    ALTER TABLE note ADD COLUMN rank_updated INTEGER NOT NULL DEFAULT 0;
    UPDATE note SET rank_updated = max(updated, COALESCE(
      (SELECT max(c.updated) FROM note c WHERE c.container = note.id AND c.deleted = 0), 0));
    CREATE INDEX IF NOT EXISTS note_visible_rank ON note(deleted, done, rank_updated);
    DROP INDEX IF EXISTS note_visible_updated`),
  // A database that ran the first cut of v4 has the column but not the child index above. Add it
  // and drop the plain `container` index, whose leftmost column the new one already covers.
  (db: Db) => db.exec(`
    CREATE INDEX IF NOT EXISTS note_container_deleted_updated ON note(container, deleted, updated);
    DROP INDEX IF EXISTS note_container`),
  // `tag` is the palette's name list, so a name nothing carries is dead weight and a stale
  // suggestion. The index lets `writeTags` prove a name is gone without scanning every assignment;
  // the sweep repairs names an older client already orphaned, once per database.
  (db: Db) => db.exec(`
    CREATE INDEX IF NOT EXISTS note_tag_name ON note_tag(name);
    DELETE FROM tag WHERE NOT EXISTS (SELECT 1 FROM note_tag WHERE note_tag.name = tag.name)`),
  // Aliases are derived from the metadata line like tags; the head body is the only source, so no
  // backfill is needed for existing notes (they predate the syntax).
  (db: Db) => db.exec(`
    CREATE TABLE IF NOT EXISTS note_alias(
      note_id TEXT NOT NULL REFERENCES note(id),
      name TEXT NOT NULL,
      PRIMARY KEY (note_id, name)
    );
    CREATE INDEX IF NOT EXISTS note_alias_name ON note_alias(name)`),
];

export function initSchema(db: Db): void {
  const version = db.get<{ user_version: number }>('PRAGMA user_version')!.user_version;
  if (version > MIGRATIONS.length) throw new Error(`database schema ${version} is newer than this Varia`);
  for (let at = version; at < MIGRATIONS.length; at++) {
    db.exec('BEGIN');
    try {
      MIGRATIONS[at](db);
      db.exec(`PRAGMA user_version = ${at + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}
