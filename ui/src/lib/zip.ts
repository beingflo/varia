// One zip writer for the markdown export. fflate is the only new dependency: zip's binary format
// (CRC, local headers, central directory) is not something to hand-roll for a nice-to-have.
import { strToU8, zipSync } from 'fflate';
import type { ExportFile } from './exportMarkdown';

export function zipFiles(files: ExportFile[]): Uint8Array {
  const entries: Record<string, [Uint8Array, { mtime: Date }]> = {};
  for (const file of files) entries[file.path] = [strToU8(file.text), { mtime: new Date(file.mtime) }];
  return zipSync(entries, { level: 6 });
}
