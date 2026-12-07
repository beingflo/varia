import {
  createEffect,
  createSignal,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import HistoryHost from "./components/History";
import Help from "./components/Help";
import Rail from "./components/Rail";
import SyncDot from "./components/SyncDot";
import { useRepo } from "./db/context";
import { focusEditor, onCommand, runCommand } from "./lib/commands";
import { flushAll } from "./lib/flush";
import { touchScreen } from "./lib/pointer";
import { railVisible, tagDashboard, toggleTagView } from "./lib/settings";
import { armViewReady } from "./lib/ready";
import { createEngine } from "./sync/engine";
import { SyncProvider } from "./sync/context";
import { idbAccount } from "./sync/keystore";
import TagView from "./views/TagView";
import DashboardView from "./views/DashboardView";
import NoteList from "./views/NoteList";
import NoteView from "./views/NoteView";

// `tag` is not a note kind: it is a stream over the notes carrying a tag, so it has no id.
type Open = {
  kind: "note" | "tag";
  id?: string;
  tag?: string;
  /** An item to focus when a search hit opened its container. */
  item?: string;
};

/** The note a device starts with; from then on it is an ordinary note. */
const WELCOME = `## welcome to varia

this is a note, saved in a local sqlite database.

- ⌘E starts a note, ⌘⇧E adds an item, ⌘K searches across them
- ⌘/ lists every shortcut, sync and export

nothing leaves this device until you turn on sync.`;

/** One page, no routes: a blank note is a draft that is only saved once written. */
export default function App(props: { firstRun?: boolean }) {
  const repo = useRepo();
  // Deep links are paths (/note/<id>): the host must serve index.html for them (an spa fallback).
  const linkedId = location.pathname.match(/\/note\/([\w-]+)/)?.[1] ?? null;
  const linkedTag = location.pathname.match(/\/tag\/([^/?#]+)/)?.[1] ?? null;
  // A quick-search bookmark (`?q=bla`) opens the palette on the term instead of a note. An empty
  // `?q=` is a bookmark to a fresh note, not a search, but the param is still dropped from the url.
  const quickParam = new URLSearchParams(location.search).get("q");
  const quickQuery = quickParam || null;
  const engine = createEngine({ repo, store: idbAccount });
  const [open, setOpen] = createSignal<Open>({ kind: "note" });
  // The note the rail's delete just tombstoned, kept for a short undo by the trash button.
  const [deleted, setDeleted] = createSignal<string>();
  let undoTimer: number | undefined;
  const [helpOpen, setHelpOpen] = createSignal(false);
  const [helpTab, setHelpTab] = createSignal<"help" | "sync">("help");
  const [linked, setLinked] = createSignal(
    linkedId === null && linkedTag === null,
  );
  const [listOpen, setListOpen] = createSignal(false);
  const [quick, setQuick] = createSignal(quickQuery ?? "");
  // Whether the open note has items, so the touch rail can offer the done toggle only then.
  const [hasItems, setHasItems] = createSignal(false);

  // The place a url names: the note if it exists, else its tag, else a draft.
  const openFromUrl = async () => {
    const id = location.pathname.match(/\/note\/([\w-]+)/)?.[1];
    const tag = location.pathname.match(/\/tag\/([^/?#]+)/)?.[1];
    const note = id ? await repo.getNote(id) : undefined;
    if (note) setOpen({ kind: "note", id: note.id });
    else if (tag) setOpen({ kind: "tag", tag: decodeURIComponent(tag) });
    else setOpen({ kind: "note" });
  };

  // The open view is in the url, so a reload, a bookmark or Back lands on the same place.
  let seen: Open | undefined;
  createEffect(() => {
    const current = open();
    const was = seen;
    seen = current;
    if (!current.id && !current.tag && !linked()) return; // the url is still being looked up
    const base = import.meta.env.BASE_URL;
    const path = current.tag
      ? `${base}tag/${current.tag}`
      : current.id
        ? `${base}note/${current.id}`
        : base;
    const url = new URL(location.href);
    if (url.pathname === path) return;
    url.pathname = path;
    // A draft that gains its id is the same place, and a blank draft is nowhere to go back to:
    // those entries are replaced. Every other step is a move, so Back undoes it.
    if (!was || (!was.id && !was.tag)) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
  });

  onMount(() => {
    engine.start();
    onCleanup(() => engine.stop());
    // A phone suspends the app without ever blurring the editor, and without a server there is
    // no hidden-tab sync to flush it: save on the way out.
    const onVisibility = () => {
      if (document.visibilityState === "hidden") void flushAll(true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() =>
      document.removeEventListener("visibilitychange", onVisibility),
    );
    // Back and Forward: the url moved on its own, so the view follows it. The note being left is
    // saved first, as on every other way out of a view.
    const onPop = () => {
      void (async () => {
        await flushAll();
        await openFromUrl();
      })();
    };
    addEventListener("popstate", onPop);
    onCleanup(() => removeEventListener("popstate", onPop));
    void (async () => {
      // The bookmark's query is read once, then dropped from the url so a reload or Back does
      // not reopen the palette over whatever the user moved on to.
      if (quickParam !== null) {
        const url = new URL(location.href);
        url.searchParams.delete("q");
        history.replaceState(null, "", url);
      }
      // The note view underneath takes the caret when it loads; arm before it mounts and open the
      // palette after, so the search field — not the editor behind it — is what ends up focused.
      const ready = quickQuery !== null ? armViewReady() : null;
      await openFromUrl();
      setLinked(true); // a url naming a deleted or unknown note falls back to the draft
      // A first run opens the welcome note, unless the url already named where to go or the
      // database already holds notes (a cleared browser flag over a lived-in database).
      if (
        props.firstRun &&
        linkedId === null &&
        linkedTag === null &&
        quickQuery === null &&
        (await repo.countNotes()) === 0
      ) {
        const id = await repo.createNote(WELCOME);
        setOpen({ kind: "note", id });
      }
      if (ready) {
        await Promise.race([
          ready,
          new Promise((resolve) => setTimeout(resolve, 150)),
        ]);
        setListOpen(true);
      }
    })();

    const off = [
      onCommand("list", async () => {
        if (listOpen()) {
          setListOpen(false);
          focusEditor();
          return;
        }
        setQuick(""); // a normal open never prefills: the bookmark query belongs to the first one
        // Open first, flush after: the field focuses inside the tap, so a phone gets the keyboard;
        // the list refetches on the write's own change ping.
        setListOpen(true);
        await flushAll();
      }),
      onCommand("random", async () => {
        // The note being left is saved first, like any other move: random is a read, not a leap.
        await flushAll();
        setListOpen(false);
        const id = await repo.randomNote();
        if (id) setOpen({ kind: "note", id });
      }),
      onCommand("new-note", async () => {
        // Reset immediately, save the previous note in the background: the flush took its
        // snapshot synchronously, so typing into the new draft cannot be swallowed.
        const pending = flushAll();
        setListOpen(false);
        setOpen({ kind: "note" });
        // Inside the tap: a new note is a write, so it claims the caret (and keyboard) on a phone.
        focusEditor(true);
        await pending;
      }),
      onCommand("sync", () => void engine.run("manual")),
      // Flip the current tag between the reader (stream) and the dashboard. Touch has no
      // dashboard: the columns would be too narrow, so the chord does nothing there.
      onCommand("view", () => {
        const current = open();
        if (current.kind === "tag" && current.tag && !touchScreen())
          toggleTagView(current.tag);
      }),
      onCommand("help", () => {
        setListOpen(false);
        setHelpTab("help");
        setHelpOpen(true);
      }),
      onCommand("settings", () => {
        // A phone's only door to sync config: the tab it names opens selected.
        setListOpen(false);
        setHelpTab("sync");
        setHelpOpen(true);
      }),
      onCommand("delete", async () => {
        // Flush first: a draft just saved by ⌘S only has an id once its flush finished.
        await flushAll();
        const current = open();
        if (!current.id) return;
        setDeleted(current.id);
        clearTimeout(undoTimer);
        undoTimer = window.setTimeout(() => setDeleted(undefined), 4000);
        await repo.removeItem(current.id);
        setListOpen(false);
        setOpen({ kind: "note" });
      }),
      onCommand("undo-delete", async () => {
        const id = deleted();
        if (!id) return;
        clearTimeout(undoTimer);
        setDeleted(undefined);
        await repo.restoreNote(id);
        setOpen({ kind: "note", id });
      }),
    ];
    onCleanup(() => off.forEach((unregister) => unregister()));
    onCleanup(() => clearTimeout(undoTimer));
  });

  const openTag = async (tag: string) => {
    await flushAll(); // the note being left is saved before its tag stream is built
    setListOpen(false);
    setOpen({ kind: "tag", tag });
  };

  return (
    <SyncProvider engine={engine}>
      <div class="rail-host">
        <Rail
          kind={open().kind}
          deleted={deleted()}
          hasItems={hasItems()}
          off={!railVisible()}
          onUndoDelete={() => runCommand("undo-delete")}
        />
      </div>
      <Switch>
        <Match when={open().kind === "tag"}>
          <Show
            when={!touchScreen() && tagDashboard(open().tag ?? "")}
            fallback={
              <TagView
                tag={open().tag ?? ""}
                onOpen={(note) => setOpen({ kind: "note", id: note.id })}
              />
            }
          >
            <DashboardView
              tag={open().tag ?? ""}
              onOpen={(id) => setOpen({ kind: "note", id })}
            />
          </Show>
        </Match>
        <Match when={true}>
          <NoteView
            id={open().id}
            focusItemId={open().item}
            onOpen={(id) => setOpen({ kind: "note", id })}
            onCreated={(id) => setOpen({ kind: "note", id })}
            onItemsChange={setHasItems}
          />
        </Match>
      </Switch>
      <Show when={listOpen()}>
        <NoteList
          currentId={open().id}
          initialQuery={quick()}
          onTag={(tag) => void openTag(tag)}
          onClose={() => {
            setListOpen(false);
            focusEditor();
          }}
          onOpenInNewTab={(hit) => {
            // Open inside the key event: an await first would let the popup blocker eat it. The
            // palette stays open, so the next pick is another tab.
            window.open(`${import.meta.env.BASE_URL}note/${hit.container ?? hit.id}`, '_blank', 'noopener,noreferrer');
          }}
          onOpen={async (hit) => {
            const current = open();
            const target = hit.container ?? hit.id;
            if (current.id === target) {
              // Already there: nothing to load, so no handshake to wait for. An item hit still
              // hands the focus to that row.
              if (hit.container) setOpen({ kind: "note", id: target, item: hit.id });
              setListOpen(false);
              if (!hit.container) focusEditor();
              return;
            }
            await flushAll();
            const ready = armViewReady();
            // An item hit opens its container, with the item scrolled into view.
            setOpen({ kind: "note", id: target, item: hit.container ? hit.id : undefined });
            await Promise.race([
              ready,
              new Promise((resolve) => setTimeout(resolve, 150)),
            ]);
            setListOpen(false);
            if (!hit.container) focusEditor();
          }}
        />
      </Show>
      <Show when={helpOpen()}>
        <Help initialTab={helpTab()} onClose={() => setHelpOpen(false)} />
      </Show>
      <SyncDot />
    </SyncProvider>
  );
}
