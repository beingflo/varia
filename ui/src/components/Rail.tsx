import { createSignal, For, onCleanup, type JSX } from 'solid-js';
import { runCommand, type Command } from '../lib/commands';
import { touchScreen } from '../lib/pointer';

/** One stroke set so the rail reads as a single family: 24px grid, round caps, same weight. */
const icon = (shapes: JSX.Element): JSX.Element => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    {shapes}
  </svg>
);

const ICON = {
  list: icon(<path d="M4 7h16M4 12h16M4 17h16" />),
  plus: icon(<path d="M12 5v14M5 12h14" />),
  todo: icon(
    <>
      <path d="M8 4h8a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4Z" />
      <path d="M8.5 12.5l2.5 2.5 4.5-5" />
    </>,
  ),
  trash: icon(<path d="M4 7h16M10 7V5h4v2M6 7l1 13h10l1-13" />),
  // The same bin, crossed out: the undo state is visually a different action, not a relabelled one.
  trashOff: icon(
    <>
      <path d="M4 7h16M10 7V5h4v2M6 7l1 13h10l1-13" />
      <path d="M4 4l16 16" />
    </>,
  ),
  save: icon(
    <>
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
      <path d="M7 21v-8h10v8" />
      <path d="M7 3v5h8V3" />
    </>,
  ),
  settings: icon(
    <>
      <path d="M5 9h14M5 15h14" />
      <circle cx="9" cy="9" r="2" />
      <circle cx="15" cy="15" r="2" />
    </>,
  ),
  // The todo box with a second check: the same item glyph, "all of them".
  items: icon(
    <>
      <path d="M8 4h8a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4Z" />
      <path d="M9 9.75l2 2 4-4.5" />
      <path d="M9 14.75l2 2 4-4.5" />
    </>,
  ),
  // The save glyph with a small clock at its top-right: save, filed under today.
  today: icon(
    <>
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
      <path d="M7 21v-8h10v8" />
      <path d="M7 3v5h8V3" />
      <circle cx="18.1" cy="5.9" r="5.5" fill="var(--bg)" stroke="none" />
      <circle cx="18.1" cy="5.9" r="5" />
      <path d="M18.1 3.7V5.9l1.5 1" />
    </>,
  ),
} as const;

/** `needsItems` marks a button that only makes sense on a note that already has children. */
type Action = { command: Command; icon: JSX.Element; label: string; needsItems?: boolean; touchOnly?: boolean };

/**
 * A rail of icon buttons on the right edge, low enough for a thumb. Touch is a reduced surface:
 * no versions, no random — reading, writing, items (with the done toggle once a note has some) and
 * the way back to the list.
 */
const ACTIONS: Record<BarKind, Action[]> = {
  note: [
    { command: 'list', icon: ICON.list, label: 'search' },
    { command: 'new-note', icon: ICON.plus, label: 'new note' },
    { command: 'add-item', icon: ICON.todo, label: 'add item' },
    { command: 'toggle-done', icon: ICON.items, label: 'toggle all items', needsItems: true },
    { command: 'save', icon: ICON.save, label: 'save' },
    { command: 'save-today', icon: ICON.today, label: 'save with today', touchOnly: true },
    { command: 'delete', icon: ICON.trash, label: 'delete note' },
    { command: 'settings', icon: ICON.settings, label: 'settings' },
  ],
  stream: [
    { command: 'list', icon: ICON.list, label: 'search' },
    { command: 'new-entry', icon: ICON.plus, label: 'new entry' },
    { command: 'save', icon: ICON.save, label: 'save' },
    { command: 'settings', icon: ICON.settings, label: 'settings' },
  ],
};

export type BarKind = 'note' | 'stream';

/** The command rail: at the top right on a screen with a keyboard (hideable), pinned for a thumb. */
export default function Rail(props: { kind: BarKind; deleted?: string; onUndoDelete?: () => void; hasItems?: boolean; off?: boolean }) {
  // A brief pulse on the save button: on a phone a tap has no other acknowledgement.
  const [saved, setSaved] = createSignal(false);
  let timer: number | undefined;
  onCleanup(() => clearTimeout(timer));

  const press = (action: Action) => {
    if (action.command === 'save' || action.command === 'save-today') {
      setSaved(true);
      clearTimeout(timer);
      timer = window.setTimeout(() => setSaved(false), 500);
    }
    runCommand(action.command);
  };

  return (
    <nav class="rail" classList={{ off: props.off }} aria-label="actions">
      <For
        each={ACTIONS[props.kind].filter(
          (action) => (!action.needsItems || props.hasItems) && (!action.touchOnly || touchScreen()),
        )}
      >
        {(action) => {
          // The delete slot doubles as the undo for a few seconds after a delete.
          const undo = () => action.command === 'delete' && !!props.deleted;
          return (
            <button
              type="button"
              classList={{ undo: undo(), pulsing: (action.command === 'save' || action.command === 'save-today') && saved() }}
              aria-label={undo() ? 'undo delete' : action.label}
              title={undo() ? 'undo delete' : action.label}
              // Keep the caret where it is: a command reads what is focused (save commits that row).
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => (undo() ? props.onUndoDelete?.() : press(action))}
            >
              {undo() ? ICON.trashOff : action.icon}
            </button>
          );
        }}
      </For>
    </nav>
  );
}
