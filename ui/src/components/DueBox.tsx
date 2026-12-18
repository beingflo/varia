import { createResource, For, onCleanup, onMount, Show } from 'solid-js';
import { useRepo } from '../db/context';
import type { DueNote } from '../db/api';
import { localDay } from '../lib/time';

/**
 * The notes whose due date has arrived: a quiet fixed list in the viewport's bottom-left, above the
 * note's date stamp, on the note, stream and place views. A row opens its note; an item's row opens
 * its container. Dismissal is editing the date tag out of the metadata line, so there is no state
 * here — the list re-reads on every database change, this tab's or another's.
 */
export default function DueBox(props: { onOpen: (id: string, item?: string) => void }) {
  const repo = useRepo();
  // A fresh read per change; the local day is captured with it, so the box rolls over at midnight
  // the next time anything changes or the view is remounted. A failed read draws nothing: this box
  // is mounted on every screen, so it must never take the shell down with it.
  const [due, { refetch }] = createResource(async () => {
    try {
      return await repo.dueNotes(localDay());
    } catch (err) {
      console.warn('due list unavailable', err);
      return [];
    }
  });

  onMount(() => {
    const stop = repo.onChange?.(() => void refetch());
    onCleanup(() => stop?.());
  });

  const rows = () => due() ?? [];

  return (
    <Show when={rows().length}>
      <nav class="due-box" aria-label="due notes">
        <ul>
          <For each={rows()}>
            {(row: DueNote) => (
              <li>
                <button
                  type="button"
                  class="due-row"
                  onClick={() =>
                    props.onOpen(row.container ?? row.id, row.container ? row.id : undefined)
                  }
                >
                  <span class="due-title">{row.title}</span>
                  <span class="due-date">{row.due}</span>
                </button>
              </li>
            )}
          </For>
        </ul>
      </nav>
    </Show>
  );
}
