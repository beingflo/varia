// Local-first data layer. Every write appends an op and materialises it through `applyOp`,
// so local edits and pulled ops share one code path (design/002).
import { initSchema } from './schema';
import { applyOps, deltaHash, writeDelta } from './delta';
import { addTag, beats, isDueDate, metadataOfLastLine, removeTag, resolveShorthands, tagsOfLastLine, titleFromBody, withoutTagLine, type Stamp } from './ops';
import { localDay } from '../lib/time';
import type { DebugSearch, NoteFilter } from './api';
import type {
  ActivityDay, Db, DueNote, ExportNote, ImportedNote, Note, NoteSummary, Op, OpKind, PlaceHit, SearchHit, SearchPage, Version, VersionHead, VersionMeta, VersionPair, WireOp,
} from './types';

const stampOf = (op: { lamport: number; device: string }): Stamp => ({ l: op.lamport, d: op.device });

/** "Top-level" in one place: no container, or a container that is not a note (a pulled gap), so a
 *  dangling item shows up rather than vanish. */
const TOP_LEVEL = '(n.container IS NULL OR NOT EXISTS(SELECT 1 FROM note c WHERE c.id = n.container))';
/** The other half: an item whose container really is a note. */
const IS_ITEM = '(n.container IS NOT NULL AND EXISTS(SELECT 1 FROM note c WHERE c.id = n.container))';

// ---------------------------------------------------------------- database setup

export function openDb(db: Db, device?: string): string {
  // Order matters: a database left in WAL mode by a killed connection cannot be opened in rollback
  // mode over sahpool, so the mode is set before the first read of the schema.
  // One connection now, so exclusive locking lets the wasm build use WAL without shared memory.
  db.exec('PRAGMA locking_mode = EXCLUSIVE');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  initSchema(db);
  const existing = meta(db, 'device');
  if (existing) return existing;
  const id = device ?? crypto.randomUUID();
  setMetaValue(db, 'device', id);
  setMetaValue(db, 'lamport', '0');
  return id;
}

export function deviceId(db: Db): string {
  return meta(db, 'device') ?? '';
}

function meta(db: Db, key: string): string | undefined {
  return db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', [key])?.value;
}

function setMetaValue(db: Db, key: string, value: string): void {
  db.run('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [
    key,
    value,
  ]);
}

function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// ---------------------------------------------------------------- op log

/** Text compresses to at least ~6 bits per character, so a payload up to this size always stays
 *  under the server's 4 MB ciphertext limit per op — and an op the server would reject could pin
 *  the outbox. Rejected at the boundary, not filtered out later. */
const MAX_OP_PAYLOAD = 4_500_000;

function appendOp(db: Db, kind: OpKind, noteId: string, payload: Record<string, unknown>, created = Date.now()): Op {
  const serialized = JSON.stringify(payload);
  if (serialized.length > MAX_OP_PAYLOAD) throw new Error('this change is too large to sync (over 4 MB)');
  const device = deviceId(db);
  const lamport = Number(meta(db, 'lamport') ?? '0') + 1;
  setMetaValue(db, 'lamport', String(lamport));

  const op: Op = { id: crypto.randomUUID(), device, kind, note_id: noteId, lamport, created, payload };
  db.run('INSERT INTO op(id, device, kind, note_id, payload, lamport, created, pushed) VALUES(?,?,?,?,?,?,?,0)', [
    op.id,
    device,
    kind,
    noteId,
    serialized,
    lamport,
    created,
  ]);
  applyOp(db, op);
  return op;
}

/** The kinds this client applies, in the order the kinds stamp in `meta` names them. Anything
 *  else came from a newer client (design/002). */
export const KINDS = ['note_snapshot', 'note_delta'];

/** The single materialisation entry point: local writes and pulled ops both land here. */
export function applyOp(db: Db, op: Op): void {
  if (op.kind === 'note_snapshot') applySnapshot(db, op);
  else if (op.kind === 'note_delta') applyDelta(db, op);
  else throw new Error(`unknown op kind ${op.kind}`);
}

/** Applies a whole pulled page in one transaction: one commit per batch, not per op. */
export function applyRemoteOps(db: Db, ops: Op[], kinds: readonly string[] = KINDS): number {
  return tx(db, () => ops.reduce((applied, op) => (applyRemoteOp(db, op, kinds) ? applied + 1 : applied), 0));
}

/** Apply an op that came from elsewhere: store it in the log, materialise it, all in one place. */
export function applyRemoteOp(db: Db, op: Op, kinds: readonly string[] = KINDS): boolean {
  // The local clock must pass the remote one, or the next local write loses the tie-break.
  if (op.lamport > Number(meta(db, 'lamport') ?? '0')) setMetaValue(db, 'lamport', String(op.lamport));
  // A kind from a newer client: skip it, and deliberately not through the log, so this device
  // applies it once it knows the kind (after an upgrade, or a repair that re-pulls the log).
  if (!kinds.includes(op.kind)) return false;
  // Already in the log: this device wrote it (a pull that started behind its own writes hands it
  // back) or an earlier pull stored it.
  if (db.get('SELECT 1 FROM op WHERE id = ?', [op.id])) return false;
  try {
    applyOp(db, op);
  } catch (err) {
    // shortcut: one op that cannot apply (a delta whose parent never arrived) must not roll back
    // the page and pin the cursor; it stays out of the log so a repair retries it once it can
    console.warn('skipped an op that failed to apply', op.kind, op.note_id, err);
    return false;
  }
  // `pushed = 1`: the account this came from already holds it. The log is the account's, so an
  // account switch (`resetSync`) turns it into an outbox and the history follows the device.
  db.run('INSERT INTO op(id, device, kind, note_id, payload, lamport, created, pushed) VALUES(?,?,?,?,?,?,?,1)', [
    op.id,
    op.device,
    op.kind,
    op.note_id,
    JSON.stringify(op.payload),
    op.lamport,
    op.created,
  ]);
  return true;
}

