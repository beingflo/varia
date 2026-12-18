import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { PlaceHit, Repo } from '../db/api';
import { testRepo } from '../db/inProcess';
import { setAutotag } from '../lib/settings';
import { day } from '../lib/time';
import { renderWithRepo } from '../test-utils';
import NoteList from './NoteList';

/** Match an element by its whole rendered text: a title highlight wraps the term in <mark>, which
 *  `getByText` skips because it only reads an element's direct text nodes. */
const textIs = (text: string) => (_: string, el: Element | null) => el?.textContent === text;

/** The order the palette draws: title matches, then top-level notes, then items. */
async function palette(repo: ReturnType<typeof testRepo>) {
  const top = await repo.searchNotes({ section: 'top' });
  const items = await repo.searchNotes({ section: 'items' });
  return [...top.hits, ...items.hits];
}

async function seed() {
  const repo = testRepo();
  const lab = await repo.createNote('# Lab note\n\ncoalesce the retries\n\n#lab');
  const list = await repo.createNote('Work');
  await repo.addItem(list, 'buy milk');
  return { repo, lab, list };
}

describe('Note list overlay', () => {
  afterEach(() => setAutotag(''));
  it('[SRCH-009] lists notes and hides items until the query is three characters', async () => {
    const { repo } = await seed();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    expect(await screen.findByText('Lab note')).toBeTruthy();
    expect(screen.getByText('Work')).toBeTruthy();
    // An item is noise with a short query: the section waits for three characters.
    expect(screen.queryByText(textIs('Work › buy milk'))).toBeNull();

    const search = screen.getByLabelText('search notes');
    fireEvent.input(search, { target: { value: 'mi' } });
    await waitFor(() => expect(screen.queryByText(textIs('Work › buy milk'))).toBeNull());

    fireEvent.input(search, { target: { value: 'mil' } });
    expect(await screen.findByText(textIs('Work › buy milk'))).toBeTruthy();
  });

  it('[SRCH-006] draws the day a row was ranked by, not a time of day', async () => {
    const { repo } = await seed();
    const work = (await palette(repo)).find((hit) => hit.title === 'Work')!;
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    await screen.findByText('Work');
    const date = screen.getByText('Work').closest('a')!.querySelector('.date')!;
    expect(date.textContent).toBe(day(work.rank_updated));
    expect(date.textContent).not.toMatch(/\d:\d/);
  });

  it('[SRCH-002 SRCH-004] filters by search text, finding an item under its container', async () => {
    const { repo } = await seed();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    await screen.findByText('Lab note');
    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: 'milk' } });
    expect(await screen.findByText(textIs('Work › buy milk'))).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Lab note')).toBeNull());
  });

  it('[CLNT-009] starts prefilled and filtered from an initial query', async () => {
    const { repo } = await seed();
    renderWithRepo(() => <NoteList initialQuery="milk" onOpen={() => {}} onClose={() => {}} />, repo);

    expect(screen.getByLabelText('search notes')).toHaveProperty('value', 'milk');
    expect(screen.getByLabelText<HTMLInputElement>('search notes').selectionStart).toBe('milk'.length);
    expect(await screen.findByText(textIs('Work › buy milk'))).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Lab note')).toBeNull());
  });

  it('[SRCH-008] shows a title match above a newer body-only match', async () => {
    const repo = testRepo();
    await repo.importNotes([
      { createdAt: 1000, modifiedAt: 1000, body: '# zebra heading\n\nnothing' },
      { createdAt: 2000, modifiedAt: 2000, body: '# other\n\nzebra in body' },
    ]);
    renderWithRepo(() => <NoteList initialQuery="zebra" onOpen={() => {}} onClose={() => {}} />, repo);

    expect(await screen.findByText(textIs('zebra heading'))).toBeTruthy();
    const rows = [...document.querySelectorAll('.notes li')].map((li) => li.textContent);
    expect(rows[0]).toContain('zebra heading');
    expect(rows[1]).toContain('other');
    // The matched text in the title is tinted; the body-only row has no mark.
    expect(document.querySelectorAll('.notes mark')).toHaveLength(1);
    expect(document.querySelector('.notes mark')?.textContent).toBe('zebra');
  });

  it('[SRCH-008] pulls a log title match above a note that only matches in the body', async () => {
    const repo = testRepo();
    await repo.importNotes([
      { createdAt: 2000, modifiedAt: 2000, body: '# other\n\nzebra in body' },
      { createdAt: 1000, modifiedAt: 1000, body: 'zebra entry\n\n#work' },
    ]);
    renderWithRepo(() => <NoteList initialQuery="zebra" onOpen={() => {}} onClose={() => {}} />, repo);

    expect(await screen.findByText(textIs('zebra entry'))).toBeTruthy();
    const rows = [...document.querySelectorAll('.notes li')].map((li) => li.textContent);
    // The older log row leads because its first line matches; the section no longer decides.
    expect(rows[0]).toContain('zebra entry');
    expect(rows[1]).toContain('other');
    expect(document.querySelectorAll('.notes mark')).toHaveLength(1);
  });

  it('[SRCH-011] settles typing before a key picks, instead of opening the previous query’s row', async () => {
    const { repo, list } = await seed();
    const onOpen = vi.fn();
    renderWithRepo(() => <NoteList onOpen={onOpen} onClose={() => {}} />, repo);

    await screen.findByText('Lab note');
    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: 'milk' } });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onOpen).not.toHaveBeenCalled();

    await waitFor(() => expect(screen.queryByText('Lab note')).toBeNull());
    fireEvent.keyDown(window, { key: 'Enter' });
    // An item hit opens its container, with the item to focus.
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ container: list })));
  });

  it('[SRCH-015] ⌘Enter opens the row in a new tab, plain Enter in this one', async () => {
    const { repo } = await seed();
    const onOpen = vi.fn();
    const onNew = vi.fn();
    renderWithRepo(
      () => <NoteList initialQuery="Lab" onOpen={onOpen} onClose={() => {}} onOpenInNewTab={onNew} />,
      repo,
    );

    await screen.findByText(textIs('Lab note'));
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(onNew).toHaveBeenCalledWith(expect.objectContaining({ title: 'Lab note' })));
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ title: 'Lab note' })));
  });

  it('[SRCH-003] debounces a burst of keystrokes into one query, for the final text', async () => {
    const { repo } = await seed();
    const spy = vi.spyOn(repo, 'searchNotes');
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    await screen.findByText('Lab note');
    spy.mockClear();

    const input = screen.getByLabelText('search notes');
    fireEvent.input(input, { target: { value: 'm' } });
    fireEvent.input(input, { target: { value: 'mi' } });
    fireEvent.input(input, { target: { value: 'mil' } });
    // The pause has not elapsed, so nothing was queried for the intermediate text.
    expect(spy).not.toHaveBeenCalled();

    await waitFor(() => expect(spy).toHaveBeenCalled());
    // Only the settled term was searched, never 'm' or 'mi'.
    expect(new Set(spy.mock.calls.map(([filter]) => filter?.q))).toEqual(new Set(['mil']));
  });

  it('[SRCH-007] marks a note that has items', async () => {
    const { repo } = await seed();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    await screen.findByText('Work');
    const marked = [...document.querySelectorAll('.notes li')].filter((li) => li.querySelector('.has-items'));
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toContain('Work');
  });

  it('[SRCH-007] keeps the current dot while showing the items glyph on the open note', async () => {
    const { repo, list } = await seed();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} currentId={list} />, repo);

    await screen.findByText('Work');
    const row = [...document.querySelectorAll('.notes li')].find((li) => li.textContent?.includes('Work'))!;
    expect(row.querySelector('.dot')?.textContent).toBe('•');
    expect(row.querySelector('.has-items')?.textContent).toBe('≡');
  });

  it('[SRCH-011] moves the cursor with ctrl+j and ctrl+k', async () => {
    const { repo } = await seed();
    const onOpen = vi.fn();
    renderWithRepo(() => <NoteList onOpen={onOpen} onClose={() => {}} />, repo);

    await screen.findByText('Lab note');
    const listed = await palette(repo);
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: listed[1].id })));

    onOpen.mockClear();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: listed[0].id })));
  });

  it('[SRCH-011] does not move the cursor when the mouse passes over a row', async () => {
    const { repo } = await seed();
    const onOpen = vi.fn();
    renderWithRepo(() => <NoteList onOpen={onOpen} onClose={() => {}} />, repo);

    await screen.findByText('Lab note');
    const listed = await palette(repo);
    const rows = document.querySelectorAll('.notes li');
    fireEvent.mouseOver(rows[1]);
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: listed[0].id })));
  });

  it('[SRCH-012] marks the note that is currently open', async () => {
    const { repo, list } = await seed();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} currentId={list} />, repo);

    await screen.findByText('Work');
    const current = document.querySelector('.notes a[aria-current="true"]');
    expect(current?.textContent).toContain('Work');
    expect(current?.querySelector('.dot')?.textContent).toBe('•');
  });

  it('[SRCH-013] closes on escape', async () => {
    const { repo } = await seed();
    const onClose = vi.fn();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={onClose} />, repo);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('[SRCH-001] lists titled notes and plain entries together in one list, tags below', async () => {
    const repo = testRepo();
    const titled = await repo.createNote('# a real note\n\n#work');
    const entry = await repo.createNote('journal line\n\n#work');
    const onTag = vi.fn();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={onTag} />, repo);

    expect(await screen.findByText('#work')).toBeTruthy();
    expect(screen.getByText('a real note')).toBeTruthy();
    expect(screen.getByText('journal line')).toBeTruthy();
    // One flat list with no section headings at all; a gap sets the tag rows apart, below the notes
    // on an empty query.
    expect(document.querySelectorAll('.row-head')).toHaveLength(0);
    const part = document.querySelector('.tag-part')!;
    const notes = document.querySelector('.overlay > ul.notes')!;
    expect(notes.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByText('#work'));
    expect(onTag).toHaveBeenCalledWith('work');
  });

  it('[SRCH-018] prefilters the palette to the context tag, leaving the field empty', async () => {
    const { repo } = await seed();
    setAutotag('lab');
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);

    expect(await screen.findByText('Lab note')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Work')).toBeNull());
    expect((screen.getByLabelText('search notes') as HTMLInputElement).value).toBe('');
  });

  it('[SRCH-018] hides the tag suggestions under a context but keeps named places', async () => {
    const repo = testRepo();
    await repo.createNote('A note\n\n#lab');
    await repo.createNote('B note\n\n@as[wk]');
    setAutotag('lab');
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} onPlace={vi.fn()} />, repo);
    await screen.findByText('A note');

    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: 'wk' } });
    expect(await screen.findByText('~wk')).toBeTruthy();
    expect(screen.queryByText('tags')).toBeNull();
  });

  it('[DATA-031] a tag whose last live note is deleted leaves the palette on the change ping', async () => {
    const base = testRepo();
    const id = await base.createNote('thing\n\n#archived');
    const listeners = new Set<() => void>();
    const repo: Repo = {
      ...base,
      onChange(fn) {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
    };
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);
    expect(await screen.findByText('#archived')).toBeTruthy();

    await repo.removeItem(id); // soft delete: the note is hidden, so the tag has no live carrier
    listeners.forEach((fn) => fn());
    await waitFor(() => expect(screen.queryByText('#archived')).toBeNull());
  });

  it('[SRCH-016] `#tag` narrows the list to the notes carrying the tag, prefix-matched', async () => {
    const repo = testRepo();
    await repo.createNote('a real note\n\n#work');
    await repo.createNote('unrelated\n\n#home');
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);
    await screen.findByText('a real note');

    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: '#wo' } });
    // The tag operator is an operator, not a tags-only mode: work's note stays, home's goes.
    expect(await screen.findByText('a real note')).toBeTruthy();
    expect(await screen.findByText('#work')).toBeTruthy(); // and the tag is still suggested
    await waitFor(() => expect(screen.queryByText('unrelated')).toBeNull());
  });

  it('[SRCH-016] requires every tag and term: `bla #work blu #projects`', async () => {
    const repo = testRepo();
    await repo.createNote('bla blu\n\n#work #projects');
    await repo.createNote('bla blu\n\n#work');
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);
    await screen.findAllByText(textIs('bla blu'));

    fireEvent.input(screen.getByLabelText('search notes'), {
      target: { value: 'bla #work blu #projects' },
    });
    // Both notes match the terms; only the one carrying both tags survives.
    await waitFor(() => expect(document.querySelectorAll('.notes li a[href="/"]')).toHaveLength(1));
    const notes = await repo.searchNotes({ q: 'bla blu', tags: ['work', 'projects'], section: 'top' });
    expect(notes.total).toBe(1);
  });

  it('[SRCH-016] a tag operator alone reveals items carrying it', async () => {
    const repo = testRepo();
    const list = await repo.createNote('Groceries');
    const item = await repo.addItem(list, 'buy fruit');
    await repo.saveBody(item, 'buy fruit\n\n#work');
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);
    await screen.findByText('Groceries');

    // No words at all: the tag is specific enough to show the items section.
    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: '#work' } });
    expect(await screen.findByText(textIs('Groceries › buy fruit'))).toBeTruthy();
  });

  it('[SRCH-016] a reserved `#deleted` operator lists the tombstone', async () => {
    const repo = testRepo();
    const id = await repo.createNote('doomed');
    await repo.removeItem(id);
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);

    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: '#deleted' } });
    expect(await screen.findByText(textIs('doomed'))).toBeTruthy();
  });

  it('[SRCH-016] a bare `#` is text and leaves the notes up', async () => {
    const repo = testRepo();
    await repo.createNote('a note');
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);
    await screen.findByText('a note');

    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: '#' } });
    expect(await screen.findByText('a note')).toBeTruthy();
  });
});

