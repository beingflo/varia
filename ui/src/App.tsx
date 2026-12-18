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
import DueBox from "./components/DueBox";
import AutotagChip from "./components/AutotagChip";
import AutotagPicker from "./components/AutotagPicker";
import { useRepo } from "./db/context";
import { focusEditor, onCommand, runCommand } from "./lib/commands";
import { flushAll } from "./lib/flush";
import { autotag, railVisible } from "./lib/settings";
import { armViewReady } from "./lib/ready";
import { createEngine } from "./sync/engine";
import { SyncProvider } from "./sync/context";
import { idbAccount } from "./sync/keystore";
import StreamView from "./views/StreamView";
import DashboardView from "./views/DashboardView";
import StatsView from "./views/StatsView";
import NoteList from "./views/NoteList";
import NoteView from "./views/NoteView";

// A stream is every note, or the notes a filter names: a `#tag` operator plus search text. It has
// no id, so `filter` is where it lives. A place is an alias while several notes share it.
type Open = {
  kind: "note" | "stream" | "place" | "stats";
  id?: string;
  /** The stream's filter, as typed; also the url's `f` param. */
  filter?: string;
  /** The named place whose notes fill the dashboard. */
  alias?: string;
  /** An item to focus when a search hit opened its container. */
  item?: string;
};

