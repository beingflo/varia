/** Pure op helpers — no SQL here, so they are cheap to test. */

/** Last-writer stamp, in the compact shape it is stored in JSON: lamport `l`, device `d`. */
export type Stamp = { l: number; d: string };

/** Total order over devices: lamport first, device id as the deterministic tiebreak. */
export function beats(a: Stamp, b: Stamp | null | undefined): boolean {
  if (!b) return true;
  return a.l > b.l || (a.l === b.l && a.d > b.d);
}

const TAG = /^#[\p{L}\p{N}_-]+$/u;

/**
 * The tag line, identical in the database and the editor. Split on `\n`, drop trailing blank lines,
 * then the last remaining line is the tag line only when every token is a tag **and** it is not the
 * first line. So `#idea` alone is plain text, while an empty first line lets a note without text
 * carry a tag line. Both readers call this one function, so they cannot disagree.
 */
export function tagsOfLastLine(body: string): string[] {
  const lines = body.split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length < 2) return [];
  const tokens = lines[lines.length - 1].trim().split(/\s+/).filter(Boolean);
  if (!tokens.length || !tokens.every((token) => TAG.test(token))) return [];
  return tokens.map((token) => token.slice(1));
}

/** The tag line as it is written back: blank line, then the tags. */
export const tagLine = (tags: string[]): string => `\n\n${tags.map((tag) => `#${tag}`).join(' ')}`;

/** The body without its trailing tag line: a tag stream shows the entry, not the frame. */
export function withoutTagLine(body: string): string {
  if (!tagsOfLastLine(body).length) return body;
  const lines = body.split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  lines.pop();
  return lines.join('\n').replace(/\n+$/, '');
}

/** The body with `tag` added to its tag line (or a fresh one), nothing else touched. The body's
 *  own trailing newlines are dropped, so the tag line is one blank line below the text. */
export function addTag(body: string, tag: string): string {
  const tags = tagsOfLastLine(body);
  if (tags.includes(tag)) return body;
  return withoutTagLine(body).replace(/\n+$/, '') + tagLine([...tags, tag]);
}

/** The body with `tag` removed; an emptied tag line goes with it. */
export function removeTag(body: string, tag: string): string {
  const tags = tagsOfLastLine(body).filter((name) => name !== tag);
  const head = withoutTagLine(body);
  return tags.length ? head + tagLine(tags) : head;
}

/** Display title: the first non-empty line before the tag line, without heading marks. */
export function titleFromBody(body: string): string {
  const line = withoutTagLine(body)
    .split('\n')
    .map((l) => l.replace(/^#{1,6}\s+/, '').trim())
    .find((l) => l.length > 0);
  if (!line) return '';
  const title = line.startsWith('- ') || line.startsWith('* ') ? line.slice(2) : line;
  return title.length > 120 ? `${title.slice(0, 120)}…` : title;
}
