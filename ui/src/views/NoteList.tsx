import { createEffect, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { useRepo } from '../db/context';
import type { SearchHit, SearchPage } from '../db/api';
import { ago } from '../lib/time';

/** Tags are a shortcut, not a section: ten at a time, and a `#` query asks for tags only. */
const TAG_HINT = 10;
/** A keystroke is cheaper than a query: the list follows once the typing pauses. */
const DEBOUNCE = 50;
/** Rows drawn at most per section: every row is a DOM subtree, and thousands cost more than the query. */
const LIMIT = 50;
/** Items are noise until the query is specific: the items section stays empty below this length. */
const MIN_ITEMS = 3;
/** Nothing loaded yet, or a `#` query that asks for tags only. */
const EMPTY: SearchPage = { hits: [], total: 0 };
type Page = { notes: SearchPage; logs: SearchPage; items: SearchPage };

/** Fullscreen, opaque, keyboard driven: ⌘K opens it, Esc closes it, arrows and Enter pick. */
export default function NoteList(props: {
  onOpen: (note: SearchHit) => void;
  onClose: () => void;
  /** A query to start on, from a `?q=` bookmark: it filters at once, no debounce. */
  initialQuery?: string;
  /** The note that is open behind the list, marked so you can see where you are. */
  currentId?: string;
  /** Given by the palette, not by a picker: makes tags rows that open a stream. */
  onTag?: (tag: string) => void;
}) {
  const repo = useRepo();
  const [q, setQ] = createSignal(props.initialQuery ?? '');
  const [query, setQuery] = createSignal(props.initialQuery ?? '');
  const [cursor, setCursor] = createSignal(0);
  /** Extra rows loaded by the "more" buttons, for the query on screen. */
  const [more, setMore] = createSignal(0);
  /** Tags are few next to notes: their hint offers one click to all of them, not a page at a time. */
  const [allTags, setAllTags] = createSignal(false);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    // A new query starts from the first page again; the same query keeps what was loaded.
    if (q() !== query()) {
      setMore(0);
      setAllTags(false);
    }
    setQuery(q());
  };
  const settle = () => {
    clearTimeout(timer);
    timer = setTimeout(flush, DEBOUNCE);
  };
  onCleanup(() => clearTimeout(timer));

  // A leading `#` means "I am naming a tag": then only tags answer, and all of them.
  const tagMode = () => query().trim().startsWith('#');
  const term = () => query().trim().replace(/^#/, '').trim();

  // Tags are listed before anything is typed: the streams are a place to go, not only a match.
  const [tags, { refetch: refetchTags }] = createResource(
    () => (props.onTag ? term().toLowerCase() : null),
    async (prefix) => (prefix === null ? [] : (await repo.tags()).filter((name) => name.toLowerCase().startsWith(prefix))),
  );
  const tagNames = (): string[] => (tags() ?? []).slice(0, allTags() ? undefined : TAG_HINT);
  /** Tags the query matched but the list is not showing yet. */
  const tagsLeft = (): number => (tags() ?? []).length - tagNames().length;

  const [page, { refetch }] = createResource(
    () => ({ query: term(), onlyTags: tagMode(), limit: LIMIT + more() }),
    async ({ query, onlyTags, limit }): Promise<Page> => {
      if (onlyTags) return { notes: EMPTY, logs: EMPTY, items: EMPTY };
      const search = (section: 'notes' | 'log' | 'items') =>
        repo.searchNotes({ q: query, section, limit });
      const [notes, logs, items] = await Promise.all([
        search('notes'),
        search('log'),
        query.length >= MIN_ITEMS ? search('items') : EMPTY,
      ]);
      return { notes, logs, items };
    },
  );
  // The previous page stays on screen while the next one loads: typing must not blank the list.
  const [lastPage, setLastPage] = createSignal<Page>();
  createEffect(() => {
    const loaded = page();
    if (loaded) setLastPage(loaded);
  });
  const shown = (): Page => page() ?? lastPage() ?? { notes: EMPTY, logs: EMPTY, items: EMPTY };
  const noteList = (): SearchHit[] => shown().notes.hits;
  const logList = (): SearchHit[] => shown().logs.hits;
  const itemList = (): SearchHit[] => shown().items.hits;
  /** The flat order the cursor walks, which is also the order on screen: notes, log, items, tags. */
  const rows = (): number => tagNames().length + noteList().length + logList().length + itemList().length;
  /** Every note list empty: nothing matched, rather than one section being empty. */
  const nothing = (): boolean => !noteList().length && !logList().length && !itemList().length;

  createEffect(() => {
    query();
    setCursor(0);
  });

  /** The row under the cursor as a value: a new page shifts the rows below it, an index does not. */
  const rowAt = (index: number): string | undefined => {
    const notes = noteList();
    const logs = logList();
    const items = itemList();
    return (
      (notes[index] ?? logs[index - notes.length] ?? items[index - notes.length - logs.length])?.id ??
      tagNames()[index - notes.length - logs.length - items.length]
    );
  };
  const indexOfRow = (row: string): number => {
    const notes = noteList();
    const logs = logList();
    const items = itemList();
    const log = logs.findIndex((note) => note.id === row);
    if (log >= 0) return notes.length + log;
    const item = items.findIndex((note) => note.id === row);
    if (item >= 0) return notes.length + logs.length + item;
    const tag = tagNames().indexOf(row);
    return tag >= 0 ? notes.length + logs.length + items.length + tag : -1;
  };

  // Load more keeps the highlight where it was: the page is appended above the rows below it.
  let keepOn: string | undefined;
  const loadMore = () => {
    keepOn = rowAt(cursor());
    setMore(more() + LIMIT);
  };
  createEffect(() => {
    page();
    if (keepOn === undefined) return;
    const at = indexOfRow(keepOn);
    keepOn = undefined;
    setCursor(at >= 0 ? at : Math.min(cursor(), Math.max(0, rows() - 1)));
  });

  const pick = (index: number) => {
    const notes = noteList();
    const logs = logList();
    const items = itemList();
    const note = notes[index] ?? logs[index - notes.length] ?? items[index - notes.length - logs.length];
    if (note) return props.onOpen(note);
    const tag = tagNames()[index - notes.length - logs.length - items.length];
    if (tag) props.onTag?.(tag);
  };

  const move = (delta: number) => {
    const last = Math.max(0, rows() - 1);
    setCursor(Math.min(Math.max(cursor() + delta, 0), last));
  };

  const onKey = (event: KeyboardEvent) => {
    // Vim-style Ctrl+J/K. Captured so the global ⌘K handler cannot see Ctrl+K.
    if (event.ctrlKey && !event.metaKey && !event.altKey && (event.key === 'j' || event.key === 'k')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      move(event.key === 'j' ? 1 : -1);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      props.onClose();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter') return;
    event.preventDefault();
    // A key that picks must never act on the previous query's rows: settle first, act on the next.
    if (q() !== query()) {
      flush();
      return;
    }
    if (event.key === 'Enter') pick(cursor());
    else move(event.key === 'ArrowDown' ? 1 : -1);
  };

  let search: HTMLInputElement | undefined;
  onMount(() => {
    search?.focus();
    // A prefilled query leaves the caret after it, so typing refines the search instead of replacing it.
    search?.setSelectionRange(search.value.length, search.value.length);
    window.addEventListener('keydown', onKey, true);
    // Another tab wrote: show it without reopening the list.
    const stop = repo.onChange?.(() => {
      void refetch();
      void refetchTags();
    });
    onCleanup(() => stop?.());
  });
  onCleanup(() => window.removeEventListener('keydown', onKey, true));

  const noteRow = (note: SearchHit, index: number) => (
    <li class={index === cursor() ? 'on' : ''}>
      <a
        href="/"
        aria-current={note.id === props.currentId ? 'true' : undefined}
        onClick={(e) => {
          e.preventDefault();
          props.onOpen(note);
        }}
      >
        <span class="dot" aria-hidden="true">
          {note.id === props.currentId ? '•' : ''}
        </span>
        <span class={note.title ? 'title-text' : 'title-text muted'}>
          {note.container_title ? `${note.container_title} › ` : ''}
          {note.title || '(untitled)'}
        </span>
        <span class="muted small">{ago(note.updated)}</span>
      </a>
    </li>
  );

  return (
    <section class="overlay" aria-label="notes">
      <button type="button" class="overlay-close" onClick={props.onClose}>
        close
      </button>
      <input
        ref={search}
        class="search"
        type="search"
        placeholder="search"
        aria-label="search notes"
        value={q()}
        onInput={(e) => {
          setQ(e.currentTarget.value);
          settle();
        }}
      />

      <Show when={page() ?? lastPage()}>
        <Show when={!tagMode()}>
          <Show when={props.onTag && noteList().length}>
            <h2 class="row-head">notes</h2>
          </Show>
          <ul class="notes">
            <For each={noteList()} fallback={nothing() ? <li class="muted">{term() ? 'no match' : 'nothing yet'}</li> : null}>
              {(note, index) => noteRow(note, index())}
            </For>
          </ul>
          <Show when={noteList().length < shown().notes.total}>
            <p class="muted small">
              <button type="button" class="more" onMouseDown={(e) => e.preventDefault()} onClick={loadMore}>
                {shown().notes.total - noteList().length} more
              </button>
            </p>
          </Show>

          <Show when={logList().length}>
            <Show when={props.onTag}>
              <h2 class="row-head">log</h2>
            </Show>
            <ul class="notes">
              <For each={logList()}>{(note, index) => noteRow(note, noteList().length + index())}</For>
            </ul>
            <Show when={logList().length < shown().logs.total}>
              <p class="muted small">
                <button type="button" class="more" onMouseDown={(e) => e.preventDefault()} onClick={loadMore}>
                  {shown().logs.total - logList().length} more
                </button>
              </p>
            </Show>
          </Show>

          <Show when={itemList().length}>
            <Show when={props.onTag}>
              <h2 class="row-head">items</h2>
            </Show>
            <ul class="notes">
              <For each={itemList()}>{(note, index) => noteRow(note, noteList().length + logList().length + index())}</For>
            </ul>
            <Show when={itemList().length < shown().items.total}>
              <p class="muted small">
                <button type="button" class="more" onMouseDown={(e) => e.preventDefault()} onClick={loadMore}>
                  {shown().items.total - itemList().length} more
                </button>
              </p>
            </Show>
          </Show>
        </Show>

        <Show when={tagNames().length}>
          <h2 class="row-head">tags</h2>
          <ul class="notes">
            <For each={tagNames()}>
              {(name, index) => (
                <li
                  class={
                    (tagMode() ? 0 : noteList().length + logList().length + itemList().length) + index() === cursor()
                      ? 'on'
                      : ''
                  }
                >
                  <a
                    href={`${import.meta.env.BASE_URL}tag/${name}`}
                    onClick={(e) => {
                      e.preventDefault();
                      props.onTag?.(name);
                    }}
                  >
                    <span class="dot" aria-hidden="true" />
                    <span class="title-text">#{name}</span>
                  </a>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={tagMode() && !tagNames().length}>
          <p class="muted small">no tag matches</p>
        </Show>
        <Show when={tagsLeft() > 0}>
          <p class="muted small">
            <button
              type="button"
              class="more"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setAllTags(true)}
            >
              {tagsLeft()} more
            </button>
          </p>
        </Show>
      </Show>
    </section>
  );
}
