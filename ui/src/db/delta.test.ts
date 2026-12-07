// @vitest-environment node
// The note-delta format is permanent (design/002). These tests are the spec: committed vectors,
// an independent reference interpreter, and the writer's fallback rules.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DELTA_MAX_DEPTH,
  DELTA_MIN_BODY,
  applyOps,
  deltaHash,
  isWellFormedUnicode,
  writeDelta,
  type DeltaOp,
} from './delta';

// ---- Independent reference: deliberately does not import delta.ts beyond the functions under test.
const refHash = (body: string): string => {
  let h = 0x811c9dc5 >>> 0;
  for (let i = 0; i < body.length; i++) {
    h = (h ^ body.charCodeAt(i)) >>> 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
};
const refApply = (parent: string, ops: readonly unknown[]): string => {
  if (!Array.isArray(ops)) throw new Error('ops must be an array');
  const parts: string[] = [];
  for (const op of ops) {
    if (typeof op === 'string') {
      parts.push(op);
      continue;
    }
    if (!Array.isArray(op) || op.length !== 2) throw new Error('bad entry');
    const [off, len] = op as [number, number];
    if (!Number.isInteger(off) || !Number.isInteger(len) || off < 0 || len < 0 || off + len > parent.length)
      throw new Error('bad range');
    parts.push(parent.slice(off, off + len));
  }
  return parts.join('');
};

type Fixture = { parent: string; ops: DeltaOp[]; body: string; hash: string };

describe('note_delta fixed vectors', () => {
  const dir = new URL('./fixtures/note_delta/', import.meta.url);
  for (const file of readdirSync(dir).sort()) {
    it(`defines ${file}`, () => {
      const fixture = JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as Fixture;
      // The vector is checked by an interpreter that shares no code with the one under test.
      expect(refApply(fixture.parent, fixture.ops)).toBe(fixture.body);
      expect(refHash(fixture.body)).toBe(fixture.hash);
      expect(applyOps(fixture.parent, fixture.ops)).toBe(fixture.body);
      expect(deltaHash(fixture.body)).toBe(fixture.hash);
    });
  }
});

describe('note_delta hash', () => {
  // Published FNV-1a 32-bit vectors. For ASCII the UTF-16 code units equal the bytes, so these pin
  // the exact algorithm against an outside authority, not just against our own copy of it.
  const published: [string, string][] = [
    ['', '811c9dc5'],
    ['a', 'e40c292c'],
    ['foobar', 'bf9cf968'],
  ];
  for (const [text, hash] of published) {
    it(`matches the published FNV-1a vector for ${JSON.stringify(text)}`, () => {
      expect(deltaHash(text)).toBe(hash);
      expect(refHash(text)).toBe(hash);
    });
  }

  it('[DATA-012] always returns 8 lowercase hex characters', () => {
    for (const text of ['', 'a', 'hello', '\u{1F600}', '\uD800', 'x'.repeat(5000)]) {
      expect(deltaHash(text)).toMatch(/^[0-9a-f]{8}$/);
    }
  });

  it('[DATA-012] hashes UTF-16 code units, not UTF-8 bytes', () => {
    // One code unit, computed independently with BigInt and an unsigned mask.
    const step = (c: number) => Number((BigInt(0x811c9dc5 ^ c) * 16777619n) & 0xffffffffn);
    for (const c of [0x0000, 0x0061, 0x00e9, 0x0100, 0xd83d, 0xde00, 0xffff]) {
      expect(deltaHash(String.fromCharCode(c))).toBe(step(c).toString(16).padStart(8, '0'));
    }
  });

  it('[DATA-012] distinguishes strings that differ only in surrogates', () => {
    expect(new Set(['\uD83D\uDE00', '\uD83D\uDE01', '\uD83D', '\uDE00'].map(deltaHash)).size).toBe(4);
  });
});

describe('note_delta reader strictness', () => {
  const parent = 'abcdef';
  const refused: [string, unknown][] = [
    ['a non-array ops', 'nope'],
    ['a numeric ops value', 42],
    ['a null entry', [null]],
    ['an object entry', [{ offset: 0, length: 1 }]],
    ['a boolean entry', [true]],
    ['an entry that is a number', [1]],
    ['an entry with one element', [[0]]],
    ['an entry with three elements', [[0, 2, 3]]],
    ['a float offset', [[0.5, 1]]],
    ['a float length', [[0, 1.5]]],
    ['a string offset', [['0', 1]]],
    ['a string length', [[0, '1']]],
    ['a NaN offset', [[NaN, 1]]],
    ['an Infinity length', [[0, Infinity]]],
    ['a negative offset', [[-1, 1]]],
    ['a negative length', [[0, -1]]],
    ['an offset past the end', [[6, 1]]],
    ['an offset one past the end with a length', [[7, 1]]],
    ['a span past the end', [[5, 2]]],
    ['a nested array entry', [[0, [1]]]],
  ];
  for (const [name, ops] of refused) {
    it(`refuses ${name}`, () => {
      expect(() => applyOps(parent, ops as unknown[])).toThrow();
    });
  }

  it('[DATA-011] refuses the same cases as the reference interpreter', () => {
    for (const [, ops] of refused) {
      let refThrew = false;
      try {
        refApply(parent, ops as unknown[]);
      } catch {
        refThrew = true;
      }
      expect(refThrew).toBe(true);
    }
  });

  it('[DATA-010] accepts overlap, reordering, zero length and an empty insert', () => {
    expect(applyOps(parent, [[2, 3], [0, 1]])).toBe('cdea');
    expect(applyOps(parent, [[0, 0], '', 'x', [6, 0]])).toBe('x');
    expect(applyOps(parent, [])).toBe('');
  });

  it('[DATA-010] accepts the exact end offset and a whole-body copy', () => {
    expect(applyOps(parent, [[6, 0]])).toBe('');
    expect(applyOps(parent, [[0, 6]])).toBe(parent);
    expect(applyOps(parent, ['x', [0, 6]])).toBe('xabcdef');
  });
});

// A long, deterministic body for writer tests.
const longBody = (lines = 80): string => Array.from({ length: lines }, (_, i) => `line ${i} ${'x'.repeat(40)}`).join('\n');

const inserted = (ops: readonly DeltaOp[]): number => ops.reduce((n, op) => n + (typeof op === 'string' ? op.length : 0), 0);

describe('note_delta writer', () => {
  it('[DATA-013 DATA-007 DATA-050] emits a snapshot under the body floor', () => {
    expect(writeDelta('a'.repeat(100), 'a'.repeat(200), 0)).toBeNull();
    expect(writeDelta('', 'a'.repeat(DELTA_MIN_BODY - 1), 0)).toBeNull();
    expect(writeDelta('a'.repeat(DELTA_MIN_BODY), 'a'.repeat(DELTA_MIN_BODY) + '!', 0)).not.toBeNull();
  });

  it('[DATA-013] emits a snapshot at the depth cap', () => {
    const parent = longBody();
    const next = parent.replace('line 0', 'line zero');
    expect(writeDelta(parent, next, DELTA_MAX_DEPTH)).toBeNull();
    expect(writeDelta(parent, next, DELTA_MAX_DEPTH - 1)).not.toBeNull();
  });

  it('[DATA-008] edits far apart into several entries, each small', () => {
    const parent = longBody();
    const next = parent.replace('line 1 ', 'line one ').replace('line 70 ', 'line seventy ');
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    const copies = ops.filter(Array.isArray).length;
    expect(copies).toBeGreaterThanOrEqual(3);
    expect(inserted(ops)).toBeLessThan(40);
  });

  it('[DATA-013 DATA-051] a one-character change in a long line emits a few characters, not the line', () => {
    const parent = 'the quick brown fox '.repeat(80);
    const next = parent.replace('brown', 'browN');
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    expect(inserted(ops)).toBe(1);
  });

  it('[DATA-013] two edits in one line emit one span', () => {
    const parent = 'abcdefghij'.repeat(120);
    const next = parent.replace('abcde', 'abXde').replace('fghij', 'fgXij');
    const ops = writeDelta(parent, next, 0)!;
    expect(ops.filter((op) => typeof op === 'string')).toHaveLength(1);
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-008] handles added and removed lines', () => {
    const parent = longBody();
    const next = parent.replace('line 3 ', '').replace('line 5 ', 'line 5 added\n');
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-008] round-trips the last line with and without a trailing newline', () => {
    const replaceLast = (text: string): string => {
      const lines = text.split('\n');
      lines[lines.findIndex((line) => line.startsWith('line 79'))] = 'changed last line';
      return lines.join('\n');
    };
    for (const tail of ['', '\n']) {
      const parent = longBody() + tail;
      const next = replaceLast(parent);
      const ops = writeDelta(parent, next, 0)!;
      expect(ops).not.toBeNull();
      expect(applyOps(parent, ops)).toBe(next);
    }
    // A purely appended trailing newline on a long body is a delta too.
    const parent = longBody();
    const next = parent + '\n';
    const ops = writeDelta(parent, next, 0)!;
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-013] falls back to a snapshot for an empty parent', () => {
    expect(writeDelta('', 'a'.repeat(2000), 0)).toBeNull();
  });

  it('[DATA-013] falls back when the change is wholesale', () => {
    const parent = longBody();
    const next = longBody().split('\n').reverse().join('\n');
    expect(writeDelta(parent, next, 0)).toBeNull();
  });

  it('[DATA-008 DATA-009] handles insertions and deletions at the start, middle and end', () => {
    const parent = longBody(120);
    const lines = parent.split('\n');
    const variants: [string, string][] = [
      ['insert at the start', 'new first line\n' + parent],
      ['insert in the middle', lines.slice(0, 60).concat('brand new line', lines.slice(60)).join('\n')],
      ['insert at the end', parent + '\nnew last line'],
      ['delete the first line', lines.slice(1).join('\n')],
      ['delete a middle line', lines.filter((_, i) => i !== 60).join('\n')],
      ['delete the last line', lines.slice(0, -1).join('\n')],
      ['delete several middle lines', lines.filter((_, i) => i < 50 || i > 54).join('\n')],
    ];
    for (const [name, next] of variants) {
      const ops = writeDelta(parent, next, 0);
      expect(ops, name).not.toBeNull();
      expect(applyOps(parent, ops!), name).toBe(next);
    }
  });

  it('[DATA-008] round-trips CRLF and mixed line endings', () => {
    const lines = Array.from({ length: 120 }, (_, i) => `line ${i} ${'x'.repeat(20)}`);
    const parent = lines.map((line, i) => (i % 3 === 0 ? line + '\r\n' : line + '\n')).join('').replace(/\n$/, '');
    const next = parent.replace('line 40 ', 'line forty ').replace('line 90 ', 'line ninety ');
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-008] round-trips an unchanged body as a whole-body copy', () => {
    const body = longBody();
    const ops = writeDelta(body, body, 0)!;
    expect(ops).not.toBeNull();
    expect(applyOps(body, ops)).toBe(body);
  });

  it('[DATA-013] falls back when the result is empty or below the floor', () => {
    const parent = longBody();
    expect(writeDelta(parent, '', 0)).toBeNull();
    expect(writeDelta(parent, 'short', 0)).toBeNull();
  });

  it('[DATA-008] round-trips a body that is only blank lines', () => {
    const parent = '\n'.repeat(300);
    const next = parent + '\n';
    const ops = writeDelta(parent, next, 0)!;
    expect(applyOps(parent, ops)).toBe(next);
  });
});

