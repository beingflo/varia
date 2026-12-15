import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testRepo } from '../db/inProcess';
import { runCommand } from '../lib/commands';
import { flushAll } from '../lib/flush';
import { renderWithRepo } from '../test-utils';
import StreamView from './StreamView';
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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);

    const entries = await screen.findAllByText(/retry loop|sync with X/);
    expect(entries[0].textContent).toContain('the retry loop was the bug');
    // The tag line is part of the entry, drawn apart so it can be muted.
    expect(entries[1].querySelector('.tag-foot')?.textContent).toBe('#work');
    expect(entries[1].textContent).toBe('sync with X about the parser\n\ntried a bigger buffer\n#work');
    expect((screen.getByLabelText('filter notes') as HTMLInputElement).value).toBe('#work');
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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);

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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);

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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);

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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);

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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={onOpen} />, repo);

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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);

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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={onOpen} />, repo);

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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);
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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);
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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);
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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);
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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);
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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);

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
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);

    // The first page is 50 rows, newest first: 126 down to 77.
    expect(await screen.findByText('entry 77')).toBeTruthy();
    expect(screen.queryByText('entry 76')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'load older' }));
    expect(await screen.findByText('entry 0')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'load older' })).toBeNull());
  });

  it('[TAG-005] an unfiltered stream is every top-level note, newest first', async () => {
    clock();
    const repo = testRepo();
    const older = await repo.createNote('note');
    await repo.saveBody(older, 'older note');
    const newer = await repo.createNote('note');
    await repo.saveBody(newer, 'newer note\n\n#work');
    renderWithRepo(() => <StreamView filter="" onFilter={() => {}} onOpen={() => {}} />, repo);

    const entries = await screen.findAllByText(/older note|newer note/);
    expect(entries[0].textContent).toContain('newer note');
    expect(screen.getByText('2 entries')).toBeTruthy();
  });

  it('[SRCH-002] filters the stream by body text with the search semantics', async () => {
    clock();
    const repo = testRepo();
    const a = await repo.createNote('note');
    await repo.saveBody(a, 'the retry loop was the bug');
    const b = await repo.createNote('note');
    await repo.saveBody(b, 'a quiet afternoon');
    renderWithRepo(() => <StreamView filter="retr" onFilter={() => {}} onOpen={() => {}} />, repo);

    expect(await screen.findByText(/retry loop/)).toBeTruthy();
    expect(screen.queryByText(/quiet afternoon/)).toBeNull();
    expect(screen.getByText('1 entry')).toBeTruthy();
  });

  it('[TAG-005] stays chronological when filtered: no title-boost ranking', async () => {
    clock();
    const repo = testRepo();
    const titled = await repo.createNote('note');
    await repo.saveBody(titled, 'zebra heading\n\n#work'); // older, title matches
    const body = await repo.createNote('note');
    await repo.saveBody(body, 'something zebra\n\n#work'); // newer, body-only match
    renderWithRepo(() => <StreamView filter="zebra" onFilter={() => {}} onOpen={() => {}} />, repo);

    const entries = await screen.findAllByText(/zebra/);
    expect(entries[0].textContent).toContain('something zebra');
    expect(entries[1].textContent).toContain('zebra heading');
  });

  it('[TAG-024] applies the `#tag` operator and the text together', async () => {
    clock();
    const repo = testRepo();
    const a = await repo.createNote('note');
    await repo.saveBody(a, 'parser work\n\n#work');
    const b = await repo.createNote('note');
    await repo.saveBody(b, 'parser play\n\n#home');
    renderWithRepo(() => <StreamView filter="#work parser" onFilter={() => {}} onOpen={() => {}} />, repo);

    expect(await screen.findByText(/parser work/)).toBeTruthy();
    expect(screen.queryByText(/parser play/)).toBeNull();
  });

  it('[TAG-022] clips a long body to its first lines and expands it in place', async () => {
    clock();
    const repo = testRepo();
    const id = await repo.createNote('note');
    const body = Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n');
    await repo.saveBody(id, `${body}\n\n#work`);
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);

    await screen.findByText(/line 0/);
    expect(screen.getByText(/line 49/)).toBeTruthy();
    expect(screen.queryByText(/line 50/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'show full note' }));
    expect(await screen.findByText(/line 59/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'show less' })).toBeTruthy();
  });

  it('[TAG-023] `/` moves the caret to the filter', async () => {
    clock();
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'a note');
    renderWithRepo(() => <StreamView filter="" onFilter={() => {}} onOpen={() => {}} />, repo);

    const filter = await screen.findByLabelText('filter notes');
    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(filter);
  });

  it('[TAG-017] files a new entry under the filter\'s tag', async () => {
    clock();
    const repo = testRepo();
    renderWithRepo(() => <StreamView filter="#work todo" onFilter={() => {}} onOpen={() => {}} />, repo);

    runCommand('new-entry');
    const editor = (await screen.findByLabelText('note body')) as HTMLTextAreaElement;
    fireEvent.input(editor, { target: { value: 'an entry' } });
    runCommand('save');
    await waitFor(async () => {
      const [note] = await repo.listNotes({ sort: 'created' });
      expect(note.body).toBe('an entry\n\n#work');
    });
  });

  it('[TAG-017] keeps exactly one blank line before the tag, even if the text ends in a newline', async () => {
    clock();
    const repo = testRepo();
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);

    runCommand('new-entry');
    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'hey\n' } });
    runCommand('save');
    await waitFor(async () => {
      const [note] = await repo.listNotes({ sort: 'created' });
      expect(note.body).toBe('hey\n\n#work');
    });
  });

  it('[TAG-017] files a new entry with no tag when the filter names none', async () => {
    clock();
    const repo = testRepo();
    renderWithRepo(() => <StreamView filter="todo" onFilter={() => {}} onOpen={() => {}} />, repo);

    runCommand('new-entry');
    const editor = (await screen.findByLabelText('note body')) as HTMLTextAreaElement;
    fireEvent.input(editor, { target: { value: 'untagged' } });
    runCommand('save');
    await waitFor(async () => {
      const [note] = await repo.listNotes({ sort: 'created' });
      expect(note.body).toBe('untagged');
    });
  });

  it('[TAG-024] matches every tag and term, and files the draft under all of them', async () => {
    clock();
    const repo = testRepo();
    const a = await repo.createNote('note');
    await repo.saveBody(a, 'bla blu\n\n#work #projects');
    const b = await repo.createNote('note');
    await repo.saveBody(b, 'bla blu\n\n#work');
    renderWithRepo(
      () => <StreamView filter="bla #work blu #projects" onFilter={() => {}} onOpen={() => {}} />,
      repo,
    );

    expect(await screen.findByText(/bla blu/)).toBeTruthy();
    expect(document.querySelectorAll('.tag-entry')).toHaveLength(1);

    runCommand('new-entry');
    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'filed' } });
    runCommand('save');
    await waitFor(async () => {
      const [note] = await repo.listNotes({ sort: 'created' });
      expect(note.body).toBe('filed\n\n#work #projects');
    });
  });

  it('[TAG-023] Enter and Escape commit the filter and drop focus', async () => {
    clock();
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'a note');
    const onFilter = vi.fn();
    renderWithRepo(() => <StreamView filter="" onFilter={onFilter} onOpen={() => {}} />, repo);

    const filter = await screen.findByLabelText('filter notes');
    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(filter);
    fireEvent.input(filter, { target: { value: '#work' } });
    fireEvent.keyDown(filter, { key: 'Enter' });
    expect(onFilter).toHaveBeenCalledWith('#work');
    expect(document.activeElement).not.toBe(filter);

    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(filter);
    fireEvent.input(filter, { target: { value: '#home' } });
    fireEvent.keyDown(filter, { key: 'Escape' });
    expect(onFilter).toHaveBeenLastCalledWith('#home');
    expect(document.activeElement).not.toBe(filter);
  });

  it('[TAG-024] a bare `#` is text, not an empty tag operator', async () => {
    clock();
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'a note');
    renderWithRepo(() => <StreamView filter="#" onFilter={() => {}} onOpen={() => {}} />, repo);

    // The whole list, not nothing: `#` names no tag.
    expect(await screen.findByText('a note')).toBeTruthy();
    expect(screen.getByText('1 entry')).toBeTruthy();
  });

  it('[TAG-017] applies a repeated operator once to the new entry', async () => {
    clock();
    const repo = testRepo();
    renderWithRepo(() => <StreamView filter="#work #work" onFilter={() => {}} onOpen={() => {}} />, repo);

    runCommand('new-entry');
    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'once' } });
    runCommand('save');
    await waitFor(async () => {
      const [note] = await repo.listNotes({ sort: 'created' });
      expect(note.body).toBe('once\n\n#work');
    });
  });

  it('[TAG-022] clips only past 50 lines, at the boundary', async () => {
    clock();
    const repo = testRepo();
    const exact = await repo.createNote('note');
    await repo.saveBody(exact, `${Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n')}\n\n#work`);
    const over = await repo.createNote('note');
    await repo.saveBody(over, `${Array.from({ length: 51 }, (_, i) => `over ${i}`).join('\n')}\n\n#work`);
    renderWithRepo(() => <StreamView filter="#work" onFilter={() => {}} onOpen={() => {}} />, repo);

    // Exactly 50 lines is whole: no control.
    await screen.findByText(/line 49/);
    expect(screen.queryByText(/over 50/)).toBeNull();
    // 51 lines clips at the last one.
    expect(screen.getByRole('button', { name: 'show full note' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'show full note' }));
    expect(await screen.findByText(/over 50/)).toBeTruthy();
    // And it collapses again.
    fireEvent.click(screen.getByRole('button', { name: 'show less' }));
    await waitFor(() => expect(screen.queryByText(/over 50/)).toBeNull());
  });

  it('[TAG-024] a `#deleted` filter shows the tombstoned notes', async () => {
    clock();
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'doomed\n\n#work');
    await repo.removeItem(id);
    renderWithRepo(() => <StreamView filter="#deleted" onFilter={() => {}} onOpen={() => {}} />, repo);

    expect(await screen.findByText(/doomed/)).toBeTruthy();
    expect(screen.getByText('1 entry')).toBeTruthy();
  });

  it('[DATA-034 TAG-003] a deleted item says it went with its container', async () => {
    clock();
    const repo = testRepo();
    const list = await repo.createNote('note');
    await repo.saveBody(list, 'shopping\n\n#work');
    await repo.addItem(list, 'milk');
    await repo.removeItem(list);
    renderWithRepo(() => <StreamView filter="#deleted" onFilter={() => {}} onOpen={() => {}} />, repo);

    await screen.findByText(/shopping/);
    expect(screen.getByText('deleted with container')).toBeTruthy();
  });

  it('[TAG-024] a filter with no match says so', async () => {
    clock();
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'a note');
    renderWithRepo(() => <StreamView filter="zzz" onFilter={() => {}} onOpen={() => {}} />, repo);

    expect(await screen.findByText('nothing matches')).toBeTruthy();
    expect(screen.getByText('0 entries')).toBeTruthy();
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
    renderWithRepo(() => <DashboardView filter="#work" onOpen={() => {}} />, repo);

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

  it('[TAG-010] the dashboard applies the whole filter, text included', async () => {
    clock();
    const repo = testRepo();
    const a = await repo.createNote('note');
    await repo.saveBody(a, 'keep this\n\n#work');
    const b = await repo.createNote('note');
    await repo.saveBody(b, 'drop this\n\n#work');
    renderWithRepo(() => <DashboardView filter="#work keep" onOpen={() => {}} />, repo);

    const editors = () => [...document.querySelectorAll('.dashboard textarea.editor')] as HTMLTextAreaElement[];
    await waitFor(() => expect(editors()).toHaveLength(1));
    expect(editors()[0].value).toContain('keep this');
  });

  it('[TAG-010] an unmatched filter shows the empty dashboard, not every note', async () => {
    clock();
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'a note\n\n#work');
    renderWithRepo(() => <DashboardView filter="#work nothing" onOpen={() => {}} />, repo);

    expect(await screen.findByText('nothing matches #work nothing')).toBeTruthy();
    expect(document.querySelectorAll('.dashboard .page.column')).toHaveLength(0);
  });
});
