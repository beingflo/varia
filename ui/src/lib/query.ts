/**
 * A query is search text plus `#tag` operators, the same grammar in the palette and the stream.
 * Every `#word` is a tag (own or inherited) and every other word is a body term; all of them must
 * match. The operators are what a new note is filed under, so `bla #work blu #projects` searches
 * those notes and tags a draft with `work` and `projects`.
 */
export function parseQuery(query: string): { tags: string[]; text: string } {
  const tokens = query.split(/\s+/).filter(Boolean);
  const isTag = (token: string) => token.startsWith('#') && token.length > 1;
  const tags: string[] = [];
  for (const token of tokens) {
    const tag = token.slice(1);
    if (isTag(token) && !tags.includes(tag)) tags.push(tag);
  }
  return { tags, text: tokens.filter((token) => !isTag(token)).join(' ') };
}
