// Note-body deltas: a payload of copy/insert ops that rebuilds a body from its parent.
// The format is frozen (design/002). The writer is replaceable — a bad delta costs bytes or falls
// back to a snapshot, never correctness — so only `applyOps` and `deltaHash` are permanent.
import { diffLines } from '../lib/diff';

/** A copy from the parent, `[offset, length]` in UTF-16 code units, or an inserted string. */
export type DeltaOp = [number, number] | string;

// Writer-side constants (design/002). They change the choice, never the format; tune by measuring.
// Measured (delta vs snapshot payload bytes): a delta beats a snapshot from ~40 bytes, so the floor
// only keeps trivially small notes on the simple path. The size gate below serialises the ops and
// compares exactly; measuring the per-entry overhead is unnecessary and was too conservative.
export const DELTA_MIN_BODY = 256; // below this a snapshot is simpler and saves almost nothing
export const DELTA_MAX_DEPTH = 20; // a delta deeper than this costs too much to replay after a hole

const isHighSurrogate = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLowSurrogate = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** FNV-1a over the exact UTF-16 code units: guards apply bugs, not attackers. */
export function deltaHash(body: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < body.length; i += 1) {
    h ^= body.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** True when every surrogate has its partner: what may appear in an insert. */
export function isWellFormedUnicode(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (isHighSurrogate(c)) {
      if (!isLowSurrogate(text.charCodeAt(i + 1))) return false;
      i += 1;
    } else if (isLowSurrogate(c)) {
      return false;
    }
  }
  return true;
}

/**
 * The one interpreter for the format, shared by the reader and the writer's self-check. Strict:
 * anything out of range or of the wrong type throws, and nothing is repaired or guessed.
 */
export function applyOps(parentBody: string, ops: readonly unknown[]): string {
  if (!Array.isArray(ops)) throw new Error('delta ops must be an array');
  let out = '';
  for (const op of ops) {
    if (typeof op === 'string') {
      out += op;
      continue;
    }
    if (!Array.isArray(op) || op.length !== 2) throw new Error('delta entry must be [offset, length] or a string');
    const [offset, length] = op as [unknown, unknown];
    if (!Number.isInteger(offset) || !Number.isInteger(length)) throw new Error('delta offsets must be integers');
    const from = offset as number;
    const len = length as number;
    if (from < 0 || len < 0 || from + len > parentBody.length) throw new Error('delta entry out of range');
    out += parentBody.slice(from, from + len);
  }
  return out;
}

/**
 * Writes a delta from `parentBody` to `newBody`, or `null` when a snapshot is the better op. Never
 * returns a delta that does not rebuild `newBody` exactly.
 */
export function writeDelta(parentBody: string, newBody: string, parentDepth: number): DeltaOp[] | null {
  if (newBody.length < DELTA_MIN_BODY) return null;
  if (parentDepth >= DELTA_MAX_DEPTH) return null;

  const ops = deltaOps(parentBody, newBody);
  for (const op of ops) if (typeof op === 'string' && !isWellFormedUnicode(op)) return null;
  // The exact wire cost of the ops, escaping included; the 1/2 ratio keeps the delta payload below
  // the snapshot it replaces.
  if (JSON.stringify(ops).length * 2 >= newBody.length) return null;
  // The last gate: the same interpreter the reader runs must rebuild the exact body.
  return applyOps(parentBody, ops) === newBody ? ops : null;
}

const linesOf = (body: string): string[] => (body === '' ? [] : body.split('\n'));

/** The largest possible delta from `parentBody` to `newBody`, before any policy gate. */
function deltaOps(parentBody: string, newBody: string): DeltaOp[] {
  const rows = diffLines(parentBody, newBody);
  const a = linesOf(parentBody);
  const b = linesOf(newBody);
  const ops: DeltaOp[] = [];
  // Character cursor into the parent and a line cursor matching it. The line's separator newline is
  // copied only when both bodies have it; otherwise it is an insert or delete.
  let oldPos = 0;
  let oi = 0;
  let ni = 0;
  let i = 0;
  while (i < rows.length) {
    if (rows[i].kind === 'equal') {
      const text = rows[i].text;
      pushCopy(ops, oldPos, text.length);
      oldPos += text.length;
      oi += 1;
      ni += 1;
      i += 1;
      if (oi < a.length && ni < b.length) {
        pushCopy(ops, oldPos, 1);
        oldPos += 1;
      } else if (ni < b.length) {
        pushInsert(ops, '\n');
      } else if (oi < a.length) {
        oldPos += 1;
      }
      continue;
    }
    // A changed region: pair each removed line with the added line in the same position and trim
    // that pair on its own. Uneven counts leave whole lines inserted or deleted. The diff already
    // established the line correspondence; pairing is the result, not a second diff.
    const removed: string[] = [];
    const added: string[] = [];
    while (i < rows.length && rows[i].kind !== 'equal') {
      if (rows[i].kind === 'removed') removed.push(rows[i].text);
      else added.push(rows[i].text);
      i += 1;
    }
    const count = Math.max(removed.length, added.length);
    for (let k = 0; k < count; k += 1) {
      const hasOld = k < removed.length;
      const hasNew = k < added.length;
      // Separators are decided before consuming, from whether each side has a following line.
      const oldNext = hasOld && oi + 1 < a.length;
      const newNext = hasNew && ni + 1 < b.length;

      if (hasOld && hasNew) {
        const oldText = removed[k];
        const newText = added[k];
        const [prefix, suffix] = commonTrim(oldText, newText);
        pushCopy(ops, oldPos, prefix);
        const insert = newText.slice(prefix, newText.length - suffix);
        if (insert) pushInsert(ops, insert);
        pushCopy(ops, oldPos + oldText.length - suffix, suffix);
        oldPos += oldText.length;
      } else if (hasOld) {
        oldPos += removed[k].length;
      } else {
        pushInsert(ops, added[k]);
      }
      if (hasOld) oi += 1;
      if (hasNew) ni += 1;

      if (oldNext && newNext) {
        pushCopy(ops, oldPos, 1);
        oldPos += 1;
      } else if (newNext) {
        pushInsert(ops, '\n');
      } else if (oldNext) {
        oldPos += 1;
      }
    }
  }
  return ops;
}

/** Shared code units at each end, with the boundaries kept off the middle of a surrogate pair. */
function commonTrim(oldText: string, newText: string): [number, number] {
  const max = Math.min(oldText.length, newText.length);
  let prefix = 0;
  while (prefix < max && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) prefix += 1;
  if (prefix > 0 && prefix < newText.length && isHighSurrogate(newText.charCodeAt(prefix - 1)) && isLowSurrogate(newText.charCodeAt(prefix)))
    prefix -= 1;

  let suffix = 0;
  while (suffix < max - prefix && oldText.charCodeAt(oldText.length - 1 - suffix) === newText.charCodeAt(newText.length - 1 - suffix))
    suffix += 1;
  if (suffix > 0 && isHighSurrogate(newText.charCodeAt(newText.length - suffix - 1)) && isLowSurrogate(newText.charCodeAt(newText.length - suffix)))
    suffix -= 1;
  return [prefix, suffix];
}

function pushCopy(ops: DeltaOp[], offset: number, length: number): void {
  if (length <= 0) return;
  const last = ops[ops.length - 1];
  if (Array.isArray(last) && last[0] + last[1] === offset) last[1] += length;
  else ops.push([offset, length]);
}

function pushInsert(ops: DeltaOp[], text: string): void {
  const last = ops[ops.length - 1];
  if (typeof last === 'string') ops[ops.length - 1] = last + text;
  else ops.push(text);
}
