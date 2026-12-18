// Main-thread proxy. Every write notifies this tab's own listeners and pings the other tabs, so
// views (and the sync trigger) never depend on a BroadcastChannel echo that never arrives.
import type { Handlers, Repo } from './api';
import { WRITES } from './writes';

export function createClient(worker: Worker, channel = new BroadcastChannel('varia')): Repo & { onChange(fn: () => void): void; onLocalWrite(fn: () => void): void } {
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let nextId = 1;
  const listeners = new Set<() => void>();
  /** This tab's own writes only: what schedules a sync, never the ops a sync just applied. */
  const writeListeners = new Set<() => void>();

  // A dead worker must be visible, not a page that silently shows an empty database.
  let fatal: Error | null = null;
  worker.onerror = (event) => {
    fatal = new Error(`database worker failed: ${event.message || 'unknown error'}`);
    for (const call of pending.values()) call.reject(fatal);
    pending.clear();
    listeners.forEach((fn) => fn());
  };

  worker.onmessage = ({ data }: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
    const call = pending.get(data.id);
    if (!call) return;
    pending.delete(data.id);
    data.error ? call.reject(new Error(data.error)) : call.resolve(data.result);
  };

  channel.onmessage = () => listeners.forEach((fn) => fn());

  function call<T>(method: keyof Handlers, args: unknown[]): Promise<T> {
    if (fatal) return Promise.reject(fatal);
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ id, method, args });
    }).then((result) => {
      // A write that reports `false` wrote nothing (an unchanged body, a stale restore): no ping.
      if (WRITES.has(method) && result !== false) {
        // BroadcastChannel does not deliver to the sender, so the local listeners are called here.
        listeners.forEach((fn) => fn());
        writeListeners.forEach((fn) => fn());
        channel.postMessage(method);
      } else if (method === 'applyRemotePage' && typeof result === 'number' && result > 0) {
        // A pulled page changed the data, but it is not a local write: views refresh, sync does not.
        listeners.forEach((fn) => fn());
        channel.postMessage(method);
      }
      return result;
    });
  }

  const repo = {} as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const method of [
    'deviceId', 'listNotes', 'countNotes', 'randomNote', 'searchNotes', 'aliasesOf', 'notesForAlias', 'places', 'getNote', 'createNote', 'saveBody', 'importNotes', 'exportNotes', 'exportOps', 'importAccount', 'restoreNote', 'versions', 'versionPair',
    'heads', 'items', 'itemTree', 'itemTrees', 'addItem', 'toggleItem', 'setItemText', 'removeItem', 'clearDone',
    'tags', 'tagsOf', 'dueNotes', 'unpushed', 'markPushed', 'applyRemote', 'syncCursor', 'resetCursor', 'applyRemotePage', 'skippedOps', 'resetSync',
    'purge',
    'activity', 'debugTables', 'debugRows', 'debugSearch',
  ] as (keyof Handlers)[]) {
    repo[method] = (...args) => call(method, args);
  }

  return Object.assign(repo as unknown as Repo, {
    get error() {
      return fatal;
    },
    onChange(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onLocalWrite(fn: () => void) {
      writeListeners.add(fn);
      return () => writeListeners.delete(fn);
    },
  });
}
