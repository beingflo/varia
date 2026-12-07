# Client

SolidJS + Vite PWA, local-first: the UI is never blocked on the network and only needs it for sync.

## Structure

```
ui/src/db/       sqlite-wasm worker, schema, materialiser, repo functions
ui/src/sync/     key handling, enrolment code, push/pull loop, triggers
ui/src/views/    Notes, Note, Tag, Dashboard, History, Search, Account
ui/src/editor/    CodeMirror wrapper (see below)
ui/src/components/  history, sync status
```

One worker per tab talks to its tab; the worker holding a Web Lock owns the database and serves the
others over `BroadcastChannel('varia-db')`. `opfs-sahpool` takes exclusive file handles, so there can
only be one connection per origin — the leader's — and a closing tab hands the lock, and the
connection, to the next waiting worker. Views never send SQL: they call functions in `db/repo.ts`
(`createNote`, `saveBody`, `addItem`, `toggleItem`, `history`, `search`), which post a request to the
worker and resolve with plain data. One boundary, easy to test, no query strings scattered through
components.

## State

Solid stores hold the current note list, the open note and the sync status. Anything derivable from
the database is not kept in memory beyond the open view; a change re-reads the affected rows.

A tab that writes pings `BroadcastChannel('varia')` so other tabs re-read instead of showing stale
notes — a notification, never a write path. Followers get it too, since the write and its ping both
originate in the writing tab.

## Writes landing on disk

`opfs-sahpool` writes through access handles it opens once and `xSync` flushes them, with no async
proxy between SQLite and the file. A committed write is therefore on disk when the worker replies,
so a reload immediately after an acknowledged save is safe. `journal_mode=WAL` under exclusive
locking (the only one connection allows) keeps the commit cheap. The browser suite reloads with no
settle delay in Chromium and Firefox.

## Deep links

The open view is in the address bar as `/note/<id>` or `/tag/<name>` and reopened on load, so a
reload or a bookmark lands on the same place. Written with `replaceState`: moving between views is
not a history trail.
The path form needs the host to serve `index.html` for unknown paths — the single-binary service
does; a static host needs the SPA fallback configured.

A `?q=bla` opens the search overlay on that term instead, filtered at once and without the debounce,
which is what a browser quick-search bookmark uses. The param is read once and dropped from the url
in the same load, so a reload or Back does not reopen the palette over whatever came next.

## Tag streams

A tag is a stream, not a note type: `/tag/<name>` lists the text notes whose tag line names it, whole
bodies, newest first (`created`, never `updated` — fixing a typo in last week's entry must not move
it). Nothing is stored for the view.

- **The stream is dumb on purpose.** No CodeMirror: entries are the body as text, in the app's font
  with `pre-wrap`. Markdown is not interpreted, so an entry's first line keeps its `#`. Editing
  happens in the note view, one click away through the timestamp.
- **The tag line closes each entry**, on its own line, hugging the text, muted and a point smaller —
  the same line the editor draws muted. Repeating it is the point: it is the entry's own record of
  which streams it belongs to.
- **The timestamp is a real link** to `note/<id>`, right-aligned and top-aligned with the entry, so
  ⌘-click opens a tab. Under 60rem it moves above the entry: a rail would take a quarter of the
  column.
- **The stream is a column, not the screen**: 88rem (1408px) centred, the timestamp in its right
  gutter, the entry text taking what is left. On a phone it is the screen minus its padding.
- **`created` is the writer's clock.** Ordering across two devices therefore assumes roughly correct
  clocks; within a note, the version tree is the causal record.
- **25 entries a page**, then a `load older` button. No virtualisation: the render is text, not
  editors.
- A note's open items are drawn read-only under its entry, two levels deep, so a tagged list reads
  whole in the stream; opening the entry is how you edit them. A `⌘/Ctrl`-click anywhere on an entry
  opens its note in a new tab.

The header is the tag's name on the left, in ink and without its `#` — the stream is already the
tag, so the hash would be a second label for the same thing. In the far corner, how many entries it
holds (`3 entries`), small. The view has no button.

The same tag can open as a **dashboard** instead: the newest five notes as read-write columns, each
whole (its editor and its items), all as tall as the tallest, the page scrolling as one. It is for a
standing board, not a history, so there is no `load older` and no new entry, and the view-level
commands (`⌘S`, `⌘⇧E`, `⌘⌥A`) act on the focused column, not all of them. The stream and the
dashboard are one choice per tag, per device (`localStorage`, reader by default) and flip with
`⌘⇧L`; a phone always gets the reader, where five columns would not fit.

