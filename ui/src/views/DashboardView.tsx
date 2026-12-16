// A named place carried by several notes: the same notes as read-write columns, oldest left and
// newest right, all as tall as the tallest. The page scrolls as a whole. There is no header: the
// columns are the page.
import { createEffect, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { useRepo } from '../db/context';
import NoteView from './NoteView';

/** Wider than this and the columns are too narrow to write in; the rest are reachable by search. */
const MAX = 5;

export default function DashboardView(props: { alias: string; onOpen: (id: string) => void }) {
  const repo = useRepo();
  // The column the view-level commands (⌘S, ⌘⇧E, ⌘⌥A) act on: the last one focused, defaulting
  // to the first so a rail tap still has a target.
  const [active, setActive] = createSignal<string>();

  const [page, { refetch }] = createResource(
    // An object, never a bare string: the resource would take a falsy alias as "no value".
    () => ({ alias: props.alias }),
    ({ alias }) => repo.notesForAlias(alias, MAX),
  );
  const ids = () => [...(page() ?? [])].reverse(); // oldest left, newest right

  onMount(() => {
    const stop = repo.onChange?.(() => void refetch());
    onCleanup(() => stop?.());
  });

  createEffect(() => {
    const list = ids();
    if (!list.includes(active() ?? '')) setActive(list[0]);
  });

  return (
    <main class="dashboard-page" aria-label={`notes named ~${props.alias}`}>
      <Show
        when={ids().length}
        fallback={<p class="muted dashboard-empty">nothing here yet</p>}
      >
        <div class="dashboard">
          <For each={ids()}>
            {(id) => (
              <NoteView
                id={id}
                column
                autoFocus={false}
                columnActive={() => active() === id}
                onActivate={() => setActive(id)}
                onOpen={props.onOpen}
              />
            )}
          </For>
        </div>
      </Show>
    </main>
  );
}
