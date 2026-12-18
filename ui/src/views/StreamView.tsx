import { batch, createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { useRepo } from '../db/context';
import type { Item, NoteSummary } from '../db/api';
import { metadataOfLastLine, withoutTagLine } from '../db/ops';
import { onCommand, runCommand } from '../lib/commands';
import { parseQuery } from '../lib/query';
import { autotag } from '../lib/settings';
import { stamp } from '../lib/time';
import NoteView from './NoteView';

/** The context tag joins a stream's own tags, except on a reserved visibility stream. */
function withContext(tags: string[], context: string): string[] {
  if (!context || tags.includes('done') || tags.includes('deleted') || tags.includes(context)) return tags;
  return [context, ...tags];
}

/** The first page; each "older" then loads a hundred more. */
const FIRST = 50;
const PAGE = 100;
/** A body longer than this is clipped, with a control to expand it in place. */
const MAX_LINES = 50;
const DEBOUNCE = 50;

/** Item rows grouped by their container, in the order the read returned them. */
function groupItems(items: Item[]): Map<string, Item[]> {
  const map = new Map<string, Item[]>();
  for (const item of items) {
    const key = item.container ?? '';
    const bucket = map.get(key);
    if (bucket) bucket.push(item);
    else map.set(key, [item]);
  }
  return map;
}

/** Whether the event landed somewhere that already owns typing. */
function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
}

/**
 * A stream: notes newest first, whole bodies as read-only text. The tag stream is the special case
 * where the filter names a tag; `/stream` with no filter is every top-level note. Nothing is stored
 * for the view, so any note joins a stream by naming its tag on the last line or matching the text.
 */