/**
 * The payload whose op writes a whole version. `in` is the container stated on the op; absent for
 * a top-level note, never inherited from the first version.
 */
type BodyPayload = {
  note_id?: string;
  version_id: string;
  parent_version_id: string | null;
  in?: string;
  body: string;
};

function applySnapshot(db: Db, op: Op): void {
  writeBodyVersion(db, op, (op.payload as unknown as BodyPayload).body, 0);
}

/**
 * A delta rebuilds the parent's stored body through the one interpreter, then must hash to exactly
 * the body it claims. Any failure throws before a write, so the op stays out of the log and a
 * repair retries it.
 */
function applyDelta(db: Db, op: Op): void {
  const { parent_version_id, ops, hash } = op.payload as {
    parent_version_id: string | null;
    ops: unknown;
    hash: string;
  };
  if (typeof parent_version_id !== 'string' || !parent_version_id) throw new Error('delta without a parent');
  if (!Array.isArray(ops)) throw new Error('delta ops must be an array');
  const parent = db.get<{ body: string; depth: number }>(
    'SELECT body, depth FROM version WHERE id = ? AND note_id = ?',
    [parent_version_id, op.note_id],
  );
  if (!parent) throw new Error(`delta parent ${parent_version_id} not found`);
  const body = applyOps(parent.body, ops);
  if (deltaHash(body) !== hash) throw new Error('delta hash mismatch');
  writeBodyVersion(db, op, body, parent.depth + 1);
}

/** The version row and the note update a body write shares, whether it arrived whole or as a delta. */
function writeBodyVersion(db: Db, op: Op, body: string, depth: number): void {
  const { version_id, parent_version_id } = op.payload as unknown as BodyPayload;
  const stated = op.payload.in;
  const container = typeof stated === 'string' && stated ? stated : null;

  const row = db.get<Note>('SELECT * FROM note WHERE id = ?', [op.note_id]);
  const oldContainer = row?.container ?? null;
  const placed = safeContainer(db, op.note_id, container);
  let head = false;
  if (!row) {
    // A version is what creates the note: the note row must exist before the version FK points at it.
    db.run(
      `INSERT INTO note(id, container, title, body, done, deleted, created, created_lamport, created_device, updated, lamport, device)
       VALUES(?,?,?,?,0,0,?,?,?,?,?,?)`,
      [op.note_id, placed, titleFromBody(body), body, typeof op.payload.created === 'number' ? op.payload.created : op.created, op.lamport, op.device, op.created, op.lamport, op.device],
    );
    head = true;
  } else if (beats(stampOf(op), { l: row.lamport, d: row.device })) {
    db.run('UPDATE note SET body = ?, title = ?, container = ?, updated = ?, lamport = ?, device = ? WHERE id = ?', [
      body,
      titleFromBody(body),
      placed,
      op.created,
      op.lamport,
      op.device,
      op.note_id,
    ]);
    head = true;
  }

  db.run(
    'INSERT OR IGNORE INTO version(id, note_id, parent_id, body, container, depth, lamport, device, created) VALUES(?,?,?,?,?,?,?,?,?)',
    [version_id, op.note_id, parent_version_id, body, container, depth, op.lamport, op.device, op.created],
  );
  if (head) {
    writeMetadata(db, op.note_id, body);
    // The rank key is derived, never an op: the note by its own write, its container by the child,
    // and the container it left behind by a move.
    rankNote(db, op.note_id);
    rankNote(db, placed ?? '');
    if (oldContainer && oldContainer !== placed) rankNote(db, oldContainer);
  }
}

/**
 * Refuses a container that would make a loop: walking up from it and reaching this note means the
 * item would be unreachable, so it is treated as top-level (design/002). A missing container is
 * kept — its item shows as top-level until the container arrives, then links up.
 */
function safeContainer(db: Db, noteId: string, container: string | null): string | null {
  if (!container) return null;
  const seen = new Set([noteId]);
  let at: string | null = container;
  while (at) {
    if (seen.has(at)) return null;
    seen.add(at);
    const parent: { container: string | null } | undefined = db.get('SELECT container FROM note WHERE id = ?', [at]);
    if (!parent) return container;
    at = parent.container;
  }
  return container;
}

// ---------------------------------------------------------------- tags and inherited state

/**
 * `note_tag` and `note_alias` are indexes over the metadata line, never a second source of truth:
 * the line is the input and deleting it drops the tags/aliases. Both paths that write a body call
 * this, so a snapshot pulled from another device re-derives exactly like a local save. The
 * effective `done`/`deleted` then cascade down the container chain; nothing inherited is ever
 * written to a body or an op.
 */