Writing an entry: `⌘J` (on a phone, the bar's `new entry` then `save`) opens one editable draft at the
top. The note on disk is the draft's text plus a tag line with the stream's tag, written on
every save of that draft's session; the **document never holds that line**, so the caret cannot land
after it and a `⌘↓` before typing cannot quietly cost the entry its tag. Only `⌘S` (or `⌘↵`) ends the
draft, and only after the flush, so the entry is on disk before it turns read-only; a background
flush (sync, tab hidden) saves silently and leaves you writing. A still-empty draft is dropped
without writing — Escape on a keyboard, a small `×` on a phone — but once anything is typed, Escape
does nothing. Nothing typed, nothing created. Once the entry
exists, editing it is ordinary note editing — the tag line is in the body then, and keeping it last
is the writer's business: no editor fence, no normalising on save.

The palette is one flat list — title matches first, then top-level notes, then items — with tags
below. The query is one match: every word of it a prefix, all of them required (`design/002`). A
note with a container is an item, drawn `container › item`; everything else is top-level. A heading
and a plain log line are the same row kind here — nothing groups or labels them any more. Clicking
an item opens its container, with the item scrolled into view.
A row shows the day it was last updated, not the time of day — the derived rank, so a note lifted by
its newest child shows that child's day, while the note's own timestamp is untouched.
A row with a live item carries a small `≡` in the left gutter, next to the current-note dot, so a
list is visible as one before its items are searched; the two marks can show at once.
A query ranks any row whose title (its first non-empty line) holds the text above one that matches
only in the body — a plain substring on the title, not an FTS token, so the two can disagree at the
fringes; each group keeps the newest-first order, and the matched text in a title is tinted so the
reason a row leads is visible.
Items are held back until the query is three characters: a short query is for jumping to a note, and
the item noise would drown the notes around it.
The tags sit below the list, since a stream is a shortcut, not a result: ten at a time, the rest
behind one click rather than a page — there are far fewer tags than notes. Listed before anything is
typed, prefix match, and a leading `#` asks for tags only. The cursor walks the same order it shows,
and a key pressed while the list still belongs to the previous query settles it instead of acting on
rows that no longer answer what was typed.
Fifty rows are drawn for the notes and fifty for the items, with how many more matched under the
list as one button that loads the next fifty of each: the query is milliseconds, and a DOM subtree
per row is what a palette over five thousand notes cannot afford.
A note shows its tags where they are written: the last line is drawn muted
in the editor, so the footer reads as a footer. No chip row on the note or in the stream
— the palette is how you get to a stream.

## Editing

- **Notes**: a CodeMirror 6 editor over the Markdown source. Highlighting, list continuation
  (Enter continues `-`/`1.`, enters increment, an empty item exits the list), Tab nesting and fenced
  code highlighting all live in the editor; the document is still plain text, so the log, history and
  sync see exactly what a textarea would have written. Links (markdown links, autolinks and bare
  `http(s)` URLs) are underlined and open with ⌘/Ctrl-click, never a plain one: a URL is still text
  to put a caret in. A task item's `[ ]` is text like everything else, so a plain click on it
  checks or unchecks it — the one place a click edits instead of placing the caret.
  ⌘/Ctrl+F is the editor's own search, not the browser's find: CodeMirror renders
  only the viewport, so the browser's find can neither see nor scroll to text further down a long
  note. A note opens with its caret above a trailing tag line, never after it: the first word
  typed there would turn `#work` into `#work hello` and quietly cost the note its tags.
  The syntax highlighting is the reading aid: a separate rendered view is not planned. CodeMirror
  was chosen over a hand-rolled editor or a WYSIWYG model.
- **Pulled versions**: a flush on a clean editor is not an edit. When the text on screen equals the
  last saved text, the flush takes the database's body instead of re-committing the old one, so a
  pull cannot be turned into a local version by the next blur or sync.
- **Snapshotting**: typing writes nothing. A snapshot op is committed when the editor loses focus,
  on `⌘S`, before the note list or another note is opened, before history opens, on `⌘D`/`⌘E`/`⌘⇧E`,
  and on `visibilitychange → hidden`. Typing `->` draws `→` (not inside code, and never on paste).
  There is no idle timer: a note that is typed and never blurred,
  saved or left is not written. If the body equals the current one, no op is written.
- **Items**: rows of checkbox + text below the editor, an add row at the end, and the `⌘⇧A` /
  `⌥⌘A` command to reveal done items. Checking an item writes one version of that item; it never
  touches the container.
- **History is read-only**: the version tree for a note, drawn git-style from `parent_id`, beside the
  selected version's body and a line diff of it against its parent (`lib/diff.ts`, one read of the
  pair). An item's version tree is the same mechanism: a check-off is a version of that item, and its
  container's history does not move when its items do. Rows carry id, time
  and state only — no body, no snippet — and a version's body is fetched when it is selected, so a
  long history is one small query. A row shows the absolute local time with the compact age in
  parentheses. Nothing on this screen writes; restoring means copying text or
  editing it in. Divergence has no UI state: the tree shows the fork, the note view says nothing.
  Everything reads off the local log, so it works offline.

