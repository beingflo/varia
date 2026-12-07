// A tag as a dashboard: the same tagged notes the stream shows, but each read-write in its own
// column, all as tall as the tallest. The page scrolls as a whole. The view is for a handful of
// notes, so the list is capped and there is no "older".
import { createEffect, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { useRepo } from '../db/context';
import NoteView from './NoteView';

/** Wider than this and the columns are too narrow to write in; the reader is the right view. */
const MAX = 5;

export default function DashboardView(props: { tag: string; onOpen: (id: string) => void }) {
  const repo = useRepo();
  // The column the view-level commands (⌘S, ⌘⇧E, ⌘⌥A) act on: the last one focused, defaulting
  // to the first so a rail tap still has a target.
  const [active, setActive] = createSignal<string>();

  const [page, { refetch }] = createResource(
    () => props.tag,
    (tag) => repo.listNotes({ tag, sort: 'created', limit: MAX }),
  );
  const ids = () => (page() ?? []).map((note) => note.id).reverse(); // oldest left, newest right

  onMount(() => {
    const stop = repo.onChange?.(() => void refetch());
    onCleanup(() => stop?.());
  });

  createEffect(() => {
    const list = ids();
    if (!list.includes(active() ?? '')) setActive(list[0]);
  });

  return (
    <main class="dashboard-page" aria-label={`dashboard for ${props.tag}`}>
      <header class="tag-head">
        <h1>{props.tag}</h1>
      </header>
      <Show
        when={ids().length}
        fallback={<p class="muted dashboard-empty">nothing tagged #{props.tag} yet</p>}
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
