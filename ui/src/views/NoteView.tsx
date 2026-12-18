import { batch, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import History from '../components/History';
import Editor, { type EditorApi } from '../editor/Editor';
import { useRepo } from '../db/context';
import { onCommand, onEditorFocus, runCommand } from '../lib/commands';
import { addTag, metadataOfLastLine, resolveShorthands, titleFromBody, withoutTagLine } from '../db/ops';
import { registerFlush } from '../lib/flush';
import { touchScreen } from '../lib/pointer';
import { autotag, noteDates, vimMode } from '../lib/settings';
import { localDay, stamp } from '../lib/time';
import { signalViewReady } from '../lib/ready';
import type { Item } from '../db/types';

/**
 * The one note view. The editor sits on top, the item rows below it; a list is just a note that has
 * items. With no `id` this is a blank draft: nothing exists in the database until a body is written,
 * and the first version is what creates the note — and the container an item can attach to.
 *
 * `embedded` has no page frame: it is a draft inside a tag stream, which owns the caret grab,
 * the history overlay and the view-level commands.
 *
 * `column` is a dashboard column: the same read-write note with no page chrome or caret grab, its
 * view-level commands scoped to the column the dashboard says is active.
 */
export default function NoteView(props: {
  id?: string;
  onCreated?: (id: string) => void;
  embedded?: boolean;
  /** A dashboard column: full width of its slot, no header, footer or mount focus. */
  column?: boolean;
  /** Dashboard only: whether this column is the one the view-level commands act on. */
  columnActive?: () => boolean;
  /** Dashboard only: called when a focus lands anywhere in this column. */
  onActivate?(): void;
  /** Called once the note's saved body and items are on screen (a dashboard column's ready hook). */
  onLoaded?(): void;
  /** Applied once, when this draft becomes a note: a journal entry is filed as it is written. */
  tags?: string[];
  /** Overrides the embedded rule, for a draft in a stream that should start typing at once. */
  autoFocus?: boolean;
  /** An item to scroll into view when the container was opened from a search hit. */
  focusItemId?: string;
  /** Open another note (an item, or a container from the path back). */
  onOpen?(id: string): void;
  /** Touch rail: report whether this note has items, so it can offer the done toggle. */
  onItemsChange?(has: boolean): void;
  /** Embedded drafts only: drop the (empty) draft from its stream. */
  onDismiss?(): void;
}) {
  const repo = useRepo();
  const [noteId, setNoteId] = createSignal(props.id);
  const [body, setBody] = createSignal('');
  const [saved, setSaved] = createSignal('');
  const [container, setContainer] = createSignal<string | null>(null);
  const [containerTitle, setContainerTitle] = createSignal('');
  const [created, setCreated] = createSignal(0);
  const [historyOpen, setHistoryOpen] = createSignal(false);
  const [items, setItems] = createSignal<Item[]>([]);
  // The items of this note's items: the second level, shown inline under each parent (design/004).
  const [nested, setNested] = createSignal<Item[]>([]);
  // Rows added optimistically on Enter: on screen at once, dropped when the write lands. They
  // carry the item's real id, so the reload replaces them without a flicker.
  const [local, setLocal] = createSignal<Item[]>([]);
  const [showDone, setShowDone] = createSignal(false);
  const [reveal, setReveal] = createSignal(false);
  const [hint, setHint] = createSignal(false);
  const [addText, setAddText] = createSignal('');
  const [edits, setEdits] = createSignal(new Map<string, string>());
  let editor: EditorApi | undefined;
  let addInput: HTMLInputElement | undefined;
  const inputs = new Map<string, HTMLInputElement>();

  // Bumped on every keystroke: a load that resolves after the user started typing must not
  // overwrite what they wrote (the body it read is the older baseline, kept as `saved`).
  let editsCount = 0;
  // Bumped on every load: a slow load of a previous note must never apply its rows last.
  let generation = 0;
  // The note this editor created itself: its body is already on screen and newer than a read.
  let ownNote: string | undefined;

  const focusEnd = () => editor?.focusEnd();
  const focusRow = (el: HTMLInputElement | undefined) => {
    if (!el) return;
    el.focus({ preventScroll: true });
    // Scroll with the CSS scroll margin, so the row is never left flush against an edge.
    el.scrollIntoView?.({ block: 'nearest' });
    el.setSelectionRange(el.value.length, el.value.length);
  };
  // iOS only keeps the keyboard for a focus() inside the event that asked for it, so the focus is
  // synchronous and only the scroll waits for layout.
  const focusAdd = () => {
    addInput?.focus({ preventScroll: true });
    // `end` plus the CSS scroll margin lands the row with room under it, not at the edge.
    requestAnimationFrame(() => addInput?.scrollIntoView?.({ block: 'end' }));
  };
  // A phone opens a note to read: grabbing focus would raise the keyboard over the text. The
  // editor still focuses the moment it is tapped, and an explicit add-item still focuses its row.
  const wantsFocus = () => !props.embedded && !props.column && !touchScreen();
  const takeFocus = () => {
    if (wantsFocus()) focusEnd();
  };

  const reloadItems = async (id: string) => {
    const tree = await repo.itemTree(id, true);
    setItems(tree.items);
    setNested(tree.children);
    props.onItemsChange?.(tree.items.length > 0);
  };

  const load = async (id: string | undefined) => {
    const mine = ++generation;
    const mark = editsCount;
    setNoteId(id);
    setHistoryOpen(false);
    setReveal(false);
    setHint(false);
    setShowDone(false);
    setAddText('');
    setLocal([]);
    setEdits(new Map());
    setItems([]);
    setNested([]);
    props.onItemsChange?.(false);
    if (id && id === ownNote) {
      ownNote = undefined;
      return;
    }
    if (!id) {
      batch(() => {
        setBody('');
        setSaved('');
        setContainer(null);
        setContainerTitle('');
        setCreated(0);
      });
      requestAnimationFrame(() => {
        takeFocus();
        if (!props.embedded && !props.column) signalViewReady();
      });
      return;
    }
    const note = await repo.getNote(id);
    if (mine !== generation) return;
    batch(() => {
      setSaved(note?.body ?? '');
      setContainer(note?.container ?? null);
      setCreated(note?.created ?? 0);
    });
    if (editsCount === mark) setBody(note?.body ?? '');
    if (note?.container) {
      const parent = await repo.getNote(note.container);
      if (mine === generation) setContainerTitle(parent?.title ?? '');
    }
    await reloadItems(id);
    if (mine !== generation) return;
    props.onLoaded?.();
    requestAnimationFrame(() => {
      if (mine !== generation) return;
      // A note with items opens ready to append one; an empty note opens in the editor.
      if (props.focusItemId) scrollToItem(props.focusItemId);
      else focusNote();
      if (!props.embedded && !props.column) signalViewReady();
    });
  };

  // A sync pulled a newer version of the open note: show it, unless this view has unsaved work
  // that must win. The generation bump makes an initial load still in flight stand down.
  const refreshFromRemote = async () => {
    const id = noteId();
    if (!id || id === ownNote) return;
    if (body() !== saved() || edits().size > 0) return;
    const mine = ++generation;
    const mark = editsCount;
    const note = await repo.getNote(id);
    if (mine !== generation) return;
    batch(() => {
      setSaved(note?.body ?? '');
      setContainer(note?.container ?? null);
      setCreated(note?.created ?? 0);
    });
    if (editsCount === mark) setBody(note?.body ?? '');
    await reloadItems(id);
  };

  const scrollToItem = (id: string) => {
    requestAnimationFrame(() => {
      const input = inputs.get(id);
      if (!input) return;
      input.scrollIntoView?.({ block: 'center' });
      input.focus({ preventScroll: true });
    });
  };

  // A search hit can open a container that is already on screen: the item still gets the focus.
  createEffect(() => {
    const target = props.focusItemId;
    if (!target || ![...allItems(), ...nested()].some((item) => item.id === target)) return;
    scrollToItem(target);
  });

  createEffect(() => void load(props.id));

  // The browser tab names the note, so several open notes are told apart at a glance. Only the
  // page-level view claims the title; embedded drafts and dashboard columns leave it alone.
  const pageTitle = !props.embedded && !props.column;
  createEffect(() => {
    if (!pageTitle) return;
    document.title = titleFromBody(body()).trim() || 'varia';
  });
  onCleanup(() => {
    if (pageTitle) document.title = 'varia';
  });

  // Saves are serialised and their state is captured synchronously, so a flush can be started
  // right before the editor is reset without picking up the new, empty editor.
  let queue: Promise<void> = Promise.resolve();
  // The note a queued flush of this draft created, so a second queued flush saves into it
  // instead of creating another note. Scoped by load generation: a fresh draft never reuses it.
  // `context` is the context tag frozen when the note was created: a later change does not retag it.
  let draftNote: { id: string; gen: number; context?: string } | undefined;

  const flush = (): Promise<void> => {
    const snapshot = {
      text: body(),
      startId: noteId(),
      // What was on screen at capture time. A save requested before the note finished loading
      // then cannot be mistaken for an edit down to an empty document.
      baseline: saved(),
      gen: generation,
    };
    queue = queue.then(() => save(snapshot)).catch((err) => console.error('save failed', err));
    return queue;
  };

  const save = async (snapshot: { text: string; startId: string | undefined; baseline: string; gen: number }) => {
    const { text, startId, baseline, gen } = snapshot;
    // A draft is only materialised once it has content; an unchanged body is not written again.
    if (!startId && !text.trim()) return;
    if (text === baseline) {
      // The editor is clean, so this flush must not turn a pulled version into a local write.
      const note = startId ? await repo.getNote(startId) : undefined;
      if (note && note.body !== baseline) {
        setSaved(note.body);
        if (generation === gen && body() === baseline) setBody(note.body);
      }
      return;
    }
    const mine = () => generation === gen; // false once the editor moved on
    const reused = !startId && draftNote?.gen === gen ? draftNote.id : undefined;
    const created = !startId && !reused;
    const id = startId ?? reused ?? crypto.randomUUID();
    if (created) draftNote = { id, gen, context: autotag() || undefined };
    const context = draftNote?.gen === gen ? draftNote.context : undefined;
    // A stream entry is the one draft that hides its tag line from the document.
    const streamDraft = props.tags !== undefined;

    // A relative date is frozen on the metadata line before the op: `bla\n#7d` becomes the date in
    // the document itself, so the editor shows it at once and the op carries the absolute tag.
    const shown = resolveShorthands(text, localDay());
    let next = shown;
    if (streamDraft) {
      // The stream draft keeps its tag line out of the document: the note on disk is `text` with the
      // draft's tags merged into its own metadata line (or that line added), so the caret can never
      // end up after it and the entry cannot lose a tag by typing. Rebuilt on every save of the
      // draft, so the context tag stays put.
      const tags = [...props.tags!];
      if (context && !tags.includes(context)) tags.push(context);
      if (tags.length && (created || draftNote?.gen === gen)) next = tags.reduce(addTag, shown);
    } else if (context) {
      // A new plain note: the context tag is appended like a manual one, visible in the editor.
      // Only once — a save whose baseline already carried the tag must not re-add it after the user
      // deletes it, but a still-queued flush whose snapshot predates the append (no tag in its
      // baseline) re-appends the frozen tag rather than overwriting the note without it.
      next = metadataOfLastLine(baseline).tags.includes(context) ? shown : addTag(shown, context);
    }

    await repo.saveBody(id, next);
    // A stream draft's document is its typed text, so the baseline is that; a plain note's is what
    // was saved, tag line and all, so the appended tag does not read as an unsaved change.
    if (mine()) setSaved(streamDraft ? shown : next);
    if (mine()) {
      // Show the resolved date (and, for a plain note, the appended context tag) in place; a stream
      // draft keeps its own tag footer out of the document.
      const display = streamDraft ? shown : next;
      if (display !== text) {
        editor?.applyBody(display);
        setBody(display);
      }
    }
    if (created && mine()) {
      // The read that would carry the timestamps is skipped for the note this editor just made.
      batch(() => {
        setNoteId(id);
        setCreated(Date.now());
      });
      ownNote = id;
      props.onCreated?.(id);
    }
  };

  const openHistory = async () => {
    await flush(); // a draft gets its id here
    setHistoryOpen(!historyOpen());
  };

  /** Show and focus the add row. A blank note gets a hint instead; the container's text is
   *  committed first, but behind the focus, so a tap still claims the keyboard on iOS. */
  const activateItems = async () => {
    if (props.embedded) return;
    if (!noteId()) {
      // No container yet: the flush creates it. The keyboard cannot be claimed outside a tap, so
      // this path waits; the common one below does not.
      await flush();
      if (!noteId()) {
        setHint(true);
        return;
      }
    } else {
      void flush();
    }
    setHint(false);
    setReveal(true);
    focusAdd();
  };

  /** Drop the edit once the row body itself carries the committed text, so it never falls back. */
  const dropEdit = (id: string, value: string) =>
    setEdits((current) => {
      if (current.get(id) !== value) return current; // a keystroke typed during the write stays
      const next = new Map(current);
      next.delete(id);
      return next;
    });

  /** Drop a row from every list on screen: a delete (an emptied first line, or the ×) must not
   *  wait for the reload, and the optimistic row it was added as must go too. */
  const forgetRow = (id: string) => {
    const keep = (rows: Item[]) => rows.filter((row) => row.id !== id);
    batch(() => {
      setItems(keep);
      setNested(keep);
      setLocal(keep);
    });
    // The last row is gone: put the section back the way a reload leaves it, not an empty add row.
    if (!allItems().length) setReveal(false);
  };

  /** Reflect a committed row in place instead of reloading the whole tree: the reload is the slow
   *  round trip on a phone, and it re-renders every row (which can drop the caret there). */
  const applyRowText = (id: string, value: string) => {
    if (!value.trim()) {
      // An emptied first line deletes the item: drop it, still without a reload.
      forgetRow(id);
      return;
    }
    const patch = (rows: Item[]) =>
      rows.map((row) => {
        if (row.id !== id) return row;
        const lines = row.body.split('\n');
        lines[0] = value;
        return { ...row, body: lines.join('\n'), title: value };
      });
    batch(() => {
      setItems(patch);
      setNested(patch);
      setLocal(patch);
    });
  };

  const commitItem = async (id: string) => {
    const value = edits().get(id);
    if (value === undefined) return;
    await repo.setItemText(id, value);
    applyRowText(id, value);
    dropEdit(id, value);
  };

  const submitAdd = async () => {
    const text = addText().trim();
    const id = noteId();
    if (!text || !id) return;
    // A row on screen before the write even starts: the item's id is minted here and handed to
    // `addItem`, so the reload carries the same row and nothing has to be guessed.
    const itemId = crypto.randomUUID();
    const optimistic: Item = {
      id: itemId, container: id, title: text, body: text, done: 0, deleted: 0,
      created: Date.now(), created_lamport: 0, created_device: '',
      updated: Date.now(), lamport: 0, device: '', child_count: 0,
    };
    setLocal((prev) => [...prev, optimistic]);
    props.onItemsChange?.(true);
    setAddText('');
    focusAdd(); // inside the key event, so iOS keeps the keyboard for the next item
    try {
      // The write's own change broadcast reloads the note; `allItems` drops the optimistic row
      // once the real one lands. No read of our own to wait on before the next item.
      await repo.addItem(id, text, itemId);
    } catch (err) {
      console.error('add item failed', err);
      setLocal((prev) => prev.filter((row) => row.id !== itemId));
      setAddText((current) => current || text); // leave the row off, give the text back
    }
  };

  const toggle = async (id: string) => {
    await repo.toggleItem(id);
    const current = noteId();
    if (current) await reloadItems(current);
  };

  const remove = async (id: string) => {
    forgetRow(id); // the row leaves now; a fresh note's item may only exist as an optimistic row
    await repo.removeItem(id);
    const current = noteId();
    if (current) await reloadItems(current);
  };

  /** Clear the whole list's `#done`: one write per checked item, then one reload. */
  const unselectAll = async () => {
    const current = noteId();
    if (!current) return;
    await repo.clearDone(current);
    await reloadItems(current);
  };

  /** The rail's save on a phone: commit the field in hand — blurring a row commits it, and a typed
   *  add row is written first — then put the keyboard away and sync. (Enter keeps the add row.) */
  /** The rail's save on a phone: commit the field in hand, then sync. A typed add row is written
   *  like Enter and the next empty row takes focus; a focused row hands off to it the same way. */
  const saveNow = () => {
    const el = document.activeElement as HTMLElement | null;
    if (addText().trim()) {
      // Pending text is an item whether or not the field still has focus (the keyboard may have
      // been dismissed): write it, and the fresh empty row is the confirmation.
      void submitAdd();
    } else if (el?.dataset.item) {
      focusAdd(); // the row commits as the add row takes focus
    } else {
      el?.blur(); // the editor just closes
    }
    runCommand('sync');
  };

  onMount(() => {
    if (!props.embedded) return;
    const onKey = (event: KeyboardEvent) => {
      // Escape drops a still-empty draft; ⌘/Ctrl+Enter saves it like ⌘S. Anything typed keeps the
      // draft (Escape does nothing), so a keypress can never discard writing.
      if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !body().trim()) {
        props.onDismiss?.();
      } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        runCommand('save');
      }
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));
  });

  onMount(() => {
    takeFocus();
    const offRemote = repo.onChange?.(() => void refreshFromRemote());
    const off = [
      registerFlush(flush),
      () => offRemote?.(),
      ...(props.column
        ? [
            // A dashboard has one set per column; only the active column acts, so ⌘S and ⌘⇧E
            // reach the note you last touched, not all five. No history here.
            onCommand('add-item', () => {
              if (props.columnActive?.()) void activateItems();
            }),
            onCommand('save', () => {
              if (props.columnActive?.()) saveNow();
            }),
            onCommand('toggle-done', () => {
              if (props.columnActive?.()) setShowDone((on) => !on);
            }),
          ]
        : props.embedded
          ? []
          : [
              onEditorFocus((force) => focusNote(force)),
              onCommand('history', () => void openHistory()),
              onCommand('add-item', () => void activateItems()),
              onCommand('save', () => {
                if (!wantsFocus()) saveNow();
              }),
              onCommand('save-today', () => {
                // The phone's inbox: file the note under today and save, so it shows in the due box.
                if (!noteId() && !body().trim()) return;
                const next = addTag(body(), localDay());
                if (next !== body()) {
                  editor?.applyBody(next);
                  setBody(next);
                }
                runCommand('save');
              }),
              onCommand('toggle-done', () => setShowDone((on) => !on)),
            ]),
    ];
    onCleanup(() => off.forEach((unregister) => unregister()));
  });

  // A stream draft can be unmounted with the caret still in it: the blur flush is only reliable on
  // a mouse move to another field, so the unmount saves as well.
  onCleanup(() => {
    if (props.embedded) void flush();
  });

  const allItems = () => {
    const extra = local().filter((row) => !items().some((real) => real.id === row.id));
    return extra.length ? [...items(), ...extra] : items();
  };
  const visibleItems = () => (showDone() ? allItems() : allItems().filter((item) => item.done === 0));
  const itemsVisible = () => !props.embedded && (reveal() || items().length > 0);
  const hasDone = () => [...allItems(), ...nested()].some((row) => row.done === 1);
  // The note's default caret: the add row when it has items, the editor otherwise. An embedded
  // draft takes no caret of its own.
  const focusNote = (force = false) => {
    if (!force && !wantsFocus()) return;
    if (itemsVisible()) focusAdd();
    else focusEnd();
  };
  /** The empty space under the note is a wide target: it focuses the add row when the note has
   *  items, or the editor (at its last non-tag line) when it does not. Aiming at the row, or at the
   *  text, is fiddly on a phone. The editor's own wrapper handles clicks inside the text. */
  const clickBelow = (event: MouseEvent) => {
    if (event.button !== 0) return;
    // Use the dispatch path, not target.closest: toggling a task box makes CodeMirror replace the
    // line node before this bubbles, and a detached target has no ancestors left to match.
    const owned = event.composedPath().some(
      (node) => node instanceof Element && node.matches('input, textarea, button, a, select, .editor'),
    );
    if (owned) return;
    event.preventDefault(); // keep the browser from moving focus off what we just focused
    if (itemsVisible()) focusAdd();
    else focusEnd();
  };
  const rowText = (item: Item) => withoutTagLine(item.body).split('\n')[0];
  const moreLines = (item: Item) => withoutTagLine(item.body).split('\n').length > 1;
  // The second level, grouped by parent. `showDone` cascades: a hidden done child hides its rows too.
  const childrenByParent = createMemo(() => {
    const map = new Map<string, Item[]>();
    for (const child of nested()) {
      const key = child.container ?? '';
      const list = map.get(key);
      if (list) list.push(child);
      else map.set(key, [child]);
    }
    return map;
  });
  const childRows = (item: Item) =>
    (childrenByParent().get(item.id) ?? []).filter((child) => showDone() || child.done === 0);
  // Display order, both levels flattened: ↑/↓ and the editor's ↓ seam walk this.
  const flatVisible = () => visibleItems().flatMap((item) => [item, ...childRows(item)]);
  // A row's trail: the deeper level keeps `▸` for its own children, the first level shows them inline.
  const rowMarker = (item: Item, depth: number): string | undefined => {
    if (depth >= 2) return item.child_count > 0 ? '▸' : moreLines(item) ? '…' : undefined;
    if (item.child_count > 0 && childRows(item).length === 0) return '▸';
    return moreLines(item) ? '…' : undefined;
  };

  // A modified click on a child jumps to it in a new tab; the app itself is one page.
  const openInNewTab = (id: string) => {
    window.open(`${import.meta.env.BASE_URL}note/${id}`, '_blank', 'noopener,noreferrer');
  };

  const itemRow = (item: Item, depth: number) => (
    <div
      class="item-row"
      onMouseDown={(e) => {
        if (e.button !== 0 || !(e.metaKey || e.ctrlKey)) return;
        // The checkbox and buttons keep their own click; anywhere else is a jump to the child.
        if ((e.target as HTMLElement).closest('button, input[type="checkbox"]')) return;
        e.preventDefault();
        openInNewTab(item.id);
      }}
    >
      <input
        type="checkbox"
        class="item-check"
        aria-label={item.done ? 'uncheck item' : 'check item'}
        checked={item.done === 1}
        onChange={() => void toggle(item.id)}
      />
      <input
        class="item-text"
        data-item={item.id}
        aria-label={rowText(item) || 'empty item'}
        value={edits().get(item.id) ?? rowText(item)}
        ref={(el) => inputs.set(item.id, el)}
        onInput={(e) => setEdits((current) => new Map(current).set(item.id, e.currentTarget.value))}
        onBlur={() => void commitItem(item.id)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
            // ⌘S on a row is its Enter: commit it and move on, not the note-level save.
            e.preventDefault();
            e.stopPropagation();
            focusAdd();
            return;
          }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void commitItem(item.id).then(() => props.onOpen?.(item.id));
            return;
          }
          if (e.key === 'Enter') {
            e.preventDefault();
            // Moving focus now, inside the key event, keeps the iOS keyboard up; the row's blur is
            // what commits it.
            focusAdd();
          } else if (e.key === 'Backspace' && !(edits().get(item.id) ?? rowText(item))) {
            e.preventDefault();
            void remove(item.id);
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            // The seam is one page: arrows walk the rows, then out to the add field or the editor.
            e.preventDefault();
            const list = flatVisible();
            const at = list.findIndex((row) => row.id === item.id);
            if (e.key === 'ArrowDown') {
              if (at >= 0 && at + 1 < list.length) focusRow(inputs.get(list[at + 1].id));
              else addInput?.focus();
            } else if (at > 0) {
              focusRow(inputs.get(list[at - 1].id));
            } else {
              focusEnd();
            }
          }
        }}
      />
      <Show when={rowMarker(item, depth)}>
        {(mark) => (
          <span class="item-more" aria-hidden="true">
            {mark()}
          </span>
        )}
      </Show>
      <button
        type="button"
        class="item-open"
        aria-label="open item as a note"
        title="open item (⌘↵)"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey) {
            e.preventDefault();
            openInNewTab(item.id);
            return;
          }
          void commitItem(item.id).then(() => props.onOpen?.(item.id));
        }}
      >
        ↗
      </button>
      <button type="button" class="item-remove" aria-label="delete item" onClick={() => void remove(item.id)}>
        ×
      </button>
    </div>
  );

  const editorBox = (
    <>
      <Editor
        docKey={noteId() ?? 'draft'}
        ariaLabel="note body"
        placeholder={props.embedded ? '' : 'write'}
        autoFocus={props.autoFocus ?? wantsFocus()}
        vim={vimMode() && !props.embedded}
        value={body()}
        onInput={(text) => {
          editsCount += 1;
          setBody(text);
        }}
        onBlur={() => void flush()}
        onSlashTodo={() => void activateItems()}
        loadTags={() => repo.tags()}
        onDownFromEnd={() => {
          const first = flatVisible()[0];
          if (first) inputs.get(first.id)?.focus();
        }}
        onReady={(api) => {
          editor = api;
        }}
      />

      <Show when={props.embedded && props.onDismiss && !body().trim()}>
        <button type="button" class="draft-dismiss" aria-label="discard draft" onClick={() => props.onDismiss?.()}>
          dismiss
        </button>
      </Show>

      <div class="note-body-column" classList={{ 'has-items': itemsVisible() }}>
      <Show when={itemsVisible()}>
        <ul class="items">
          <For each={visibleItems()}>
            {(item) => (
              <li class={item.done ? 'done' : ''}>
                {itemRow(item, 1)}
                <Show when={childRows(item).length > 0}>
                  <ul class="items nested">
                    <For each={childRows(item)}>
                      {(child) => <li class={child.done ? 'done' : ''}>{itemRow(child, 2)}</li>}
                    </For>
                  </ul>
                </Show>
              </li>
            )}
          </For>
        </ul>
        <div class={addText().trim() ? 'item-add filled' : 'item-add'}>
          <input type="checkbox" class="item-check" disabled aria-hidden="true" tabindex="-1" />
          <input
            ref={addInput}
            class="add"
            aria-label="new item"
            placeholder="new item"
            enterkeyhint="next"
            value={addText()}
            onInput={(e) => setAddText(e.currentTarget.value)}
            onBlur={() => void flush()}
            onKeyDown={(e) => {
              const save = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's';
              if (e.key === 'Enter' || save) {
                e.preventDefault();
                if (save) e.stopPropagation(); // the add row's ⌘S is its Enter, not the note save
                void submitAdd();
              }
            }}
          />
        </div>
        <Show when={showDone() && hasDone()}>
          <button type="button" class="unselect-all" onClick={() => void unselectAll()}>
            unselect all
          </button>
        </Show>
      </Show>

      <Show when={hint()}>
        <p class="muted small">write a first line, then add items</p>
      </Show>

      <Show when={!props.embedded && historyOpen() && noteId()}>
        <History noteId={noteId()!} onClose={() => setHistoryOpen(false)} />
      </Show>
      </div>

      {/* The note's parent is the page's footer, not part of the list. */}
      <Show when={!props.embedded && !props.column && container()}>
        <div class="page-footer">
          <p class="muted small container-path">
            in{' '}
            <button type="button" class="link" onClick={() => props.onOpen?.(container()!)}>
              {containerTitle() || 'container'}
            </button>
          </p>
        </div>
      </Show>

      {/* The note's dates sit in the viewport's bottom-left corner, clear of the text column. */}
      <Show when={!props.embedded && !props.column && noteDates() && created()}>
        <p class="muted small note-dates">{stamp(created())}</p>
      </Show>
    </>
  );

  return props.embedded ? (
    <div class="bare-note">{editorBox}</div>
  ) : (
    <main
      class="page"
      classList={{ 'has-items': itemsVisible(), column: props.column }}
      onFocusIn={() => props.onActivate?.()}
      onMouseDown={clickBelow}
    >
      {editorBox}
    </main>
  );
}