export default function StreamView(props: {
  filter: string;
  onFilter: (filter: string) => void;
  onOpen: (note: NoteSummary) => void;
}) {
  const repo = useRepo();
  const [limit, setLimit] = createSignal(FIRST);
  const [draft, setDraft] = createSignal(false);
  // The note a draft has already become: it stays in the draft block until ⌘S ends the entry, so
  // it must not also appear as a read-only row underneath.
  const [draftId, setDraftId] = createSignal<string>();
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({});
  const parts = createMemo(() => parseQuery(props.filter));

  const [page, { refetch }] = createResource(
    () => ({ filter: props.filter, limit: limit(), context: autotag() }),
    // One extra row: its presence is what says there is an older page to offer.
    async ({ filter, limit: size, context }) => {
      const { tags: own, text } = parseQuery(filter);
      const tags = withContext(own, context);
      const notes = await repo.listNotes({ tags, q: text, sort: 'created', limit: size + 1 });
      // The visible page's open items, drawn read-only under each entry. Two reads, not one per entry.
      const visible = notes.slice(0, size).map((note) => note.id);
      const [total, tree] = await Promise.all([
        repo.countNotes({ tags, q: text }),
        repo.itemTrees(visible),
      ]);
      return { notes, total, items: tree.items, children: tree.children };
    },
  );

  const rows = () => (page()?.notes ?? []).slice(0, limit()).filter((note) => note.id !== draftId());
  const more = () => (page()?.notes ?? []).length > limit();
  const isExpanded = (id: string) => expanded()[id] === true;

  const dismissDraft = () => {
    setDraft(false);
    setDraftId(undefined);
  };

  // Only ⌘S/the rail's save ends an entry: a background flush (a sync, the tab going away) saves it
  // silently and leaves you writing. `runCommand('save')` calls this after the flush, so the note
  // exists; the stream's save also syncs, like the note's. The draft stays until the list actually
  // carries the new entry, then both swap in one frame — otherwise the old top note flashes first.
  const endDraft = async () => {
    if (draft()) {
      // Always refetch: the entry may already be in the list but with its pre-save body, and the
      // draft must not leave until the list shows what was just written.
      if (draftId()) await refetch();
      batch(dismissDraft);
    }
    runCommand('sync');
  };

  let filterEl: HTMLInputElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  // Enter and Escape both commit the typed filter at once and hand the page back: the field is a
  // place to pass through, not to stay in.
  const commitFilter = () => {
    if (!filterEl) return;
    clearTimeout(timer);
    props.onFilter(filterEl.value);
    filterEl.blur();
  };
  onMount(() => {
    // `/` reaches the filter from anywhere on the page that is not already holding text. A phone
    // has no `/`, so the field is always visible and tappable instead.
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === '/' && !typing(event.target)) {
        event.preventDefault();
        filterEl?.focus();
      } else if (
        (event.key === 'Enter' || event.key === 'Escape') &&
        event.target === filterEl
      ) {
        event.preventDefault();
        commitFilter();
      }
    };
    window.addEventListener('keydown', onKey);
    const off = [
      onCommand('new-entry', () => setDraft(true)),
      onCommand('save', endDraft),
      repo.onChange?.(() => void refetch()) ?? (() => {}),
    ];
    onCleanup(() => {
      window.removeEventListener('keydown', onKey);
      off.forEach((unregister) => unregister());
    });
  });

  const open = (note: NoteSummary) => (event: MouseEvent) => {
    // Plain click stays in the app; a modified click is the browser's (a new tab).
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    props.onOpen(note);
  };

  /** A modified click anywhere on the entry opens its note in a new tab; items open their parent. */
  const openTab = (note: NoteSummary) => (event: MouseEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
    event.preventDefault();
    window.open(`${import.meta.env.BASE_URL}note/${note.id}`, '_blank', 'noopener,noreferrer');
  };

  /** The entry as it is written, minus its closing tag line, plus that line kept apart so it can be
   * drawn muted the way the editor draws it. A long body is clipped to its first lines; a control
   * expands it in place without opening the note. */
  const partsOf = (note: NoteSummary) => {
    const lines = note.body.split('\n');
    let last = lines.length - 1;
    while (last >= 0 && !lines[last].trim()) last -= 1;
    const { tags, aliases } = metadataOfLastLine(note.body);
    const hasMeta = tags.length > 0 || aliases.length > 0;
    const body = lines.slice(0, hasMeta ? last : last + 1);
    // The blank line that separates the body from its metadata line is not a line of the body.
    while (body.length && !body[body.length - 1].trim()) body.pop();
    const clipped = body.length > MAX_LINES && !isExpanded(note.id);
    const head = (clipped ? body.slice(0, MAX_LINES) : body).join('\n');
    return { head, foot: hasMeta ? lines[last] : '', clipped, long: body.length > MAX_LINES };
  };
  const toggleExpanded = (id: string) => setExpanded((all) => ({ ...all, [id]: !all[id] }));

  // The items of the page's entries, grouped by their container, and those items' own items.
  const itemsByNote = createMemo(() => groupItems(page()?.items ?? []));
  const childrenByItem = createMemo(() => groupItems(page()?.children ?? []));
  const rowText = (item: Item) => withoutTagLine(item.body).split('\n')[0];
  const moreLines = (item: Item) => withoutTagLine(item.body).split('\n').length > 1;
  const itemMarker = (item: Item, depth: number): string | undefined => {
    // Level one's children are inline, so only deeper nesting and multi-line bodies get a trail.
    if (depth >= 2 && item.child_count > 0) return '▸';
    return moreLines(item) ? '…' : undefined;
  };
  const readonlyRow = (item: Item, depth: number) => (
    <div class="tag-item-row">
      <span class="tag-item-text">{rowText(item)}</span>
      <Show when={itemMarker(item, depth)}>
        {(mark) => (
          <span class="item-more" aria-hidden="true">
            {mark()}
          </span>
        )}
      </Show>
    </div>
  );

  return (
    <main class="tag-page" aria-label={parts().tags.length ? `entries tagged ${parts().tags.join(' ')}` : 'note stream'}>
      <header class="tag-head">
        <input
          ref={filterEl}
          class="stream-filter"
          type="search"
          autocomplete="off"
          aria-label="filter notes"
          value={props.filter}
          onInput={(event) => {
            const value = event.currentTarget.value;
            clearTimeout(timer);
            timer = setTimeout(() => props.onFilter(value), DEBOUNCE);
          }}
        />
        <span class="tag-count">
          {page()?.total ?? 0} {(page()?.total ?? 0) === 1 ? 'entry' : 'entries'}
        </span>
      </header>

      <Show when={draft()}>
        <div class="tag-draft">
          <NoteView
            embedded
            autoFocus
            tags={parts().tags}
            onDismiss={dismissDraft}
            onCreated={(id) => {
              setDraftId(id);
              void refetch();
            }}
          />
        </div>
      </Show>

      <For each={rows()}>
        {(note) => (
          <article class="tag-entry">
            <div class="tag-content" onClick={openTab(note)}>
              <div class="tag-text">
                {partsOf(note).head}
                <Show when={partsOf(note).foot}>
                  {partsOf(note).head ? '\n' : ''}
                  <span class="tag-foot">{partsOf(note).foot}</span>
                </Show>
              </div>
              <Show when={partsOf(note).long}>
                <button
                  type="button"
                  class="show-full"
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleExpanded(note.id);
                  }}
                >
                  {isExpanded(note.id) ? 'show less' : 'show full note'}
                </button>
              </Show>
              <Show when={itemsByNote().get(note.id)?.length}>
                <ul class="tag-items">
                  <For each={itemsByNote().get(note.id) ?? []}>
                    {(item) => (
                      <li class="tag-item">
                        {readonlyRow(item, 1)}
                        <Show when={childrenByItem().get(item.id)?.length}>
                          <ul class="tag-items nested">
                            <For each={childrenByItem().get(item.id) ?? []}>
                              {(child) => <li class="tag-item">{readonlyRow(child, 2)}</li>}
                            </For>
                          </ul>
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </div>
            <a class="tag-when" href={`${import.meta.env.BASE_URL}note/${note.id}`} onClick={open(note)}>
              <Show when={!note.own_tag && parts().tags.length}>
                <span class="tag-inherited" title={`restore it through its container`}>
                  {parts().tags[0]} with container
                </span>
              </Show>
              {stamp(note.created)}
            </a>
          </article>
        )}
      </For>

      <Show when={!rows().length && !draft()}>
        <p class="muted">
          {props.filter ? 'nothing matches' : 'nothing here yet'}
        </p>
      </Show>

      <Show when={more()}>
        <button type="button" class="tag-more" onClick={() => setLimit(limit() + PAGE)}>
          load older
        </button>
      </Show>
    </main>
  );
}
