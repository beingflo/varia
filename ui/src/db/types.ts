/** The three things the data layer needs from a database. Adapters: sqlite-wasm in the
 *  client worker, `node:sqlite` in tests. */
export interface Db {
  exec(sql: string): void;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[];
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): T | undefined;
  run(sql: string, params?: unknown[]): void;
}

/** A note the one-off importer writes verbatim: finished history, not an edit. It gets a fresh id. */
export type ImportedNote = { createdAt: number; modifiedAt: number; body: string };

/** Every op writes one version of one note: a whole body, or a delta against its parent. */
export type OpKind = 'note_snapshot' | 'note_delta';

export type WireOp = {
  id: string;
  device: string;
  kind: string;
  note_id: string;
  created: number;
  /** JSON → gzip → AES-GCM, base64: opaque to the server and the quarantine. */
  ciphertext: string;
};

export interface Op {
  device: string;
  /** Random per-op id: identity for dedupe, never a counter (guessing one must be infeasible). */
  id: string;
  kind: OpKind;
  /** The note being written: a top-level note, or an item (which has a container). */
  note_id: string;
  lamport: number;
  created: number;
  payload: Record<string, unknown>;
}

/**
 * One primitive. `container` is the note an item hangs off, null for a top-level note; it comes
 * from the head version, never the first one. `done`/`deleted` are the *effective* state (own tag
 * or inherited down the container chain), recomputed from the log, never written by an op.
 */
export interface Note {
  id: string;
  container: string | null;
  title: string;
  body: string;
  done: number;
  deleted: number;
  created: number;
  /** The first version's stamp: an item's order is creation, and lamport beats a wall clock. */
  created_lamport: number;
  created_device: string;
  updated: number;
  /** The head version's stamp: body and container both come from it (whole-head last-writer-wins). */
  lamport: number;
  device: string;
}

/** A note shown as a row in an item list: its live children count drives the marker. */
export type Item = Note & { child_count: number };

/** A note whose due-date tag has arrived: `due` is the `YYYY-MM-DD` it carries. */
export type DueNote = { id: string; container: string | null; title: string; due: string };

export interface NoteSummary extends Note {
  open_items: number;
  item_count: number;
  child_count: number;
  /** 1 when the note carries the queried tag itself, 0 when it inherited it (a reserved stream). */
  own_tag: number;
}

/** A search hit: what a palette row draws. An item's hit names its container, so it can show `a › b`. */
export interface SearchHit {
  id: string;
  container: string | null;
  container_title: string | null;
  title: string;
  updated: number;
  /** The sort key the row was ranked by: `updated`, or its newest live child's. */
  rank_updated: number;
  /** 1 when the note has a live child (an item), so the row can mark it. */
  has_children: number;
}

/** A page of hits and how many matched in all, so a capped list can say what it left out. */
export interface SearchPage {
  hits: SearchHit[];
  total: number;
}

/** One named place: an alias and how many notes currently carry it. */
export interface PlaceHit {
  name: string;
  count: number;
}

export interface Version {
  id: string;
  note_id: string;
  parent_id: string | null;
  body: string;
  /** The container at this version, so a head's `in` and a move are readable from the tree. */
  container: string | null;
  /** Note-delta chain length since the last snapshot: 0 for a snapshot, parent + 1 for a delta. */
  depth: number;
  lamport: number;
  device: string;
  created: number;
}

/** A version as history shows it: no body, so the tree stays cheap to load however long it is. */
export interface VersionMeta {
  id: string;
  parent_id: string | null;
  container: string | null;
  lamport: number;
  device: string;
  created: number;
}

/** A version's body and the body of the version it was written from: `null` for a root. */
export type VersionPair = { body: string; parentBody: string | null };

/** One local calendar day of activity: raw `op.created` timestamps counted per day. */
export type ActivityDay = { day: string; count: number };

export interface VersionHead {
  id: string;
  container: string | null;
  lamport: number;
  device: string;
  created: number;
}

/** A top-level note with its live items, for the markdown export: one read, not one per note. */
export type ExportNote = Note & { items: Note[] };
