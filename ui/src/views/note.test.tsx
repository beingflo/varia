import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testRepo } from '../db/inProcess';
import { runCommand } from '../lib/commands';
import { setAutotag, setNoteDates } from '../lib/settings';
import { renderWithRepo } from '../test-utils';
import NoteView from './NoteView';

// CodeMirror needs a real browser; the tests use the same props on a textarea.
vi.mock('../editor/Editor', async () => ({ default: (await import('../editor/TextareaDouble')).default }));

// The context tag is module state, so one test cannot leak it into the next.
afterEach(() => {
  setAutotag('');
  vi.useRealTimers();
});

describe('Note view', () => {
  it('[EDIT-007] does not create a note for an empty draft', async () => {
    const repo = testRepo();
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.blur(await screen.findByLabelText('note body'));
    runCommand('save');
    await new Promise((r) => setTimeout(r, 20));
    expect(await repo.listNotes()).toHaveLength(0);
  });

  it('[EDIT-007] creates the draft on save, only once', async () => {
    const repo = testRepo();
    const created = vi.fn();
    renderWithRepo(() => <NoteView onCreated={created} />, repo);

    fireEvent.input(screen.getByLabelText('note body'), { target: { value: '# Lab notes\nfirst try' } });
    runCommand('save');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    const [note] = await repo.listNotes();
    expect(note.title).toBe('Lab notes');
    expect(created).toHaveBeenCalledWith(note.id);

    runCommand('save');
    await new Promise((r) => setTimeout(r, 20));
    expect(await repo.listNotes()).toHaveLength(1);
    expect(await repo.versions(note.id)).toHaveLength(1);
  });

  it('[EDIT-018] does not write an empty version when saving before the note has loaded', async () => {
    const repo = testRepo();
    const id = await repo.createNote('content');
    const slow = {
      ...repo,
      getNote: async (noteId: string) => {
        await new Promise((r) => setTimeout(r, 40));
        return repo.getNote(noteId);
      },
    };
    renderWithRepo(() => <NoteView id={id} />, slow);

    runCommand('save');
    await new Promise((r) => setTimeout(r, 120));
    expect(await repo.versions(id)).toHaveLength(1);
  });

  it('[EDIT-016] saves on blur, not while typing', async () => {
    const repo = testRepo();
    const id = await repo.createNote('start');
    renderWithRepo(() => <NoteView id={id} />, repo);

    const editor = await screen.findByLabelText('note body');
    fireEvent.input(editor, { target: { value: 'typed but not blurred' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(await repo.versions(id)).toHaveLength(1);

    fireEvent.blur(editor);
    await waitFor(async () => expect(await repo.versions(id)).toHaveLength(2));
  });

  it('[EDIT-015] takes a pulled version instead of re-committing the text on screen', async () => {
    const repo = testRepo();
    const id = await repo.createNote('local');
    renderWithRepo(() => <NoteView id={id} />, repo);
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'local'));

    await repo.applyRemote([
      {
        device: 'dev-b', id: 'op-remote', kind: 'note_snapshot', note_id: id, lamport: 99, created: Date.now(),
        payload: { version_id: 'version-remote', parent_version_id: null, body: 'from the other device' },
      },
    ]);

    runCommand('save');
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'from the other device'));
    expect(await repo.versions(id)).toHaveLength(2);
  });

  it('[EDIT-015] keeps local text when it was edited and a version arrives', async () => {
    const repo = testRepo();
    const id = await repo.createNote('local');
    renderWithRepo(() => <NoteView id={id} />, repo);
    const editor = await screen.findByLabelText('note body');
    await waitFor(() => expect(editor).toHaveProperty('value', 'local'));
    fireEvent.input(editor, { target: { value: 'my own edit' } });

    await repo.applyRemote([
      {
        device: 'dev-b', id: 'op-remote', kind: 'note_snapshot', note_id: id, lamport: 99, created: Date.now(),
        payload: { version_id: 'version-remote', parent_version_id: null, body: 'theirs' },
      },
    ]);
    fireEvent.blur(editor);
    await waitFor(async () => expect(await repo.versions(id)).toHaveLength(3));
    expect((await repo.getNote(id))!.body).toBe('my own edit');
    expect(await repo.heads(id)).toHaveLength(2);
  });

  it('[EDIT-018] writes one version for two flushes of the same text', async () => {
    const repo = testRepo();
    const id = await repo.createNote('start');
    renderWithRepo(() => <NoteView id={id} />, repo);

    const editor = await screen.findByLabelText('note body');
    fireEvent.input(editor, { target: { value: 'typed once' } });
    fireEvent.blur(editor);
    runCommand('save');
    runCommand('save');

    await waitFor(async () => expect(await repo.versions(id)).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 100));
    expect((await repo.getNote(id))!.body).toBe('typed once');
  });

  it('[EDIT-018] writes no new version when nothing changed', async () => {
    const repo = testRepo();
    const id = await repo.createNote('same');
    renderWithRepo(() => <NoteView id={id} />, repo);

    const editor = await screen.findByLabelText('note body');
    await waitFor(() => expect(editor).toHaveProperty('value', 'same'));
    fireEvent.blur(editor);
    runCommand('save');
    await new Promise((r) => setTimeout(r, 20));
    expect(await repo.versions(id)).toHaveLength(1);
  });

  it('[HIST-001] shows the selected version read-only and writes nothing', async () => {
    const repo = testRepo();
    const id = await repo.createNote('zero');
    await repo.saveBody(id, 'first');
    await repo.saveBody(id, 'second');
    renderWithRepo(() => <NoteView id={id} />, repo);

    runCommand('history');
    const rows = await waitFor(() => {
      const found = document.querySelectorAll('.vrow');
      expect(found.length).toBe(3);
      return found;
    });
    fireEvent.click(rows[1]); // 'first'
    // The graph sits in its own positioned node; the rows stay direct children of the list.
    const tree = document.querySelector('.tree')!;
    expect([...rows].every((row) => row.parentElement === tree)).toBe(true);
    expect(tree.querySelector('.tree-graph-wrap > .tree-graph')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.version-body')?.textContent).toBe('first'));
    expect(await repo.versions(id)).toHaveLength(3);
    expect((await repo.getNote(id))!.body).toBe('second');
  });

  it('[HIST-003] loads one body per selected version, not the whole history', async () => {
    const repo = testRepo();
    const id = await repo.createNote('zero');
    for (let n = 1; n <= 30; n += 1) await repo.saveBody(id, `version ${n}`);
    const seen: string[] = [];
    const versionPair = repo.versionPair.bind(repo);
    repo.versionPair = async (noteId, versionId) => {
      seen.push(versionId);
      return versionPair(noteId, versionId);
    };
    renderWithRepo(() => <NoteView id={id} />, repo);
    runCommand('history');

    const rows = await waitFor(() => {
      const found = document.querySelectorAll('.vrow');
      expect(found.length).toBe(31);
      return found;
    });
    await waitFor(() => expect(document.querySelector('.version-body')?.textContent).toBe('version 30'));
    expect(seen).toHaveLength(1);

    fireEvent.click(rows[1]);
    await waitFor(() => expect(document.querySelector('.version-body')?.textContent).toBe('version 29'));
    expect(seen).toHaveLength(2);
  });

  it('[HIST-003] opens a long history without fetching the timeline of bodies', async () => {
    const repo = testRepo();
    const id = await repo.createNote('zero');
    const N = 200;
    for (let n = 1; n <= N; n += 1) await repo.saveBody(id, `version ${n}`);
    const versionPair = vi.fn(repo.versionPair.bind(repo));
    repo.versionPair = versionPair;
    renderWithRepo(() => <NoteView id={id} />, repo);

    runCommand('history');
    await waitFor(() => expect(document.querySelectorAll('.vrow')).toHaveLength(N + 1));
    // The newest version is selected: its body and its parent's, in one read.
    await waitFor(() => expect(document.querySelector('.version-body')?.textContent).toBe(`version ${N}`));
    expect(versionPair).toHaveBeenCalledTimes(1);
  }, 60_000);
});

