/** The three things the data layer needs from a database. Adapters: sqlite-wasm in the
 *  client worker, `node:sqlite` in tests. */
export interface Db {
  exec(sql: string): void;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[];
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): T | undefined;
  run(sql: string, params?: unknown[]): void;
}

export type NoteKind = 'note' | 'todo';

/** A note the one-off importer writes verbatim: finished history, not an edit. It gets a fresh id. */
export type ImportedNote = { createdAt: number; modifiedAt: number; body: string };
export type OpKind = 'note_meta' | 'note_snapshot' | 'note_delta' | 'todo_item';

export interface Op {
  device: string;
  /** Random per-op id: identity for dedupe, never a counter (guessing one must be infeasible). */
  id: string;
  kind: OpKind;
  note_id: string;
  lamport: number;
  created: number;
  payload: Record<string, unknown>;
}

export interface Note {
  id: string;
  kind: NoteKind;
  title: string;
  body: string;
  created: number;
  updated: number;
  deleted: number;
  /** Per-channel last-writer stamps: `{meta: {l, d}, body: {l, d}}`. */
  stamps: string;
}

export interface NoteSummary extends Note {
  open_items: number;
  item_count: number;
}

/** A search hit: what a palette row draws, and nothing that would have to cross the boundary. */
export interface SearchHit {
  id: string;
  kind: NoteKind;
  title: string;
  updated: number;
}

/** A page of hits and how many matched in all, so a capped list can say what it left out. */
export interface SearchPage {
  hits: SearchHit[];
  total: number;
}

export interface Version {
  id: string;
  note_id: string;
  parent_id: string | null;
  body: string;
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
  lamport: number;
  device: string;
  created: number;
}

/** A version's body and the body of the version it was written from: `null` for a root. */
export type VersionPair = { body: string; parentBody: string | null };

export interface VersionHead {
  id: string;
  lamport: number;
  device: string;
  created: number;
}

export interface Item {
  id: string;
  note_id: string;
  text: string;
  done: number;
  ordering: number;
  /** 0 = top level; children are the following rows with a greater depth. */
  depth: number;
  deleted: number;
  updated: number;
  /** Per-field last-writer stamps, same shape as `Note.stamps`. */
  stamps: string;
}

/** A note with its live items, for the markdown export: one read, not one per note. */
export type ExportNote = Note & { items: Item[] };

/** Ops carry flags as booleans; materialisation stores them as 0/1. */
export interface ItemFields {
  text?: string;
  done?: boolean;
  deleted?: boolean;
  ordering?: number;
  depth?: number;
}

export interface ItemChange {
  item_id: string;
  note_id: string;
  fields: ItemFields;
  lamport: number;
  device: string;
  created: number;
}
