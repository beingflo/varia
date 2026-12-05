// Wiring only: the behaviour lives in repo.ts, so the worker and the tests use the same code.
import type { Handlers } from './api';
import * as repo from './repo';
import type { Db } from './types';

export function createHandlers(db: Db, kinds: readonly string[] = repo.KINDS): Handlers {
  return {
    deviceId: () => repo.deviceId(db),
    listNotes: (filter) => repo.listNotes(db, filter),
    countNotes: (filter) => repo.countNotes(db, filter),
    randomNote: () => repo.randomNote(db),
    searchNotes: (filter) => repo.searchNotes(db, filter),
    getNote: (id) => repo.getNote(db, id),
    createNote: (body, container) => repo.createNote(db, body, container),
    saveBody: (noteId, body) => repo.saveBody(db, noteId, body),
    importNotes: (notes) => repo.importNotes(db, notes),
    exportNotes: () => repo.exportNotes(db),
    exportOps: () => repo.exportOps(db),
    importAccount: (ops) => repo.importAccount(db, ops, kinds),
    restoreNote: (noteId) => repo.restoreNote(db, noteId),
    versions: (noteId) => repo.versions(db, noteId),
    versionPair: (noteId, versionId) => repo.versionPair(db, noteId, versionId),
    heads: (noteId) => repo.heads(db, noteId),
    items: (containerId, showDone) => repo.items(db, containerId, showDone),
    itemTree: (containerId, showDone) => repo.itemTree(db, containerId, showDone),
    itemTrees: (containerIds, showDone) => repo.itemTrees(db, containerIds, showDone),
    addItem: (containerId, text, itemId) => repo.addItem(db, containerId, text, itemId),
    toggleItem: (itemId) => repo.toggleItem(db, itemId),
    setItemText: (itemId, text) => repo.setItemText(db, itemId, text),
    removeItem: (itemId) => repo.removeItem(db, itemId),
    clearDone: (containerId) => repo.clearDone(db, containerId),
    tags: () => repo.tags(db),
    tagsOf: (noteId) => repo.tagsOf(db, noteId),
    unpushed: () => repo.unpushed(db),
    markPushed: (ops) => repo.markPushed(db, ops),
    applyRemote: (ops) => repo.applyRemoteOps(db, ops, kinds),
    syncCursor: (account) => repo.syncCursor(db, account, kinds),
    resetCursor: (account) => repo.resetCursor(db, account),
    applyRemotePage: (ops, cursor, account, failed, received) => repo.applyRemotePage(db, ops, cursor, account, kinds, failed, received),
    skippedOps: () => repo.skippedOps(db),
    resetSync: () => repo.resetSync(db),
    purge: () => repo.purge(db),
    debugTables: () => repo.debugTables(db),
    debugRows: (table, offset, limit) => repo.debugRows(db, table, offset, limit),
    debugSearch: (filter) => repo.debugSearch(db, filter),
  };
}
