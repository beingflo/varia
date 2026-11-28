import { describe, expect, it } from 'vitest';
import { testRepo } from './inProcess';
import type { Op, OpKind } from './types';

describe('account export and import', () => {
  it('restores every note, body and item from the op log alone', async () => {
    const a = testRepo('dev-a');
    const noteId = await a.createNote('note');
    await a.saveBody(noteId, '# Lab\n\ncoalesce the retries');
    const listId = await a.createNote('todo', 'Work');
    await a.addItem(listId, 'buy milk');
    const [item] = await a.items(listId);
    await a.toggleItem(item.id);

    const ops = await a.exportOps();
    expect(ops.length).toBeGreaterThan(0);

    const b = testRepo('dev-b');
    const result = await b.importAccount(ops);
    expect(result).toEqual({ applied: ops.length, merged: 0, skipped: 0 });

    const titles = (await b.listNotes()).map((n) => n.title).sort();
    expect(titles).toEqual(['Lab', 'Work']);
    expect((await b.getNote(noteId))?.body).toBe('# Lab\n\ncoalesce the retries');
    const restored = await b.items(listId, true);
    expect(restored).toHaveLength(1);
    expect(restored[0].done).toBe(1);
  });

  it('merges a second import instead of duplicating', async () => {
    const a = testRepo('dev-a');
    const id = await a.createNote('note');
    await a.saveBody(id, 'once');
    const ops = await a.exportOps();

    const b = testRepo('dev-b');
    await b.importAccount(ops);
    const again = await b.importAccount(ops);
    expect(again).toEqual({ applied: 0, merged: ops.length, skipped: 0 });
    expect(await b.listNotes()).toHaveLength(1);
  });

  it('skips a kind this client does not know, and counts it', async () => {
    const b = testRepo('dev-b');
    const future: Op = { id: 'f1', device: 'd', kind: 'future' as OpKind, note_id: 'n', lamport: 1, created: 1, payload: {} };
    expect(await b.importAccount([future])).toEqual({ applied: 0, merged: 0, skipped: 1 });
    expect(await b.listNotes()).toHaveLength(0);
  });

  it('exports live notes with their items, and leaves deleted ones out', async () => {
    const repo = testRepo();
    const noteId = await repo.createNote('note');
    await repo.saveBody(noteId, '# kept');
    const doomed = await repo.createNote('note');
    await repo.saveBody(doomed, '# gone');
    await repo.setNoteMeta(doomed, { deleted: true });
    const listId = await repo.createNote('todo', 'Work');
    await repo.addItem(listId, 'buy milk');

    const exported = await repo.exportNotes();
    expect(exported.map((n) => n.title).sort()).toEqual(['Work', 'kept']);
    expect(exported.find((n) => n.kind === 'todo')!.items.map((i) => i.text)).toEqual(['buy milk']);
  });
});
