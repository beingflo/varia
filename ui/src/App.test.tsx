import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testRepo } from './db/inProcess';
import type { Repo } from './db/api';
import { runCommand } from './lib/commands';
import { setAutotag } from './lib/settings';
import { renderWithRepo } from './test-utils';
import App from './App';

// CodeMirror needs a real browser; the tests use the same props on a textarea.
vi.mock('./editor/Editor', async () => ({ default: (await import('./editor/TextareaDouble')).default }));
// jsdom has no IndexedDB: the engine only needs a store that loads empty.
vi.mock('./sync/keystore', () => ({ idbAccount: { load: async () => undefined, save: async () => {}, clear: async () => {} } }));

/** Match on the whole rendered text: a title highlight wraps the term in <mark>, which `getByText`
 *  skips because it only reads an element's direct text nodes. */
const textIs = (text: string) => (_: string, el: Element | null) => el?.textContent === text;

const mod = (command: Parameters<typeof runCommand>[0]) => runCommand(command);

describe('App', () => {
  afterEach(() => {
    history.replaceState({}, '', '/');
    localStorage.clear();
    setAutotag('');
    vi.unstubAllGlobals();
  });

  it('[CLNT-006] restores the note named in the url', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'linked body');
    history.replaceState({}, '', `/note/${id}`);
    renderWithRepo(() => <App />, repo);

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'linked body'));
  });

  it('[CLNT-006] opens a list named in the url as an ordinary note', async () => {
    const repo = testRepo();
    const id = await repo.createNote('Work');
    history.replaceState({}, '', `/note/${id}`);
    renderWithRepo(() => <App />, repo);

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'Work'));
  });

  it('[CLNT-006] drops a url naming a note that is gone', async () => {
    history.replaceState({}, '', '/note/missing');
    renderWithRepo(() => <App />, testRepo());

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));
    // The url is replaced once the lookup says the note is not there.
    await waitFor(() => expect(location.pathname).toBe('/'));
  });

  it('[CLNT-006 CLNT-007] goes back to the note it came from', async () => {
    const repo = testRepo();
    const first = await repo.createNote('note');
    await repo.saveBody(first, 'the first');
    const second = await repo.createNote('note');
    await repo.saveBody(second, 'the second');
    history.replaceState({}, '', `/note/${first}`);
    renderWithRepo(() => <App />, repo);
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'the first'));

    // Moving to another note leaves an entry behind, which is what Back undoes.
    mod('list');
    fireEvent.click(await screen.findByText('the second'));
    await waitFor(() => expect(location.pathname).toBe(`/note/${second}`));

    history.back();
    await waitFor(() => expect(location.pathname).toBe(`/note/${first}`));
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'the first'));
  });

  it('[CLNT-019] /~wk redirects a single-note alias to /note/<id> and opens that note', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'aliased body\n\n@as[wk]');
    history.replaceState({}, '', '/~wk');
    renderWithRepo(() => <App />, repo);

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'aliased body\n\n@as[wk]'));
    await waitFor(() => expect(location.pathname).toBe(`/note/${id}`));
  });

  it('[CLNT-019 CLNT-020] /~wk opens the column dashboard when several notes share the alias', async () => {
    const repo = testRepo();
    const a = await repo.createNote('note');
    await repo.saveBody(a, 'first\n\n@as[wk]');
    const b = await repo.createNote('note');
    await repo.saveBody(b, 'second\n\n@as[wk]');
    history.replaceState({}, '', '/~wk');
    renderWithRepo(() => <App />, repo);

    await waitFor(() => expect(document.querySelectorAll('.dashboard .page.column')).toHaveLength(2));
    expect(location.pathname).toBe('/~wk');
    expect(document.querySelector('.dashboard-page header')).toBeNull();
  });

  it('[CLNT-019] an unknown alias falls back to a draft and cleans the url', async () => {
    history.replaceState({}, '', '/~missing');
    renderWithRepo(() => <App />, testRepo());

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));
    await waitFor(() => expect(location.pathname).toBe('/'));
  });

  it('[CLNT-019] aliases on done and deleted notes still resolve', async () => {
    const repo = testRepo();
    const done = await repo.createNote('note');
    await repo.saveBody(done, 'archived\n\n#done @as[old]');
    const gone = await repo.createNote('note');
    await repo.saveBody(gone, 'gone\n\n@as[lost]');
    await repo.removeItem(gone);

    history.replaceState({}, '', '/~old');
    const first = renderWithRepo(() => <App />, repo);
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'archived\n\n#done @as[old]'));
    first.unmount();

    history.replaceState({}, '', '/~lost');
    renderWithRepo(() => <App />, repo);
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'gone\n\n#deleted @as[lost]'));
  });

  it('[CLNT-021] an old per-stream dashboard preference no longer changes the stream view', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'entry\n\n#work');
    localStorage.setItem('varia:stream-view:work', 'dashboard');
    history.replaceState({}, '', '/stream?f=%23work');
    renderWithRepo(() => <App />, repo);

    await waitFor(() => expect(document.querySelector('.tag-page')).toBeTruthy());
    expect(document.querySelector('.dashboard')).toBeNull();
  });

  it('[SRCH-017] Enter on a matching named place opens it from the palette', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'plain text\n\n@as[wk]');
    renderWithRepo(() => <App />, repo);
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));

    mod('list');
    const search = await screen.findByLabelText('search notes');
    fireEvent.input(search, { target: { value: 'wk' } });
    expect(await screen.findByText('~wk')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Enter' });

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'plain text\n\n@as[wk]'));
    await waitFor(() => expect(location.pathname).toBe(`/note/${id}`));
  });

  it('[SRCH-017] modified Enter on a named place opens /~alias in a new tab and keeps the palette', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'plain text\n\n@as[wk]');
    const open = vi.fn();
    vi.stubGlobal('open', open);
    renderWithRepo(() => <App />, repo);
    mod('list');
    const search = await screen.findByLabelText('search notes');
    fireEvent.input(search, { target: { value: 'wk' } });
    await screen.findByText('~wk');
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });

    expect(open.mock.calls[0][0]).toContain('/~wk');
    expect(screen.getByLabelText('search notes')).toBeTruthy();
  });

  it('[EDIT-008] an alias link on first run does not get replaced by the welcome note', async () => {
    history.replaceState({}, '', '/~missing');
    const repo = testRepo();
    renderWithRepo(() => <App firstRun />, repo);

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));
    await new Promise((r) => setTimeout(r, 20));
    expect(await repo.listNotes()).toHaveLength(0);
  });

  it('[CLNT-006] restores the stream and its filter from the url', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'parser work\n\n#work');
    history.replaceState({}, '', '/stream?f=%23work');
    renderWithRepo(() => <App />, repo);

    await waitFor(() =>
      expect((screen.getByLabelText('filter notes') as HTMLInputElement).value).toBe('#work'),
    );
    expect(await screen.findByText(/parser work/)).toBeTruthy();
    // The filter stays in the url, so the stream is a bookmark.
    await waitFor(() => expect(location.search).toBe('?f=%23work'));
  });

  it('[CLNT-015] opens the stream on the stream command', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'a note');
    renderWithRepo(() => <App />, repo);
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));

    mod('stream');
    await waitFor(() => expect(location.pathname).toBe('/stream'));
    expect(await screen.findByLabelText('filter notes')).toBeTruthy();
  });

  it('[STAT-001] restores /stats from the url and keeps it in the address bar', async () => {
    const repo = testRepo();
    await repo.createNote('note');
    history.replaceState({}, '', '/stats');
    renderWithRepo(() => <App />, repo);

    expect(await screen.findByRole('img', { name: /activity:/ })).toBeTruthy();
    expect(location.pathname).toBe('/stats');
  });

  it('[STAT-001 CLNT-015] opens stats on the command and Back returns to the note', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'linked body');
    history.replaceState({}, '', `/note/${id}`);
    renderWithRepo(() => <App />, repo);
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'linked body'));

    mod('stats');
    await waitFor(() => expect(location.pathname).toBe('/stats'));
    await screen.findByRole('img', { name: /activity:/ });

    history.back();
    await waitFor(() => expect(location.pathname).toBe(`/note/${id}`));
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'linked body'));
  });

  it('[STAT-001 CLNT-015] the stats shortcut toggles back to the note it came from', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'linked body');
    history.replaceState({}, '', `/note/${id}`);
    renderWithRepo(() => <App />, repo);
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'linked body'));

    mod('stats');
    await waitFor(() => expect(location.pathname).toBe('/stats'));
    await screen.findByRole('img', { name: /activity:/ });
    // The rail is hidden on the stats page.
    expect(document.querySelector('.rail')).toHaveProperty('classList');
    expect((document.querySelector('.rail') as HTMLElement).classList.contains('off')).toBe(true);

    mod('stats');
    await waitFor(() => expect(location.pathname).toBe(`/note/${id}`));
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'linked body'));
    expect((document.querySelector('.rail') as HTMLElement).classList.contains('off')).toBe(false);
  });

  it('[STAT-001] the stats shortcut leaves a deep-linked stats page for a draft', async () => {
    history.replaceState({}, '', '/stats');
    renderWithRepo(() => <App />, testRepo());
    await screen.findByRole('img', { name: /activity:/ });

    mod('stats');
    await waitFor(() => expect(location.pathname).toBe('/'));
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));
  });

  it('[CLNT-006] /stream with no filter is the whole stream, and drops the param', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'a note');
    history.replaceState({}, '', '/stream');
    renderWithRepo(() => <App />, repo);

    expect(await screen.findByLabelText('filter notes')).toHaveProperty('value', '');
    expect(await screen.findByText('a note')).toBeTruthy();
    await waitFor(() => expect(location.search).toBe(''));
  });

  it('[CLNT-006 CLNT-007] Back and Forward keep the stream filter', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'parser work\n\n#work');
    history.replaceState({}, '', '/stream?f=%23work');
    renderWithRepo(() => <App />, repo);
    await waitFor(() => expect(screen.getByLabelText('filter notes')).toHaveProperty('value', '#work'));

    // Opening the entry is a move; Back returns to the filtered stream, filter and all.
    await screen.findByText(/parser work/);
    fireEvent.click(document.querySelector('.tag-when') as HTMLElement);
    await waitFor(() => expect(location.pathname).toBe(`/note/${id}`));

    history.back();
    await waitFor(() => expect(location.pathname).toBe('/stream'));
    await waitFor(() =>
      expect((screen.getByLabelText('filter notes') as HTMLInputElement).value).toBe('#work'),
    );
    history.forward();
    await waitFor(() => expect(location.pathname).toBe(`/note/${id}`));
  });

  it('[CLNT-015] the stream command opens unfiltered, not the last filter', async () => {
    const repo = testRepo();
    history.replaceState({}, '', '/stream?f=%23home');
    renderWithRepo(() => <App />, repo);
    await waitFor(() => expect(screen.getByLabelText('filter notes')).toHaveProperty('value', '#home'));

    mod('stream');
    await waitFor(() =>
      expect((screen.getByLabelText('filter notes') as HTMLInputElement).value).toBe(''),
    );
    await waitFor(() => expect(location.search).toBe(''));
  });

  it('[CLNT-006] an old /tag link falls back to a draft', async () => {
    const repo = testRepo();
    history.replaceState({}, '', '/tag/work');
    renderWithRepo(() => <App />, repo);

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));
    await waitFor(() => expect(location.pathname).toBe('/'));
  });

  it('[EDIT-007] lands on an empty draft and creates nothing', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App />, repo);

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));
    await new Promise((r) => setTimeout(r, 20));
    expect(await repo.listNotes()).toHaveLength(0);
  });

  it('[CLNT-015] opens a random note on the command', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'the only note');
    renderWithRepo(() => <App />, repo);
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));

    mod('random');
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'the only note'));
    await waitFor(() => expect(location.pathname).toBe(`/note/${id}`));
  });

  it('[EDIT-008] writes the welcome note on a first run', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App firstRun />, repo);

    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    const [summary] = await repo.listNotes();
    expect((await repo.getNote(summary.id))?.body).toContain('welcome to varia');
  });

  it('[EDIT-008] skips the welcome note when the database already has notes', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'already here');
    renderWithRepo(() => <App firstRun />, repo);

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));
    await new Promise((r) => setTimeout(r, 20));
    expect(await repo.listNotes()).toHaveLength(1);
  });

  it('[CLNT-015] opens the note list with the list command and closes it again', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App />, repo);

    mod('list');
    expect(await screen.findByLabelText('search notes')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('search notes')).toBeNull());
  });

  it('[SRCH-015] ⌘Enter opens a new tab and leaves the palette open', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'zebra crossing');
    const other = await repo.createNote('note');
    await repo.saveBody(other, 'plain note');
    const open = vi.fn();
    vi.stubGlobal('open', open);
    renderWithRepo(() => <App />, repo);

    mod('list');
    const search = await screen.findByLabelText('search notes');
    await screen.findByText(textIs('plain note')); // the first page has loaded
    fireEvent.input(search, { target: { value: 'zebra' } });
    // Wait for the debounce to flush, not just for a row: a stale query makes Enter settle first.
    await waitFor(() => expect(screen.queryByText(textIs('plain note'))).toBeNull());
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });

    await waitFor(() => expect(open).toHaveBeenCalled());
    expect(open.mock.calls[0][0]).toContain(`/note/${id}`);
    expect(screen.getByLabelText('search notes')).toBeTruthy();
  });

  it('[CLNT-009] opens the search view prefilled from a ?q= bookmark and drops the param', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'coalesce the retries');
    history.replaceState({}, '', '/?q=coalesce');
    renderWithRepo(() => <App />, repo);

    const input = await screen.findByLabelText('search notes');
    expect(input).toHaveProperty('value', 'coalesce');
    // The editor underneath must not steal the caret back from the search field.
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(await screen.findByText(textIs('coalesce the retries'))).toBeTruthy();
    // The query is read once: the url is clean so a reload does not reopen the palette.
    await waitFor(() => expect(location.search).toBe(''));
  });

  it('[CLNT-009 SRCH-017] ?q= an exact named place opens directly without the palette', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'quick target\n\n@as[quick]');
    history.replaceState({}, '', '/?q=quick');
    renderWithRepo(() => <App />, repo);

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'quick target\n\n@as[quick]'));
    await waitFor(() => expect(location.pathname).toBe(`/note/${id}`));
    expect(location.search).toBe('');
    expect(screen.queryByLabelText('search notes')).toBeNull();
  });

  it('[CLNT-009 SRCH-017] ?q= a shared named place opens its dashboard without the palette', async () => {
    const repo = testRepo();
    const a = await repo.createNote('note');
    await repo.saveBody(a, 'first\n\n@as[quick]');
    const b = await repo.createNote('note');
    await repo.saveBody(b, 'second\n\n@as[quick]');
    history.replaceState({}, '', '/?q=QUICK');
    renderWithRepo(() => <App />, repo);

    await waitFor(() => expect(document.querySelectorAll('.dashboard .page.column')).toHaveLength(2));
    await waitFor(() => expect(location.pathname).toBe('/~quick'));
    expect(location.search).toBe('');
    expect(screen.queryByLabelText('search notes')).toBeNull();
  });

  it('[CLNT-009 SRCH-017] quick alias resolution keeps the app hidden until the target is chosen', async () => {
    const repo = testRepo();
    const a = await repo.createNote('note');
    await repo.saveBody(a, 'first\n\n@as[quick]');
    const b = await repo.createNote('note');
    await repo.saveBody(b, 'second\n\n@as[quick]');
    history.replaceState({}, '', '/?q=quick');
    renderWithRepo(() => <App />, repo);

    // No intermediate blank draft: the first rendered content is the dashboard itself.
    expect(screen.queryByLabelText('note body')).toBeNull();
    await waitFor(() => expect(document.querySelectorAll('.dashboard .page.column')).toHaveLength(2));
  });

  it('[CLNT-009] ?q= a prefix that is not an exact alias still opens the palette', async () => {
    const repo = testRepo();
    const id = await repo.createNote('note');
    await repo.saveBody(id, 'quick target\n\n@as[quick]');
    history.replaceState({}, '', '/?q=qui');
    renderWithRepo(() => <App />, repo);

    const input = await screen.findByLabelText('search notes');
    expect(input).toHaveProperty('value', 'qui');
  });

  it('[CLNT-010] opens a new note for an empty ?q= bookmark, not the search', async () => {
    history.replaceState({}, '', '/?q=');
    renderWithRepo(() => <App />, testRepo());

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));
    expect(screen.queryByLabelText('search notes')).toBeNull();
    // The empty param is still dropped, so a reload stays on the note.
    await waitFor(() => expect(location.search).toBe(''));
  });

  it('[CLNT-013] opens help and settings with the help command, settings on the sync tab', async () => {
    renderWithRepo(() => <App />, testRepo());

    mod('help');
    expect((await screen.findByRole('tab', { name: 'help' })).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('sync now')).toBeTruthy(); // the shortcut list, from BINDINGS

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'help' })).toBeNull());

    mod('settings');
    expect((await screen.findByRole('tab', { name: 'sync' })).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByLabelText('account token')).toBeTruthy();
  });

  it('[SRCH-013] gives the caret back to the editor after the list closes', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App />, repo);

    const editor = await screen.findByLabelText('note body');
    expect(document.activeElement).toBe(editor);

    mod('list');
    await screen.findByLabelText('search notes');
    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('note body')));
  });

  it('[ITEM-008] adds the first item only after the note has text', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App />, repo);
    await screen.findByLabelText('note body');

    // A blank note cannot hold an item: the command asks for a first line and writes nothing.
    mod('add-item');
    await waitFor(() => expect(screen.getByText('write a first line, then add items')).toBeTruthy());
    expect(await repo.listNotes()).toHaveLength(0);

    fireEvent.input(screen.getByLabelText('note body'), { target: { value: 'Work' } });
    mod('add-item');
    const add = await screen.findByLabelText('new item');
    await waitFor(() => expect(document.activeElement).toBe(add));

    fireEvent.input(add, { target: { value: 'milk' } });
    fireEvent.keyDown(add, { key: 'Enter' });
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    const [list] = await repo.listNotes();
    await waitFor(async () => expect((await repo.items(list.id)).map((i) => i.body)).toEqual(['milk']));
  });

  it('[EDIT-007] leaves no note behind when an add-item is abandoned for a new note', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App />, repo);
    await screen.findByLabelText('note body');

    mod('add-item');
    await waitFor(() => expect(screen.getByText('write a first line, then add items')).toBeTruthy());
    mod('new-note');
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));
    expect(await repo.listNotes()).toHaveLength(0);
  });

  it('[EDIT-007] keeps the text on screen after saving a draft', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App />, repo);

    const editor = await screen.findByLabelText('note body');
    fireEvent.input(editor, { target: { value: 'keep me' } });
    runCommand('save');

    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByLabelText('note body')).toHaveProperty('value', 'keep me');
  });

  it('[EDIT-016] saves the previous draft when a new note is requested right away', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'alpha' } });
    mod('save');
    mod('new-note'); // no waiting between the two

    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));
    fireEvent.input(screen.getByLabelText('note body'), { target: { value: 'beta' } });
    mod('save');

    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(2));
    const titles = (await repo.listNotes()).map((n) => n.title).sort();
    expect(titles).toEqual(['alpha', 'beta']);
  });

  it('[EDIT-007] returns to a fresh draft with the new-note command', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App />, repo);

    const editor = await screen.findByLabelText('note body');
    fireEvent.input(editor, { target: { value: 'something' } });
    fireEvent.blur(editor);
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));

    mod('new-note');
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', ''));
  });

  it('[TOUCH-004] deletes the open note with the delete command', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'doomed' } });
    fireEvent.blur(screen.getByLabelText('note body'));
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));

    mod('delete');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(0));
    expect(screen.getByLabelText('note body')).toHaveProperty('value', '');
  });

  it('[TOUCH-004] undoes a delete, bringing the note back', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'doomed' } });
    fireEvent.blur(screen.getByLabelText('note body'));
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));

    mod('delete');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(0));

    runCommand('undo-delete');
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    await waitFor(() => expect(screen.getByLabelText('note body')).toHaveProperty('value', 'doomed'));
  });

  it('[EDIT-016] flushes an unsaved draft before switching to the list', async () => {
    const repo = testRepo();
    renderWithRepo(() => <App />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), {
      target: { value: 'draft that must survive the switch' },
    });
    mod('list');

    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(1));
    expect(((await repo.listNotes())[0] as { title: string }).title).toBe('draft that must survive the switch');
  });

  it('[CLNT-023] shows a reached due date on the note view and opens its note', async () => {
    const repo = testRepo();
    const id = await repo.createNote('Pay rent\n\n#2020-01-01');
    renderWithRepo(() => <App />, repo);

    const row = (await screen.findByText('Pay rent')).closest('button')!;
    fireEvent.click(row);
    await waitFor(() => expect(location.pathname).toBe(`/note/${id}`));
    await waitFor(() =>
      expect(screen.getByLabelText('note body')).toHaveProperty('value', 'Pay rent\n\n#2020-01-01'),
    );
  });

  it('[CLNT-023] shows the due box on the stream view too, but never on stats', async () => {
    const repo = testRepo();
    await repo.createNote('Pay rent\n\n#2020-01-01');
    history.replaceState({}, '', '/stream');
    renderWithRepo(() => <App />, repo);
    expect(await screen.findByText('Pay rent')).toBeTruthy();
    expect(document.querySelector('.due-box')).toBeTruthy();

    mod('stats');
    await waitFor(() => expect(location.pathname).toBe('/stats'));
    await screen.findByRole('img', { name: /activity:/ });
    expect(document.querySelector('.due-box')).toBeNull();
  });

  it('[CLNT-023] a due row saves the draft being left before opening the note', async () => {
    const repo = testRepo();
    const id = await repo.createNote('Pay rent\n\n#2020-01-01');
    renderWithRepo(() => <App />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), {
      target: { value: 'half-written, must not be lost' },
    });
    fireEvent.click((await screen.findByText('Pay rent')).closest('button')!);

    await waitFor(() => expect(location.pathname).toBe(`/note/${id}`));
    await waitFor(async () => expect(await repo.listNotes()).toHaveLength(2));
    expect(
      ((await repo.listNotes()).find((n) => n.id !== id) as { title: string }).title,
    ).toBe('half-written, must not be lost');
  });

  it('[CLNT-024] shows the context chip and clears it with the x', async () => {
    const repo = testRepo();
    await repo.createNote('a note\n\n#work');
    setAutotag('work');
    renderWithRepo(() => <App />, repo);

    expect(await screen.findByRole('button', { name: '#work' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'clear context tag' }));
    await waitFor(() => expect(document.querySelector('.autotag')).toBeNull());
  });

  it('[CLNT-024] the context command opens the picker, and a pick sets the tag', async () => {
    const repo = testRepo();
    await repo.createNote('a note\n\n#work');
    renderWithRepo(() => <App />, repo);

    mod('context');
    await screen.findByLabelText('context tag');
    fireEvent.click(await screen.findByRole('button', { name: '#work' }));
    await waitFor(() => expect(document.querySelector('.autotag')?.textContent).toContain('#work'));
    expect(screen.queryByLabelText('context tag')).toBeNull();
  });

  it('[CLNT-024] closing the picker returns focus to the note', async () => {
    const repo = testRepo();
    await repo.createNote('a note\n\n#work');
    renderWithRepo(() => <App />, repo);
    const note = await screen.findByLabelText('note body');

    mod('context');
    fireEvent.keyDown(await screen.findByLabelText('context tag'), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(note));
  });

  it('[CLNT-024] the picker swallows ctrl+k and moves on ctrl+j/k', async () => {
    const repo = testRepo();
    await repo.createNote('a\n\n#home');
    await repo.createNote('b\n\n#work');
    renderWithRepo(() => <App />, repo);

    mod('context');
    const input = await screen.findByLabelText('context tag');
    await screen.findByRole('button', { name: '#home' }); // the tags have loaded

    // A bubble listener stands in for the global search handler: the picker's capture listener must stop it.
    const global = vi.fn();
    window.addEventListener('keydown', global);

    // none -> home -> work -> (ctrl+k) home. Ctrl+K moves and never opens search.
    fireEvent.keyDown(input, { key: 'j', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'j', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'k', ctrlKey: true });
    expect(global).not.toHaveBeenCalled();
    window.removeEventListener('keydown', global);

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(document.querySelector('.autotag')?.textContent).toContain('#home'));
  });

  it('[CLNT-024] the chip stays visible while the picker is open', async () => {
    const repo = testRepo();
    await repo.createNote('a note\n\n#work');
    setAutotag('work');
    renderWithRepo(() => <App />, repo);

    mod('context');
    await screen.findByLabelText('context tag');
    expect(document.querySelector('.autotag')?.textContent).toContain('#work');
  });

  it('[CLNT-024] none is the first row, so the command then Enter clears the context', async () => {
    const repo = testRepo();
    await repo.createNote('a note\n\n#work');
    setAutotag('work');
    renderWithRepo(() => <App />, repo);

    mod('context');
    await screen.findByLabelText('context tag');
    fireEvent.keyDown(window, { key: 'Enter' }); // cursor starts on "none"
    await waitFor(() => expect(document.querySelector('.autotag')).toBeNull());
    expect(screen.queryByLabelText('context tag')).toBeNull();
  });

  it('[CLNT-024] typing moves the cursor to the first matching tag', async () => {
    const repo = testRepo();
    await repo.createNote('a\n\n#work');
    await repo.createNote('b\n\n#home');
    renderWithRepo(() => <App />, repo);

    mod('context');
    fireEvent.input(await screen.findByLabelText('context tag'), { target: { value: 'ho' } });
    await new Promise((resolve) => setTimeout(resolve, 10)); // the cursor effect settles
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(document.querySelector('.autotag')?.textContent).toContain('#home'));
  });

  it('[CLNT-024] typing hides the none row', async () => {
    const repo = testRepo();
    await repo.createNote('a\n\n#work');
    renderWithRepo(() => <App />, repo);

    mod('context');
    const input = await screen.findByLabelText('context tag');
    expect(await screen.findByRole('button', { name: 'none' })).toBeTruthy();
    fireEvent.input(input, { target: { value: 'w' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'none' })).toBeNull());
  });

  it('[CLNT-024] the picker shows no empty state before the tag list has loaded', async () => {
    const base = testRepo();
    let release: (names: string[]) => void = () => {};
    const slow = new Promise<string[]>((resolve) => {
      release = resolve;
    });
    const repo: Repo = { ...base, tags: () => slow };
    renderWithRepo(() => <App />, repo);

    mod('context');
    await screen.findByLabelText('context tag');
    expect(screen.queryByText(/no tags yet/)).toBeNull(); // pending is not "empty"
    release(['work']);
    expect(await screen.findByRole('button', { name: '#work' })).toBeTruthy();
  });

  it('[CLNT-024] no context chip on stats or the place dashboard', async () => {
    const repo = testRepo();
    await repo.createNote('a note\n\n#work');
    setAutotag('work');

    history.replaceState({}, '', '/stats');
    renderWithRepo(() => <App />, repo);
    await screen.findByRole('img', { name: /activity:/ });
    expect(document.querySelector('.autotag')).toBeNull();
  });

  it('[CLNT-024] no context chip on a place dashboard', async () => {
    const repo = testRepo();
    await repo.createNote('one\n\n@as[wk]');
    await repo.createNote('two\n\n@as[wk]');
    setAutotag('work');

    history.replaceState({}, '', '/~wk');
    renderWithRepo(() => <App />, repo);
    expect((await screen.findAllByLabelText('note body')).length).toBe(2);
    expect(document.querySelector('.autotag')).toBeNull();
  });

  it('[CLNT-024 CLNT-025] random stays inside the context', async () => {
    const repo = testRepo();
    const work = await repo.createNote('work note\n\n#work');
    await repo.createNote('home note\n\n#home');
    setAutotag('work');
    renderWithRepo(() => <App />, repo);

    mod('random');
    await waitFor(() => expect(location.pathname).toBe(`/note/${work}`));
  });

  it('[CLNT-024] a new note typed under a context is stamped with it', async () => {
    const repo = testRepo();
    setAutotag('work');
    renderWithRepo(() => <App />, repo);

    fireEvent.input(await screen.findByLabelText('note body'), { target: { value: 'fresh' } });
    mod('save');
    await waitFor(async () => {
      expect((await repo.listNotes()).map((note) => note.body)).toContain('fresh\n\n#work');
    });
  });
});
