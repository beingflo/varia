import type { CompletionResult, CompletionSource } from '@codemirror/autocomplete';
import { isMetadataToken } from '../db/ops';

/** The tag token being typed at the cursor, including its `#`. */
const TYPING_TAG = /(?:^|\s)(#[\p{L}\p{N}_-]*)$/u;
const TAG_CHAR = /^[\p{L}\p{N}_-]/u;

/**
 * Inline tag completion: only on the last non-empty line, only after `#`, and only while the rest
 * of the line is already valid metadata tokens. Options load asynchronously so they follow the
 * shared `tag` table without putting the database in the editor.
 */
export function tagCompletions(loadTags: () => Promise<readonly string[]>): CompletionSource {
  return async (context): Promise<CompletionResult | null> => {
    const line = context.state.doc.lineAt(context.pos);
    if (line.number < 2 || context.state.doc.sliceString(line.to).trim()) return null;
    const before = line.text.slice(0, context.pos - line.from);
    const match = TYPING_TAG.exec(before);
    if (!match) return null;
    const typed = match[1];
    const from = context.pos - typed.length;
    const afterStart = context.pos - line.from;
    const after = line.text.slice(afterStart);
    if (TAG_CHAR.test(after)) return null; // caret in the middle of a tag: do not replace half of it
    const otherTokens = [
      ...line.text.slice(0, from - line.from).trim().split(/\s+/),
      ...after.trim().split(/\s+/),
    ].filter(Boolean);
    if (!otherTokens.every(isMetadataToken)) return null;
    const raw = typed.slice(1);
    const prefix = raw.toLowerCase();
    const names = await loadTags();
    if (context.aborted || names.includes(raw)) return null; // a complete tag needs no picker
    const options = names
      .filter((name) => name.toLowerCase().startsWith(prefix))
      .map((name) => ({ label: `#${name}` }));
    if (!options.length) return null;
    return { from, options, validFor: /^#[\p{L}\p{N}_-]*$/u };
  };
}