### Touch screens

A coarse pointer or a window under 700px has no keyboard, so the commands become a rail of icon
buttons on the right edge, pinned near the top so the keyboard never covers it: a note shows search,
new note, add item, the done toggle (only once the note has items), save, delete and settings; a
stream shows search, new entry, save and settings. Save commits the
field in hand like Enter — a typed add row is written, a focused row hands off to the next empty
row — and syncs, answering with a brief pulse. Delete swaps to a crossed-out bin on a red disc for
four seconds, which undoes it; after that the trash is back. Touch is a reduced surface — there is
no versions or random button; those stay on the keyboard.
`viewport-fit=cover` and `env(safe-area-inset-*)` keep the rail clear of the edge and the sync dot
clear of the home indicator. The document scrolls normally, elastic bounce and all; the rail sits in
a sticky zero-height host, so it rides the scrollport — a `fixed` rail rode the iOS rubber-band and
the keyboard instead, and needed a JavaScript offset to correct. (An inner scroller was tried and
fought the keyboard.) Content stays full width and the rail floats over its right edge; the page
keeps only the notch's room on top. Overlays get a
visible close, an item row's checkbox is a real checkbox, and the history tree stacks above the
preview instead of sitting beside it. The rail only dispatches the ordinary commands. The one
touch-specific rule: opening an existing note does not take the caret, so a phone starts on the text
instead of the keyboard; tapping the editor, opening search, and creating a note still focus.

On a screen with a keyboard the same rail sits fixed at the top right, shown by default. Its
appearance tab in the help/settings overlay (second, after help) toggles the rail and the note's
corner creation date, each remembered per device in `localStorage`. Touch ignores those settings and
is not offered the tab: the rail is the only way
back into settings there, so it must never be hideable. On desktop the rail floats over the
content's right edge, as on touch.

### Items

The note view is one page: the editor on top, the item rows below it, and the seam behaves as one —
↓ on the last text line moves to the first item, ↑/↓ then walk the rows (flattened across both
levels), ↑ from the first row returns to the editor and ↓ past the last lands in the add field; ⌘S in
a row is its Enter, committing it and moving on. A
row is a plain input and a checkbox, never one CodeMirror per row. It shows the item's body without
its tag line; a body with more lines shows `…`, and the view shows two levels inline: an item's items
are indented under it, and only a second-level item with items of its own keeps a `▸` marker (deeper
nesting is not drawn). The row edits only that first line, so an inline edit cannot truncate a
multi-line item.

- **Adding.** ⌘⇧E reveals and focuses the add row; `/todo` + Enter on a line starting with `/todo`
  removes that line and does the same. Both need a note with text: in a blank note they show a hint
  and write nothing. The note's text is committed before its first item, so the container's version
  always precedes the item's. Enter creates the item and leaves a fresh empty row; an empty add row
  writes nothing. Opening a note that already has items lands in the add row; a note without items
  opens in the editor.
- **The empty space under the note is a control.** A click there focuses the add row when the note
  has items, or puts the caret at the editor's last non-tag line when it does not. The same wide
  target serves a standalone note and a dashboard column, so a phone never has to aim at a row.
- **The section shows only when the note has items.** Show-done is the `⌘⇧A` / `⌥⌘A` command, not a
  stored "section on" state. With done visible, an `unselect all` button under the rows clears
  `#done` from the whole list — one version per item that carried the tag, down the chain — so a
  packed list can be reused.
- The checkbox toggles `#done`; the delete button adds `#deleted`; both are one item version. A
  subtle button, and `⌘/Ctrl+Enter`, open the item as a full note, which shows a path back to its
  container; a `⌘/Ctrl`-click on the row opens that note in a new tab instead.
- Items are ordered by creation; the inline indent is presentation only — there is no manual order
  or indent field.

