import { beforeAll, describe, expect, it } from 'vitest';
import { testRepo } from './inProcess';
import type { Repo } from './api';

// Thousands of notes meet the palette and the tag streams. These pin the paging contract (a page is
// capped, the total is exact, the needle is found) and the index that keeps display order from
// sorting every note, and materialising each row's counts, before its limit.
const COUNT = 3000;
const NEEDLE = 1234;

let repo: Repo;

beforeAll(async () => {
  repo = testRepo();
  await repo.importNotes(
    Array.from({ length: COUNT }, (_, i) => ({
      createdAt: Date.UTC(2020, 0, 1) + i * 1000,
      modifiedAt: Date.UTC(2020, 0, 1) + i * 1000,
      body: i === NEEDLE ? '# a needle\n\nzebra crossing\n\n#all' : `# note ${i}\n\nbody number ${i}\n\n#all`,
    })),
  );
}, 60_000);

describe('at thousands of notes', () => {
  it('[SRCH-014] counts every note and pages the palette', async () => {
    expect(await repo.countNotes()).toBe(COUNT);

    const first = await repo.searchNotes({ section: 'top', limit: 50 });
    expect(first.hits).toHaveLength(50);
    expect(first.total).toBe(COUNT);
    expect(first.hits[0].title).toBe(`note ${COUNT - 1}`); // newest first

    const more = await repo.searchNotes({ section: 'top', limit: 100 });
    expect(more.hits).toHaveLength(100);
    expect(more.hits[50].title).toBe(`note ${COUNT - 51}`);
  });

  it('[TEST-004] still finds the one note among thousands', async () => {
    const hit = await repo.searchNotes({ q: 'zebra' });
    expect(hit.total).toBe(1);
    expect(hit.hits[0].title).toBe('a needle');
  });

  it('[TEST-004] pages a tag stream without sorting every note first', async () => {
    const started = performance.now();
    const page = await repo.listNotes({ tag: 'all', sort: 'created', limit: 26 });
    const elapsed = performance.now() - started;

    expect(page).toHaveLength(26);
    expect(await repo.countNotes({ tag: 'all' })).toBe(COUNT);
    // Without the (deleted, done, created) index this is seconds at this size; the bound only has
    // to catch that regression, not measure the machine.
    expect(elapsed, `tag stream took ${elapsed.toFixed(0)}ms`).toBeLessThan(1000);
  });
});