function writeMetadata(db: Db, noteId: string, body: string): void {
  const { tags, aliases } = metadataOfLastLine(body);
  db.run('DELETE FROM note_tag WHERE note_id = ?', [noteId]);
  db.run('DELETE FROM note_alias WHERE note_id = ?', [noteId]);
  for (const name of tags) {
    db.run('INSERT INTO tag(name) VALUES(?) ON CONFLICT(name) DO NOTHING', [name]);
    db.run('INSERT INTO note_tag(note_id, name) VALUES(?, ?) ON CONFLICT DO NOTHING', [noteId, name]);
  }
  for (const name of aliases) {
    db.run('INSERT INTO note_alias(note_id, name) VALUES(?, ?) ON CONFLICT DO NOTHING', [noteId, name]);
  }
  // The cascade runs first: the purge reads `note.done`/`note.deleted`, which recomputeState has
  // not updated until it runs. `tag` lists the palette, so a name no live note carries leaves with
  // the last one that dropped it (`note_tag_name` keeps this a lookup, not a scan).
  recomputeState(db, noteId, new Set());
  db.run(
    'DELETE FROM tag WHERE NOT EXISTS (SELECT 1 FROM note_tag t WHERE t.name = tag.name AND EXISTS (SELECT 1 FROM note n WHERE n.id = t.note_id AND n.done = 0 AND n.deleted = 0))',
  );
}

/** Effective done/deleted = own reserved tag or any ancestor's effective state, then the children. */
function recomputeState(db: Db, noteId: string, seen: Set<string>): void {
  if (seen.has(noteId)) return;
  seen.add(noteId);
  const ownDone = db.get('SELECT 1 FROM note_tag WHERE note_id = ? AND name = ?', [noteId, 'done']) ? 1 : 0;
  const ownDeleted = db.get('SELECT 1 FROM note_tag WHERE note_id = ? AND name = ?', [noteId, 'deleted']) ? 1 : 0;
  const row = db.get<{ container: string | null }>('SELECT container FROM note WHERE id = ?', [noteId]);
  let inhDone = 0;
  let inhDeleted = 0;
  if (row?.container) {
    const parent = db.get<{ done: number; deleted: number }>('SELECT done, deleted FROM note WHERE id = ?', [row.container]);
    if (parent) {
      inhDone = parent.done;
      inhDeleted = parent.deleted;
    }
  }
  db.run('UPDATE note SET done = ?, deleted = ? WHERE id = ?', [ownDone || inhDone, ownDeleted || inhDeleted, noteId]);
  for (const child of db.all<{ id: string }>('SELECT id FROM note WHERE container = ?', [noteId])) {
    recomputeState(db, child.id, seen);
  }
}

/** Latest `updated` among a note's live direct children, 0 when it has none. */
function liveChildMax(db: Db, id: string): number {
  return db.get<{ m: number | null }>('SELECT max(updated) AS m FROM note WHERE container = ? AND deleted = 0', [id])?.m ?? 0;
}

/** Recompute a note's rank key: its own `updated`, or its newest live child's when that is later. */
function rankNote(db: Db, id: string): void {
  if (!id) return;
  db.run('UPDATE note SET rank_updated = max(updated, ?) WHERE id = ?', [liveChildMax(db, id), id]);
}

// ---------------------------------------------------------------- local writes

/** A new note: existence is a version, and this is its first. No container unless one is given. */
export function createNote(db: Db, body = '', container?: string): string {
  body = resolveShorthands(body, localDay());
  const id = crypto.randomUUID();
  return tx(db, () => {
    appendOp(db, 'note_snapshot', id, { note_id: id, version_id: crypto.randomUUID(), parent_version_id: null, ...(container ? { in: container } : {}), body });
    return id;
  });
}

/**
 * The one-off migration path: a whole note as one snapshot, in one transaction, with the dates the
 * old system had. Every note gets a fresh id, so an imported note is an ordinary note — which also
 * means importing the same file twice adds it twice.
 */
export function importNotes(db: Db, notes: ImportedNote[]): number {
  return tx(db, () => {
    for (const note of notes) {
      const id = crypto.randomUUID();
      appendOp(
        db,
        'note_snapshot',
        id,
        { note_id: id, version_id: crypto.randomUUID(), parent_version_id: null, body: note.body, created: note.createdAt },
        note.modifiedAt,
      );
    }
    return notes.length;
  });
}

/** Writes a body version. Creates the note (top-level) when it does not exist. */
export function saveBody(db: Db, noteId: string, body: string): boolean {
  return tx(db, () => {
    // Relative dates are frozen into the body before the op is built, so every device stores the
    // same absolute tag and a pulled body (which never reaches here) is never re-resolved.
    body = resolveShorthands(body, localDay());
    const note = db.get<Note>('SELECT * FROM note WHERE id = ?', [noteId]);
    if (!note) {
      appendOp(db, 'note_snapshot', noteId, { note_id: noteId, version_id: crypto.randomUUID(), parent_version_id: null, body });
      return true;
    }
    if (note.body === body) return false;
    const parentId = headVersionId(db, noteId);
    const parent = parentId
      ? db.get<{ body: string; depth: number }>('SELECT body, depth FROM version WHERE id = ?', [parentId])
      : undefined;
    // Diff against the stored parent, never the editor's copy: if they disagree, fall back to a
    // snapshot rather than write a delta from a body that is not the one being extended.
    const ops = parent && parent.body === note.body ? writeDelta(parent.body, body, parent.depth) : null;
    const base = { note_id: noteId, version_id: crypto.randomUUID(), parent_version_id: parentId };
    const container = note.container ? { in: note.container } : {};
    if (ops) {
      appendOp(db, 'note_delta', noteId, { ...base, ...container, ops, hash: deltaHash(body) });
    } else {
      appendOp(db, 'note_snapshot', noteId, { ...base, ...container, body });
    }
    return true;
  });
}