What is being typed lives in state (`edits`: row id → text), not only in the input, and every write
is followed by a read. So a row can be rebuilt — a remote op, a reload — without losing a keystroke,
and one commit path (`setItemText`) serves blur, Enter and ⌘S. The typed text is only handed over
once the reload carries it, and the add field is cleared only if nothing else was typed meanwhile.
An empty note's editor fills the page, so the click-to-type area is large; once it has items the
editor shrinks to its content and the rows sit directly under it. Enter puts the row on screen in the
same frame the field clears: an optimistic row that carries the item's real id (minted up front and
handed to `addItem`), dropped once the reload has it, so there is no gap to see. The item column
keeps room below the add row (`32vh`, and a `scroll-margin` on the rows), so focusing or arrowing to
the placeholder never leaves it flush against the viewport edge. An open note also shows its creation
stamp in the viewport's bottom-left corner (`24 Dec 2026, 15:44`); a blank draft shows none, and the
parent link stays in the page footer.

## Sync UX

`⌘/` opens help and settings, tabs of one overlay: the shortcut list, the sync tab that holds the
token to copy out or paste in, and an export and an import tab. Sync status is a single line —
"synced", "4 changes pending", "sync off". Syncing is not done from that screen: `⌘⇧S`
runs one silently. No progress bars, no conflict dialogs in v1.

A device that has a token but an empty database pulls from cursor 0 and replays; this is also the
recovery path after iOS evicts storage, so it must feel like a first-run load. Measured with the
sqlite-wasm build, real envelopes, 500-op pages: 1k ops 0.17 s, 5k 0.9 s, 20k 2.8 s — about 0.15 ms
per op, CPU-bound, with file I/O adding less than that. The pull runs behind `data-db="ready"`, so
notes stream in while the app is usable. The wall clock past the burst is the service's limiter
(10 burst, 30 per minute) rather than the replay, so `pull_limit` was raised from 500 to 2,000 —
20,000 ops in 11 requests instead of 41.

## Sync

`ui/src/sync/` holds the whole client side: `crypto.ts` (envelope and enrolment code), `client.ts`
(one push-then-pull round trip), `engine.ts` (triggers, status, account) and `keystore.ts`
(IndexedDB). The engine is created once in `App` and handed down through `SyncProvider`, so the
settings tab in `components/SyncSettings.tsx`, inside the tabbed `components/Help.tsx` overlay, is
testable against a fake engine.

The view shows only what the engine's status says: `synced now · nothing pending`, `3 pending`,
`sync failed — 429 rate_limited`, usage against the cap, how old the last sync is, a count of
changes too large to travel, and the enrolment token only. The same status is a dot in the
bottom-right corner on every screen
(`components/SyncDot.tsx`): green after a good sync, a slow pulse while one runs, a hollow grey ring
when the last attempt failed, and nothing at all when sync is off.

Enrolment validates the key against the account before the first push — a pull probe, and a join
refused when every sampled op fails to open — because a wrong key would poison the log with
ciphertext nobody can decrypt. Signup and enrolment also rewind the whole stored log into an
outbox, and account switches wait for a sync already in flight; every trigger
re-reads the keystore, so a switch made in one tab is picked up by the others. Not enrolled, the panel takes the token and the key in two fields with a filled primary
button under them (`join this device`, disabled until both are pasted; Enter does the same) and,
below a rule, a separate quiet button for `create a new account` — joining and starting fresh are
different actions and never share a control. Signup answers with both strings on a screen that says
the key is shown once and cannot be recovered; dismissing it leaves the enrolled view.

`unlink this device` sits below the token, behind a second click, and does two things: forgets the
token and the derived key in IndexedDB, and turns the local op log back into an outbox
(`pushed = 0`, cursor `0`, remote-dedup rows dropped). Notes are never touched, so unlinking and
creating a new account uploads the entire local history to the new one.

`purge local data` is the other direction, in red and behind a second click: pending flushes are
allowed to land, then flushing is sealed off, the account is forgotten, and every table but `meta`
is emptied — the device id stays, so this is the same installation, emptied. The page reloads into a
draft. The server's log is untouched, so signing in again brings every note back: it wipes the
device, not the account. It deletes **rows, not the schema**.

## Export and import

Two exports with different promises, on the same overlay's tabs.

- **Markdown export** is readable and lossy: one `.md` per top-level note in a flat zip, a note's
  body verbatim — its first line is the title, its last the tags — with its items after it as a GFM
  checklist (a multi-line item keeps its lines indented). Filenames are lower-cased slugs, de-duped case-insensitively. fflate zips it. It holds no
  history and cannot be imported back.
- **Account export** is the whole op log as a plaintext JSON envelope (`format`, `version`, `device`,
  `ops`), ordered by `rowid` — insertion order is the causal order, so a delta is never ahead of
  the body it extends. It reconstructs the account, because every materialized table is derived from the
  log (`002-data-model.md`). Export refuses while `skipped_op` is non-empty rather than silently
  omitting remote history. It is plaintext (every note readable), which the tab says out loud. It
  carries no credentials: the key is never stored, so a restore still needs the token and key to sync.