describe('item section', () => {
  const withItems = async () => {
    const repo = testRepo();
    const id = await repo.createNote('Work');
    return { repo, id };
  };

  it('[ITEM-008] asks for a first line on a blank note and writes nothing', async () => {
    const repo = testRepo();
    renderWithRepo(() => <NoteView />, repo);
    runCommand('add-item');
    expect(await screen.findByText('write a first line, then add items')).toBeTruthy();
    expect(screen.queryByLabelText('new item')).toBeNull();
    expect(await repo.listNotes()).toHaveLength(0);
  });

  it('[ITEM-011] opens a note with items focused on the add row', async () => {
    const { repo, id } = await withItems();
    await repo.addItem(id, 'milk');
    renderWithRepo(() => <NoteView id={id} />, repo);

    const add = await screen.findByLabelText('new item');
    await waitFor(() => expect(document.activeElement).toBe(add));
  });

  it('[ITEM-012] focuses the add row when the empty space under the list is clicked', async () => {
    const { repo, id } = await withItems();
    await repo.addItem(id, 'milk');
    renderWithRepo(() => <NoteView id={id} />, repo);

    const add = await screen.findByLabelText('new item');
    const editor = await screen.findByLabelText('note body');
    editor.focus();
    expect(document.activeElement).toBe(editor);

    // The page under the rows is the wide target; a click there lands in the add row.
    fireEvent.mouseDown(document.querySelector('.page')!);
    expect(document.activeElement).toBe(add);
  });

  it('[ITEM-013] leaves the caret in the editor when a note has no items', async () => {
    const { repo, id } = await withItems();
    renderWithRepo(() => <NoteView id={id} />, repo);

    const editor = await screen.findByLabelText('note body');
    await waitFor(() => expect(document.activeElement).toBe(editor));
    editor.blur();
    expect(document.activeElement).not.toBe(editor);

    // No rows to aim at: the page under the text focuses the editor again (its last line).
    fireEvent.mouseDown(document.querySelector('.page')!);
    expect(document.activeElement).toBe(editor);
  });

  it('[ITEM-011] opens a note without items in the editor', async () => {
    const { repo, id } = await withItems();
    renderWithRepo(() => <NoteView id={id} />, repo);

    const editor = await screen.findByLabelText('note body');
    await waitFor(() => expect(document.activeElement).toBe(editor));
  });

  it('[ITEM-014] reports whether the open note has items', async () => {
    const repo = testRepo();
    const empty = await repo.createNote('Work');
    const list = await repo.createNote('List');
    await repo.addItem(list, 'milk');

    const none = vi.fn();
    const first = renderWithRepo(() => <NoteView id={empty} onItemsChange={none} />, repo);
    await waitFor(() => expect(none).toHaveBeenLastCalledWith(false));
    first.unmount();

    const some = vi.fn();
    renderWithRepo(() => <NoteView id={list} onItemsChange={some} />, repo);
    await waitFor(() => expect(some).toHaveBeenLastCalledWith(true));
  });

  it('[ITEM-010] adds an item on Enter and gives a fresh empty row', async () => {
    const { repo, id } = await withItems();
    renderWithRepo(() => <NoteView id={id} />, repo);
    runCommand('add-item');
    const add = await screen.findByLabelText('new item');

    fireEvent.input(add, { target: { value: 'milk' } });
    fireEvent.keyDown(add, { key: 'Enter' });
    await waitFor(async () => expect((await repo.items(id)).map((i) => i.body)).toEqual(['milk']));
    await waitFor(() => expect(screen.getByDisplayValue('milk')).toBeTruthy());
    expect(document.activeElement).toBe(add); // the caret stays for the next item
  });

  it('[ITEM-004] ⌘S in the add row is its Enter', async () => {
    const { repo, id } = await withItems();
    renderWithRepo(() => <NoteView id={id} />, repo);
    runCommand('add-item');
    const add = await screen.findByLabelText('new item');

    fireEvent.input(add, { target: { value: 'milk' } });
    fireEvent.keyDown(add, { key: 's', metaKey: true });
    await waitFor(async () => expect((await repo.items(id)).map((i) => i.body)).toEqual(['milk']));
    expect(document.activeElement).toBe(add);
  });

  it('[ITEM-004] Enter on a row commits it and moves the caret to the add row', async () => {
    const { repo, id } = await withItems();
    await repo.addItem(id, 'milk');
    renderWithRepo(() => <NoteView id={id} />, repo);
    const row = await screen.findByDisplayValue('milk');
    const add = screen.getByLabelText('new item');

    row.focus();
    fireEvent.input(row, { target: { value: 'milk 2' } });
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(document.activeElement).toBe(add);
    await waitFor(async () => expect((await repo.items(id)).map((i) => i.body)).toEqual(['milk 2']));
  });

  it('[ITEM-018] keeps the edited text on the row while the write is in flight', async () => {
    const { repo, id } = await withItems();
    await repo.addItem(id, 'milk');
    // A slow write makes the gap between blur and the row's local patch observable.
    const slow = {
      ...repo,
      setItemText: async (itemId: string, text: string) => {
        await new Promise((r) => setTimeout(r, 30));
        return repo.setItemText(itemId, text);
      },
    };
    renderWithRepo(() => <NoteView id={id} />, slow);
    const row = await screen.findByDisplayValue('milk');

    fireEvent.input(row, { target: { value: 'milk 2' } });
    fireEvent.blur(row);
    // Mid-write the row still shows what was typed, not the old body.
    await new Promise((r) => setTimeout(r, 10));
    expect(row).toHaveProperty('value', 'milk 2');
    await waitFor(async () => expect((await repo.items(id)).map((i) => i.body)).toEqual(['milk 2']));
    expect(row).toHaveProperty('value', 'milk 2');
  });

  it('[ITEM-004] ⌘S on a row is its Enter: commits it and moves to the add row', async () => {
    const { repo, id } = await withItems();
    await repo.addItem(id, 'milk');
    renderWithRepo(() => <NoteView id={id} />, repo);
    const row = await screen.findByDisplayValue('milk');
    const add = screen.getByLabelText('new item');

    row.focus();
    fireEvent.input(row, { target: { value: 'milk 2' } });
    fireEvent.keyDown(row, { key: 's', metaKey: true });
    expect(document.activeElement).toBe(add);
    await waitFor(async () => expect((await repo.items(id)).map((i) => i.body)).toEqual(['milk 2']));
  });

  it('[TOUCH-003] the rail save commits the focused row and hands off to the add row on a touch screen', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    try {
      const { repo, id } = await withItems();
      await repo.addItem(id, 'milk');
      renderWithRepo(() => <NoteView id={id} />, repo);
      const row = await screen.findByDisplayValue('milk');
      const add = screen.getByLabelText('new item');

      row.focus();
      fireEvent.input(row, { target: { value: 'milk 2' } });
      runCommand('save');

      await waitFor(() => expect(document.activeElement).toBe(add));
      await waitFor(async () => expect((await repo.items(id)).map((i) => i.body)).toEqual(['milk 2']));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('[TOUCH-003] the rail save writes a typed add row even after it lost focus', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    try {
      const { repo, id } = await withItems();
      renderWithRepo(() => <NoteView id={id} />, repo);
      runCommand('add-item');
      const add = await screen.findByLabelText('new item');

      fireEvent.input(add, { target: { value: 'milk' } });
      fireEvent.blur(add); // the keyboard went away, the text is still pending
      runCommand('save');

      await waitFor(async () => expect((await repo.items(id)).map((i) => i.body)).toEqual(['milk']));
      await waitFor(() => expect(document.activeElement).toBe(add)); // the next empty row
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('[ITEM-010] writes nothing for an empty add row', async () => {
    const { repo, id } = await withItems();
    renderWithRepo(() => <NoteView id={id} />, repo);
    runCommand('add-item');
    const add = await screen.findByLabelText('new item');
    fireEvent.input(add, { target: { value: '   ' } });
    fireEvent.keyDown(add, { key: 'Enter' });
    await new Promise((r) => setTimeout(r, 30));
    expect(await repo.items(id, true)).toHaveLength(0);
  });

  it('[ITEM-019] shows the row in the same tick the add field clears', async () => {
    const { repo, id } = await withItems();
    renderWithRepo(() => <NoteView id={id} />, repo);
    runCommand('add-item');
    const add = await screen.findByLabelText('new item');
    fireEvent.input(add, { target: { value: 'milk' } });
    fireEvent.keyDown(add, { key: 'Enter' });

    // No await: the optimistic row is already there and the field is already empty.
    expect(screen.getByLabelText('milk', { exact: true })).toBeTruthy();
    expect(add).toHaveProperty('value', '');
    await waitFor(async () => expect((await repo.items(id)).map((i) => i.body)).toEqual(['milk']));
  });

  it('[ITEM-003] checks an item off and back on, one version each', async () => {
    const { repo, id } = await withItems();
    const item = await repo.addItem(id, 'milk');
    renderWithRepo(() => <NoteView id={id} />, repo);

    fireEvent.click(await screen.findByLabelText('check item'));
    await waitFor(async () => expect((await repo.getNote(item))!.done).toBe(1));
    expect((await repo.getNote(item))!.body).toBe('milk\n\n#done');

    runCommand('toggle-done');
    fireEvent.click(await screen.findByLabelText('uncheck item'));
    await waitFor(async () => expect((await repo.getNote(item))!.done).toBe(0));
    expect((await repo.getNote(item))!.body).toBe('milk');
  });

  it('[ITEM-016] deletes a row into the tombstone tag', async () => {
    const { repo, id } = await withItems();
    const item = await repo.addItem(id, 'milk');
    renderWithRepo(() => <NoteView id={id} />, repo);
    await screen.findByDisplayValue('milk');

    fireEvent.click(screen.getByLabelText('delete item'));
    await waitFor(async () => expect((await repo.getNote(item))!.deleted).toBe(1));
    expect(await repo.items(id, true)).toHaveLength(0);
  });

  it('[ITEM-016] deletes an item added to the note the editor just created', async () => {
    const repo = testRepo();
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.input(screen.getByLabelText('note body'), { target: { value: 'Work' } });
    runCommand('save');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    const [note] = await repo.listNotes();

    // The item is added through the UI, so it lives as an optimistic row until a reload lands.
    runCommand('add-item');
    const add = await screen.findByLabelText('new item');
    fireEvent.input(add, { target: { value: 'milk' } });
    fireEvent.keyDown(add, { key: 'Enter' });
    await screen.findByDisplayValue('milk');

    fireEvent.click(screen.getByLabelText('delete item'));
    await waitFor(() => expect(screen.queryByDisplayValue('milk')).toBeNull());
    // The section a bare add row was keeping open closes with the last row, matching a reload.
    expect(screen.queryByLabelText('new item')).toBeNull();
    expect(await repo.items(note.id, true)).toHaveLength(0);
  });

  it('[ITEM-005] shows a multi-line item as its first line with a marker', async () => {
    const { repo, id } = await withItems();
    const item = await repo.addItem(id, 'first line');
    await repo.saveBody(item, 'first line\nsecond line');
    renderWithRepo(() => <NoteView id={id} />, repo);

    await screen.findByDisplayValue('first line');
    expect(screen.getByText('…')).toBeTruthy();
  });

  it('[ITEM-006] shows a child\'s items inline and marks the ones with children of their own', async () => {
    const { repo, id } = await withItems();
    const child = await repo.addItem(id, 'fruit');
    const grand = await repo.addItem(child, 'apple');
    await repo.addItem(grand, 'fuji');
    renderWithRepo(() => <NoteView id={id} />, repo);

    await screen.findByDisplayValue('fruit');
    expect(screen.getByDisplayValue('apple')).toBeTruthy();
    // The great-grandchild stays behind the marker: the view stops at two levels.
    expect(screen.queryByDisplayValue('fuji')).toBeNull();
    expect(screen.getByText('▸')).toBeTruthy();
  });

  it('[ITEM-004] walks nested rows with the arrow keys', async () => {
    const { repo, id } = await withItems();
    const child = await repo.addItem(id, 'fruit');
    await repo.addItem(child, 'apple');
    renderWithRepo(() => <NoteView id={id} />, repo);

    const fruit = await screen.findByDisplayValue('fruit');
    const apple = screen.getByDisplayValue('apple');
    const add = screen.getByLabelText('new item');

    fireEvent.keyDown(fruit, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(apple);
    fireEvent.keyDown(apple, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(add);
    fireEvent.keyDown(apple, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(fruit);
  });

  it('[ITEM-005] edits and checks a nested row in place', async () => {
    const { repo, id } = await withItems();
    const child = await repo.addItem(id, 'fruit');
    const grand = await repo.addItem(child, 'apple');
    renderWithRepo(() => <NoteView id={id} />, repo);
    const apple = await screen.findByDisplayValue('apple');

    // A grandchild commits its first line like any other row.
    fireEvent.input(apple, { target: { value: 'apple 2' } });
    fireEvent.blur(apple);
    await waitFor(async () => expect((await repo.getNote(grand))!.body).toBe('apple 2'));

    // Checking it off writes a version of the item itself.
    fireEvent.click(screen.getAllByLabelText('check item')[1]);
    await waitFor(async () => expect((await repo.getNote(grand))!.done).toBe(1));
  });

  it('[ITEM-002] hides and restores a done parent\'s nested rows with the done toggle', async () => {
    const { repo, id } = await withItems();
    const child = await repo.addItem(id, 'fruit');
    await repo.addItem(child, 'apple');
    renderWithRepo(() => <NoteView id={id} />, repo);
    await screen.findByDisplayValue('apple');

    // Done cascades: the parent and everything under it leave the default view together.
    fireEvent.click(screen.getAllByLabelText('check item')[0]);
    await waitFor(() => expect(screen.queryByDisplayValue('apple')).toBeNull());

    runCommand('toggle-done');
    await waitFor(() => expect(screen.getByDisplayValue('apple')).toBeTruthy());
  });

  it('[ITEM-015] unselects every done item from the done view', async () => {
    const { repo, id } = await withItems();
    const milk = await repo.addItem(id, 'milk');
    const eggs = await repo.addItem(id, 'eggs');
    await repo.toggleItem(milk);
    await repo.toggleItem(eggs);
    renderWithRepo(() => <NoteView id={id} />, repo);
    expect(screen.queryByRole('button', { name: 'unselect all' })).toBeNull();

    runCommand('toggle-done');
    await screen.findByDisplayValue('milk');
    fireEvent.click(screen.getByRole('button', { name: 'unselect all' }));

    await waitFor(async () => {
      expect((await repo.getNote(milk))!.done).toBe(0);
      expect((await repo.getNote(eggs))!.done).toBe(0);
    });
  });

  it('[ITEM-022] keeps the container path below the items of a note that has both', async () => {
    const { repo, id } = await withItems();
    const child = await repo.addItem(id, 'fruit');
    await repo.addItem(child, 'apple');
    renderWithRepo(() => <NoteView id={child} />, repo);
    await screen.findByDisplayValue('apple');
    await screen.findByRole('button', { name: 'Work' });

    const list = document.querySelector('.items')!;
    const path = document.querySelector('.container-path')!;
    // The `in X` line follows the item list, not the editor above it, and is the page's own footer.
    expect(list.compareDocumentPosition(path) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(path.closest('.page-footer')?.parentElement?.classList.contains('page')).toBe(true);
  });

  it('[ITEM-021] shows the creation stamp on a selected note only', async () => {
    const repo = testRepo();
    const id = await repo.createNote('Work');
    const view = renderWithRepo(() => <NoteView id={id} />, repo);

    const dates = await waitFor(() => {
      const el = document.querySelector('.note-dates');
      if (!el) throw new Error('no dates yet');
      return el;
    });
    expect(dates.textContent).toContain(String(new Date().getFullYear()));

    setNoteDates(false);
    await waitFor(() => expect(document.querySelector('.note-dates')).toBeNull());
    setNoteDates(true);
    view.unmount();

    renderWithRepo(() => <NoteView />, repo);
    expect(document.querySelector('.note-dates')).toBeNull();
  });

  it('[ITEM-004] walks across item rows with the arrow keys and back to the editor', async () => {
    const { repo, id } = await withItems();
    await repo.addItem(id, 'one');
    await repo.addItem(id, 'two');
    await repo.addItem(id, 'three');
    renderWithRepo(() => <NoteView id={id} />, repo);

    const one = await screen.findByLabelText('one', { exact: true });
    const two = screen.getByLabelText('two', { exact: true });
    const three = screen.getByLabelText('three', { exact: true });
    const add = screen.getByLabelText('new item');

    fireEvent.keyDown(one, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(two);
    fireEvent.keyDown(two, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(three);
    // Past the last row the caret lands in the add field.
    fireEvent.keyDown(three, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(add);

    // Up from the first row hands the caret back to the editor.
    fireEvent.keyDown(one, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(screen.getByLabelText('note body'));
  });

  it('[ITEM-016] opens an item as a full note with ⌘↵', async () => {
    const { repo, id } = await withItems();
    const item = await repo.addItem(id, 'milk');
    const onOpen = vi.fn();
    renderWithRepo(() => <NoteView id={id} onOpen={onOpen} />, repo);
    const row = await screen.findByDisplayValue('milk');

    fireEvent.keyDown(row, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(item));
  });

  it('[CLNT-018] names the browser tab after the note title, and restores the default on unmount', async () => {
    const repo = testRepo();
    const id = await repo.createNote('# Groceries\nmilk');
    const view = renderWithRepo(() => <NoteView id={id} />, repo);

    await waitFor(() => expect(document.title).toBe('Groceries'));

    view.unmount();
    expect(document.title).toBe('varia');
  });

  it('[CLNT-018] a draft names the tab from its first line before it is saved', async () => {
    const repo = testRepo();
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.input(screen.getByLabelText('note body'), { target: { value: 'Ideas\ntext' } });
    await waitFor(() => expect(document.title).toBe('Ideas'));
  });

  it('[CLNT-018] an embedded or column note leaves the tab to the page around it', async () => {
    const repo = testRepo();
    const id = await repo.createNote('# Column\nx');
    document.title = 'varia';
    renderWithRepo(() => <NoteView id={id} column />, repo);

    await new Promise((r) => setTimeout(r, 20));
    expect(document.title).toBe('varia');
  });

  it('[EDIT-021] stamps a new note with the context tag, visible in the editor', async () => {
    const repo = testRepo();
    setAutotag('work');
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'Buy milk' } });
    runCommand('save');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    const [note] = await repo.listNotes();
    expect(note.body).toBe('Buy milk\n\n#work');
    // The tag is normal text, on screen at once, not hidden until the note is reopened.
    expect(screen.getByLabelText('note body')).toHaveProperty('value', 'Buy milk\n\n#work');
  });

  it('[EDIT-021] merges the context tag into a metadata line already typed', async () => {
    const repo = testRepo();
    setAutotag('work');
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'Buy milk\n\n#urgent' } });
    runCommand('save');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    expect((await repo.listNotes())[0].body).toBe('Buy milk\n\n#urgent #work');
  });

  it('[EDIT-021] stamps only the creating save, so editing the tag out later sticks', async () => {
    const repo = testRepo();
    setAutotag('work');
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'Buy milk' } });
    runCommand('save');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    const [note] = await repo.listNotes();

    // The user deletes the tag line while the context is still set; a second save must not re-add it.
    fireEvent.input(screen.getByLabelText('note body'), { target: { value: 'Buy milk' } });
    runCommand('save');
    await waitFor(async () => expect((await repo.getNote(note.id))!.body).toBe('Buy milk'));
  });

  it('[EDIT-021] two saves queued on a new note keep the tag', async () => {
    const repo = testRepo();
    setAutotag('work');
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'Buy milk' } });
    runCommand('save');
    runCommand('save'); // the second flush was captured before the first appended the tag
    await new Promise((resolve) => setTimeout(resolve, 50)); // let both queued saves settle
    const notes = await repo.listNotes();
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toBe('Buy milk\n\n#work');
  });

  it('[EDIT-021] does not stamp an existing note edited under a context', async () => {
    const repo = testRepo();
    setAutotag('work');
    const id = await repo.createNote('old');
    renderWithRepo(() => <NoteView id={id} />, repo);
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'old'));

    fireEvent.input(screen.getByLabelText('note body'), { target: { value: 'old edited' } });
    runCommand('save');
    await waitFor(async () => expect((await repo.getNote(id))!.body).toBe('old edited'));
  });

  it('[EDIT-021] freezes the context at creation: changing it later does not retag', async () => {
    const repo = testRepo();
    setAutotag('work');
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'Buy milk' } });
    runCommand('save');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    const [note] = await repo.listNotes();

    setAutotag('home');
    // The tag is in the document now: editing the first line keeps it, and the new context does not replace it.
    fireEvent.input(screen.getByLabelText('note body'), { target: { value: 'Buy milk and eggs\n\n#work' } });
    runCommand('save');
    await waitFor(async () => expect((await repo.getNote(note.id))!.body).toBe('Buy milk and eggs\n\n#work'));
  });

  it('[EDIT-022] rewrites a typed shorthand to the date in the editor on save', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 12));
    const repo = testRepo();
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'bla\n\n#7d' } });
    runCommand('save');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    expect((await repo.listNotes())[0].body).toBe('bla\n\n#2026-12-25');
    // visible at once, not only on reopen
    expect(screen.getByLabelText('note body')).toHaveProperty('value', 'bla\n\n#2026-12-25');
  });

  it('[EDIT-022 EDIT-021] a shorthand and the context tag both land on the metadata line', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 12));
    const repo = testRepo();
    setAutotag('work');
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'bla\n\n#7d #urgent' } });
    runCommand('save');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    expect((await repo.listNotes())[0].body).toBe('bla\n\n#2026-12-25 #urgent #work');
  });

  it('[EDIT-022] leaves a tag that is not exactly a lowercase shorthand alone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 12));
    const repo = testRepo();
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'bla\n\n#2D #123d #v2' } });
    runCommand('save');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    expect((await repo.listNotes())[0].body).toBe('bla\n\n#2D #123d #v2');
  });

  it('[EDIT-022] editing a note that still carries a shorthand resolves it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 12));
    const repo = testRepo();
    await repo.importNotes([{ body: 'old\n\n#2d', createdAt: 1, modifiedAt: 1 }]);
    const id = (await repo.listNotes())[0].id;
    renderWithRepo(() => <NoteView id={id} />, repo);
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'old\n\n#2d'));

    fireEvent.input(screen.getByLabelText('note body'), { target: { value: 'old edited\n\n#2d' } });
    runCommand('save');
    await waitFor(async () => expect((await repo.getNote(id))!.body).toBe('old edited\n\n#2026-12-20'));
  });

  it('[TOUCH-008] save with today files the note under today, straight into the due box', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 12));
    const repo = testRepo();
    renderWithRepo(() => <NoteView />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'call the plumber' } });
    runCommand('save-today');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    expect((await repo.listNotes())[0].body).toBe('call the plumber\n\n#2026-12-18');
    expect(screen.getByLabelText('note body')).toHaveProperty('value', 'call the plumber\n\n#2026-12-18');
    expect((await repo.dueNotes('2026-12-18')).map((row) => row.title)).toEqual(['call the plumber']);
  });

  it('[TOUCH-008] save with today leaves an empty draft unwritten', async () => {
    const repo = testRepo();
    renderWithRepo(() => <NoteView />, repo);
    await screen.findByLabelText('note body');

    runCommand('save-today');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await repo.listNotes()).toHaveLength(0);
  });
});
