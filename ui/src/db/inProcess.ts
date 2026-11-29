// Test adapter: the same handler surface, resolved immediately, on a Node in-memory database.
import type { Handlers, Repo } from './api';
import { createHandlers } from './handlers';
import { nodeDb } from './nodeSqlite';
import { openDb } from './repo';
import type { Db } from './types';

/** A repo over an open database, with the kind set of the client vintage it should behave as. */
export function repoOf(db: Db, kinds?: readonly string[]): Repo {
  const handlers = createHandlers(db, kinds);
  const repo = {} as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const [method, fn] of Object.entries(handlers)) {
    repo[method] = async (...args: unknown[]) => (fn as (...a: unknown[]) => unknown)(...args);
  }
  return repo as unknown as Repo;
}

export function testRepo(device = 'dev-test'): Repo {
  const db = nodeDb();
  openDb(db, device);
  return repoOf(db);
}

export type { Handlers };
