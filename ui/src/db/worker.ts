// The only place that opens the database. SQLite's own locking keeps multiple tabs safe.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { createHandlers } from './handlers';
import { openDb } from './repo';
import type { Db } from './types';

type Request = { id: number; method: string; args: unknown[] };

let handlers: ReturnType<typeof createHandlers> | null = null;
let settle: (() => void) | null = null;
// Boot fires several calls before the wasm has loaded; each one would otherwise start its own
// init — a second connection, a second openDb, and a window where the lamport clock resets to 0.
let ready: Promise<void> | null = null;
const ensureReady = () => (ready ??= init());

async function init(): Promise<void> {
  const sqlite3 = await sqlite3InitModule();
  const open = () => new sqlite3.oo1.OpfsDb('/varia.sqlite3');
  let raw = open();
  let dirty = false;
  const db: Db = {
    exec: (sql) => {
      raw.exec(sql);
      dirty = true;
    },
    all: (sql, params = []) => raw.selectObjects(sql, params as never) as never,
    get: (sql, params = []) => (raw.selectObjects(sql, params as never) as never[])[0] as never,
    run: (sql, params = []) => {
      raw.exec({ sql, bind: params as never });
      dirty = true;
    },
  };
  openDb(db);
  settle = () => {
    if (!dirty) return;
    // The OPFS async proxy can acknowledge before its writes settle. Closing is its durable
    // barrier; reopen the same file before acknowledging the transaction to the main thread.
    try {
      raw.close();
    } finally {
      raw = open();
      openDb(db);
    }
    dirty = false;
  };
  handlers = createHandlers(db);
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (!handlers) await ensureReady();
    const handler = (handlers as unknown as Record<string, (...args: unknown[]) => unknown>)[data.method];
    if (!handler) throw new Error(`unknown method ${data.method}`);
    const result = handler(...data.args);
    settle?.();
    self.postMessage({ id: data.id, result });
  } catch (err) {
    self.postMessage({ id: data.id, error: `${(err as Error).message ?? err}` });
  }
};
