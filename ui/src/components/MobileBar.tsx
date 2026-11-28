import { For } from 'solid-js';
import { runCommand, type Command } from '../lib/commands';

/** A touch screen has no cheatsheet: the commands the shortcuts stand for, as buttons. */
const ACTIONS: Record<BarKind, { command: Command; label: string }[]> = {
  note: [
    { command: 'list', label: 'notes' },
    { command: 'new-note', label: 'new note' },
    { command: 'new-list', label: 'new list' },
    { command: 'history', label: 'versions' },
    { command: 'settings', label: 'settings' },
  ],
  todo: [
    { command: 'list', label: 'notes' },
    { command: 'new-note', label: 'new note' },
    { command: 'new-list', label: 'new list' },
    { command: 'toggle-done', label: 'done' },
    { command: 'settings', label: 'settings' },
  ],
  // A stream is for reading and for writing one entry: a keyboard has ⌘J and ⌘S, a finger needs both.
  tag: [
    { command: 'list', label: 'notes' },
    { command: 'new-entry', label: 'new entry' },
    { command: 'save', label: 'save' },
    { command: 'settings', label: 'settings' },
  ],
  // No versions and no done toggle on a board: those act on one note, and a board is many.
  dashboard: [
    { command: 'list', label: 'notes' },
    { command: 'new-note', label: 'new note' },
    { command: 'new-list', label: 'new list' },
    { command: 'settings', label: 'settings' },
  ],
};

export type BarKind = 'note' | 'todo' | 'dashboard' | 'tag';

/** Hidden by CSS on anything with a keyboard. */
export default function MobileBar(props: { kind: BarKind }) {
  return (
    <nav class="mobile-bar" aria-label="actions">
      <For each={ACTIONS[props.kind]}>
        {(action) => (
          <button type="button" onClick={() => runCommand(action.command)}>
            {action.label}
          </button>
        )}
      </For>
    </nav>
  );
}