describe('named places', () => {
  it('[SRCH-017] shows matching places above notes from two characters, one row per alias', async () => {
    const repo = testRepo();
    await repo.createNote('one\n\n@as[wk]');
    await repo.createNote('two\n\n@as[wk]');
    await repo.createNote('three\n\n@as[work]');
    const onPlace = vi.fn();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onPlace={onPlace} />, repo);
    await screen.findByText('one');

    const input = screen.getByLabelText('search notes');
    fireEvent.input(input, { target: { value: 'w' } });
    await new Promise((r) => setTimeout(r, 80));
    expect(screen.queryByText('~wk')).toBeNull(); // one character is too short

    fireEvent.input(input, { target: { value: 'W' } });
    await new Promise((r) => setTimeout(r, 80));
    expect(screen.queryByText('~wk')).toBeNull();

    fireEvent.input(input, { target: { value: 'Wk' } });
    const place = await screen.findByText('~wk');
    expect(place.closest('a')?.textContent).toContain('2 notes');
    expect(screen.queryByText('~work')).toBeNull();
    // Inline as the first row of the ordinary notes list, with no places section or heading.
    const firstRow = document.querySelector('ul.notes li');
    expect(firstRow?.textContent).toContain('~wk');
    expect(document.querySelector('ul.notes.places')).toBeNull();
    expect([...document.querySelectorAll('.row-head')].some((h) => h.textContent === 'places')).toBe(false);

    fireEvent.click(place);
    expect(onPlace).toHaveBeenCalledWith('wk', false);

    fireEvent.input(input, { target: { value: 'Wo' } });
    expect(await screen.findByText('~work')).toBeTruthy();
  });

  it('[SRCH-017] keyboard Enter and modified Enter pick the place under the cursor', async () => {
    const repo = testRepo();
    await repo.createNote('one\n\n@as[wk]');
    const onPlace = vi.fn();
    renderWithRepo(
      () => <NoteList initialQuery="wk" onOpen={() => {}} onClose={() => {}} onPlace={onPlace} />,
      repo,
    );

    await screen.findByText('~wk');
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onPlace).toHaveBeenCalledWith('wk', false);

    onPlace.mockClear();
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    expect(onPlace).toHaveBeenCalledWith('wk', true);
  });

  it('[SRCH-017] paints places and notes in one pass, never notes first and places popping in', async () => {
    const repo = testRepo();
    await repo.createNote('one\n\n@as[wk]');
    let release!: (places: PlaceHit[]) => void;
    const pending = new Promise<PlaceHit[]>((resolve) => (release = resolve));
    const spy = vi.spyOn(repo, 'places').mockImplementation(() => pending);
    renderWithRepo(
      () => <NoteList initialQuery="wk" onOpen={() => {}} onClose={() => {}} onPlace={vi.fn()} />,
      repo,
    );

    await new Promise((r) => setTimeout(r, 30));
    // The note search may have finished, but the place query has not: nothing renders yet.
    expect(screen.queryByText('one')).toBeNull();
    expect(screen.queryByText('~wk')).toBeNull();

    release([{ name: 'wk', count: 1 }]);
    expect(await screen.findByText('~wk')).toBeTruthy();
    expect(screen.getByText('one')).toBeTruthy();
    spy.mockRestore();
  });

  it('[SRCH-017] includes done and deleted notes in the place count', async () => {
    const repo = testRepo();
    const done = await repo.createNote('done\n\n@as[wk]');
    await repo.saveBody(done, 'done\n\n#done @as[wk]');
    const gone = await repo.createNote('gone\n\n@as[wk]');
    await repo.removeItem(gone);
    renderWithRepo(() => <NoteList initialQuery="wk" onOpen={() => {}} onClose={() => {}} onPlace={vi.fn()} />, repo);

    expect(await screen.findByText('~wk')).toBeTruthy();
    expect(screen.getByText('2 notes')).toBeTruthy();
  });
});