/** A new item: a note whose first version names its container. The container must exist. */
export function addItem(db: Db, containerId: string, text: string, itemId: string = crypto.randomUUID()): string {
  text = resolveShorthands(text, localDay());
  tx(db, () => {
    const container = db.get('SELECT 1 FROM note WHERE id = ?', [containerId]);
    if (!container) throw new Error(`container ${containerId} has no version`);
    appendOp(db, 'note_snapshot', itemId, {
      note_id: itemId,
      version_id: crypto.randomUUID(),
      parent_version_id: null,
      in: containerId,
      body: text,
    });
  });
  return itemId;
}

/** Checking off writes a version of the *item*: one op, no container touched. */
export function toggleItem(db: Db, itemId: string): void {
  const note = mustNote(db, itemId);
  const tags = tagsOfLastLine(note.body);
  saveBody(db, itemId, tags.includes('done') ? removeTag(note.body, 'done') : addTag(note.body, 'done'));
}

/** Un-check every live item under a container, down the whole chain — the "unselect all" of a
 *  reused list. Only an item that carries `#done` itself is written; an inherited one follows its
 *  container. Returns whether anything was written, so a no-op does not ping every tab. */
export function clearDone(db: Db, containerId: string): boolean {
  // `UNION` (not `ALL`) discards a repeat, so a malformed container loop cannot recurse forever.
  const items = db.all<{ id: string; body: string }>(
    `WITH RECURSIVE tree(id) AS (
       SELECT id FROM note WHERE container = ? AND deleted = 0
       UNION
       SELECT n.id FROM note n JOIN tree t ON n.container = t.id WHERE n.deleted = 0
     )
     SELECT n.id, n.body FROM note n JOIN tree t ON n.id = t.id`,
    [containerId],
  );
  let changed = false;
  for (const item of items) {
    if (!tagsOfLastLine(item.body).includes('done')) continue;
    saveBody(db, item.id, removeTag(item.body, 'done'));
    changed = true;
  }
  return changed;
}

/** Removing an item writes its own tombstone tag; `restore` takes it back off. */
export function removeItem(db: Db, itemId: string): void {
  saveBody(db, itemId, addTag(mustNote(db, itemId).body, 'deleted'));
}

export function restoreNote(db: Db, noteId: string): void {
  saveBody(db, noteId, removeTag(mustNote(db, noteId).body, 'deleted'));
}

/** An item row edits only its first line; every other line (and the tag line) is preserved. */
export function setItemText(db: Db, itemId: string, text: string): void {
  const note = mustNote(db, itemId);
  if (!text.trim()) return removeItem(db, itemId);
  if (note.body.split('\n')[0] === text) return;
  const lines = note.body.split('\n');
  lines[0] = text;
  saveBody(db, itemId, lines.join('\n'));
}

function mustNote(db: Db, noteId: string): Note {
  const note = db.get<Note>('SELECT * FROM note WHERE id = ?', [noteId]);
  if (!note) throw new Error(`unknown note ${noteId}`);
  return note;
}

// ---------------------------------------------------------------- export / import

/** Every live top-level note with its live items, oldest first: the markdown export's one read. */
export function exportNotes(db: Db): ExportNote[] {
  const notes = db.all<Note>(`SELECT n.* FROM note n WHERE n.deleted = 0 AND ${TOP_LEVEL} ORDER BY n.created, n.id`);
  const items = db.all<Note & { container: string }>('SELECT * FROM note WHERE container IS NOT NULL AND deleted = 0 ORDER BY container, created_lamport, created_device, id');
  const byNote = new Map<string, Note[]>();
  for (const item of items) {
    const list = byNote.get(item.container);
    if (list) list.push(item);
    else byNote.set(item.container, [item]);
  }
  // A note carries its whole subtree, deepest items included, so the export can nest them.
  const subtree = (id: string): Note[] => (byNote.get(id) ?? []).flatMap((item) => [item, ...subtree(item.id)]);
  return notes.map((note) => ({ ...note, items: subtree(note.id) }));
}

/**
 * The whole op log, in insertion order. Insertion order is the causal order — a delta is never
 * ahead of its parent — and it is what a restore replays; `lamport` does not order it.
 */
export function exportOps(db: Db): Op[] {
  if (skippedOps(db)) throw new Error('sync is incomplete: re-pull the log and resolve skipped ops before exporting');
  return db
    .all<{ id: string; device: string; kind: OpKind; note_id: string; payload: string; lamport: number; created: number }>(
      'SELECT id, device, kind, note_id, payload, lamport, created FROM op ORDER BY rowid',
    )
    .map((row) => ({ ...row, payload: JSON.parse(row.payload) as Record<string, unknown> }));
}

/**
 * Restores a log exported by `exportOps`. Idempotent: an op already in the log is merged, not
 * applied again. Imported ops are stored unpushed, so the whole restored history can be pushed into
 * a new account. A newer kind or an op that cannot apply aborts the batch rather than dropping it.
 */
export function importAccount(
  db: Db,
  ops: Op[],
  kinds: readonly string[] = KINDS,
): { applied: number; merged: number } {
  return tx(db, () => {
    const newer = ops.find((op) => !kinds.includes(op.kind));
    if (newer) throw new Error(`operation ${newer.id} needs a newer Varia; nothing was imported from this batch`);
    let applied = 0;
    let merged = 0;
    for (const op of ops) {
      if (db.get('SELECT 1 FROM op WHERE id = ?', [op.id])) {
        merged += 1;
        continue;
      }
      if (op.lamport > Number(meta(db, 'lamport') ?? '0')) setMetaValue(db, 'lamport', String(op.lamport));
      try {
        applyOp(db, op);
      } catch (err) {
        throw new Error(`operation ${op.id} could not be applied; the export is damaged or incomplete`, { cause: err });
      }
      db.run('INSERT INTO op(id, device, kind, note_id, payload, lamport, created, pushed) VALUES(?,?,?,?,?,?,?,0)', [
        op.id,
        op.device,
        op.kind,
        op.note_id,
        JSON.stringify(op.payload),
        op.lamport,
        op.created,
      ]);
      applied += 1;
    }
    return { applied, merged };
  });
}

