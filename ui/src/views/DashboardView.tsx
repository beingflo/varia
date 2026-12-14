// A stream as a dashboard: the same notes the reader shows, but each read-write in its own column,
// all as tall as the tallest. The page scrolls as a whole. The view is for a handful of notes, so the
// list is capped and there is no "older". With no tag, it is the whole unfiltered stream.
import { createEffect, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { useRepo } from '../db/context';
import { parseQuery } from '../lib/query';
import NoteView from './NoteView';

/** Wider than this and the columns are too narrow to write in; the reader is the right view. */
const MAX = 5;

export default function DashboardView(props: { filter: string; onOpen: (id: string) => void }) {
  const repo = useRepo();
  // The column the view-level commands (⌘S, ⌘⇧E, ⌘⌥A) act on: the last one focused, defaulting
  // to the first so a rail tap still has a target.
  const [active, setActive] = createSignal<string>();

  const [page, { refetch }] = createResource(
    // An object, never a bare string: the resource would take a falsy filter as "no value".
    () => ({ filter: props.filter }),
    ({ filter: q }) => {
      const { tags, text } = parseQuery(q);
      // The dashboard is the same notes the reader shows, only read-write: tags and text both apply.
      return repo.listNotes({ tags, q: text, sort: 'created', limit: MAX });
    },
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
    <main class="dashboard-page" aria-label={props.filter ? `dashboard for ${props.filter}` : 'dashboard'}>
      <header class="tag-head">
        <h1>{props.filter || 'all notes'}</h1>
      </header>
      <Show
        when={ids().length}
        fallback={<p class="muted dashboard-empty">{props.filter ? `nothing matches ${props.filter}` : 'nothing here yet'}</p>}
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
