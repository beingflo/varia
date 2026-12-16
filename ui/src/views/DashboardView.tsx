// A named place carried by several notes: the same notes as read-write columns, oldest left and
// newest right, all as tall as the tallest. The page scrolls as a whole. There is no header: the
// columns are the page.
import { createEffect, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { useRepo } from '../db/context';
import { signalViewReady } from '../lib/ready';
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
  const loaded = new Set<string>();
  let signaled = false;
  let frame: number | undefined;

  const markViewReady = () => {
    if (signaled) return;
    signaled = true;
    frame = requestAnimationFrame(() => signalViewReady());
  };

  onMount(() => {
    const stop = repo.onChange?.(() => void refetch());
    onCleanup(() => {
      stop?.();
      if (frame !== undefined) cancelAnimationFrame(frame);
    });
  });

  createEffect(() => {
    const list = ids();
    if (!list.includes(active() ?? '')) setActive(list[0]);
  });

  createEffect(() => {
    if (page() === undefined) return;
    const list = ids();
    if (!list.length || list.every((id) => loaded.has(id))) markViewReady();
  });

  return (
    <main class="dashboard-page" aria-label={`notes named ~${props.alias}`}>
      <Show when={page()}>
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
                  onLoaded={() => {
                    loaded.add(id);
                    const list = ids();
                    if (list.length && list.every((n) => loaded.has(n))) markViewReady();
                  }}
                  onOpen={props.onOpen}
                />
              )}
            </For>
          </div>
        </Show>
      </Show>
    </main>
  );
}