// ---------------------------------------------------------------- reads

export function getNote(db: Db, noteId: string): Note | undefined {
  return db.get<Note>('SELECT * FROM note WHERE id = ?', [noteId]);
}

/** The tag operators a filter carries: `tags` is the current form, `tag` the older single one. */
function filterTags(filter: NoteFilter): string[] {
  return [...(filter.tags ?? []), ...(filter.tag ? [filter.tag] : [])];
}

/** A name as a LIKE prefix. `%` and `_` are literal: a name can contain `_`, and `%` can be typed. */
function likePrefix(name: string): string {
  return `${name.replace(/[\\%_]/g, '\\$&')}%`;
}

/** Matches a note_tag name that starts with a tag, with no wildcard surprises. */
const TAG_PREFIX = "t.name LIKE ? ESCAPE '\\'";

/** The tag clauses a filter means: `done`/`deleted` pick the reserved visibility, every tag is a
 *  prefix match (own or inherited), and no tag at all hides done and deleted as usual. */
function tagWhere(tags: string[]): { clause: string[]; params: unknown[] } {
  const clause: string[] = [];
  const params: unknown[] = [];
  if (tags.includes('done')) clause.push('n.done = 1');
  else if (tags.includes('deleted')) clause.push('n.deleted = 1');
  else clause.push('n.done = 0', 'n.deleted = 0');
  for (const tag of tags) {
    // `done`/`deleted` are the derived columns' job; an inherited item carries no such tag row.
    if (tag === 'done' || tag === 'deleted') continue;
    clause.push(`EXISTS(SELECT 1 FROM note_tag t WHERE t.note_id = n.id AND ${TAG_PREFIX})`);
    params.push(likePrefix(tag));
  }
  return { clause, params };
}

