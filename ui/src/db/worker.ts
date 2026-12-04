// The only place that opens the database. opfs-sahpool takes exclusive file handles, so one worker
// per origin owns the connection and serves the other tabs over a BroadcastChannel.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { createHandlers } from './handlers';
import { openDb } from './repo';
import { createRouter, type RpcChannel, type RpcMessage } from './rpc';
import { WRITES } from './writes';
import type { Db } from './types';

type Request = { id: number; method: string; args: unknown[] };
type Handler = (...args: unknown[]) => unknown;

// The `opfs` VFS spawns an async-proxy worker and waits a hard-coded 4s for it; we use sahpool
// (which needs the opfs utilities but not that VFS), so skip its auto-install. Must precede the
// first `sqlite3InitModule()` call, which is why it sits at module scope.
(globalThis as unknown as { sqlite3ApiConfig: unknown }).sqlite3ApiConfig = {
  disable: { vfs: { opfs: true } },
};

const bus = new BroadcastChannel('varia-db');
// Adapter so the router's channel stays a plain `{ data }` shape the tests can fake.
const channel: RpcChannel = { postMessage: (message) => bus.postMessage(message), onmessage: null };
bus.onmessage = ({ data }) => channel.onmessage?.({ data: data as RpcMessage });
const router = createRouter({
  id: crypto.randomUUID(),
  channel,
  writes: WRITES,
  send: (id, result, error) => self.postMessage(error === undefined ? { id, result } : { id, error }),
});

self.onmessage = ({ data }: MessageEvent<Request>) => {
  router.request(data.id, data.method, data.args);
  ensureLeader();
};

let opening = false;

/**
 * Leader election: the worker holding the Web Lock owns the database. The browser releases it when
 * the tab closes or crashes, and the next waiting worker takes over. The lock is held only once the
 * database is open, so a failed attempt releases it for another tab (or a later retry here).
 */
function ensureLeader(): void {
  if (opening || router.leader) return;
  opening = true;
  void navigator.locks
    .request('varia-db', async () => {
      const handlers = await openWithRetry();
      router.becomeLeader(handlers as unknown as Record<string, Handler>);
      await new Promise(() => {}); // hold the lock for as long as this worker lives
    })
    .catch((err: unknown) => router.fail(`database unavailable: ${(err as Error).message ?? err}`))
    .finally(() => {
      opening = false;
    });
}

/** A dead leader's access handles can take a moment to release, so the takeover install can fail. */
async function openWithRetry(): Promise<ReturnType<typeof createHandlers>> {
  let last: unknown;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      return await openDatabase();
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw last;
}

async function openDatabase(): Promise<ReturnType<typeof createHandlers>> {
  const sqlite3 = await sqlite3InitModule();
  // forceReinitIfPreviouslyFailed lets a retry re-attempt after the cached failure; preserveOnInitFailure
  // keeps a transient lock failure from deleting the pool's storage.
  const pool = await sqlite3.installOpfsSAHPoolVfs({
    name: 'varia',
    preserveOnInitFailure: true,
    forceReinitIfPreviouslyFailed: true,
  } as Parameters<typeof sqlite3.installOpfsSAHPoolVfs>[0] & { forceReinitIfPreviouslyFailed: boolean });
  await removeLegacyFiles();
  const raw = new pool.OpfsSAHPoolDb('/varia.sqlite3');
  const db: Db = {
    exec: (sql) => raw.exec(sql),
    all: (sql, params = []) => raw.selectObjects(sql, params as never) as never,
    get: (sql, params = []) => (raw.selectObjects(sql, params as never) as never[])[0] as never,
    run: (sql, params = []) => {
      raw.exec({ sql, bind: params as never });
    },
  };
  try {
    openDb(db);
  } catch (err) {
    // Release the file so a retry does not conflict with this connection's own access handle.
    raw.close();
    throw err;
  }
  return createHandlers(db);
}

/** The old `opfs`-VFS database is unreadable by sahpool; drop it so it does not waste storage. */
async function removeLegacyFiles(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  for (const name of ['varia.sqlite3', 'varia.sqlite3-journal', 'varia.sqlite3-wal']) {
    await root.removeEntry(name).catch(() => {});
  }
}