/** `/~alias` in the address bar, decoded; null for every other path. */
function aliasFromPath(pathname = location.pathname): string | null {
  const match = pathname.match(/\/~([^/]+)\/?$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** The note a device starts with; from then on it is an ordinary note. */
const WELCOME = `## welcome to varia

this is a note, saved in a local sqlite database.

- ⌘E starts a note, ⌘⇧E adds an item, ⌘K searches across them
- ⌘/ lists every shortcut, sync and export

nothing leaves this device until you turn on sync.`;

/** One page, no routes: a blank note is a draft that is only saved once written. */
export default function App(props: { firstRun?: boolean }) {
  const repo = useRepo();
  // Deep links are paths (/note/<id>, /stream?f=#work): the host must serve index.html for them
  // (an spa fallback).
  const linkedId = location.pathname.match(/\/note\/([\w-]+)/)?.[1] ?? null;
  const linkedStream = /\/stream\/?$/.test(location.pathname);
  const linkedStats = /\/stats\/?$/.test(location.pathname);
  const linkedAlias = aliasFromPath();
  // A quick-search bookmark (`?q=bla`) opens the palette on the term instead of a note. An empty
  // `?q=` is a bookmark to a fresh note, not a search, but the param is still dropped from the url.
  const quickParam = new URLSearchParams(location.search).get("q");
  const quickQuery = quickParam || null;
  const engine = createEngine({ repo, store: idbAccount });
  const [open, setOpen] = createSignal<Open>({ kind: "note" });
  // Keep the boot mark over the page until the initial url/quick query resolves, so a cold start
  // never paints an intermediate draft or an unfiltered palette first.
  const [resolved, setResolved] = createSignal(false);
  // The note the rail's delete just tombstoned, kept for a short undo by the trash button.
  const [deleted, setDeleted] = createSignal<string>();
  let undoTimer: number | undefined;
  const [helpOpen, setHelpOpen] = createSignal(false);
  const [helpTab, setHelpTab] = createSignal<"help" | "sync">("help");
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [linked, setLinked] = createSignal(
    linkedId === null && !linkedStream && !linkedStats && linkedAlias === null,
  );
  const [listOpen, setListOpen] = createSignal(false);
  const [quick, setQuick] = createSignal(quickQuery ?? "");
  // Whether the open note has items, so the touch rail can offer the done toggle only then.
  const [hasItems, setHasItems] = createSignal(false);
  // Where the stats shortcut returns to, and whether opening stats pushed a history entry.
  let statsReturn: Open | undefined;
  let statsPushed = false;
  let replaceNextUrl = false;

  /** The place a url names: an alias, a note if it exists, else its stream, else a draft. */
  const openFromUrl = async () => {
    const alias = aliasFromPath();
    if (alias !== null) {
      const ids = await repo.notesForAlias(alias, 2);
      if (ids.length === 1) setOpen({ kind: "note", id: ids[0] });
      else if (ids.length > 1) setOpen({ kind: "place", alias });
      else setOpen({ kind: "note" });
      return;
    }
    const id = location.pathname.match(/\/note\/([\w-]+)/)?.[1];
    const stream = /\/stream\/?$/.test(location.pathname);
    const stats = /\/stats\/?$/.test(location.pathname);
    const note = id ? await repo.getNote(id) : undefined;
    if (note) setOpen({ kind: "note", id: note.id });
    else if (stats) setOpen({ kind: "stats" });
    else if (stream)
      setOpen({
        kind: "stream",
        filter: new URLSearchParams(location.search).get("f") ?? "",
      });
    else setOpen({ kind: "note" });
  };

  // The open view is in the url, so a reload, a bookmark or Back lands on the same place. A stream
  // keeps its filter in `?f=`, so a filtered stream is a bookmark too.
  let seen: Open | undefined;
  createEffect(() => {
    const current = open();
    const was = seen;
    seen = current;
    if (current.kind === "note" && !current.id && !linked()) return; // the url is still being looked up
    const base = import.meta.env.BASE_URL;
    const path =
      current.kind === "stream"
        ? `${base}stream`
        : current.kind === "stats"
          ? `${base}stats`
          : current.kind === "place"
            ? `${base}~${encodeURIComponent(current.alias ?? "")}`
            : current.id
              ? `${base}note/${current.id}`
              : base;
    const url = new URL(location.href);
    url.pathname = path;
    if (current.kind === "stream" && current.filter)
      url.searchParams.set("f", current.filter);
    else url.searchParams.delete("f");
    if (url.pathname + url.search === location.pathname + location.search) {
      replaceNextUrl = false;
      return;
    }
    // A draft that gains its id is the same place, and a blank draft is nowhere to go back to:
    // those entries are replaced, as is a stream's filter tweak. Every other step is a move.
    const fromDraft = !was || (was.kind === "note" && !was.id);
    if (fromDraft || replaceNextUrl || url.pathname === location.pathname)
      history.replaceState(null, "", url);
    else history.pushState(null, "", url);
    replaceNextUrl = false;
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
      let openPalette = false;
      if (quickQuery !== null) {
        // An exact named-place alias from `?q=` opens directly without the palette; anything else
        // opens the palette prefilled on the same first paint, with no empty draft in between.
        const quickPlace = quickQuery.trim().toLowerCase();
        const placeIds = quickPlace ? await repo.notesForAlias(quickPlace, 2) : [];
        if (placeIds.length === 1) setOpen({ kind: "note", id: placeIds[0] });
        else if (placeIds.length > 1) setOpen({ kind: "place", alias: quickPlace });
        else {
          await openFromUrl();
          openPalette = true;
        }
      } else {
        await openFromUrl();
        // A first run opens the welcome note, unless the url already named where to go or the
        // database already holds notes (a cleared browser flag over a lived-in database).
        if (
          props.firstRun &&
          linkedId === null &&
          !linkedStream &&
          !linkedStats &&
          linkedAlias === null &&
          (await repo.countNotes()) === 0
        ) {
          const id = await repo.createNote(WELCOME);
          setOpen({ kind: "note", id });
        }
      }
      setLinked(true); // a url naming a deleted or unknown note falls back to the draft
      const current = open();
      const waitsForView =
        current.kind === "note" || current.kind === "place" || current.kind === "stats";
      const ready = waitsForView ? armViewReady() : null;
      setResolved(true);
      if (ready) {
        await Promise.race([
          ready,
          new Promise((resolve) => setTimeout(resolve, 200)),
        ]);
      }
      // The palette opens after the draft underneath has taken (and released) its focus, so the
      // search field is focused and prefilled from its first paint.
      if (openPalette) setListOpen(true);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      document.documentElement.dataset.boot = "done";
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
        // A context means random stays inside it, not a jump back out.
        const id = await repo.randomNote(autotag() ? [autotag()] : []);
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
      onCommand("context", () => {
        setListOpen(false);
        setHelpOpen(false);
        if (pickerOpen()) closePicker();
        else setPickerOpen(true);
      }),
      onCommand("stream", () => void openStream("")),
      onCommand("stats", () => void openStats()),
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

  const railKind = () => {
    const kind = open().kind;
    return kind === "place" || kind === "stats" ? "stream" : kind;
  };

  const openStream = async (filter: string) => {
    await flushAll(); // the note being left is saved before the stream is built
    setListOpen(false);
    setOpen({ kind: "stream", filter });
  };

  const openStats = async () => {
    await flushAll();
    setListOpen(false);
    const current = open();
    if (current.kind === "stats") {
      if (statsPushed) {
        history.back();
        return;
      }
      replaceNextUrl = true;
      setOpen(statsReturn ?? { kind: "note" });
      return;
    }
    statsReturn = current;
    statsPushed = !(current.kind === "note" && !current.id);
    setOpen({ kind: "stats" });
  };

  /** Open a named place: its sole note, or the dashboard when several notes share the alias. */
  const openPlace = async (alias: string, newTab = false) => {
    if (newTab) {
      window.open(
        `${import.meta.env.BASE_URL}~${encodeURIComponent(alias)}`,
        "_blank",
        "noopener,noreferrer",
      );
      return;
    }
    await flushAll();
    const ids = await repo.notesForAlias(alias, 2);
    setListOpen(false);
    if (ids.length === 1) setOpen({ kind: "note", id: ids[0] });
    else if (ids.length > 1) setOpen({ kind: "place", alias });
  };

  /** Open a due row: the note itself, or an item's container with the item scrolled into view. */
  const openDue = async (id: string, item?: string) => {
    await flushAll(); // the note being left is saved first, like any other move
    setListOpen(false);
    setOpen({ kind: "note", id, item });
  };

  /** Closing the picker hands the caret back to the note underneath, like the search palette. */
  const closePicker = () => {
    setPickerOpen(false);
    focusEditor();
  };

  return (
    <SyncProvider engine={engine}>
      <Show when={resolved()}>
      <div class="rail-host">
        <Rail
          kind={railKind()}
          deleted={deleted()}
          hasItems={hasItems()}
          off={!railVisible() || open().kind === "stats"}
          onUndoDelete={() => runCommand("undo-delete")}
        />
      </div>
      <Switch>
        <Match when={open().kind === "stream"}>
          <StreamView
            filter={open().filter ?? ""}
            onFilter={(filter) => setOpen({ kind: "stream", filter })}
            onOpen={(note) => setOpen({ kind: "note", id: note.id })}
          />
        </Match>
        <Match when={open().kind === "stats"}>
          <StatsView />
        </Match>
        <Match when={open().kind === "place"}>
          <DashboardView
            alias={open().alias ?? ""}
            onOpen={(id) => setOpen({ kind: "note", id })}
          />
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
          onTag={(tag) => void openStream(`#${tag}`)}
          onPlace={(name, newTab) => void openPlace(name, newTab)}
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
      <Show when={pickerOpen()}>
        <AutotagPicker onClose={closePicker} />
      </Show>
      <Show
        when={(open().kind === "note" || open().kind === "stream" || listOpen()) && !helpOpen()}
      >
        <AutotagChip />
      </Show>
      <Show when={open().kind !== "stats"}>
        <DueBox onOpen={(id, item) => void openDue(id, item)} />
      </Show>
      <SyncDot />
      </Show>
    </SyncProvider>
  );
}
