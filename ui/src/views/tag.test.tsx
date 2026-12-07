import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testRepo } from '../db/inProcess';
import { runCommand } from '../lib/commands';
import { flushAll } from '../lib/flush';
import { renderWithRepo } from '../test-utils';
import TagView from './TagView';
import DashboardView from './DashboardView';

// CodeMirror needs a real browser; the tests use the same props on a textarea.
vi.mock('../editor/Editor', async () => ({ default: (await import('../editor/TextareaDouble')).default }));

/** `created` is the writer's clock, so the test sets it: ordering is the point of the view. */
function clock() {
  let now = 1_700_000_000_000;
  return vi.spyOn(Date, 'now').mockImplementation(() => now++);
}

async function seed() {
  const repo = testRepo();
  const first = await repo.createNote('note');
  await repo.saveBody(first, 'sync with X about the parser\n\ntried a bigger buffer\n\n#work');
  const second = await repo.createNote('note');
  await repo.saveBody(second, 'the retry loop was the bug\n\n#work');
  return { repo, first, second };
}

afterEach(() => vi.restoreAllMocks());

describe('tag stream', () => {
  it('[TAG-005 TAG-001 TAG-002 TAG-009] shows the entries newest first, whole, their tag line muted at the end', async () => {
    clock();
    const { repo } = await seed();
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);

    const entries = await screen.findAllByText(/retry loop|sync with X/);
    expect(entries[0].textContent).toContain('the retry loop was the bug');
    // The tag line is part of the entry, drawn apart so it can be muted.
    expect(entries[1].querySelector('.tag-foot')?.textContent).toBe('#work');
    expect(entries[1].textContent).toBe('sync with X about the parser\n\ntried a bigger buffer\n#work');
    expect(screen.getByText('work')).toBeTruthy();
    expect(screen.getByText('2 entries')).toBeTruthy(); // on the far side of the header
  });

  it("[TAG-007] shows a note's items read-only, two levels deep", async () => {
    clock();
    const repo = testRepo();
    const note = await repo.createNote('note');
    await repo.saveBody(note, 'shopping\n\n#work');
    const child = await repo.addItem(note, 'fruit');
    const grand = await repo.addItem(child, 'apple');
    await repo.addItem(grand, 'fuji');
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);

    await screen.findByText('shopping');
    expect(screen.getByText('fruit')).toBeTruthy();
    expect(screen.getByText('apple')).toBeTruthy();
    // Two levels only, and none of it editable in the stream.
    expect(screen.queryByText('fuji')).toBeNull();
    expect(document.querySelector('.tag-items.nested')).toBeTruthy();
    expect(document.querySelectorAll('input.item-text')).toHaveLength(0);
  });

  it('[TAG-007] hides done children and their children with them', async () => {
    clock();
    const repo = testRepo();
    const note = await repo.createNote('note');
    await repo.saveBody(note, 'shopping\n\n#work');
    await repo.addItem(note, 'milk');
    const eggs = await repo.addItem(note, 'eggs');
    await repo.addItem(eggs, 'organic');
    await repo.toggleItem(eggs); // done, and its child inherits it
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);

    await screen.findByText('shopping');
    expect(await screen.findByText('milk')).toBeTruthy();
    expect(screen.queryByText('eggs')).toBeNull();
    expect(screen.queryByText('organic')).toBeNull();
    // A hidden done child leaves no trail either: level one shows its items inline or not at all.
    expect(document.querySelectorAll('.tag-item .item-more')).toHaveLength(0);
  });

  it("[TAG-007] puts each note's items under that note", async () => {
    clock();
    const repo = testRepo();
    const a = await repo.createNote('note');
    await repo.saveBody(a, 'list A\n\n#work');
    const b = await repo.createNote('note');
    await repo.saveBody(b, 'list B\n\n#work');
    await repo.addItem(a, 'a-item');
    await repo.addItem(b, 'b-item');
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);

    await screen.findByText('list A');
    const cardA = [...document.querySelectorAll('.tag-entry')].find(
      (el) => el.textContent?.includes('list A') && !el.textContent?.includes('list B'),
    )!;
    const cardB = [...document.querySelectorAll('.tag-entry')].find(
      (el) => el.textContent?.includes('list B') && !el.textContent?.includes('list A'),
    )!;
    expect(cardA.textContent).toContain('a-item');
    expect(cardA.textContent).not.toContain('b-item');
    expect(cardB.textContent).toContain('b-item');
    expect(cardB.textContent).not.toContain('a-item');
  });

  it('[TAG-007] marks deeper nesting and multi-line items', async () => {
    clock();
    const repo = testRepo();
    const note = await repo.createNote('note');
    await repo.saveBody(note, 'shopping\n\n#work');
    const child = await repo.addItem(note, 'fruit');
    const grand = await repo.addItem(child, 'apple');
    await repo.addItem(grand, 'fuji');
    const lines = await repo.addItem(note, 'notes');
    await repo.saveBody(lines, 'notes\nsecond line');
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);

    await screen.findByText('fruit');
    const markers = [...document.querySelectorAll('.tag-item .item-more')].map((el) => el.textContent);
    expect(markers).toContain('▸');
    expect(markers).toContain('…');
    // The deepest level is not drawn.
    expect(screen.queryByText('fuji')).toBeNull();
  });

  it('[TAG-007] a plain click on a child stays put: the row is read-only', async () => {
    clock();
    const repo = testRepo();
    const note = await repo.createNote('note');
    await repo.saveBody(note, 'shopping\n\n#work');
    await repo.addItem(note, 'fruit');
    const onOpen = vi.fn();
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    renderWithRepo(() => <TagView tag="work" onOpen={onOpen} />, repo);

    fireEvent.click(await screen.findByText('fruit'));
    expect(onOpen).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalled();
  });

  it('[TAG-008] ⌘-click anywhere in an entry opens the parent note in a new tab', async () => {
    clock();
    const repo = testRepo();
    const note = await repo.createNote('note');
    await repo.saveBody(note, 'shopping\n\n#work');
    await repo.addItem(note, 'fruit');
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);

    // The entry text and a child item both open the parent, never the item.
    fireEvent.click(await screen.findByText('shopping'), { metaKey: true });
    expect(opened).toHaveBeenCalledWith(`/note/${note}`, '_blank', 'noopener,noreferrer');
    opened.mockClear();
    fireEvent.click(screen.getByText('fruit'), { metaKey: true });
    expect(opened).toHaveBeenCalledWith(`/note/${note}`, '_blank', 'noopener,noreferrer');
  });

  it('[TAG-003] links an entry to its note, so a modified click can open a tab', async () => {
    clock();
    const { repo, second } = await seed();
    const onOpen = vi.fn();
    renderWithRepo(() => <TagView tag="work" onOpen={onOpen} />, repo);

    const link = (await screen.findByText(/retry loop/)).closest('.tag-entry')!.querySelector('a')!;
    expect(link.getAttribute('href')).toBe(`/note/${second}`);
    // A plain click stays in the app; a modified one is left to the browser, which jsdom cannot do.
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link, { metaKey: true });
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: second }));
  });

  it('[TAG-017 TAG-016] files a new entry under the stream tag, and only ⌘S ends it', async () => {
    clock();
    const { repo } = await seed();
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);
    await screen.findByText(/retry loop/);

    runCommand('new-entry');
    const editor = (await screen.findByLabelText('note body')) as HTMLTextAreaElement;
    fireEvent.input(editor, { target: { value: 'a fresh entry\n\nthe caret was the problem' } });
    runCommand('save');

    await waitFor(async () => {
      const entries = await repo.listNotes({ tag: 'work', sort: 'created' });
      expect(entries.length).toBe(3);
      expect(entries[0].body).toBe('a fresh entry\n\nthe caret was the problem\n\n#work');
    });
    // The draft is gone: the entry is read-only in the stream now.
    await waitFor(() => expect(screen.queryByLabelText('note body')).toBeNull());
    const entry = await screen.findByText(/a fresh entry/);
    expect(entry.textContent).toBe('a fresh entry\n\nthe caret was the problem\n#work');
  });

  it('[TAG-017 TAG-019] keeps the tag line out of the document, so a background flush cannot cost the entry its tag', async () => {
    clock();
    const { repo } = await seed();
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);
    await screen.findByText(/retry loop/);

    runCommand('new-entry');
    const editor = (await screen.findByLabelText('note body')) as HTMLTextAreaElement;
    fireEvent.input(editor, { target: { value: 'a longer thought' } });
    // A sync (or the tab hiding) flushes: the note exists now, but nobody said "done".
    await flushAll(true);
    expect(await repo.listNotes({ tag: 'work' })).toHaveLength(3);
    expect((await repo.listNotes({ tag: 'work', sort: 'created' }))[0].body).toBe('a longer thought\n\n#work');

    // Writing on: the caret is nowhere near a tag line, because the document has none.
    expect(editor.value).toBe('a longer thought');
    fireEvent.input(editor, { target: { value: 'a longer thought\nand then some' } });
    runCommand('save');

    await waitFor(async () => {
      const entries = await repo.listNotes({ tag: 'work', sort: 'created' });
      expect(entries[0].body).toBe('a longer thought\nand then some\n\n#work');
      // One tag line, not one per save.
      expect(entries[0].body.match(/#work/g)).toHaveLength(1);
    });
    expect(await screen.findByText(/and then some/)).toBeTruthy();
  });

  it('[TAG-020] Escape drops a still-empty new entry but never one being written', async () => {
    clock();
    const { repo } = await seed();
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);
    await screen.findByText(/retry loop/);

    runCommand('new-entry');
    await screen.findByLabelText('note body');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('note body')).toBeNull());

    // A draft with text stays: Escape cannot discard writing.
    runCommand('new-entry');
    const editor = (await screen.findByLabelText('note body')) as HTMLTextAreaElement;
    fireEvent.input(editor, { target: { value: 'half a thought' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByLabelText('note body')).toBeTruthy();
  });

  it('[TAG-020] the tap discard control shows only while the draft is empty', async () => {
    clock();
    const { repo } = await seed();
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);
    await screen.findByText(/retry loop/);

    runCommand('new-entry');
    fireEvent.click(await screen.findByLabelText('discard draft'));
    await waitFor(() => expect(screen.queryByLabelText('note body')).toBeNull());

    runCommand('new-entry');
    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'x' } });
    expect(screen.queryByLabelText('discard draft')).toBeNull();
  });

  it('[TAG-018] ⌘Enter saves the new entry like ⌘S', async () => {
    clock();
    const { repo } = await seed();
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);
    await screen.findByText(/retry loop/);

    runCommand('new-entry');
    const editor = (await screen.findByLabelText('note body')) as HTMLTextAreaElement;
    fireEvent.input(editor, { target: { value: 'saved by keyboard' } });
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });

    await waitFor(async () => {
      const entries = await repo.listNotes({ tag: 'work', sort: 'created' });
      expect(entries[0].body).toBe('saved by keyboard\n\n#work');
    });
    await waitFor(() => expect(screen.queryByLabelText('note body')).toBeNull());
  });

  it('[TAG-006] shows one page of a thousand entries without waiting on the whole stream', async () => {
    const repo = testRepo();
    await repo.importNotes(
      Array.from({ length: 1000 }, (_, i) => ({
        createdAt: Date.UTC(2020, 0, 1) + i * 1000,
        modifiedAt: Date.UTC(2020, 0, 1) + i * 1000,
        body: `entry ${i}\n\n#work`,
      })),
    );
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);

    expect(await screen.findByText('entry 999')).toBeTruthy(); // newest first
    expect(screen.getByText('1000 entries')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'load older' })).toBeTruthy();
    // Only a page is in the DOM, not a thousand cards.
    expect(document.querySelectorAll('.tag-entry')).toHaveLength(50);
  }, 30_000);

  it('[TAG-006] pages with "load older" instead of rendering the whole history', async () => {
    clock();
    const repo = testRepo();
    for (let i = 0; i < 127; i++) {
      const id = await repo.createNote('note');
      await repo.saveBody(id, `entry ${i}\n\n#work`);
    }
    renderWithRepo(() => <TagView tag="work" onOpen={() => {}} />, repo);

    // The first page is 50 rows, newest first: 126 down to 77.
    expect(await screen.findByText('entry 77')).toBeTruthy();
    expect(screen.queryByText('entry 76')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'load older' }));
    expect(await screen.findByText('entry 0')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'load older' })).toBeNull());
  });
});

