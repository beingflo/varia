/** Pure op helpers — no SQL here, so they are cheap to test. */

/** Last-writer stamp, in the compact shape it is stored in JSON: lamport `l`, device `d`. */
export type Stamp = { l: number; d: string };

/** Total order over devices: lamport first, device id as the deterministic tiebreak. */
export function beats(a: Stamp, b: Stamp | null | undefined): boolean {
  if (!b) return true;
  return a.l > b.l || (a.l === b.l && a.d > b.d);
}

const TAG = /^#[\p{L}\p{N}_-]+$/u;
const ALIAS = /^@as\[([a-z0-9][a-z0-9_-]*)\]$/;
const DUE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Whether a tag name is a due date: `YYYY-MM-DD`, and a real calendar day. `2026-02-30` is a tag
 * like any other, never clamped to the day it would have fallen on. Pure calendar arithmetic —
 * no epoch, no offset — so a DST boundary cannot move it.
 */
export function isDueDate(name: string): boolean {
  const m = DUE.exec(name);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const at = new Date(Date.UTC(2000, month - 1, day));
  at.setUTCFullYear(year);
  return at.getUTCMonth() === month - 1 && at.getUTCDate() === day;
}

/** A relative due date shorthand: one or two digits and `d`/`w`/`m`, lowercase, lower bound zero. */
const SHORTHAND = /^#(\d{1,2})([dwm])$/;

/** `today` plus `n` days/weeks/months as `YYYY-MM-DD`. Months clamp to a real day; no epoch, no DST. */
function addRelative(today: string, n: number, unit: 'd' | 'w' | 'm'): string {
  const [year, month, day] = today.split('-').map(Number);
  const at = new Date(Date.UTC(2000, month - 1, day));
  at.setUTCFullYear(year);
  if (unit === 'm') {
    const into = at.getUTCDate();
    at.setUTCDate(1);
    at.setUTCMonth(at.getUTCMonth() + n);
    // Last day of the target month: day 0 of the next one, in the target year, so leap years and
    // 31st/30th clamps both fall out of the calendar itself.
    const last = new Date(at.getTime());
    last.setUTCMonth(last.getUTCMonth() + 1);
    last.setUTCDate(0);
    at.setUTCDate(Math.min(into, last.getUTCDate()));
  } else {
    at.setUTCDate(at.getUTCDate() + n * (unit === 'w' ? 7 : 1));
  }
  const pad = (x: number) => `${x}`.padStart(2, '0');
  return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
}

/**
 * Rewrites `#2d`/`#3w`/`#6m` on the metadata line to the absolute `#YYYY-MM-DD` they mean, relative
 * to `today`. It only touches a valid metadata line (`DATA-029`), and only tokens that are exactly a
 * shorthand: `#2d` mid-body, `#2D`, `#12dd` or a body that is only `#2d` are left alone. Idempotent,
 * because the result is a strict date and no longer matches. The caller freezes it into the op, so a
 * pulled body is never rewritten against a different clock (`DATA-057`).
 */
export function resolveShorthands(body: string, today: string): string {
  const { tags, aliases } = metadataOfLastLine(body);
  if (!tags.length && !aliases.length) return body;
  const lines = body.split('\n');
  let at = lines.length - 1;
  while (at >= 0 && !lines[at].trim()) at--;
  if (at < 0) return body;
  let changed = false;
  const tokens = lines[at].trim().split(/\s+/).map((token) => {
    const m = SHORTHAND.exec(token);
    if (!m) return token;
    changed = true;
    return `#${addRelative(today, Number(m[1]), m[2] as 'd' | 'w' | 'm')}`;
  });
  if (!changed) return body;
  lines[at] = tokens.join(' ');
  return lines.join('\n');
}

export type TagMetadata = { tags: string[]; aliases: string[] };

/** Whether a whitespace-separated token belongs on the metadata line. */
export const isMetadataToken = (token: string): boolean => TAG.test(token) || ALIAS.test(token);

/**
 * The metadata line, identical in the database and the editor. Split on `\n`, drop trailing blank
 * lines, then the last remaining line is metadata only when every token is a tag or an alias and it
 * is not the first line. So `#idea` alone is plain text, while an empty first line lets a note
 * without text carry metadata. Both readers call this one function, so they cannot disagree.
 */
export function metadataOfLastLine(body: string): TagMetadata {
  const lines = body.split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length < 2) return { tags: [], aliases: [] };
  const tokens = lines[lines.length - 1].trim().split(/\s+/).filter(Boolean);
  if (
    !tokens.length ||
    !tokens.every(isMetadataToken)
  ) return { tags: [], aliases: [] };
  const tags: string[] = [];
  const aliases: string[] = [];
  for (const token of tokens) {
    if (token.startsWith('#')) tags.push(token.slice(1));
    else aliases.push(token.match(ALIAS)![1]);
  }
  return { tags, aliases };
}

export function tagsOfLastLine(body: string): string[] {
  return metadataOfLastLine(body).tags;
}

export function aliasesOfLastLine(body: string): string[] {
  return metadataOfLastLine(body).aliases;
}

/** The metadata line as it is written back: blank line, then the tags and aliases. */
export const tagLine = (tags: string[], aliases: string[] = []): string =>
  `\n\n${[
    ...tags.map((tag) => `#${tag}`),
    ...aliases.map((alias) => `@as[${alias}]`),
  ].join(' ')}`;

/** The body without its trailing metadata line: a stream shows the entry, not the frame. */
export function withoutTagLine(body: string): string {
  const { tags, aliases } = metadataOfLastLine(body);
  if (!tags.length && !aliases.length) return body;
  const lines = body.split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  lines.pop();
  return lines.join('\n').replace(/\n+$/, '');
}

/** The body with `tag` added to its metadata line (or a fresh one), nothing else touched. The
 *  body's own trailing newlines are dropped, so the line is one blank line below the text. */
export function addTag(body: string, tag: string): string {
  const { tags, aliases } = metadataOfLastLine(body);
  if (tags.includes(tag)) return body;
  return withoutTagLine(body).replace(/\n+$/, '') + tagLine([...tags, tag], aliases);
}

/** The body with `tag` removed; an emptied metadata line goes with it. */
export function removeTag(body: string, tag: string): string {
  const { tags, aliases } = metadataOfLastLine(body);
  const remaining = tags.filter((name) => name !== tag);
  const head = withoutTagLine(body);
  return remaining.length || aliases.length ? head + tagLine(remaining, aliases) : head;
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
