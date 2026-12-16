import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testRepo } from '../db/inProcess';
import { renderWithRepo } from '../test-utils';
import DashboardView from './DashboardView';

// CodeMirror needs a real browser; the tests use the same props on a textarea.
vi.mock('../editor/Editor', async () => ({ default: (await import('../editor/TextareaDouble')).default }));

function clock() {
  let now = 1_700_000_000_000;
  return vi.spyOn(Date, 'now').mockImplementation(() => now++);
}

afterEach(() => vi.restoreAllMocks());

describe('named-place dashboard', () => {
  it('[CLNT-020] shows at most five notes as read-write columns, oldest left, newest right, with no header', async () => {
    clock();
    const repo = testRepo();
    for (let i = 0; i < 7; i++) {
      const id = await repo.createNote('note');
      await repo.saveBody(id, `entry ${i}\n\n@as[wk]`);
    }
    const withItem = (await repo.notesForAlias('wk'))[0];
    await repo.addItem(withItem, 'fruit');
    renderWithRepo(() => <DashboardView alias="wk" onOpen={() => {}} />, repo);

    const editors = () => [...document.querySelectorAll('.dashboard textarea.editor')] as HTMLTextAreaElement[];
    await waitFor(() => expect(editors()).toHaveLength(5));
    expect(document.querySelectorAll('.dashboard .page.column')).toHaveLength(5);
    expect(editors()[0].value).toContain('entry 2'); // the five newest, oldest on the left
    expect(editors()[4].value).toContain('entry 6');
    expect(editors().some((el) => el.value.includes('entry 1'))).toBe(false);
    expect(document.querySelector('.dashboard-page h1')).toBeNull();
    expect(document.querySelector('.dashboard-page header')).toBeNull();

    // Children are editable here, unlike the stream's read-only rows.
    expect(await screen.findByDisplayValue('fruit')).toBeTruthy();
    const add = await screen.findByLabelText('new item');
    const columns = [...document.querySelectorAll('.dashboard .page.column')] as HTMLElement[];
    fireEvent.mouseDown(columns[4]);
    expect(document.activeElement).toBe(add);
  });

  it('[CLNT-020] shows only the notes carrying the place, newest first reversed', async () => {
    clock();
    const repo = testRepo();
    const a = await repo.createNote('note');
    await repo.saveBody(a, 'one\n\n@as[wk]');
    const b = await repo.createNote('note');
    await repo.saveBody(b, 'two\n\n@as[home]');
    const c = await repo.createNote('note');
    await repo.saveBody(c, 'three\n\n@as[wk]');
    renderWithRepo(() => <DashboardView alias="wk" onOpen={() => {}} />, repo);

    const editors = () => [...document.querySelectorAll('.dashboard textarea.editor')] as HTMLTextAreaElement[];
    await waitFor(() => expect(editors()).toHaveLength(2));
    expect(editors().map((el) => el.value)).toEqual(['one\n\n@as[wk]', 'three\n\n@as[wk]']);
  });
});
