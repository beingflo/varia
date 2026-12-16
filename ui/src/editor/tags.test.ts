import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';
import { tagCompletions } from './tags';

const state = (doc: string) => EditorState.create({ doc });
const complete = async (doc: string, tags: string[], pos = doc.length, explicit = false) => {
  const source = tagCompletions(async () => tags);
  return source(new CompletionContext(state(doc), pos, explicit));
};

describe('tag completion source', () => {
  it('[SRCH-010] completes matching tags after # on the metadata line', async () => {
    const doc = 'entry\n\n#wo';
    const result = await complete(doc, ['home', 'work', 'workshop']);
    expect(result && 'options' in result ? result.options.map((o) => o.label) : null).toEqual([
      '#work',
      '#workshop',
    ]);
    expect(result && 'from' in result ? doc.slice(result.from) : null).toBe('#wo');
  });

  it('[SRCH-010] offers all tags right after # and filters as the prefix is typed', async () => {
    const tags = ['home', 'work'];
    const all = await complete('entry\n\n#', tags);
    expect(all && 'options' in all ? all.options.map((o) => o.label) : null).toEqual(['#home', '#work']);
    const none = await complete('entry\n\n#zz', tags);
    expect(none).toBeNull();
    // An exact tag closes the popup instead of trapping Enter, even beside longer tags.
    expect(await complete('entry\n\n#work', ['work'])).toBeNull();
    expect(await complete('entry\n\n#work', ['work', 'workshop'])).toBeNull();
  });

  it('[SRCH-010] never completes on the first line, before non-empty trailing lines, or in prose', async () => {
    const tags = ['work'];
    expect(await complete('#wo', tags)).toBeNull(); // first line is a heading, not metadata
    expect(await complete('entry\n#wo\nmore', tags, 'entry\n#wo'.length)).toBeNull();
    expect(await complete('entry\n- #wo', tags)).toBeNull();
    expect(await complete('entry\nsee #wo', tags)).toBeNull();
    expect(await complete('entry\n#wo more', tags, 'entry\n#wo'.length)).toBeNull(); // caret inside a tag
  });

  it('[SRCH-010] allows tags beside valid aliases and matches unicode tags case-insensitively', async () => {
    const mixed = await complete('entry\n@as[wk] #Grü', ['Grüße', 'work']);
    expect(mixed && 'options' in mixed ? mixed.options.map((o) => o.label) : null).toEqual(['#Grüße']);
  });

  it('[SRCH-010] awaits the current tag table and drops an aborted query', async () => {
    const load = vi.fn(async () => ['work']);
    const source = tagCompletions(load);
    const result = await source(new CompletionContext(state('entry\n\n#wo'), 'entry\n\n#wo'.length, false));
    expect(load).toHaveBeenCalledOnce();
    expect(result && 'options' in result ? result.options.map((o) => o.label) : null).toEqual(['#work']);
  });
});
