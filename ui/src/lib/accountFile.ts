import type { Op } from '../db/types';

export const ACCOUNT_FORMAT = 'varia-account';
export const ACCOUNT_VERSION = 1;

export type AccountFile = {
  format: typeof ACCOUNT_FORMAT;
  version: number;
  exportedAt: string;
  device: string;
  count: number;
  ops: Op[];
};

export function buildAccountFile(ops: Op[], device: string, now = Date.now()): AccountFile {
  return {
    format: ACCOUNT_FORMAT,
    version: ACCOUNT_VERSION,
    exportedAt: new Date(now).toISOString(),
    device,
    count: ops.length,
    ops,
  };
}

/** Strict on the envelope, tolerant of op kinds: an unknown kind is skipped at import, not here. */
export function parseAccountFile(text: string): Op[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('that file is not valid JSON');
  }
  const file = data as Partial<AccountFile> | null;
  if (!file || typeof file !== 'object' || file.format !== ACCOUNT_FORMAT) {
    throw new Error('that is not a varia account export');
  }
  if (typeof file.version !== 'number' || file.version > ACCOUNT_VERSION) {
    throw new Error('this export was made by a newer varia');
  }
  if (!Array.isArray(file.ops)) throw new Error('the export holds no operations');
  return file.ops.map((op, index) => validateOp(op, index));
}

function validateOp(raw: unknown, index: number): Op {
  const at = `operation ${index + 1}`;
  if (typeof raw !== 'object' || raw === null) throw new Error(`${at} is not an object`);
  const op = raw as Record<string, unknown>;
  for (const key of ['id', 'device', 'kind'] as const) {
    if (typeof op[key] !== 'string' || !op[key]) throw new Error(`${at} is missing its ${key}`);
  }
  // An account-scoped kind names no note, so its `note_id` is empty rather than absent.
  if (typeof op.note_id !== 'string') throw new Error(`${at} is missing its note_id`);
  if (typeof op.lamport !== 'number' || typeof op.created !== 'number') {
    throw new Error(`${at} is missing its stamp`);
  }
  if (typeof op.payload !== 'object' || op.payload === null) throw new Error(`${at} is missing its payload`);
  return op as unknown as Op;
}
