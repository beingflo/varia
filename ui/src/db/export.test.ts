import { describe, expect, it } from 'vitest';
import { testRepo } from './inProcess';
import { withoutTagLine } from './ops';
import type { Op, OpKind } from './types';

describe('account export and import', () => {
  it('[EXP-002] restores every note, body and item from the op log alone', async () => {
    const a = testRepo('dev-a');
    const noteId = await a.createNote('# Lab\n\ncoalesce the retries');
    const listId = await a.createNote('Work');
    await a.addItem(listId, 'buy milk');
    const [item] = await a.items(listId);
    await a.toggleItem(item.id);

    const ops = await a.exportOps();
    expect(ops.length).toBeGreaterThan(0);

    const b = testRepo('dev-b');
    const result = await b.importAccount(ops);
    expect(result).toEqual({ applied: ops.length, merged: 0 });

    const titles = (await b.listNotes()).map((n) => n.title).sort();
    expect(titles).toEqual(['Lab', 'Work']);
    expect((await b.getNote(noteId))?.body).toBe('# Lab\n\ncoalesce the retries');
    const restored = await b.items(listId, true);
    expect(restored).toHaveLength(1);
    expect(restored[0].done).toBe(1);
  });

  it('[IMP-001] merges a second import instead of duplicating', async () => {
    const a = testRepo('dev-a');
    await a.createNote('once');
    const ops = await a.exportOps();

    const b = testRepo('dev-b');
    await b.importAccount(ops);
    const again = await b.importAccount(ops);
    expect(again).toEqual({ applied: 0, merged: ops.length });
    expect(await b.listNotes()).toHaveLength(1);
  });

  it('[IMP-001] refuses a newer op kind instead of silently dropping it', async () => {
    const b = testRepo('dev-b');
    const future: Op = { id: 'f1', device: 'd', kind: 'future' as OpKind, note_id: 'n', lamport: 1, created: 1, payload: {} };
    await expect(b.importAccount([future])).rejects.toThrow('needs a newer Varia');
    expect(await b.exportOps()).toHaveLength(0);
  });

  it('[EXP-002] exports live top-level notes with their items, and leaves deleted ones out', async () => {
    const repo = testRepo();
    await repo.createNote('# kept');
    const doomed = await repo.createNote('# gone');
    await repo.saveBody(doomed, '# gone\n\n#deleted');
    const listId = await repo.createNote('Work');
    const milk = await repo.addItem(listId, 'buy milk');
    await repo.addItem(milk, '2%'); // a nested item rides with the note, not lost

    const exported = await repo.exportNotes();
    expect(exported.map((n) => n.title).sort()).toEqual(['Work', 'kept']);
    expect(exported.find((n) => n.title === 'Work')!.items.map((i) => withoutTagLine(i.body))).toEqual(['buy milk', '2%']);
  });
});
