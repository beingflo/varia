// The one surface views are allowed to touch: no SQL, no connection, just calls.
import type {
  ActivityDay, Db, DueNote, ExportNote, ImportedNote, Item, Note, NoteSummary, Op, PlaceHit, SearchHit, SearchPage, VersionHead, VersionMeta, VersionPair, WireOp,
} from './types';

/** `sort: 'created'` is a journal's chronology; the default stays "what did I touch last". */
export type NoteFilter = {
  tag?: string;
  /** Tag operators; the note matches all of them (own or inherited), prefix-matched. */
  tags?: string[];
  /** Search terms; only `searchNotes` reads it. */
  q?: string;
  /** A substring that ranks title matches above the rest; only `searchNotes` reads it. */
  title?: string;
  /** Which palette list: a top-level note (heading or log line), or an item (a note with a container). */
  section?: 'top' | 'items';
  sort?: 'created';
  limit?: number;
};
export type DebugTable = { name: string; count: number };
export type DebugPage = { columns: string[]; rows: Record<string, unknown>[]; total: number };
/** What the debug overlay's search probe reports: `hits`/`ms`/`plan` only for a query with terms. */
export type DebugSearch = {
  notes: number;
  indexed: number;
  duplicates: number;
  hits: number | null;
  ms: number | null;
  plan: string[];
};

/** Synchronous implementation, used inside the worker and directly in tests. */
export interface Handlers {
  deviceId(): string;
  listNotes(filter?: NoteFilter): NoteSummary[];
  countNotes(filter?: NoteFilter): number;
  /** One random live top-level note, or none on an empty database. */
  randomNote(tags?: string[]): string | undefined;
  searchNotes(filter?: NoteFilter): SearchPage;
  /** Alias names carried by a note's current head. */
  aliasesOf(noteId: string): string[];
  /** Ids of notes carrying an alias, newest first; includes done/deleted and items. */
  notesForAlias(name: string, limit?: number): string[];
  /** Named places matching a prefix once the query is at least two characters. */
  places(q: string): PlaceHit[];
  getNote(id: string): Note | undefined;
  /** A new note: writes its first version and returns its id. */
  createNote(body?: string, container?: string): string;
  saveBody(noteId: string, body: string): boolean;
  importNotes(notes: ImportedNote[]): number;
  exportNotes(): ExportNote[];
  exportOps(): Op[];
  importAccount(ops: Op[]): { applied: number; merged: number };
  /** Remove the tombstone tag from a deleted note (its own, or a container's). */
  restoreNote(noteId: string): void;
  versions(noteId: string): VersionMeta[];
  versionPair(noteId: string, versionId: string): VersionPair | undefined;
  heads(noteId: string): VersionHead[];
  items(containerId: string, showDone?: boolean): Item[];
  /** A note's items and their items, for the two-level inline view (design/004). */
  itemTree(containerId: string, showDone?: boolean): { items: Item[]; children: Item[] };
  /** The same tree for many notes in one read, for views that draw several at once (a tag stream). */
  itemTrees(containerIds: string[], showDone?: boolean): { items: Item[]; children: Item[] };
  /** A new item: a note whose first version names its container. */
  addItem(containerId: string, text: string, itemId?: string): string;
  toggleItem(itemId: string): void;
  setItemText(itemId: string, text: string): void;
  removeItem(itemId: string): void;
  /** Remove `#done` from every live item under a container, down the chain. */
  clearDone(containerId: string): boolean;
  tags(): string[];
  tagsOf(noteId: string): string[];
  /** Notes whose metadata line carries a due date on or before `today` (a local `YYYY-MM-DD`). */
  dueNotes(today: string): DueNote[];
  unpushed(): Op[];
  markPushed(ops: { id: string }[]): void;
  applyRemote(ops: Op[]): number;
  syncCursor(account: string): number;
  resetCursor(account: string): void;
  applyRemotePage(ops: Op[], cursor: number, account: string, failed?: WireOp[], received?: WireOp[]): number;
  skippedOps(): number;
  resetSync(): void;
  /** Delete every note and its history on this device. */
  purge(): void;
  /** Ops per local calendar day, from the raw op log timestamps. */
  activity(): ActivityDay[];
  debugTables(): DebugTable[];
  debugRows(table: string, offset?: number, limit?: number): DebugPage;
  debugSearch(filter?: NoteFilter): DebugSearch;
}

/** What views call: the same calls, asynchronous, across the worker boundary. */
export type Repo = { [K in keyof Handlers]: (...args: Parameters<Handlers[K]>) => Promise<ReturnType<Handlers[K]>> } & {
  /** Notify when the database changed at all: a local write or ops applied from a sync. */
  onChange?(fn: () => void): () => void;
  /** Notify only when this tab wrote: what the sync trigger follows. Absent for the in-process test repo. */
  onLocalWrite?(fn: () => void): () => void;
  /** Set when the worker died; views should show it instead of an empty database. */
  readonly error?: Error | null;
};

export type { ActivityDay, Db, DueNote, ExportNote, ImportedNote, Item, Note, NoteSummary, Op, PlaceHit, SearchHit, SearchPage, VersionHead, VersionMeta, VersionPair };