/** The one place a query's words become an FTS match: every word a prefix, all required. */
function queryTerms(filter: NoteFilter): string[] {
  return (filter.q ?? '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The FTS predicate and its param, or nothing when the query has no words. */
function ftsWhere(terms: string[]): { clause: string[]; params: unknown[] } {
  if (!terms.length) return { clause: [], params: [] };
  // A subquery, not a join: the outer read stays on its own index and applies the match as a
  // filter, so it can stop at the limit instead of materialising every match first.
  return {
    clause: ['n.rowid IN (SELECT rowid FROM note_fts WHERE note_fts MATCH ?)'],
    params: [terms.map((term) => `"${term}"*`).join(' AND ')],
  };
}

/** Shared by the list and the count, so a filter cannot mean two different things. */
function noteWhere(filter: NoteFilter): { from: string; clause: string; params: unknown[]; terms: string[] } {
  const tags = filterTags(filter);
  const tag = tagWhere(tags);
  const terms = queryTerms(filter);
  const fts = ftsWhere(terms);
  const where = [...tag.clause];
  // The note list is top-level only; a tag stream shows an item when it carries the tag itself.
  if (!tags.length) where.push(TOP_LEVEL);
  where.push(...fts.clause);
  return {
    from: 'note n',
    clause: where.join(' AND '),
    params: [...tag.params, ...fts.params],
    terms,
  };
}

/** One statement, shared with the debug probe, so the probe times and explains what a search runs. */
function searchQuery(filter: NoteFilter): { from: string; where: string; params: unknown[]; terms: string[] } {
  const tags = filterTags(filter);
  const tag = tagWhere(tags);
  const terms = queryTerms(filter);
  const fts = ftsWhere(terms);
  const where = [...tag.clause, ...fts.clause];
  if (filter.section === 'items') where.push(IS_ITEM);
  else if (filter.section === 'top') where.push(TOP_LEVEL);
  return {
    terms,
    from: 'note n',
    params: [...tag.params, ...fts.params],
    where: where.join(' AND '),
  };
}

/**
 * The palette's query: an FTS5 match of one prefixed term per word in the note's own document.
 * `detail=none` has no positions, so a term is a single token and never a phrase. No terms at all
 * is the picker's "everything". An item's hit carries its container, so a row can draw `a › b`.
 */
export function searchNotes(db: Db, filter: NoteFilter = {}): SearchPage {
  const { from, where, params } = searchQuery(filter);
  // A title match ranks above the rest, and both keep the newest-first order. The `instr` is a
  // plain substring, so a title can match where FTS would not; the FTS join still bounds the set.
  const boost = filter.title ? '(instr(lower(n.title), lower(?)) > 0) DESC, ' : '';
  const order = filter.title ? [filter.title] : [];
  return {
    hits: db.all<SearchHit>(
      `SELECT n.id, n.container, (SELECT c.title FROM note c WHERE c.id = n.container) AS container_title,
              n.title, n.updated, n.rank_updated,
              EXISTS(SELECT 1 FROM note i WHERE i.container = n.id AND i.deleted = 0) AS has_children
         FROM ${from} WHERE ${where} ORDER BY ${boost}n.rank_updated DESC, n.id DESC${filter.limit ? ' LIMIT ?' : ''}`,
      filter.limit ? [...params, ...order, filter.limit] : [...params, ...order],
    ),
    total: db.get<{ n: number }>(`SELECT count(*) AS n FROM ${from} WHERE ${where}`, params)?.n ?? 0,
  };
}

export function listNotes(db: Db, filter: NoteFilter = {}): NoteSummary[] {
  const { from, clause, params } = noteWhere(filter);
  const tags = filterTags(filter);
  const ownTag = tags.length
    ? `EXISTS(SELECT 1 FROM note_tag t WHERE t.note_id = n.id AND ${TAG_PREFIX})`
    : '1';
  const ownParams = tags.length ? [likePrefix(tags[0])] : [];
  return db.all<NoteSummary>(
    `SELECT n.*,
       (SELECT count(*) FROM note i WHERE i.container = n.id AND i.deleted = 0 AND i.done = 0) AS open_items,
       (SELECT count(*) FROM note i WHERE i.container = n.id AND i.deleted = 0) AS item_count,
       (SELECT count(*) FROM note i WHERE i.container = n.id AND i.deleted = 0) AS child_count,
       ${ownTag} AS own_tag
     FROM ${from} WHERE ${clause} ORDER BY ${
       filter.sort === 'created' ? 'n.created DESC, n.id DESC' : 'n.rank_updated DESC, n.id DESC'
     }${filter.limit ? ' LIMIT ?' : ''}`,
    filter.limit ? [...ownParams, ...params, filter.limit] : [...ownParams, ...params],
  );
}

export function countNotes(db: Db, filter: NoteFilter = {}): number {
  const { from, clause, params } = noteWhere(filter);
  return db.get<{ n: number }>(`SELECT count(*) AS n FROM ${from} WHERE ${clause}`, params)?.n ?? 0;
}

/** Alias names carried by a note's current head, sorted. */
export function aliasesOf(db: Db, noteId: string): string[] {
  return db.all<{ name: string }>('SELECT name FROM note_alias WHERE note_id = ? ORDER BY name', [noteId]).map(
    (a) => a.name,
  );
}

/** Ids of notes carrying an alias, newest first; done, deleted and item notes are included. */
export function notesForAlias(db: Db, name: string, limit?: number): string[] {
  const rows = db.all<{ id: string }>(
    `SELECT n.id FROM note n JOIN note_alias a ON a.note_id = n.id
       WHERE a.name = ? ORDER BY n.created DESC, n.id DESC${limit ? ' LIMIT ?' : ''}`,
    limit ? [name, limit] : [name],
  );
  return rows.map((row) => row.id);
}

/** Named places matching a prefix from two characters; one row per alias, all target states. */
export function places(db: Db, q: string): PlaceHit[] {
  const prefix = q.trim().toLowerCase();
  if (prefix.length < 2) return [];
  return db.all<PlaceHit>(
    `SELECT name, count(*) AS count FROM note_alias
       WHERE name LIKE ? ESCAPE '\\' GROUP BY name ORDER BY name`,
    [likePrefix(prefix)],
  );
}

/** One random live top-level note, or none on an empty database. Uniform over the same set the
 *  list shows, so an item is never picked and a done or deleted note is never surfaced.
 *  shortcut: ORDER BY RANDOM() scans the note table, fine for thousands; a count + offset pick
 *  if it ever gets large. */
export function randomNote(db: Db, tags: string[] = []): string | undefined {
  const { from, where, params } = searchQuery({ tags, section: 'top' });
  return db.get<{ id: string }>(`SELECT n.id FROM ${from} WHERE ${where} ORDER BY RANDOM() LIMIT 1`, params)?.id;
}

/**
 * An item list: a container's live notes, ordered by creation (first version, lamport then device,
 * id last), never a manual position. `showDone` includes items carrying done.
 */
export function items(db: Db, containerId: string, showDone = false): (Note & { child_count: number })[] {
  return itemsIn(db, [containerId], showDone);
}

/** Live items in any of `ids`, each with its direct child count, ordered by container then creation. */
function itemsIn(db: Db, ids: string[], showDone: boolean): (Note & { child_count: number })[] {
  if (!ids.length) return [];
  const holes = ids.map(() => '?').join(',');
  return db.all<Note & { child_count: number }>(
    `SELECT n.*, (SELECT count(*) FROM note i WHERE i.container = n.id AND i.deleted = 0) AS child_count
       FROM note n WHERE n.container IN (${holes}) AND n.deleted = 0 ${showDone ? '' : 'AND n.done = 0'}
     ORDER BY n.container, n.created_lamport, n.created_device, n.id`,
    ids,
  );
}

/**
 * The item trees of notes, two levels deep (design/004): their items and those items' items. The
 * view renders both inline; a grandchild with children of its own keeps its marker. One read, not
 * one per parent. `itemTrees` serves a view that draws several notes at once, like the tag stream.
 */
export function itemTree(
  db: Db,
  containerId: string,
  showDone = false,
): { items: (Note & { child_count: number })[]; children: (Note & { child_count: number })[] } {
  return itemTrees(db, [containerId], showDone);
}

export function itemTrees(
  db: Db,
  containerIds: string[],
  showDone = false,
): { items: (Note & { child_count: number })[]; children: (Note & { child_count: number })[] } {
  const direct = itemsIn(db, containerIds, showDone);
  const parents = direct.filter((item) => item.child_count > 0).map((item) => item.id);
  return { items: direct, children: itemsIn(db, parents, showDone) };
}

export function versions(db: Db, noteId: string): VersionMeta[] {
  return db.all<VersionMeta>(
    `SELECT id, parent_id, container, lamport, device, created
       FROM version WHERE note_id = ? ORDER BY lamport DESC, device DESC`,
    [noteId],
  );
}

/** One version and the body it was written from, in one read: the history pane's diff needs both. */
export function versionPair(db: Db, noteId: string, versionId: string): VersionPair | undefined {
  const row = db.get<{ body: string; parent_id: string | null }>(
    'SELECT body, parent_id FROM version WHERE id = ? AND note_id = ?',
    [versionId, noteId],
  );
  if (!row) return undefined;
  const parent = row.parent_id ? db.get<{ body: string }>('SELECT body FROM version WHERE id = ?', [row.parent_id]) : undefined;
  return { body: row.body, parentBody: parent?.body ?? null };
}

/** Leaves of the version tree: versions nobody points at. More than one means a divergent head. */
export function heads(db: Db, noteId: string): VersionHead[] {
  return db.all<VersionHead>(
    `SELECT v.id, v.container, v.lamport, v.device, v.created FROM version v WHERE v.note_id = ?
       AND NOT EXISTS (SELECT 1 FROM version c WHERE c.parent_id = v.id)
     ORDER BY v.lamport DESC, v.device DESC`,
    [noteId],
  );
}

function headVersionId(db: Db, noteId: string): string | null {
  const head = db.get<{ id: string }>(
    `SELECT v.id FROM version v WHERE v.note_id = ?
       AND NOT EXISTS (SELECT 1 FROM version c WHERE c.parent_id = v.id)
     ORDER BY v.lamport DESC, v.device DESC LIMIT 1`,
    [noteId],
  );
  return head?.id ?? null;
}

export function tags(db: Db): string[] {
  return db.all<{ name: string }>('SELECT name FROM tag ORDER BY name').map((t) => t.name);
}

export function tagsOf(db: Db, noteId: string): string[] {
  return db.all<{ name: string }>('SELECT name FROM note_tag WHERE note_id = ? ORDER BY name', [noteId]).map(
    (t) => t.name,
  );
}

/**
 * The due list: every live note — item or not — whose metadata line carries a `#YYYY-MM-DD` on or
 * before `today` (the device's local day), earliest first, one row per date. A due date is an
 * ordinary tag too, so this reads `note_tag`; no table and no backfill of its own. The name range
 * rides the `note_tag_name` index and the GLOB narrows it to the date shape; `isDueDate` then drops
 * what only looks like a day (`2026-02-30`).
 */
export function dueNotes(db: Db, today: string): DueNote[] {
  return db
    .all<DueNote>(
      `SELECT n.id, n.container, n.title, t.name AS due
         FROM note_tag t JOIN note n ON n.id = t.note_id
        WHERE n.done = 0 AND n.deleted = 0
          AND t.name BETWEEN '0000-01-01' AND ?
          AND t.name GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
        ORDER BY t.name, n.id`,
      [today],
    )
    .filter((row) => isDueDate(row.due));
}

export function unpushed(db: Db, limit = 500): Op[] {
  return db
    .all<{ id: string; device: string; kind: OpKind; note_id: string; payload: string; lamport: number; created: number }>(
      // Insert order is the causal order: a version is appended after its parent, so a delta can
      // never be hoisted ahead of the body it extends. A clock stepped backwards cannot reorder it.
      'SELECT * FROM op WHERE pushed = 0 ORDER BY rowid LIMIT ?',
      [limit],
    )
    .map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
}

/** Ops per local calendar day, straight from the op log's wall-clock timestamps. */
export function activity(db: Db): ActivityDay[] {
  return db.all<ActivityDay>(
    `SELECT strftime('%Y-%m-%d', created / 1000, 'unixepoch', 'localtime') AS day, count(*) AS count
       FROM op GROUP BY day ORDER BY day`,
  );
}

// ---------------------------------------------------------------- debug reads

/** Whitelisted, read-only: the debug overlay never gets arbitrary SQL. */
const DEBUG_TABLES = ['note', 'version', 'tag', 'note_tag', 'note_alias', 'op', 'skipped_op', 'sync_state', 'meta'] as const;

const DEBUG_ORDER: Record<string, string> = {
  note: 'updated DESC',
  version: 'lamport DESC, device DESC',
  op: 'created DESC, rowid DESC',
};

export type DebugTable = { name: string; count: number };
export type DebugPage = { columns: string[]; rows: Record<string, unknown>[]; total: number };

export function debugTables(db: Db): DebugTable[] {
  return DEBUG_TABLES.map((name) => ({
    name,
    count: db.get<{ n: number }>(`SELECT count(*) AS n FROM ${name}`)?.n ?? 0,
  }));
}

export function debugRows(db: Db, table: string, offset = 0, limit = 100): DebugPage {
  if (!DEBUG_TABLES.includes(table as (typeof DEBUG_TABLES)[number])) throw new Error(`unknown table ${table}`);
  const order = DEBUG_ORDER[table] ?? 'rowid';
  const columns = db
    .all<{ name: string }>('SELECT name FROM pragma_table_info(?)', [table])
    .map((c) => c.name);
  const rows = db.all<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY ${order} LIMIT ? OFFSET ?`, [
    limit,
    offset,
  ]);
  const total = db.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)?.n ?? 0;
  return { columns, rows, total };
}

/**
 * Is the index there, is the query using it, and what does it cost? Counts are read always; the
 * plan, the hits and the timing only once there is something to match, since a query without terms
 * is the plain listing and says nothing about the index.
 */
export function debugSearch(db: Db, filter: NoteFilter = {}): DebugSearch {
  const count = (sql: string) => db.get<{ n: number }>(sql)?.n ?? 0;
  const { from, where, params, terms } = searchQuery(filter);
  const sql = `SELECT n.id, n.title, n.updated FROM ${from} WHERE ${where} ORDER BY n.rank_updated DESC, n.id DESC`;
  if (!terms.length) {
    return {
      notes: count('SELECT count(*) AS n FROM note'),
      indexed: count('SELECT count(*) AS n FROM note_fts'),
      duplicates: count('SELECT count(*) AS n FROM (SELECT rowid FROM note_fts GROUP BY rowid HAVING count(*) > 1)'),
      hits: null,
      ms: null,
      plan: [],
    };
  }
  const started = performance.now();
  const hits = db.all(sql, params).length;
  return {
    notes: count('SELECT count(*) AS n FROM note'),
    indexed: count('SELECT count(*) AS n FROM note_fts'),
    duplicates: count('SELECT count(*) AS n FROM (SELECT rowid FROM note_fts GROUP BY rowid HAVING count(*) > 1)'),
    hits,
    ms: Math.round((performance.now() - started) * 10) / 10,
    plan: db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params).map((row) => row.detail),
  };
}

/**
 * The pull cursor, bound to the account it was pulled under. With `kinds` — what every sync
 * passes — this is also the one repair a client upgrade performs by itself: a skipped op (a
 * kind this client did not know, or one that failed to apply) is never stored and the cursor
 * moves past it, so a re-pull is the only thing that ever sees it again. When this client knows
 * kinds the stamp does not name, the position is forgotten in the same transaction that reads
 * it, so another tab's page cannot land over the reset before this pull starts.
 */
export function syncCursor(db: Db, account: string, kinds?: readonly string[]): number {
  const read = () => (meta(db, 'cursor_account') === account ? Number(meta(db, 'cursor') ?? '0') : 0);
  if (!kinds) return read();
  const stored = meta(db, 'kinds');
  const current = kinds.join(',');
  const upgrade =
    stored === undefined || (stored !== current && stored.split(',').filter(Boolean).every((kind) => kinds.includes(kind)));
  if (!upgrade) return read();
  // shortcut: a crash mid-re-pull, after another tab re-raised the cursor above it, loses this
  // repair; the panel's re-pull remains the backstop for that window
  return tx(db, () => {
    setMetaValue(db, 'kinds', current);
    setMetaValue(db, 'cursor', '0');
    return 0;
  });
}

/**
 * Forgets the sync account without touching a single note: the log becomes the outbox again, so the
 * whole local history can be pushed to a new account.
 */
export function resetSync(db: Db): void {
  tx(db, () => {
    // Quarantine belongs to the account being left; the applied local log is what moves accounts.
    db.run('DELETE FROM skipped_op');
    db.run('UPDATE op SET pushed = 0');
    setMetaValue(db, 'cursor', '0');
    setMetaValue(db, 'cursor_account', '');
  });
}

/**
 * Deletes every note and its whole history, keeping the device id: the same installation, emptied.
 * The server's log is untouched, so agreeing to sync the account again brings it all back.
 */
export function purge(db: Db): void {
  tx(db, () => {
    for (const table of ['version', 'note_tag', 'note_alias', 'tag', 'op', 'skipped_op', 'sync_state', 'note']) {
      db.run(`DELETE FROM ${table}`);
    }
    setMetaValue(db, 'cursor', '0');
    setMetaValue(db, 'cursor_account', '');
  });
}

/**
 * Forgets the pull position of one account, keeping every op and its pushed flag: the next sync
 * re-pulls the whole log, which fills any hole a skipped op left behind. Applying is idempotent.
 */
export function resetCursor(db: Db, account: string): void {
  tx(db, () => {
    if (meta(db, 'cursor_account') !== account) return;
    setMetaValue(db, 'cursor', '0');
  });
}

export function applyRemotePage(
  db: Db,
  ops: Op[],
  cursor: number,
  account: string,
  kinds: readonly string[] = KINDS,
  failed: WireOp[] = [],
  received: WireOp[] = [],
): number {
  return tx(db, () => {
    // A redelivery clears an earlier failure only when the op now decrypts and applies.
    for (const wire of received) db.run('DELETE FROM skipped_op WHERE account = ? AND id = ?', [account, wire.id]);
    const wires = new Map(received.map((wire) => [wire.id, wire]));
    let applied = 0;
    for (const op of ops) {
      if (applyRemoteOp(db, op, kinds)) applied += 1;
      else if (!db.get('SELECT 1 FROM op WHERE id = ?', [op.id]) && wires.has(op.id)) {
        quarantine(db, account, wires.get(op.id)!);
      }
    }
    for (const wire of failed) quarantine(db, account, wire);
    setMetaValue(db, 'cursor', String(Math.max(cursor, syncCursor(db, account))));
    setMetaValue(db, 'cursor_account', account);
    return applied;
  });
}

function quarantine(db: Db, account: string, wire: WireOp): void {
  db.run('INSERT INTO skipped_op(account, id, wire) VALUES(?,?,?) ON CONFLICT(account,id) DO UPDATE SET wire = excluded.wire', [
    account,
    wire.id,
    JSON.stringify(wire),
  ]);
}

/** Persisted failures make “synced” and a full export conditional on no missing remote ops. */
export function skippedOps(db: Db): number {
  return db.get<{ n: number }>('SELECT count(*) AS n FROM skipped_op')?.n ?? 0;
}

export function markPushed(db: Db, ops: { id: string }[]): void {
  tx(db, () => {
    for (const op of ops) db.run('UPDATE op SET pushed = 1 WHERE id = ?', [op.id]);
  });
}