describe('note_delta unicode', () => {
  it('[DATA-013] never splits an emoji pair next to an edit', () => {
    const parent = ('prefix \u{1F600} suffix\n'.repeat(80));
    const next = parent.replace('\u{1F600}', '\u{1F600}\u{1F44D}');
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    for (const op of ops) if (typeof op === 'string') expect(isWellFormedUnicode(op)).toBe(true);
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-013] keeps a cut out of a surrogate pair when two emoji share a half', () => {
    const parent = 'x'.repeat(1100) + 'a\u{1F600}b';
    const next = 'x'.repeat(1100) + 'a\u{1F601}b';
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    for (const op of ops) if (typeof op === 'string') expect(isWellFormedUnicode(op)).toBe(true);
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-008] round-trips joined sequences and combining marks', () => {
    const parent = ('a\u0301 \u{1F468}\u200D\u{1F469}\u200D\u{1F467} x\n'.repeat(80));
    const next = parent.replace('a\u0301', 'a\u0301\u0302') + 'tail';
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-013] falls back to a snapshot when an insert would be malformed', () => {
    const parent = 'x'.repeat(1100);
    const next = parent + '\uD800' + 'y'.repeat(200);
    expect(writeDelta(parent, next, 0)).toBeNull();
  });

  it('[DATA-010] allows malformed text that is only ever copied', () => {
    const malformed = 'x'.repeat(1100) + '\uD800';
    const next = malformed + 'z'.repeat(300);
    const ops = writeDelta(malformed, next, 0)!;
    expect(ops).not.toBeNull();
    expect(applyOps(malformed, ops)).toBe(next);
  });

  it('[DATA-008] handles an emoji at the start and end of different lines', () => {
    const parent = '\u{1F600} first\n' + 'x'.repeat(1100) + '\nlast \u{1F601}';
    const next = '\u{1F602} first\n' + 'x'.repeat(1100) + '\nlast \u{1F603}';
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    for (const op of ops) if (typeof op === 'string') expect(isWellFormedUnicode(op)).toBe(true);
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-013] does not split a base from its combining mark', () => {
    const parent = 'x'.repeat(600) + 'e\u0301' + 'y'.repeat(600);
    const next = 'x'.repeat(600) + 'e\u0302' + 'y'.repeat(600);
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    for (const op of ops) if (typeof op === 'string') expect(isWellFormedUnicode(op)).toBe(true);
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-008] handles regional-indicator flags and variation selectors', () => {
    const parent = ('\u{1F1E6}\u{1F1E7} \u2764\uFE0F flag\n'.repeat(60));
    const next = parent.replace('\u{1F1E6}\u{1F1E7}', '\u{1F1E8}\u{1F1E9}').replace('\u2764\uFE0F', '\u2764');
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    for (const op of ops) if (typeof op === 'string') expect(isWellFormedUnicode(op)).toBe(true);
    expect(applyOps(parent, ops)).toBe(next);
  });
});

