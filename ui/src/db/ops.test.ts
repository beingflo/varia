import { describe, expect, it } from 'vitest';
import { addTag, aliasesOfLastLine, beats, isDueDate, metadataOfLastLine, removeTag, resolveShorthands, tagLine, tagsOfLastLine, titleFromBody, withoutTagLine } from './ops';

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
    expect(titleFromBody('Head\n\n#work @as[wk]')).toBe('Head');
    expect(titleFromBody('\n@as[wk]')).toBe('');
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

describe('alias metadata', () => {
  it('[DATA-054] reads tags and aliases from the same last line, lower-case ASCII slugs only', () => {
    expect(metadataOfLastLine('entry\n\n#work @as[wk] @as[home-2]')).toEqual({
      tags: ['work'],
      aliases: ['wk', 'home-2'],
    });
    expect(aliasesOfLastLine('entry\n\n@as[alone]')).toEqual(['alone']);
    expect(tagsOfLastLine('entry\n\n#work @as[wk]')).toEqual(['work']);
    // The first line is never metadata; invalid slugs reject the whole line, like an invalid tag.
    expect(metadataOfLastLine('@as[wk]')).toEqual({ tags: [], aliases: [] });
    expect(metadataOfLastLine('entry\n\n@as[WK]')).toEqual({ tags: [], aliases: [] });
    expect(metadataOfLastLine('entry\n\n#work @as[1bad space]')).toEqual({ tags: [], aliases: [] });
  });

  it('[DATA-054] strips and rewrites aliases with their tags, never losing them', () => {
    expect(withoutTagLine('entry\n\n#work @as[wk]')).toBe('entry');
    expect(tagLine(['work'], ['wk', 'home'])).toBe('\n\n#work @as[wk] @as[home]');
    expect(addTag('Buy milk\n\n#work @as[wk]', 'done')).toBe('Buy milk\n\n#work #done @as[wk]');
    expect(removeTag('Buy milk\n\n#work #done @as[wk]', 'done')).toBe('Buy milk\n\n#work @as[wk]');
    expect(removeTag('Buy milk\n\n#work @as[wk]', 'work')).toBe('Buy milk\n\n@as[wk]');
    expect(removeTag('Buy milk\n\n@as[wk]', 'done')).toBe('Buy milk\n\n@as[wk]');
  });

  it('[DATA-056] accepts only a strict YYYY-MM-DD naming a real calendar day', () => {
    expect(isDueDate('2026-12-28')).toBe(true);
    expect(isDueDate('2024-02-29')).toBe(true); // leap
    expect(isDueDate('0099-01-01')).toBe(true); // a four-digit year, never read as 1999
    // Not the strict shape: still a tag, never a due date.
    expect(isDueDate('2026-1-1')).toBe(false);
    expect(isDueDate('2026-12-28x')).toBe(false);
    expect(isDueDate('26-12-28')).toBe(false);
    // The shape but not a day: rejected, never clamped to the day it would have fallen on.
    expect(isDueDate('2026-02-29')).toBe(false); // 2026 is not a leap year
    expect(isDueDate('2026-02-30')).toBe(false);
    expect(isDueDate('2026-13-01')).toBe(false);
    expect(isDueDate('2026-00-10')).toBe(false);
    expect(isDueDate('2026-12-00')).toBe(false);
    expect(isDueDate('work')).toBe(false);
  });
});

describe('date shorthands', () => {
  const today = '2026-12-18';

  it('[DATA-057] rewrites #Nd/#Nw/#Nm on the metadata line to the absolute date', () => {
    expect(resolveShorthands('bla\n\n#2d', today)).toBe('bla\n\n#2026-12-20');
    expect(resolveShorthands('bla\n\n#1d', today)).toBe('bla\n\n#2026-12-19');
    expect(resolveShorthands('bla\n\n#0d', today)).toBe('bla\n\n#2026-12-18');
    expect(resolveShorthands('bla\n\n#3w', today)).toBe('bla\n\n#2027-01-08');
    expect(resolveShorthands('bla\n\n#6m', today)).toBe('bla\n\n#2027-06-18');
    expect(resolveShorthands('bla\n\n#12m', today)).toBe('bla\n\n#2027-12-18');
  });

  it('[DATA-057] keeps other tags and aliases, and rewrites each shorthand in place', () => {
    expect(resolveShorthands('bla\n\n#2d #urgent', today)).toBe('bla\n\n#2026-12-20 #urgent');
    expect(resolveShorthands('bla\n\n#3w @as[wk]', today)).toBe('bla\n\n#2027-01-08 @as[wk]');
    expect(resolveShorthands('bla\n\n#2d #3w', today)).toBe('bla\n\n#2026-12-20 #2027-01-08');
  });

  it('[DATA-057] leaves anything that is not exactly a lowercase shorthand alone', () => {
    expect(resolveShorthands('text #2d more\nnext', today)).toBe('text #2d more\nnext'); // not the tag line
    expect(resolveShorthands('#2d', today)).toBe('#2d'); // the first line is never metadata
    expect(resolveShorthands('bla\n\n#2D', today)).toBe('bla\n\n#2D');
    expect(resolveShorthands('bla\n\n#123d', today)).toBe('bla\n\n#123d');
    expect(resolveShorthands('bla\n\n#d', today)).toBe('bla\n\n#d');
    expect(resolveShorthands('bla\n\n#2dd', today)).toBe('bla\n\n#2dd');
    expect(resolveShorthands('just text', today)).toBe('just text');
  });

  it('[DATA-057] clamps month arithmetic to a real day and is idempotent', () => {
    expect(resolveShorthands('x\n\n#1m', '2026-01-31')).toBe('x\n\n#2026-02-28');
    expect(resolveShorthands('x\n\n#1m', '2024-01-31')).toBe('x\n\n#2024-02-29'); // leap
    expect(resolveShorthands('x\n\n#1m', '2026-03-31')).toBe('x\n\n#2026-04-30');
    const once = resolveShorthands('bla\n\n#7d', today);
    expect(resolveShorthands(once, today)).toBe(once);
    expect(isDueDate(once.split('#')[1])).toBe(true); // the result is a strict due date
  });
});
