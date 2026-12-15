import { describe, expect, it } from 'vitest';
import { addTag, beats, removeTag, tagLine, tagsOfLastLine, titleFromBody, withoutTagLine } from './ops';

describe('stamps', () => {
  it('[DATA-015] orders by lamport, then device', () => {
    expect(beats({ l: 2, d: 'a' }, { l: 1, d: 'z' })).toBe(true);
    expect(beats({ l: 1, d: 'z' }, { l: 2, d: 'a' })).toBe(false);
    expect(beats({ l: 1, d: 'b' }, { l: 1, d: 'a' })).toBe(true);
    expect(beats({ l: 1, d: 'a' }, { l: 1, d: 'a' })).toBe(false);
  });

  it('[DATA-015] wins against nothing', () => {
    expect(beats({ l: 0, d: '' }, undefined)).toBe(true);
  });
});

describe('titles', () => {
  it('[DATA-053] takes the first non-empty line without heading marks, skipping the tag line', () => {
    expect(titleFromBody('\n\n## Plan\nrest')).toBe('Plan');
    expect(titleFromBody('- buy milk\n- eggs')).toBe('buy milk');
    expect(titleFromBody('   ')).toBe('');
    expect(titleFromBody('# Head\n\nbody\n\n#work')).toBe('Head');
    // A body whose only content is a tag line has no title at all.
    expect(titleFromBody('\n#work')).toBe('');
  });

  it('[DATA-053] truncates long titles', () => {
    expect(titleFromBody('x'.repeat(200))).toHaveLength(121);
  });
});

describe('tag lines', () => {
  // The one grammar, shared by the database and the editor: the last line, only when every token
  // is a tag, and never the first line.
  it('[DATA-029] reads tags only from the last line, and never from the first', () => {
    expect(tagsOfLastLine('entry\n\n#work #urgent')).toEqual(['work', 'urgent']);
    expect(tagsOfLastLine('entry\n\n#work\n')).toEqual(['work']);
    // A body that is only `#idea` is plain text: the first line is never a tag line.
    expect(tagsOfLastLine('#idea')).toEqual([]);
    // An empty first line lets a note without text carry a tag line.
    expect(tagsOfLastLine('\n#idea')).toEqual(['idea']);
    expect(tagsOfLastLine('#idea\n#work')).toEqual(['work']);
  });

  it('[DATA-029] reads nothing from a heading, a sentence, or a tag sharing the line', () => {
    expect(tagsOfLastLine('# Work\nbody')).toEqual([]);
    expect(tagsOfLastLine('fixed #work')).toEqual([]);
    expect(tagsOfLastLine('see #work\nnext line')).toEqual([]);
    expect(tagsOfLastLine('')).toEqual([]);
  });

  it('[DATA-029] strips exactly that line, and nothing else', () => {
    expect(withoutTagLine('entry\n\n#work')).toBe('entry');
    expect(withoutTagLine('a\n\nb\n\n#urgent #work\n')).toBe('a\n\nb');
    // No tag line: the body comes back untouched, blank lines included.
    expect(withoutTagLine('a\n\nb\n')).toBe('a\n\nb\n');
  });

  it('[DATA-030] writes the line back in the shape it reads', () => {
    expect(tagLine(['urgent', 'work'])).toBe('\n\n#urgent #work');
  });

  it('[DATA-032] adds and removes one tag, leaving the others and the text alone', () => {
    expect(addTag('Buy milk', 'done')).toBe('Buy milk\n\n#done');
    expect(addTag('Buy milk\n\n#work #urgent', 'done')).toBe('Buy milk\n\n#work #urgent #done');
    expect(addTag('Buy milk\n\n#done', 'done')).toBe('Buy milk\n\n#done');
    expect(removeTag('Buy milk\n\n#work #done', 'done')).toBe('Buy milk\n\n#work');
    expect(removeTag('Buy milk\n\n#done', 'done')).toBe('Buy milk');
    expect(removeTag('Buy milk', 'done')).toBe('Buy milk');
  });

  it('[DATA-032] never leaves more than one blank line before a new tag line', () => {
    expect(addTag('Buy milk\n', 'done')).toBe('Buy milk\n\n#done');
    expect(addTag('Buy milk\n\n\n', 'done')).toBe('Buy milk\n\n#done');
  });
});
