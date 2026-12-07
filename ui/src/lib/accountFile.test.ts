import { describe, expect, it } from 'vitest';
import type { Op } from '../db/types';
import { ACCOUNT_FORMAT, buildAccountFile, parseAccountFile } from './accountFile';

const op = (over: Partial<Op> = {}): Op => ({
  id: 'op1',
  device: 'dev',
  kind: 'note_snapshot',
  note_id: 'n1',
  lamport: 1,
  created: 1_700_000_000_000,
  payload: { body: 'x' },
  ...over,
});

describe('account file', () => {
  it('[EXP-002] round-trips operations', () => {
    const file = buildAccountFile([op(), op({ id: 'op2', kind: 'note_snapshot' })], 'dev-1', 0);
    expect(file.format).toBe(ACCOUNT_FORMAT);
    expect(file.count).toBe(2);
    expect(parseAccountFile(JSON.stringify(file))).toEqual([
      op(),
      op({ id: 'op2', kind: 'note_snapshot' }),
    ]);
  });

  it('[EXP-002] refuses a file that is not an account export, or is newer than this client', () => {
    expect(() => parseAccountFile('nope')).toThrow(/not valid JSON/);
    expect(() => parseAccountFile('{"format":"other","version":1,"ops":[]}')).toThrow(/not a varia account/);
    expect(() => parseAccountFile('{"format":"varia-account","version":99,"ops":[]}')).toThrow(/newer varia/);
  });

  it('[EXP-002] refuses an operation missing a field, and names it', () => {
    const file = buildAccountFile([op({ payload: undefined as never })], 'dev', 0);
    expect(() => parseAccountFile(JSON.stringify(file))).toThrow(/operation 1 is missing its payload/);
  });

  it('[EXP-002] accepts an account-scoped operation, whose note_id is empty', () => {
    const file = buildAccountFile([op({ note_id: '' })], 'dev', 0);
    expect(parseAccountFile(JSON.stringify(file))[0]?.note_id).toBe('');
  });

  it('[EXP-002] keeps a note_delta payload intact', () => {
    const delta = op({
      id: 'd1',
      kind: 'note_delta',
      payload: { note_id: 'n1', version_id: 'v2', parent_version_id: 'v1', ops: [[0, 3], 'x'], hash: 'deadbeef' },
    });
    expect(parseAccountFile(JSON.stringify(buildAccountFile([delta], 'dev', 0)))).toEqual([delta]);
  });
});
