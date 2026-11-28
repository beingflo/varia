// The markdown export is a human-readable, lossy dump: one file per note, lists as checklists,
// bodies verbatim. It is not a backup and cannot be imported back (design/004).
import type { ExportNote } from '../db/types';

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

/** A list as GFM: a heading, then `- [ ]`/`- [x]`, two spaces of indent per depth. */
export function checklist(note: ExportNote): string {
  const lines = [`# ${note.title.trim() || 'untitled'}`];
  if (note.items.length) {
    lines.push('');
    for (const item of note.items) lines.push(`${'  '.repeat(Math.max(0, item.depth))}- [${item.done ? 'x' : ' '}] ${item.text}`);
  }
  return `${lines.join('\n')}\n`;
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
    files.push({ path, text: note.kind === 'todo' ? checklist(note) : note.body, mtime: note.updated });
  }
  return files;
}
