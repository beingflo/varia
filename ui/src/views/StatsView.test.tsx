import { fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, expect, it, vi } from 'vitest';
import type { Repo } from '../db/api';
import { testRepo } from '../db/inProcess';
import { dayKey } from '../lib/heatmap';
import { renderWithRepo } from '../test-utils';
import StatsView from './StatsView';

afterEach(() => vi.useRealTimers());

it('[STAT-002 STAT-003 STAT-004] draws every year newest first and refreshes on a database change', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const now = new Date(2025, 2, 5, 12);
  vi.setSystemTime(now);
  const base = testRepo();
  await base.createNote('one');
  await base.createNote('two');
  vi.setSystemTime(new Date(2024, 5, 1, 12));
  await base.createNote('old');
  vi.setSystemTime(now);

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
  renderWithRepo(() => <StatsView />, repo);

  await screen.findByRole('img', { name: '2025 activity: 2 changes' });
  expect(screen.getByRole('img', { name: '2024 activity: 1 change' })).toBeTruthy();
  expect([...document.querySelectorAll('.stats-year h2')].map((el) => el.textContent)).toEqual([
    '2025',
    '2024',
  ]);

  const cell = () => document.querySelector(`rect[data-day="${dayKey(now)}"]`);
  expect(cell()?.getAttribute('data-count')).toBe('2');
  expect(cell()?.getAttribute('data-level')).toBe('2');
  expect(document.querySelector('rect[data-day="2024-06-01"]')?.getAttribute('data-count')).toBe('1');

  // Hovering a cell shows its tooltip at once, without the native title delay.
  fireEvent.mouseMove(cell()!, { clientX: 40, clientY: 50 });
  expect(screen.getByRole('tooltip').textContent).toBe('2025-03-05: 2 changes');
  fireEvent.mouseLeave(document.querySelector('svg.heatmap')!);
  expect(screen.queryByRole('tooltip')).toBeNull();

  await base.createNote('three');
  listeners.forEach((fn) => fn());
  await waitFor(() => expect(cell()?.getAttribute('data-count')).toBe('3'));
  expect(screen.getByRole('img', { name: '2025 activity: 3 changes' })).toBeTruthy();
});