- **Import** merges by op id (idempotent), stores imported ops unpushed so a restored log can be
  pushed into a new account, and batches 2,000 ops per transaction. An unknown kind or unapplicable
  op aborts its batch instead of dropping data; upgrading and re-running is safe. A restore reloads
  the page so no view or the sync dot stays stale. On a linked device it asks first, since the
  restored log would be pushed to whatever account the device is linked to.
- The fieldnotes one-off migration (`{notes:[…]}` JSON) lives on the import tab too; its old `⌘I`
  binding is gone. Import writes go through the op log like any other write, so sync carries them.

## PWA

`vite-plugin-pwa` precaches the app shell, including the sqlite wasm and worker chunks; there is no
runtime caching of API responses because sync is application logic, not an HTTP concern. Hashed
bundles are served `immutable`, so the worker and wasm also sit in the HTTP cache. The `opfs` VFS's
async-proxy worker is gone with the move to sahpool, so no cross-origin isolation or `?vfs=opfs`
precache entry is needed. A database that does not open renders the reason instead of a blank shell.

- Installed iOS PWA is the primary mobile target; the shell must work offline from the first launch
  after install.
- `navigator.storage.persist()` is requested once and its refusal ignored — it does not stop the
  iOS 7-day deletion rule.
- Sync triggers on start/foreground/hidden plus a 60 s timer while visible; anything missed is caught
  up on next open.

## Debug overlay

`⌘/Ctrl+Shift+D` (or `?debug` in the URL, which is the only way on a phone) opens a read-only view of
the local SQLite database: every table with its row count, the rows themselves, the op log included,
and the selected row as pretty JSON.

It is built to be unable to hurt the app:

- loaded through a dynamic `import()` in its own chunk, so it costs the app nothing until opened;
- mounted into a shadow root with its own stylesheet, so neither side's CSS can reach the other;
- wrapped in an `ErrorBoundary` that renders a one-line failure inside the overlay;
- the parent never reads a failed resource (that throws in Solid), it shows the error as text instead;
- reads go through a whitelisted `debugTables`/`debugRows` handler — no arbitrary SQL from the UI — and
  a failure there rejects that one call only.

## Tests

- Data layer and components run under vitest against `node:sqlite` (same SQLite version as the wasm
  build) through `db/inProcess.ts`, which exposes the identical handler surface the worker serves.
  CodeMirror needs layout, so component tests substitute `editor/TextareaDouble` — same props, plain
  textarea — while the real editor's behaviour (continuation, nesting, highlighting) is covered by
  the browser tests.
- The views are tested with `@solidjs/testing-library` against that repo, not a mock, so a test that
  clicks "restore" reads the same rows the app would.
- Scale has its own coverage (`db/scale.test.ts`, the palette and tag-stream component tests, and
  `e2e/scale.spec.ts`), because the startup bug only showed with a couple thousand notes: the search,
  the paging and the leader takeover are all exercised against a seeded database of thousands.
- Flow-level behaviour (persistence across reload, two tabs, the item lifecycle) runs in Playwright
  against a real server, because OPFS, Web Locks and BroadcastChannel only exist there.
  The app sets `data-db="ready"` on `<html>` once the database answered; browser tests wait on that
  instead of on view-specific markup. Offline has its own suite (`e2e/offline.spec.ts`): it installs
  the service worker, cuts the network, and asserts the shell, search, url opens and offline writes
  still work; a node suite (`sync/offline.test.ts`) holds the sync transport to prove a failed or
  stalled sync never holds up a local read. The debug overlay has its own flow test: it opens, reads the op
  log, and closing it leaves the editor's contents untouched.
- Engines: Chromium by default, Firefox via `VARIA_E2E_BROWSERS=firefox`, both passing. Playwright's
  WebKit cannot run these tests — its OPFS is broken in that build — so iOS is verified on a device
  instead. Tests assert observable database effects (a title appearing, a label changing after the
  view re-reads) rather than sleeping, since a save is asynchronous by design.

## UI rules

One column, no chrome, no dashboards. Keyboard-first: `Cmd/Ctrl-K` search, `Cmd/Ctrl-N` new note,
`⌥⌘R` a random live note, `Esc` back to the list. A tag is a line at the end of a body, drawn muted. Everything tappable is
keyboard-reachable, checkboxes are real checkboxes with labels, and motion respects
`prefers-reduced-motion`.