// Deterministic PRNG so a failure is reproducible.
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('note_delta compactness', () => {
  const payloadBytes = (body: string, ops: DeltaOp[]) => ({
    snapshot: JSON.stringify({ note_id: 'n', version_id: 'v', parent_version_id: 'p', body }).length,
    delta: JSON.stringify({ note_id: 'n', version_id: 'v', parent_version_id: 'p', ops, hash: deltaHash(body) }).length,
  });

  it('[DATA-013] sends several edits in one line as one bounded span', () => {
    const parent = 'x'.repeat(2000) + ' alpha beta gamma delta ' + 'y'.repeat(2000);
    const next = parent.replace('alpha', 'ALPHA').replace('gamma', 'GAMMA').replace('delta', 'DELTA');
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    expect(ops.filter((op) => typeof op === 'string')).toHaveLength(1);
    expect(inserted(ops)).toBeLessThan(50);
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-013] sends edits in adjacent lines as pointed spans, not one block', () => {
    const parent = longBody();
    const next = parent.replace('line 10 ', 'line 1Z ').replace('line 11 ', 'line 1Y ');
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    const inserts = ops.filter((op) => typeof op === 'string');
    expect(inserts).toEqual(['Z', 'Y']);
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-013] pairs changed rows and trims each pair (worked example)', () => {
    const pad = 'z'.repeat(300);
    const parent = `${pad}\nhello world\ntest test\n${pad}`;
    const next = `${pad}\nhello werld\ntest tost\n${pad}`;
    const ops = writeDelta(parent, next, 0)!;
    expect(ops.filter((op) => typeof op === 'string')).toEqual(['e', 'o']);
    expect(inserted(ops)).toBe(2);
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-013] handles uneven removed/added halves in one changed region', () => {
    const pad = 'z'.repeat(300);
    const parent = `${pad}\nalpha\nbeta\ngamma\n${pad}`;
    const next = `${pad}\nALPHA\ninserted\nGAMMA\n${pad}`;
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-008] sends edits across the note as several small entries', () => {
    const parent = longBody(200);
    let next = parent;
    for (const i of [5, 60, 120, 180]) next = next.replace(`line ${i} `, `line ${i}Z `);
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    expect(ops.filter((op) => typeof op === 'string').length).toBeGreaterThanOrEqual(3);
    expect(inserted(ops)).toBeLessThan(30);
    expect(applyOps(parent, ops)).toBe(next);
  });

  it('[DATA-013] keeps the serialized delta under half the snapshot for these edits', () => {
    const oneLine = 'x'.repeat(2000) + ' alpha beta gamma delta ' + 'y'.repeat(2000);
    const cases: [string, string][] = [
      [longBody(200), Array.from({ length: 4 }, (_, k) => k * 60).reduce((t, i) => t.replace(`line ${i} `, `line ${i}Z `), longBody(200))],
      [longBody(), longBody().replace('line 0 ', 'line ZERO ')],
      [oneLine, oneLine.replace('alpha', 'ALPHA').replace('gamma', 'GAMMA')],
    ];
    for (const [parent, next] of cases) {
      const ops = writeDelta(parent, next, 0)!;
      const bytes = payloadBytes(next, ops);
      expect(bytes.delta).toBeLessThan(bytes.snapshot / 2);
    }
  });

  it('[DATA-013] keeps a whole-note line-by-line rewrite as a delta, not a snapshot', () => {
    const parent = longBody(300);
    const next = parent.split('\n').map((line) => line.replace('x', 'y')).join('\n');
    const ops = writeDelta(parent, next, 0)!;
    expect(ops).not.toBeNull();
    expect(applyOps(parent, ops)).toBe(next);
    const bytes = payloadBytes(next, ops);
    expect(bytes.delta).toBeLessThan(bytes.snapshot / 2);
  });

  it('[DATA-013] falls back to a snapshot when one line would make a span larger than the body', () => {
    const parent = 'a'.repeat(2000) + 'B' + 'c'.repeat(2000);
    const next = 'A' + 'a'.repeat(1999) + 'B' + 'c'.repeat(1999) + 'C';
    expect(writeDelta(parent, next, 0)).toBeNull();
  });

  it('[DATA-013] never emits a delta larger than the snapshot, even with many entries and escaped text', () => {
    const rand = rng(0xc0ffee);
    const alphabet = ['a', 'b', 'Z', '"', '\\', '\u0001', '\n', '\u{1F600}', 'word'];
    for (let n = 0; n < 300; n++) {
      const token = () => Array.from({ length: 1 + Math.floor(rand() * 6) }, () => alphabet[Math.floor(rand() * alphabet.length)]).join('');
      const lines = Array.from({ length: 200 }, token);
      const parent = lines.join('\n');
      const next = lines.map((line) => (rand() < 0.15 ? line + token() : line)).join('\n');
      const ops = writeDelta(parent, next, 0);
      if (ops) expect(JSON.stringify(ops).length).toBeLessThan(JSON.stringify(next).length);
    }
  });
});

describe('note_delta round trip', () => {
  it('[DATA-008] rebuilds randomly edited bodies exactly', () => {
    const rand = rng(0x5eed);
    const pieces = ['\u{1F600}', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}', 'e\u0301', '', 'word', 'x'.repeat(30), '\t'];
    for (let n = 0; n < 200; n++) {
      const lines = Array.from({ length: 30 + Math.floor(rand() * 40) }, () => {
        const k = Math.floor(rand() * 4);
        return Array.from({ length: k }, () => pieces[Math.floor(rand() * pieces.length)]).join(' ');
      });
      const parent = lines.join(rand() < 0.5 ? '\r\n' : '\n');
      const next = parent.slice(0, Math.floor(rand() * parent.length)) +
        pieces[Math.floor(rand() * pieces.length)] +
        parent.slice(Math.floor(rand() * parent.length));
      const ops = writeDelta(parent, next, 0);
      if (ops) expect(applyOps(parent, ops)).toBe(next);
    }
  });
});
