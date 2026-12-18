import { createEffect, createResource, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { useRepo } from '../db/context';
import type { PlaceHit, SearchHit, SearchPage } from '../db/api';
import { parseQuery } from '../lib/query';
import { autotag } from '../lib/settings';
import { day } from '../lib/time';

/** Tags are a shortcut, not a section: ten at a time. */
const TAG_HINT = 10;
/** A keystroke is cheaper than a query: the list follows once the typing pauses. */
const DEBOUNCE = 50;
/** Rows drawn at most per list: every row is a DOM subtree, and thousands cost more than the query. */
const LIMIT = 50;
/** Items are noise until the query is specific: the items list stays empty below this length. */
const MIN_ITEMS = 3;
/** Nothing loaded yet. */
const EMPTY: SearchPage = { hits: [], total: 0 };
const EMPTY_PAGE: Page = { top: EMPTY, items: EMPTY, places: [] };
type Page = { top: SearchPage; items: SearchPage; places: PlaceHit[] };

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
  /** ⌘/Ctrl+Enter on a note row: open it in a new tab instead of this one. */
  onOpenInNewTab?: (note: SearchHit) => void;
  /** Given by the palette: named places rows that open their alias route. */
  onPlace?: (name: string, newTab: boolean) => void;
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

  // The same grammar as the stream: `#tag` operators plus search text, every one required.
  const parsed = () => parseQuery(query());
  const text = () => parsed().text;
  const queryTags = () => parsed().tags;
  /** The context tag rides every query, so an empty field still narrows to it (`SRCH-018`). */
  const contextTags = () => {
    const context = autotag();
    return context ? [context, ...queryTags().filter((tag) => tag !== context)] : queryTags();
  };
  // Suggest tags for the tag being typed; with no tag in the query, the raw text filters them.
  const tagPrefix = () => {
    const tags = queryTags();
    return (tags[tags.length - 1] ?? text()).toLowerCase();
  };

  // Tags are listed before anything is typed: the streams are a place to go, not only a match.
  // A context tag hides them: every one of those streams would be empty under it anyway.
  const [tags, { refetch: refetchTags }] = createResource(
    () => (props.onTag && !autotag() ? tagPrefix() : null),
    async (prefix) => (prefix === null ? [] : (await repo.tags()).filter((name) => name.toLowerCase().startsWith(prefix))),
  );
  const tagNames = (): string[] => (tags() ?? []).slice(0, allTags() ? undefined : TAG_HINT);
  /** Tags the query matched but the list is not showing yet. */
  const tagsLeft = (): number => (tags() ?? []).length - tagNames().length;

  const placePrefix = () => text().trim().toLowerCase();
  const [page, { refetch }] = createResource(
    () => ({
      query: text(),
      tags: contextTags(),
      limit: LIMIT + more(),
      place: props.onPlace ? placePrefix() : '',
    }),
    async ({ query, tags, limit, place }): Promise<Page> => {
      const search = (section: 'top' | 'items') =>
        repo.searchNotes({ q: query, tags, title: query, section, limit });
      // Places load with the note pages so the list paints once, never notes then places above.
      const [top, items, places] = await Promise.all([
        search('top'),
        // A tag operator is specific enough on its own; plain text waits for three characters.
        query.length >= MIN_ITEMS || tags.length ? search('items') : EMPTY,
        place.length >= 2 ? repo.places(place) : Promise.resolve([]),
      ]);
      return { top, items, places };
    },
  );
  // The previous page stays on screen while the next one loads: typing must not blank the list.
  const [lastPage, setLastPage] = createSignal<Page>();
  createEffect(() => {
    const loaded = page();
    if (loaded) setLastPage(loaded);
  });
  const shown = (): Page => page() ?? lastPage() ?? EMPTY_PAGE;
  const placeList = (): PlaceHit[] => shown().places;
  const topList = (): SearchHit[] => shown().top.hits;
  const itemList = (): SearchHit[] => shown().items.hits;
  /** A row whose title (its first line) holds the query: these lead, whatever section they are. */
  const titleHit = (hit: SearchHit): boolean =>
    Boolean(text()) && hit.title.toLowerCase().includes(text().toLowerCase());
  /** The flat order the cursor walks, which is also the order on screen: title matches, the rest,
   *  then tags. The partition is stable, so each group keeps its newest-first order. */
  const hits = (): SearchHit[] => {
    const all = [...topList(), ...itemList()];
    const titled = all.filter(titleHit);
    return titled.length ? [...titled, ...all.filter((hit) => !titleHit(hit))] : all;
  };
  const rows = (): number => placeList().length + tagNames().length + hits().length;
  /** Rows still not loaded, for the one "more" button. */
  const remaining = (): number =>
    shown().top.total - topList().length + (shown().items.total - itemList().length);
  /** Every note list empty: nothing matched, rather than one section being empty. */
  const nothing = (): boolean => !hits().length;
  /** The query as a plain substring, wrapped where it lands in a title: the cue that a title match
   *  is why the row is up here. The same substring rule the SQL boost orders by. */
  const highlight = (title: string): (string | JSX.Element)[] => {
    const needle = text().toLowerCase();
    if (!needle) return [title];
    const lower = title.toLowerCase();
    const parts: (string | JSX.Element)[] = [];
    let at = 0;
    for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, at)) {
      if (i > at) parts.push(title.slice(at, i));
      parts.push(<mark>{title.slice(i, i + needle.length)}</mark>);
      at = i + needle.length;
    }
    parts.push(title.slice(at));
    return parts;
  };

  createEffect(() => {
    query();
    setCursor(0);
  });

  /** The row under the cursor as a value: a new page shifts the rows below it, an index does not. */
  const rowAt = (index: number): string | undefined => {
    const place = placeList()[index];
    if (place) return `place:${place.name}`;
    const offset = placeList().length;
    return hits()[index - offset]?.id ?? tagNames()[index - offset - hits().length];
  };
  const indexOfRow = (row: string): number => {
    const place = placeList().findIndex((hit) => `place:${hit.name}` === row);
    if (place >= 0) return place;
    const offset = placeList().length;
    const at = hits().findIndex((hit) => hit.id === row);
    if (at >= 0) return offset + at;
    const tag = tagNames().indexOf(row);
    return tag >= 0 ? offset + hits().length + tag : -1;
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

  const pick = (index: number, newTab = false) => {
    const place = placeList()[index];
    if (place) {
      props.onPlace?.(place.name, newTab);
      return;
    }
    const offset = placeList().length;
    const hit = hits()[index - offset];
    if (hit) return newTab && props.onOpenInNewTab ? props.onOpenInNewTab(hit) : props.onOpen(hit);
    const tag = tagNames()[index - offset - hits().length];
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
    if (event.key === 'Enter') pick(cursor(), event.metaKey || event.ctrlKey);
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
    <li class={placeList().length + index === cursor() ? 'on' : ''}>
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
          {note.title ? highlight(note.title) : '(untitled)'}
        </span>
        <Show when={note.has_children}>
          <span class="sr-only">has items</span>
          <span class="has-items" aria-hidden="true">≡</span>
        </Show>
        <span class="muted small date">{day(note.rank_updated)}</span>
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
        autocomplete="off"
        placeholder="search"
        aria-label="search notes"
        value={q()}
        onInput={(e) => {
          setQ(e.currentTarget.value);
          settle();
        }}
      />

      <Show when={page() ?? lastPage()}>
        <ul class="notes">
          <For each={placeList()}>
            {(place, index) => (
              <li class={index() === cursor() ? 'on' : ''}>
                <a
                  href={`${import.meta.env.BASE_URL}~${encodeURIComponent(place.name)}`}
                  onClick={(e) => {
                    e.preventDefault();
                    props.onPlace?.(place.name, e.metaKey || e.ctrlKey);
                  }}
                >
                  <span class="dot" aria-hidden="true" />
                  <span class="title-text">~{place.name}</span>
                  <span class="muted small date">
                    {place.count} {place.count === 1 ? 'note' : 'notes'}
                  </span>
                </a>
              </li>
            )}
          </For>
          <For each={hits()} fallback={nothing() && !placeList().length ? <li class="muted">{text() || contextTags().length ? 'no match' : 'nothing yet'}</li> : null}>
            {(note, index) => noteRow(note, index())}
          </For>
        </ul>
        <Show when={remaining() > 0}>
          <p class="muted small">
            <button type="button" class="more" onMouseDown={(e) => e.preventDefault()} onClick={loadMore}>
              {remaining()} more
            </button>
          </p>
        </Show>

        <Show when={tagNames().length}>
          <h2 class="row-head">tags</h2>
          <ul class="notes">
            <For each={tagNames()}>
              {(name, index) => (
                <li
                  class={
                    placeList().length + hits().length + index() === cursor()
                      ? 'on'
                      : ''
                  }
                >
                  <a
                    href={`${import.meta.env.BASE_URL}stream?f=${encodeURIComponent('#' + name)}`}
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
        <Show when={queryTags().length && !tagNames().length}>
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
