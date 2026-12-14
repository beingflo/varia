import { describe, expect, it } from 'vitest';
import { parseQuery } from './query';

describe('parseQuery', () => {
  it('[SRCH-016] splits a query into tag operators and text', () => {
    expect(parseQuery('bla #work blu #projects')).toEqual({
      tags: ['work', 'projects'],
      text: 'bla blu',
    });
  });

  it('[SRCH-016] keeps text order and drops the operators from it', () => {
    expect(parseQuery('#a one two #b three')).toEqual({ tags: ['a', 'b'], text: 'one two three' });
  });

  it('[SRCH-016] is empty for nothing, and text for anything without a tag', () => {
    expect(parseQuery('')).toEqual({ tags: [], text: '' });
    expect(parseQuery('   \t\n ')).toEqual({ tags: [], text: '' });
    expect(parseQuery('plain words')).toEqual({ tags: [], text: 'plain words' });
  });

  it('[SRCH-016] a bare `#` is not a tag operator', () => {
    // Length one: it is text, so a user typing `#` does not filter everything out.
    expect(parseQuery('#')).toEqual({ tags: [], text: '#' });
    expect(parseQuery('# work')).toEqual({ tags: [], text: '# work' });
  });

  it('[SRCH-016] a repeated operator is applied once', () => {
    expect(parseQuery('#work #work #work')).toEqual({ tags: ['work'], text: '' });
    expect(parseQuery('#work x #work')).toEqual({ tags: ['work'], text: 'x' });
  });

  it('[SRCH-016] keeps tag casing, and punctuation glued to a token', () => {
    // The tag is whatever follows `#`; tags are stored as typed, so case is preserved.
    expect(parseQuery('#Arbeit #snake_case')).toEqual({ tags: ['Arbeit', 'snake_case'], text: '' });
    // No space between them: the whole token is one tag operator.
    expect(parseQuery('#a#b')).toEqual({ tags: ['a#b'], text: '' });
    expect(parseQuery('#work,')).toEqual({ tags: ['work,'], text: '' });
  });

  it('[SRCH-016] splits on all whitespace, not only spaces', () => {
    expect(parseQuery('one\t#two\nthree')).toEqual({ tags: ['two'], text: 'one three' });
  });
});
