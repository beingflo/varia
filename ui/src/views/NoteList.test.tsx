import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Repo } from '../db/api';
import { testRepo } from '../db/inProcess';
import { renderWithRepo } from '../test-utils';
import NoteList from './NoteList';

/** The order the palette draws: notes, log, then items. */
async function palette(repo: ReturnType<typeof testRepo>) {
  const notes = await repo.searchNotes({ section: 'notes' });
  const logs = await repo.searchNotes({ section: 'log' });
  const items = await repo.searchNotes({ section: 'items' });
  return [...notes.hits, ...logs.hits, ...items.hits];
}

async function seed() {
  const repo = testRepo();
  const lab = await repo.createNote('# Lab note\n\ncoalesce the retries\n\n#lab');
  const list = await repo.createNote('Work');
  await repo.addItem(list, 'buy milk');
  return { repo, lab, list };
}

describe('Note list overlay', () => {
  it('lists notes and hides items until the query is three characters', async () => {
    const { repo } = await seed();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    expect(await screen.findByText('Lab note')).toBeTruthy();
    expect(screen.getByText('Work')).toBeTruthy();
    // An item is noise with a short query: the section waits for three characters.
    expect(screen.queryByText('Work › buy milk')).toBeNull();

    const search = screen.getByLabelText('search notes');
    fireEvent.input(search, { target: { value: 'mi' } });
    await waitFor(() => expect(screen.queryByText('Work › buy milk')).toBeNull());

    fireEvent.input(search, { target: { value: 'mil' } });
    expect(await screen.findByText('Work › buy milk')).toBeTruthy();
  });

  it('filters by search text, finding an item under its container', async () => {
    const { repo } = await seed();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    await screen.findByText('Lab note');
    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: 'milk' } });
    expect(await screen.findByText('Work › buy milk')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Lab note')).toBeNull());
  });

  it('starts prefilled and filtered from an initial query', async () => {
    const { repo } = await seed();
    renderWithRepo(() => <NoteList initialQuery="milk" onOpen={() => {}} onClose={() => {}} />, repo);

    expect(screen.getByLabelText('search notes')).toHaveProperty('value', 'milk');
    expect(screen.getByLabelText<HTMLInputElement>('search notes').selectionStart).toBe('milk'.length);
    expect(await screen.findByText('Work › buy milk')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Lab note')).toBeNull());
  });

  it('settles typing before a key picks, instead of opening the previous query’s row', async () => {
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

  it('moves the cursor with ctrl+j and ctrl+k', async () => {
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

  it('does not move the cursor when the mouse passes over a row', async () => {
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

  it('marks the note that is currently open', async () => {
    const { repo, list } = await seed();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} currentId={list} />, repo);

    await screen.findByText('Work');
    const current = document.querySelector('.notes a[aria-current="true"]');
    expect(current?.textContent).toContain('Work');
    expect(current?.querySelector('.dot')?.textContent).toBe('•');
  });

  it('closes on escape', async () => {
    const { repo } = await seed();
    const onClose = vi.fn();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={onClose} />, repo);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('splits notes from log entries by their first character, and lists tags below them', async () => {
    const repo = testRepo();
    const titled = await repo.createNote('# a real note\n\n#work');
    const entry = await repo.createNote('journal line\n\n#work');
    const onTag = vi.fn();
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={onTag} />, repo);

    expect(await screen.findByText('#work')).toBeTruthy();
    expect(screen.getByText('a real note')).toBeTruthy();
    expect(screen.getByText('journal line')).toBeTruthy();
    const heads = [...document.querySelectorAll('.row-head')].map((h) => h.textContent);
    expect(heads).toContain('notes');
    expect(heads).toContain('log');
    expect(heads).toContain('tags');

    fireEvent.click(screen.getByText('#work'));
    expect(onTag).toHaveBeenCalledWith('work');
  });

  it('answers only with tags once the query starts with #', async () => {
    const repo = testRepo();
    await repo.createNote('a real note\n\n#work');
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} onTag={vi.fn()} />, repo);
    await screen.findByText('a real note');

    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: '#wo' } });
    expect(await screen.findByText('#work')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('a real note')).toBeNull());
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

  it('draws one page and offers the rest, instead of every row', async () => {
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    expect(await screen.findByText(`note ${COUNT - 1}`)).toBeTruthy();
    expect(document.querySelectorAll('ul.notes li')).toHaveLength(50);
    expect(screen.getByText(`${COUNT - 50} more`)).toBeTruthy();
  });

  it('loads the next page when more is clicked', async () => {
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    await screen.findByText(`note ${COUNT - 1}`);
    fireEvent.click(screen.getByText(`${COUNT - 50} more`));

    await waitFor(() => expect(document.querySelectorAll('ul.notes li')).toHaveLength(100));
    expect(screen.getByText(`${COUNT - 100} more`)).toBeTruthy();
  });

  it('finds the one needle among thousands and drops the rest', async () => {
    renderWithRepo(() => <NoteList onOpen={() => {}} onClose={() => {}} />, repo);

    await screen.findByText(`note ${COUNT - 1}`);
    fireEvent.input(screen.getByLabelText('search notes'), { target: { value: 'zebra' } });

    expect(await screen.findByText('a needle')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(`note ${COUNT - 1}`)).toBeNull());
  });
});