describe('tag dashboard', () => {
  it('[TAG-010 TAG-011] shows the newest five as read-write columns, items included, and truncates the rest', async () => {
    clock();
    const repo = testRepo();
    for (let i = 0; i < 7; i++) {
      const id = await repo.createNote('note');
      await repo.saveBody(id, `entry ${i}\n\n#work`);
    }
    // One of them has a child, to prove the columns edit items, not just the body.
    const withItem = (await repo.listNotes({ tag: 'work', sort: 'created' }))[0].id;
    await repo.addItem(withItem, 'fruit');
    renderWithRepo(() => <DashboardView tag="work" onOpen={() => {}} />, repo);

    const editors = () => [...document.querySelectorAll('.dashboard textarea.editor')] as HTMLTextAreaElement[];
    await waitFor(() => expect(editors()).toHaveLength(5));
    expect(document.querySelectorAll('.dashboard .page.column')).toHaveLength(5);
    expect(editors()[0].value).toContain('entry 2'); // oldest first, newest at the right
    expect(editors()[4].value).toContain('entry 6');
    expect(editors().some((el) => el.value.includes('entry 1'))).toBe(false); // the cap truncates
    // Children are editable here, unlike the stream's read-only rows.
    expect(await screen.findByDisplayValue('fruit')).toBeTruthy();
    expect(document.querySelector('.item-text')).toBeTruthy();

    // The wide target under a note works per column: the newest one has a child, so it focuses the
    // add row, and its neighbour (no items) focuses its own editor.
    const add = await screen.findByLabelText('new item');
    const columns = [...document.querySelectorAll('.dashboard .page.column')] as HTMLElement[];
    fireEvent.mouseDown(columns[4]);
    expect(document.activeElement).toBe(add);
    const neighbourEditor = columns[3].querySelector('textarea.editor') as HTMLTextAreaElement;
    fireEvent.mouseDown(columns[3]);
    expect(document.activeElement).toBe(neighbourEditor);
  });
});
