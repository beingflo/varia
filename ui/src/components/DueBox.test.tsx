import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, expect, it, vi } from 'vitest';
import type { Repo } from '../db/api';
import { testRepo } from '../db/inProcess';
import { renderWithRepo } from '../test-utils';
import DueBox from './DueBox';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A repo whose change ping the test can fire by hand, like the worker's BroadcastChannel would. */
function pinging(base: Repo) {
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
  return { repo, ping: () => listeners.forEach((fn) => fn()) };
}

const atNoon = () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 2, 5, 12));
};

it('[CLNT-023] lists reached dates earliest first and opens the clicked note', async () => {
  atNoon();
  const repo = testRepo();
  const later = await repo.createNote('Later\n\n#2026-03-05');
  await repo.createNote('Older\n\n#2026-03-01');
  await repo.createNote('Future\n\n#2026-03-06');
  const onOpen = vi.fn();
  renderWithRepo(() => <DueBox onOpen={onOpen} />, repo);

  const rows = await screen.findAllByRole('button');
  expect(rows.map((el) => el.textContent)).toEqual(['Older2026-03-01', 'Later2026-03-05']);
  expect(screen.queryByText('Future')).toBeNull();

  fireEvent.click(rows[1]);
  expect(onOpen).toHaveBeenCalledWith(later, undefined);
});

it('[CLNT-023] an item row opens its container with the item into view', async () => {
  atNoon();
  const repo = testRepo();
  const list = await repo.createNote('List');
  const item = await repo.createNote('Task\n\n#2026-03-05', list);
  const onOpen = vi.fn();
  renderWithRepo(() => <DueBox onOpen={onOpen} />, repo);

  fireEvent.click((await screen.findByText('Task')).closest('button')!);
  expect(onOpen).toHaveBeenCalledWith(list, item);
});

it('[CLNT-023] draws nothing until a date has arrived', async () => {
  atNoon();
  const repo = testRepo();
  await repo.createNote('Future\n\n#2030-01-01');
  renderWithRepo(() => <DueBox onOpen={() => {}} />, repo);

  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(document.querySelector('.due-box')).toBeNull();
});

it('[CLNT-023] a failed read draws nothing rather than breaking the screen', async () => {
  atNoon();
  const repo: Repo = {
    ...testRepo(),
    dueNotes: async () => {
      throw new Error('boom');
    },
  };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  renderWithRepo(() => <DueBox onOpen={() => {}} />, repo);

  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(document.querySelector('.due-box')).toBeNull();
});

it('[CLNT-023] re-reads when the database changes, so adding a date shows and removing it hides', async () => {
  atNoon();
  const base = testRepo();
  const id = await base.createNote('Task');
  const { repo, ping } = pinging(base);
  renderWithRepo(() => <DueBox onOpen={() => {}} />, repo);
  await waitFor(() => expect(document.querySelector('.due-box')).toBeNull());

  await repo.saveBody(id, 'Task\n\n#2026-03-05');
  ping();
  expect(await screen.findByText('Task')).toBeTruthy();

  await repo.saveBody(id, 'Task');
  ping();
  await waitFor(() => expect(document.querySelector('.due-box')).toBeNull());
});
