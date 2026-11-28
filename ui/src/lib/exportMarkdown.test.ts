import { describe, expect, it } from 'vitest';
import type { ExportNote } from '../db/types';
import { checklist, markdownFiles, slug } from './exportMarkdown';

const note = (over: Partial<ExportNote>): ExportNote => ({
  id: 'n1',
  kind: 'note',
  title: '',
  body: '',
  created: 0,
  updated: 0,
  deleted: 0,
  stamps: '{}',
  items: [],
  ...over,
});

const item = (over: Partial<ExportNote['items'][number]>) => ({
  id: 'i1',
  note_id: 'n1',
  text: '',
  done: 0,
  ordering: 1,
  depth: 0,
  deleted: 0,
  updated: 0,
  stamps: '{}',
  ...over,
});

describe('markdown export', () => {
  it('writes a note body verbatim', () => {
    const files = markdownFiles([note({ title: 'Lab notes', body: '# Lab notes\n\ncoalesce the retries' })]);
    expect(files[0].path).toBe('lab-notes.md');
    expect(files[0].text).toBe('# Lab notes\n\ncoalesce the retries');
  });

  it('renders a list as a nested GFM checklist', () => {
    const files = markdownFiles([
      note({
        kind: 'todo',
        title: 'Work',
        items: [
          item({ text: 'buy milk' }),
          item({ text: 'call the bank', depth: 1, done: 1 }),
        ],
      }),
    ]);
    expect(files[0].path).toBe('work.md');
    expect(files[0].text).toBe('# Work\n\n- [ ] buy milk\n  - [x] call the bank\n');
  });

  it('falls back to untitled and de-dupes case-insensitively', () => {
    const files = markdownFiles([
      note({ id: 'a', title: 'Note' }),
      note({ id: 'b', title: 'note' }),
      note({ id: 'c', title: '   ' }),
    ]);
    expect(files.map((file) => file.path)).toEqual(['note.md', 'note-2.md', 'untitled.md']);
  });

  it('strips characters a filename cannot hold', () => {
    expect(slug('a/b:c "d"')).toBe('abc-d');
    expect(checklist(note({ kind: 'todo', title: 'x' }))).toBe('# x\n');
  });
});
