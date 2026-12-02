import type { Db } from './types';

// The client owns the schema: the server keeps only an encrypted log (design/002).
// The schema is declared once from scratch. The project has no real users yet, so there are no
// migration steps: an incompatible change means wiping local storage.
const doc = (title: string, body: string, id: string) =>
  `${title} || char(10) || ${body} || char(10) || coalesce((SELECT group_concat(text, char(10))
     FROM todo_item WHERE note_id = ${id} AND deleted = 0), '')`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS note(
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('note', 'todo')),
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  stamps TEXT NOT NULL DEFAULT '{}'
);

-- \`depth\` is the note-delta chain length since the last snapshot: 0 for a snapshot, parent+1 for
-- a delta. It is derivable from no other row, because a snapshot names its parent for history
-- (design/002), so it is stored rather than computed.
CREATE TABLE IF NOT EXISTS version(
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL REFERENCES note(id),
  parent_id TEXT,
  body TEXT NOT NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  lamport INTEGER NOT NULL,
  device TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS version_note ON version(note_id, lamport DESC, device DESC);
CREATE INDEX IF NOT EXISTS version_parent ON version(parent_id);

CREATE TABLE IF NOT EXISTS todo_item(
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL REFERENCES note(id),
  text TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  ordering REAL NOT NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL,
  stamps TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS todo_item_note ON todo_item(note_id, deleted, ordering);

CREATE TABLE IF NOT EXISTS todo_item_op(
  id TEXT PRIMARY KEY,
  device TEXT NOT NULL,
  item_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  fields TEXT NOT NULL,
  lamport INTEGER NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS todo_item_op_item ON todo_item_op(item_id, lamport DESC);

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

-- One searchable document per note: title, body and its live item texts in a single row, so a term
-- in the body and a term in an item still match the same note. Contentless because the text already
-- lives in note/todo_item, and detail=none because the query only ever ANDs prefixed terms.
CREATE VIRTUAL TABLE IF NOT EXISTS note_fts USING fts5(doc, content='', detail=none, contentless_delete=1,
  tokenize='unicode61');
CREATE TRIGGER IF NOT EXISTS note_fts_ai AFTER INSERT ON note BEGIN
  INSERT INTO note_fts(rowid, doc) VALUES (new.rowid, ${doc('new.title', 'new.body', 'new.id')});
END;
CREATE TRIGGER IF NOT EXISTS note_fts_ad AFTER DELETE ON note BEGIN
  DELETE FROM note_fts WHERE rowid = old.rowid;
END;
CREATE TRIGGER IF NOT EXISTS note_fts_au AFTER UPDATE OF title, body ON note BEGIN
  DELETE FROM note_fts WHERE rowid = old.rowid;
  INSERT INTO note_fts(rowid, doc) VALUES (new.rowid, ${doc('new.title', 'new.body', 'new.id')});
END;
CREATE TRIGGER IF NOT EXISTS item_fts_ai AFTER INSERT ON todo_item BEGIN
  DELETE FROM note_fts WHERE rowid = (SELECT rowid FROM note WHERE id = new.note_id);
  INSERT INTO note_fts(rowid, doc) SELECT n.rowid, ${doc('n.title', 'n.body', 'n.id')}
    FROM note n WHERE n.id = new.note_id;
END;
CREATE TRIGGER IF NOT EXISTS item_fts_au AFTER UPDATE OF text, deleted ON todo_item BEGIN
  DELETE FROM note_fts WHERE rowid = (SELECT rowid FROM note WHERE id = new.note_id);
  INSERT INTO note_fts(rowid, doc) SELECT n.rowid, ${doc('n.title', 'n.body', 'n.id')}
    FROM note n WHERE n.id = new.note_id;
END;
`;

export function initSchema(db: Db): void {
  db.exec(SCHEMA);
}
