// One key map, one dispatcher. Views register what they can do; unclaimed commands do nothing.
import { flushAll } from './flush';

export type Command =
  | 'list'
  | 'stream'
  | 'stats'
  | 'random'
  | 'new-note'
  | 'context'
  | 'add-item'
  | 'new-entry'
  | 'delete'
  | 'undo-delete'
  | 'save'
  | 'save-today'
  | 'history'
  | 'toggle-done'
  | 'sync'
  | 'help'
  | 'settings'
  | 'debug';

// A command can have several handlers: a dashboard mounts one note view per column, and each
// decides for itself whether the command is meant for it.
const handlers = new Map<Command, Set<() => void>>();

export function onCommand(command: Command, fn: () => void): () => void {
  const set = handlers.get(command) ?? new Set<() => void>();
  set.add(fn);
  handlers.set(command, set);
  return () => {
    set.delete(fn);
    if (!set.size) handlers.delete(command);
  };
}

/** Take the caret back after an overlay closes. `force` bypasses the touch reading-first rule:
 *  creating a note is a write, so it claims the caret even on a phone. */
export function focusEditor(force = false): void {
  window.dispatchEvent(new CustomEvent('varia:focus', { detail: force }));
}

export function onEditorFocus(fn: (force: boolean) => void): () => void {
  const handler = (event: Event) => fn(event instanceof CustomEvent && event.detail === true);
  window.addEventListener('varia:focus', handler);
  return () => window.removeEventListener('varia:focus', handler);
}

export function runCommand(command: Command): void {
  // Every view with unsaved state has registered a flush, so saving is one broadcast rather than
  // a handler each.
  if (command === 'save') {
    // Views that react to a *finished* save (a journal's draft closes once it is on disk) run
    // after the flush, not before: a background flush must not count as "saved" for them.
    void flushAll().then(() => runHandlers('save'));
    return;
  }
  runHandlers(command);
}

function runHandlers(command: Command): void {
  // One broken handler must not block the rest, as with a failed flush.
  for (const fn of handlers.get(command) ?? []) {
    try {
      fn();
    } catch (err) {
      console.error(`command ${command} failed`, err);
    }
  }
}

/**
 * Browsers own ⌘K/⌘N/⌘D/⌘L in a tab, so every command also answers to an ⌥⌘ form,
 * and standalone (installed PWA) windows get the plain one.
 */
type Mod = 'mod' | 'alt' | 'shift';
type Chord = { key: string; mods: Mod[] };

/** The one shortcut table: `commandFor` looks commands up here, help lists them. */
export const BINDINGS: { command: Command; label: string; chords: Chord[]; hidden?: boolean }[] = [
  {
    command: 'list',
    label: 'find or switch note',
    chords: [
      { key: 'k', mods: ['mod'] },
      { key: 'k', mods: ['mod', 'alt'] },
    ],
  },
  {
    command: 'stream',
    label: 'stream',
    chords: [{ key: 'k', mods: ['mod', 'shift'] }],
  },
  {
    command: 'stats',
    label: 'activity',
    chords: [{ key: 't', mods: ['mod', 'alt'] }],
  },
  {
    command: 'new-note',
    label: 'new note',
    chords: [
      { key: 'e', mods: ['mod'] },
      { key: 'e', mods: ['mod', 'alt'] },
    ],
  },
  {
    command: 'context',
    label: 'context tag',
    chords: [
      { key: 'p', mods: ['mod'] },
      { key: 'p', mods: ['mod', 'alt'] },
    ],
  },
  {
    command: 'add-item',
    label: 'add item',
    chords: [{ key: 'e', mods: ['mod', 'shift'] }],
  },
  {
    command: 'new-entry',
    label: 'new entry',
    chords: [
      { key: 'j', mods: ['mod'] },
      { key: 'j', mods: ['mod', 'alt'] },
    ],
  },
  {
    command: 'save',
    label: 'save now',
    chords: [
      { key: 's', mods: ['mod'] },
      { key: 's', mods: ['mod', 'alt'] },
    ],
  },
  {
    command: 'delete',
    label: 'delete note or item',
    chords: [
      { key: 'd', mods: ['mod'] },
      { key: 'd', mods: ['mod', 'alt'] },
    ],
  },
  {
    command: 'toggle-done',
    label: 'show or hide done items',
    chords: [
      { key: 'a', mods: ['mod', 'alt'] },
      { key: 'a', mods: ['mod', 'shift'] },
    ],
  },
  {
    command: 'history',
    label: 'versions',
    chords: [
      { key: 'h', mods: ['mod', 'alt'] },
      { key: 'h', mods: ['mod', 'shift'] },
    ],
  },
  // ⌘R stays the browser's reload; like versions, the command lives on the ⌥⌘ form only.
  { command: 'random', label: 'random note', chords: [{ key: 'r', mods: ['mod', 'alt'] }] },
  { command: 'sync', label: 'sync now', chords: [{ key: 's', mods: ['mod', 'shift'] }] },
  {
    command: 'help',
    label: 'help and settings',
    chords: [
      { key: '/', mods: ['mod'] },
      { key: '/', mods: ['mod', 'alt'] },
    ],
  },
  // One-off migration tools (the fieldnotes import) live on the help/settings Import tab, which has
  // no shortcut: a one-off does not earn a global chord.
  { command: 'debug', label: 'debug overlay', chords: [{ key: 'd', mods: ['mod', 'shift'] }] },
];

const SYMBOL: Record<Mod, string> = { mod: '⌘', alt: '⌥', shift: '⇧' };

/** `⌘K`, `⌥⌘K`: the keycap text help shows. */
export const chordLabel = (chord: Chord): string =>
  chord.mods.map((mod) => SYMBOL[mod]).join('') + chord.key.toUpperCase();

function tableFor(mods: Mod[]): Record<string, Command> {
  const table: Record<string, Command> = {};
  for (const { command, chords } of BINDINGS)
    for (const chord of chords) if (chord.mods.join() === mods.join()) table[chord.key] = command;
  return table;
}

const PLAIN = tableFor(['mod']);
const ALT = tableFor(['mod', 'alt']);
const SHIFT = tableFor(['mod', 'shift']);

export function commandFor(event: KeyboardEvent): Command | undefined {
  // Either modifier: the platform is not sniffable (and browsers differ). The list overlay
  // captures Ctrl+J/K itself, so plain Ctrl+K never reaches this.
  if (!(event.metaKey || event.ctrlKey)) return undefined;
  // Shift wins over alt, as it always has: no binding uses both together.
  const table = event.shiftKey ? SHIFT : event.altKey ? ALT : PLAIN;
  const key = event.key.toLowerCase();
  if (table[key]) return table[key];
  // macOS reports ⌥R as '®' (and AltGr transforms letters too); `event.code` names the physical
  // key, so the modified character still matches. Only consulted when the character did not.
  const code = event.code.startsWith('Key') ? event.code.slice(3).toLowerCase() : event.code === 'Slash' ? '/' : '';
  return code ? table[code] : undefined;
}