describe('palette with thousands of notes', () => {
  const COUNT = 2000;
  let repo: Repo;

  beforeAll(async () => {
    repo = testRepo();
    await repo.importNotes(
      Array.from({ length: COUNT }, (_, i) => ({
        createdAt: Date.UTC(2020, 0, 1) + i * 1000,
        modifiedAt: Date.UTC(2020, 0, 1) + i * 1000,
        body: i === 1234 ? '# a needle\n\nzebra crossing' : `# note ${i}\n\nbody number ${i}`,
      })),
    );
  }, 60_000);

  it('[SRCH-014] draws one page and offers the rest, instead of every row', async () => {
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    expect(await screen.findByText(`note ${COUNT - 1}`)).toBeTruthy();
    expect(document.querySelectorAll('ul.notes li')).toHaveLength(50);
    expect(screen.getByText(`${COUNT - 50} more`)).toBeTruthy();
  });

  it('[SRCH-014] loads the next page when more is clicked', async () => {
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    await screen.findByText(`note ${COUNT - 1}`);
    fireEvent.click(screen.getByText(`${COUNT - 50} more`));

    await waitFor(() => expect(document.querySelectorAll('ul.notes li')).toHaveLength(100));
    expect(screen.getByText(`${COUNT - 100} more`)).toBeTruthy();
  });

  it('[SRCH-002] finds the one needle among thousands and drops the rest', async () => {
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    await screen.findByText(`note ${COUNT - 1}`);
    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: 'zebra' } });

    expect(await screen.findByText('a needle')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(`note ${COUNT - 1}`)).toBeNull());
  });
  it('[SRCH-010] the tag group sits above the notes and does not move when a tag is typed', async () => {
    const repo = testRepo();
    await repo.createNote('a note\n\n#work');
    renderWithRepo(() => <NoteList initialQuery="#work" onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);
    await screen.findByText('a note');
    await waitFor(() => expect(screen.queryByText('#work')).toBeTruthy());

    const overlay = document.querySelector('.overlay')!;
    const part = overlay.querySelector('.tag-part')!;
    const note = [...overlay.querySelectorAll('ul.notes li')].find((li) => li.textContent?.includes('a note'))!;
    expect(part.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('[SRCH-010] a tag query that matches nothing draws no tags group and no empty-state line', async () => {
    const repo = testRepo();
    await repo.createNote('a note\n\n#work');
    renderWithRepo(() => <NoteList initialQuery="#nope" onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(document.querySelector('.tag-part')).toBeNull();
    expect(screen.queryByText('no tag matches')).toBeNull();
  });
  it('[SRCH-010] a lone # keeps the tag suggestions instead of blanking them', async () => {
    const repo = testRepo();
    await repo.createNote('a note\n\n#work');
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);
    await screen.findByText('#work'); // suggested before typing

    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: '#' } });
    await new Promise((resolve) => setTimeout(resolve, 80)); // past the debounce
    expect(screen.getByText('#work')).toBeTruthy();
  });
  it('[SRCH-016] a lone # neither reorders the notes nor blanks the tag suggestions', async () => {
    const repo = testRepo();
    // Fixed stamps: `createNote` in the same millisecond would order the two by a random id.
    await repo.importNotes([
      { body: 'prose # here\nmore', createdAt: 1000, modifiedAt: 1000 }, // a `#` in prose, not a tag
      { body: 'tagged\n\n#work', createdAt: 1000, modifiedAt: 2000 },
    ]);
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);
    await screen.findByText('tagged');

    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: '#' } });
    await new Promise((resolve) => setTimeout(resolve, 80)); // past the debounce

    // The suggestions are still there (the tag prefix is empty, not `#`).
    expect(screen.getByText('#work')).toBeTruthy();
    // The note whose title holds `#` is not boosted above the newest note.
    const rows = [...document.querySelectorAll('ul.notes li')].map((li) => li.textContent);
    expect(rows.findIndex((t) => t?.includes('prose # here'))).toBeGreaterThan(
      rows.findIndex((t) => t?.includes('tagged')),
    );
  });

  it('[SRCH-016] clearing the field brings the full list back at once, not after a debounce', async () => {
    const repo = testRepo();
    await repo.createNote('one');
    await repo.createNote('two\n\n#work');
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);
    await screen.findByText('one');
    const input = screen.getByLabelText('search notes');

    fireEvent.input(input, { target: { value: '#work' } });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(screen.queryByText('one')).toBeNull();

    fireEvent.input(input, { target: { value: '' } });
    // Under the debounce window: only an immediate flush has already restored the list.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('one')).toBeTruthy();
    expect(screen.getByText('two')).toBeTruthy();
  });
});
