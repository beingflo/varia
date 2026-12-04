import { For, type JSX } from 'solid-js';
import { runCommand, type Command } from '../lib/commands';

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
  settings: icon(
    <>
      <path d="M5 9h14M5 15h14" />
      <circle cx="9" cy="9" r="2" />
      <circle cx="15" cy="15" r="2" />
    </>,
  ),
  check: icon(<path d="M5 13l4 4L19 7" />),
} as const;

type Action = { command: Command; icon: JSX.Element; label: string };

/**
 * A rail of icon buttons on the right edge, low enough for a thumb. Touch is a reduced surface:
 * no versions, no done, no random — reading, writing, items and the way back to the list.
 */
const ACTIONS: Record<BarKind, Action[]> = {
  note: [
    { command: 'list', icon: ICON.list, label: 'search' },
    { command: 'new-note', icon: ICON.plus, label: 'new note' },
    { command: 'add-item', icon: ICON.todo, label: 'add item' },
    { command: 'delete', icon: ICON.trash, label: 'delete note' },
    { command: 'settings', icon: ICON.settings, label: 'settings' },
  ],
  tag: [
    { command: 'list', icon: ICON.list, label: 'search' },
    { command: 'new-entry', icon: ICON.plus, label: 'new entry' },
    { command: 'save', icon: ICON.check, label: 'save' },
    { command: 'settings', icon: ICON.settings, label: 'settings' },
  ],
};

export type BarKind = 'note' | 'tag';

/** Hidden by CSS on a screen with a keyboard. */
export default function MobileBar(props: { kind: BarKind }) {
  return (
    <nav class="mobile-bar" aria-label="actions">
      <For each={ACTIONS[props.kind]}>
        {(action) => (
          <button type="button" aria-label={action.label} title={action.label} onClick={() => runCommand(action.command)}>
            {action.icon}
          </button>
        )}
      </For>
    </nav>
  );
}
