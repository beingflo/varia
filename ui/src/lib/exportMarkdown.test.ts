import { describe, expect, it } from 'vitest';
import type { ExportNote, Item } from '../db/types';
import { checklistItem, markdownFiles, slug } from './exportMarkdown';

const note = (over: Partial<ExportNote>): ExportNote => ({
  id: 'n1',
  container: null,
  title: '',
  body: '',
  done: 0,
  deleted: 0,
  created: 0,
  created_lamport: 0,
  created_device: 'd',
  updated: 0,
  lamport: 0,
  device: 'd',
  items: [],
  ...over,
});

const item = (over: Partial<Item>): Item => ({
  id: 'i1',
  container: 'n1',
  title: '',
  body: '',
  done: 0,
  deleted: 0,
  created: 0,
  created_lamport: 0,
  created_device: 'd',
  updated: 0,
  lamport: 0,
  device: 'd',
  child_count: 0,
  ...over,
});

describe('markdown export', () => {
  it('[EXP-001] writes a note body verbatim', () => {
    const files = markdownFiles([note({ title: 'Lab notes', body: '# Lab notes\n\ncoalesce the retries' })]);
    expect(files[0].path).toBe('lab-notes.md');
    expect(files[0].text).toBe('# Lab notes\n\ncoalesce the retries\n');
  });

  it('[EXP-001] renders items as a GFM checklist after the body', () => {
    const files = markdownFiles([
      note({
        title: 'Work',
        body: 'Work',
        items: [item({ body: 'buy milk' }), item({ id: 'i2', body: 'call the bank\nquote the number', done: 1 })],
      }),
    ]);
    expect(files[0].path).toBe('work.md');
    expect(files[0].text).toBe('Work\n\n- [ ] buy milk\n- [x] call the bank\n  quote the number\n');
  });

  it('[EXP-001] nests a child under its parent, and a grandchild deeper still', () => {
    const files = markdownFiles([
      note({
        title: 'Work',
        body: 'Work',
        items: [
          item({ id: 'parent', container: 'n1', body: 'parent' }),
          item({ id: 'child', container: 'parent', body: 'child\nsecond line' }),
          item({ id: 'grand', container: 'child', body: 'grand' }),
        ],
      }),
    ]);
    expect(files[0].text).toBe(
      'Work\n\n- [ ] parent\n  - [ ] child\n    second line\n    - [ ] grand\n',
    );
  });

  it('[EXP-001] falls back to untitled and de-dupes case-insensitively', () => {
    const files = markdownFiles([
      note({ id: 'a', title: 'Note' }),
      note({ id: 'b', title: 'note' }),
      note({ id: 'c', title: '   ' }),
    ]);
    expect(files.map((file) => file.path)).toEqual(['note.md', 'note-2.md', 'untitled.md']);
  });

  it('[EXP-001] strips characters a filename cannot hold, and hides the tag line', () => {
    expect(slug('a/b:c "d"')).toBe('abc-d');
    expect(checklistItem(item({ body: 'buy milk\n\n#work' }))).toEqual(['- [ ] buy milk']);
  });
});
