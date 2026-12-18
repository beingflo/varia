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
const EMPTY_PAGE: Page = { top: EMPTY, items: EMPTY, places: [], tags: [], leading: false };
type Page = { top: SearchPage; items: SearchPage; places: PlaceHit[]; tags: string[]; leading: boolean };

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
  // A punctuation-only token (a lone `#` while a tag is being started) matches nothing in the FTS,
  // but as raw text it would drive the title boost and reorder the list. Drop it from the needle.
  const text = () => parsed().text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).join(' ');
  const queryTags = () => parsed().tags;
  /** The context tag rides every query, so an empty field still narrows to it (`SRCH-018`). */
  const contextTags = () => {
    const context = autotag();
    return context ? [context, ...queryTags().filter((tag) => tag !== context)] : queryTags();
  };
  // Suggest tags for the tag being typed. A lone `#` is a tag being started, so its prefix is empty
  // (all tags), not `#` itself: the suggestions must not blank out the moment `#` is typed.
  const tagPrefix = () => {
    const tags = queryTags();
    if (tags.length) return tags[tags.length - 1].toLowerCase();
    const last = query().trim().split(/\s+/).pop() ?? '';
    return last.replace(/^#/, '').toLowerCase();
  };

  const placePrefix = () => text().trim().toLowerCase();
  // One resource for the whole palette, so the tag group and the notes land in the same paint: the
  // group never relocates ahead of its own contents. `leading` is the position for the query that
  // produced this page, so an empty query keeps the notes on top.
  const [page, { refetch }] = createResource(
    () => ({
      query: text(),
      tags: contextTags(),
      typedTags: queryTags(),
      limit: LIMIT + more(),
      place: props.onPlace ? placePrefix() : '',
      tagPrefix: props.onTag && !autotag() ? tagPrefix() : null,
    }),
    async ({ query, tags, typedTags, limit, place, tagPrefix }): Promise<Page> => {
      const search = (section: 'top' | 'items') =>
        repo.searchNotes({ q: query, tags, title: query, section, limit });
      // Places and tags load with the note pages so the list paints once, never notes then tags above.
      const [top, items, places, names] = await Promise.all([
        search('top'),
        // A tag operator is specific enough on its own; plain text waits for three characters.
        query.length >= MIN_ITEMS || tags.length ? search('items') : EMPTY,
        place.length >= 2 ? repo.places(place) : Promise.resolve<PlaceHit[]>([]),
        tagPrefix === null
          ? Promise.resolve<string[]>([])
          : repo.tags().then((all) => all.filter((name) => name.toLowerCase().startsWith(tagPrefix))),
      ]);
      return { top, items, places, tags: names, leading: typedTags.length > 0 && names.length > 0 };
    },
  );
  // The previous page stays on screen while the next one loads: typing must not blank the list.
  const [lastPage, setLastPage] = createSignal<Page>();
  createEffect(() => {
    const loaded = page();
    if (loaded) setLastPage(loaded);
  });
  const shown = (): Page => page() ?? lastPage() ?? EMPTY_PAGE;
  const tagNames = (): string[] => (shown().tags ?? []).slice(0, allTags() ? undefined : TAG_HINT);
  /** Tags the query matched but the list is not showing yet. */
  const tagsLeft = (): number => (shown().tags ?? []).length - tagNames().length;
  const placeList = (): PlaceHit[] => shown().places;
  const topList = (): SearchHit[] => shown().top.hits;
  const itemList = (): SearchHit[] => shown().items.hits;
  /** A row whose title (its first line) holds the query: these lead, whatever section they are. */
  const titleHit = (hit: SearchHit): boolean =>
    Boolean(text()) && hit.title.toLowerCase().includes(text().toLowerCase());
  /** The flat order the cursor walks, which is also the order on screen: title matches, the rest.
   *  The partition is stable, so each group keeps its newest-first order. */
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
  /** The tag group leads when the query named a matching tag. The resolved page decides both the
   *  order and the contents, so they move together and the group never jumps ahead of its rows. */
  const tagsFirst = (): boolean => shown().leading;
  const sectionOrder = (): ('tags' | 'places' | 'hits')[] =>
    tagsFirst() ? ['tags', 'places', 'hits'] : ['places', 'hits', 'tags'];
  const sectionCount = (section: 'places' | 'tags' | 'hits'): number =>
    section === 'places' ? placeList().length : section === 'tags' ? tagNames().length : hits().length;
  /** Where a section starts in the flat cursor order, matching the DOM. */
  const startOf = (section: 'places' | 'tags' | 'hits'): number => {
    let at = 0;
    for (const s of sectionOrder()) {
      if (s === section) return at;
      at += sectionCount(s);
    }
    return at;
  };
  const rowIndex = (section: 'places' | 'tags' | 'hits', i: number): number => startOf(section) + i;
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
    let at = index;
    for (const section of sectionOrder()) {
      const count = sectionCount(section);
      if (at < count) {
        if (section === 'places') return `place:${placeList()[at].name}`;
        if (section === 'tags') return tagNames()[at];
        return hits()[at].id;
      }
      at -= count;
    }
    return undefined;
  };
  const indexOfRow = (row: string): number => {
    let at = 0;
    for (const section of sectionOrder()) {
      if (section === 'places') {
        const i = placeList().findIndex((hit) => `place:${hit.name}` === row);
        if (i >= 0) return at + i;
      } else if (section === 'tags') {
        const i = tagNames().indexOf(row);
        if (i >= 0) return at + i;
      } else {
        const i = hits().findIndex((hit) => hit.id === row);
        if (i >= 0) return at + i;
      }
      at += sectionCount(section);
    }
    return -1;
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
    let at = index;
    for (const section of sectionOrder()) {
      const count = sectionCount(section);
      if (at < count) {
        if (section === 'places') {
          props.onPlace?.(placeList()[at].name, newTab);
          return;
        }
        if (section === 'tags') {
          props.onTag?.(tagNames()[at]);
          return;
        }
        const hit = hits()[at];
        return newTab && props.onOpenInNewTab ? props.onOpenInNewTab(hit) : props.onOpen(hit);
      }
      at -= count;
    }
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
    const stop = repo.onChange?.(() => void refetch());
    onCleanup(() => stop?.());
  });
  onCleanup(() => window.removeEventListener('keydown', onKey, true));

  const noteRow = (note: SearchHit, index: number) => (
    <li class={rowIndex('hits', index) === cursor() ? 'on' : ''}>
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

  // The tag rows sit above the notes, set apart by a gap and no heading. A query that named a dead
  // tag simply shows no group. Fixed position, so typing never makes it jump.
  const tagSection = () => (
    <Show when={tagNames().length}>
      <div class="tag-part" classList={{ lead: tagsFirst() }}>
        <ul class="notes">
          <For each={tagNames()}>
            {(name, index) => (
              <li class={rowIndex('tags', index()) === cursor() ? 'on' : ''}>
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
      </div>
    </Show>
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
          const value = e.currentTarget.value;
          setQ(value);
          // Clearing the field is a reset, not typing: follow it at once instead of debouncing.
          if (value === '') flush();
          else settle();
        }}
      />

      <Show when={page() ?? lastPage()}>
        <Show when={tagsFirst()}>{tagSection()}</Show>
        <ul class="notes">
          <For each={placeList()}>
            {(place, index) => (
              <li class={rowIndex('places', index()) === cursor() ? 'on' : ''}>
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

        <Show when={!tagsFirst()}>{tagSection()}</Show>
      </Show>
    </section>
  );
}
