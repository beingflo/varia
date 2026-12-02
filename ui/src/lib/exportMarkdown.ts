// The markdown export is a human-readable, lossy dump: one file per note, item lists as checklists,
// bodies verbatim. It is not a backup and cannot be imported back (design/004).
import type { ExportNote, Note } from '../db/types';
import { withoutTagLine } from '../db/ops';

export type ExportFile = { path: string; text: string; mtime: number };

/** Sanitised, lower-cased filename base. Lower case so two titles differing only by case collide. */
export function slug(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[/\\:*?"<>|#]+/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}._-]+/gu, '')
    .replace(/^[.-]+|[.-]+$/g, '');
  return cleaned || 'untitled';
}

/**
 * One item as GFM. The first line is the checklist line; every later line is a lazy continuation
 * indented two spaces, so a multi-line item survives the export.
 */
export function checklistItem(item: Note): string[] {
  const lines = withoutTagLine(item.body).split('\n');
  const out = [`- [${item.done ? 'x' : ' '}] ${lines[0] ?? ''}`];
  for (let i = 1; i < lines.length; i += 1) out.push(`  ${lines[i]}`);
  return out;
}

/** A note's body verbatim, then its live items as a checklist. */
export function markdownFor(note: ExportNote): string {
  const parts = [note.body.trimEnd()];
  if (note.items.length) parts.push('', ...note.items.flatMap(checklistItem));
  return `${parts.join('\n')}\n`;
}

export function markdownFiles(notes: ExportNote[]): ExportFile[] {
  const taken = new Set<string>();
  const files: ExportFile[] = [];

  for (const note of notes) {
    const base = slug(note.title);
    let path = `${base}.md`;
    let suffix = 2;
    while (taken.has(path.toLowerCase())) {
      path = `${base}-${suffix}.md`;
      suffix += 1;
    }
    taken.add(path.toLowerCase());
    files.push({ path, text: markdownFor(note), mtime: note.updated });
  }
  return files;
}
