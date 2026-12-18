# Client

SolidJS + Vite PWA, local-first: the UI is never blocked on the network and only needs it for sync.
Each rule below is an acceptance criterion, numbered `AREA-NNN` by area; a test that verifies one
cites the id in its name (`[TAG-004]`). Rationale sits under a criterion as an addendum where it
earns its place.

## Runtime

- **CLNT-001** One worker per tab talks to its tab; the worker holding the Web Lock
  owns the only database connection and serves the others over `BroadcastChannel('varia-db')`.
  - `opfs-sahpool` takes exclusive file handles, so there can only be one connection per origin; a
    closing tab hands the lock and the connection to the next waiting worker.
- **CLNT-002** _(structural: the architecture is the evidence)_ Views call functions in `db/repo.ts` (`createNote`, `saveBody`, `addItem`,
  `toggleItem`, `history`, `search`) and never send SQL.
- **CLNT-003** _(structural: the architecture is the evidence)_ No database-derived state is kept in memory beyond the open view; a
  change re-reads the affected rows.
- **CLNT-004** A tab that writes pings `BroadcastChannel('varia')` and other tabs
  re-read; the ping is a notification, never a write path.
- **CLNT-005** A committed write is on disk when the worker replies, so a reload right
  after an acknowledged save is safe (`xSync` flushes the access handles; `journal_mode=WAL`).

## Deep links

- **CLNT-006** The open view is in the address bar as `/note/<id>` or `/stream?f=<filter>`
  and is reopened on load, so a reload or a bookmark lands on the same place.
  - A stream's `f` is its filter, so a filtered stream is a bookmark too; the tag stream is just a
    filter of `#<name>` and has no route of its own.
- **CLNT-007** A url change is a move: a blank draft or a draft that gains its id replaces the
  entry, and every other move pushes it so Back undoes it.
- **CLNT-008** The host serves `index.html` for unknown paths; a static host needs the
  SPA fallback configured.
- **CLNT-009** `?q=bla` opens the search overlay on that term, filtered at once and without
  the debounce.
  - When `bla` is an exact named-place alias (case-insensitive), the place opens directly through
    its alias route instead and the palette never opens.
  - On a cold load the boot mark stays until the resolved target is ready: no intermediate draft,
    dashboard, or unfiltered palette paints before it.
- **CLNT-010** The `q` param is read once and dropped from the url in the same load, so a
  reload or Back does not reopen the palette over whatever came next.

## Named places

- **CLNT-019** `/~<alias>` is a deep link to every note whose head metadata line carries
  `@as[<alias>]` (items and done/deleted notes included): exactly one note replaces the url with
  `/note/<id>` and opens it; several open the place dashboard; none falls back to a draft.
- **CLNT-020** A multi-note place dashboard shows up to five notes as read-write columns, oldest
  left and newest right, each whole (editor and items), all as tall as the tallest, the page
  scrolling as one, with no header above the columns. The view-level commands (`⌘S`, `⌘⇧E`,
  `⌘⌥A`) act on the focused column and the dashboard has no history. On a coarse pointer or a window
  under 700px the columns stack vertically.
- **CLNT-021** Streams have no dashboard: `/stream` always opens the reader, there is no `⌘⇧L`
  view toggle, and no per-stream `localStorage` view choice.
- **CLNT-022** _(manual: layout, checked by eye)_ On a keyboard screen the place dashboard keeps a
  right-only gutter wide enough that the rail never covers the last column's row buttons; touch
  stacks the columns with no gutter.

## Due dates

- **CLNT-023** A fixed box in the viewport's bottom-left, stacked above the note's date stamp, lists
  the reached due dates (`DATA-056`) on the note, stream and place views, never on stats. One row per
  `(note, date)`, earliest first, the whole box scrolling rather than capping rows; a row is the
  note's first line clamped with an ellipsis and its `YYYY-MM-DD` at the end. Clicking a row saves
  the draft being left, then opens the note — or, for an item, its container with the item scrolled
  into view — as an ordinary move. The list re-reads on every database change, so editing the date
  tag out is the only dismissal; there is no snooze and no per-note flag.

## Context tag

- **CLNT-024** Exactly one global context tag, or none, held per device as a UI preference (never
  an op or a synced field). While set, a chip sits in the viewport's top-left on the note, stream and
  search views — never on stats or a place dashboard; its name opens the picker, its `×` clears it.
  The picker, opened by `⌘P` or the chip, is a minimal overlay whose first row is `none` while the
  input is empty, then the existing tag names, prefix-matched as you type; Enter or a click sets the
  context (or clears it on `none`) and closes, Escape closes, and a pick never navigates. A context
  whose tag later leaves the palette stays set (no auto-clear).
- **CLNT-025** The context narrows `⌘R` random to top-level notes carrying it; with no such note the
  command does nothing.

## Stream view

A stream is every note in chronological order, newest first: `/stream` with no filter lists the
notes; the filter narrows them. A `#tag` in the filter is the tag operator — the old `/tag/<name>`
stream is the filter `#name` — and `#done` / `#deleted` are the reserved visibility streams. Nothing
is stored for the view.

- **TAG-001** An entry is the note's body as text, in the app's font with `pre-wrap`; no
  Markdown is interpreted and there is no CodeMirror.
- **TAG-002** The metadata line closes each entry, on its own line, muted and a point
  smaller.
- **TAG-003** The timestamp is a link to `note/<id>`, right- and top-aligned with the
  entry, and a modified click opens it in a tab. Under 60rem it moves above the entry.
- **TAG-004** _(manual: layout, checked by eye)_ The stream is an 88rem centred column, the timestamp in its right gutter;
  on a phone it is the screen minus its padding.
- **TAG-005** Entries are ordered newest first by `created`, never `updated`.
  - Filtering does not reorder: the stream has no title boost, unlike the palette (`SRCH-008`).
- **TAG-006** 50 entries a page, then a `load older` button; the render is text, not
  editors, so no virtualisation.
- **TAG-007** A note's open items are drawn read-only under its entry, two levels deep;
  opening the entry is how you edit them.
- **TAG-008** A modified click anywhere on an entry opens its note in a new tab.
- **TAG-009** The header is the filter field on the left and the entry count in the far
  corner; the view has no button.
- **TAG-010** _(retired)_ Stream dashboards were removed; named-place dashboards are `CLNT-020`.
- **TAG-011** _(retired)_ The stream dashboard cap moved with `CLNT-020`.
- **TAG-012** _(retired)_ Focused-column commands now belong to `CLNT-020`.
- **TAG-013** _(retired)_ Per-stream dashboard `localStorage` choice was removed (`CLNT-021`).
- **TAG-014** _(retired)_ The `⌘⇧L` stream-view toggle was removed (`CLNT-021`).
- **TAG-015** _(retired)_ Phones get the reader because streams have no dashboard (`CLNT-021`);
  a place dashboard stacks columns (`CLNT-020`).
- **TAG-016** `⌘J` (on a phone, the bar's `new entry` then `save`) opens one editable draft
  at the top of the stream, filed under the filter's tag or no tag when it names none.
- **TAG-017** The note on disk is the draft's text with the draft's tags merged into its own
  metadata line (or that line added) — the filter's tags and the context tag; the document never
  holds that line, so the caret cannot land after it.
- **TAG-018** Only `⌘S` (or `⌘↵`) ends the draft, and only after the flush, so the entry is
  on disk before it turns read-only.
- **TAG-019** A background flush (sync, tab hidden) saves silently and leaves the draft
  open.
- **TAG-020** A still-empty draft is dropped without writing (Escape on a keyboard, the
  phone's dismiss control); once anything is typed, Escape does nothing.
- **TAG-021** _(manual: browser-only)_ Once an entry exists it is edited as an ordinary note; the tag line is in the
  body and keeping it last is the writer's business.
- **TAG-022** A body longer than 50 lines is clipped to its first 50, with a `show full note`
  control that expands it in place; opening the note is a separate move.
  - Exactly 50 lines is whole; the blank line before the tag line is not counted as a body line.
- **TAG-023** `/` moves the caret to the filter field from anywhere on the page that is not
  already holding text; Enter and Escape both commit the typed filter at once and drop its focus.
- **TAG-024** The filter shares the search grammar: every `#tag` is a tag operator (own or inherited,
  prefix-matched), the other words are body terms, and every one of them must match. The operators
  are also what `⌘J` files the new entry under.
- **TAG-025** A context tag (`CLNT-024`) is ANDed onto the stream, except on the reserved
  `#done`/`#deleted` streams. A `⌘J` entry started under a context is filed with the filter's tags
  and the context tag; the context is frozen when the entry is created, so a later change does not
  retag it.

## Stats

- **STAT-001** `/stats` is a deep-linked read-only page, reopened on load and kept in the address bar like the stream; `⌥⌘T` toggles it open and back to the view it came from, and the shortcut list includes it. The rail is hidden on it.
- **STAT-002** Activity is counted from the raw `op` log's `created` timestamps (local writes and synced ops alike), grouped by each device's local calendar day; no extra table, schema change or derived state.
- **STAT-003** The page draws one Sunday-to-Saturday calendar per year from the earliest op year through the current year, newest first with the current year at the top in a single column, and up to two years per row where the screen allows with the older of the pair on the left so each row reads oldest to newest left to right; each has one square per day (including empty days), month and weekday labels, four non-zero shade bands from fixed thresholds shared by every year, the `less … more` legend above the charts, and an immediate hover tooltip with date and count. Current-year future days are blank.
- **STAT-004** The chart redraws when the local database changes.

## Search

The palette is one flat list — matching named places first (`SRCH-017`), then title matches,
top-level notes and items — with tags below.

- **SRCH-001** Within the note list, titled notes and plain entries are one list; a heading and a
  log line are the same row kind, and nothing groups or labels them.
- **SRCH-002** The query matches every word as a prefix, all of them required.
- **SRCH-003** A burst of keystrokes becomes one query, for the final text.
- **SRCH-004** A note with a container is an item, drawn `container › item`.
- **SRCH-005** Clicking an item opens its container, with the item scrolled into view.
- **SRCH-006** A row shows the day it was last updated (the derived rank), not the time of
  day.
- **SRCH-007** A row with a live item carries a `≡` in the left gutter, next to the
  current-note dot; the two can show at once.
- **SRCH-008** A row whose title holds the text ranks above one that matches only in
  the body; each group keeps newest-first and the matched text in a title is tinted.
- **SRCH-009** Items are held back until the query is three characters.
- **SRCH-010** Tag rows are a separate group set apart by a gap, with no heading: above the notes
  when the query names a tag that matches, below them otherwise; ten at a time, prefix-matched to
  the tag being typed (`#wo` suggests `work`), and one opens its stream. The group and the notes
  come from one read, so the group never moves ahead of its own contents. It is not drawn at all
  when no tag matches.
- **SRCH-016** A `#tag` in the query is an operator, not text: it narrows the list to the notes
  carrying that tag (own or inherited, prefix-matched), and every tag and every remaining word must
  match. `bla #work blu #projects` is `bla` + `blu` in the body and both tags. The operators are the
  grammar the stream's filter shares (`design/004` Stream view).
  - The prefix is literal: `_` and `%` in a tag are not wildcards, and a repeated operator counts
    once.
  - A punctuation-only token — a bare `#` while a tag is being started — is text by the grammar but
    matches nothing: it neither filters the notes nor drives the title boost, and the tag
    suggestions stay open (their prefix is empty, `SRCH-010`).
  - Clearing the field is a reset, not typing: the list follows at once, without the typing debounce.
- **SRCH-017** Named places sit inline as the first rows of the ordinary note list (no separate
  heading or section) once the plain query is at least two characters, matched as a
  case-insensitive prefix on the alias, one row per alias with its note count in the date slot.
  The place query loads with the note page so the list paints once, never notes then places.
  Clicking or Enter opens the alias route (single note or dashboard), and `⌘/Ctrl+Enter` opens
  `/~<alias>` in a new tab. Aliases on items and done/deleted notes are included.
- **SRCH-018** A context tag is prepended to every palette query, so the field stays empty and the
  list is still narrowed to it; the tag-suggestion rows are hidden under a context (their streams
  would be empty anyway), while named places stay.
- **SRCH-011** The cursor walks the order shown, and a key pressed while the list still
  belongs to the previous query settles it instead of acting on stale rows.
- **SRCH-012** The row for the open note is marked.
- **SRCH-013** Escape closes the palette and returns the caret to the editor.
- **SRCH-014** Fifty notes and fifty items are drawn, with one button that loads the next
  fifty of each; a DOM subtree per row is not affordable over five thousand notes.
- **SRCH-015** Enter opens the row in this tab; ⌘/Ctrl+Enter opens a note row in a new
  tab (an item row opens its container there too) and leaves the palette open.

## Note editing

- **EDIT-001** A CodeMirror 6 editor over the Markdown source; the document stays plain
  text, so the log, history and sync see what a textarea would have written.
- **EDIT-002** The editor grows with its content instead of scrolling inside itself.
- **EDIT-003** The writing column is centred at the measure on wide windows.
- **EDIT-004** The caret is the same height on an empty line and a filled one.
- **EDIT-005** Markdown markers keep the text colour.
- **EDIT-006** Opening a note reveals it already loaded, never the previous note.
- **EDIT-007** A blank note is a draft: it writes nothing until saved, then creates a note
  once.
- **EDIT-008** A first run with no notes opens the welcome note; a database that already
  has notes does not.
- **EDIT-009** Enter continues `-`/`1.`, ordered entries increment, and an empty item
  exits the list; Tab nests and fenced code highlights.
- **EDIT-010** Markdown links, autolinks and bare `http(s)` URLs are underlined and open
  only on ⌘/Ctrl-click. A single-line Markdown link with a label renders as just its underlined
  label while the selection is outside it, hiding the syntax and revealing the raw source when the
  caret enters it; a plain click edits, never opens. A `www.…` Markdown destination opens as
  `https://www.…`; reference-style and multi-line links stay source text.
- **EDIT-011** A task item's `[ ]` is text; a plain click on it checks or unchecks it, the
  one place a click edits instead of placing the caret.
- **EDIT-012** _(manual: browser-only)_ `⌘/Ctrl+F` is the editor's own search, not the browser's find.
- **EDIT-013** A note opens with its caret above a trailing metadata line, never after it.
- **EDIT-014** _(manual: layout, checked by eye)_ A note shows its tags where they are written: the last line is drawn muted;
  there is no chip row.
- **EDIT-015** When the text on screen equals the last saved text, a flush takes the
  database's body instead of re-committing the old one.
- **EDIT-016** A snapshot is committed on blur, on `⌘S`, before opening the list or
  another note, before history opens, on `⌘D`/`⌘E`/`⌘⇧E`, and on `visibilitychange → hidden`.
- **EDIT-017** There is no idle timer: a note typed and never blurred, saved or left is not
  written.
- **EDIT-018** If the body equals the current one, no op is written.
- **EDIT-019** Typing `->` draws `→` (not inside code, and never on paste).

- **EDIT-020** On the last non-empty line (never the first), and only when the surrounding line
  tokens are valid metadata, typing `#` opens a caret-anchored inline completion list of tags
  from the current `tag` table, prefix-matched case-insensitively; arrows and Ctrl+J/K move the
  selection, Enter accepts, Escape closes, and a complete tag needs no picker. Aliases are not
  suggested. `⌘S` closes the list too: a saved tag needs no suggestion (the key still saves).
- **EDIT-022** A `#Nd`/`#Nw`/`#Nm` shorthand (`DATA-057`) typed on the metadata line is rewritten to
  its date in the document the moment the note is saved, so the editor shows the date at once and
  the op carries it; the caret stays where it was. A save whose text already held the resolved date
  is not rewritten again, and the shorthand must be a whole metadata token to apply.
- **EDIT-021** A new top-level note created while a context tag is set (`CLNT-024`) is stamped with
  its tag once, at creation: appended to the body like a manually typed tag (merged into an
  existing metadata line, never duplicated), visible in the editor at once, with the caret left
  where it was. Later saves and edits never re-add it, so editing the tag out dismisses it for that
  note. An existing note edited under a context is not stamped, and items are never stamped.

## Items

The note view is one page: the editor on top, the item rows below it.

- **ITEM-001** Items are rows of checkbox + text below the editor with an add row at the
  end; a row is a plain input and a checkbox, never one CodeMirror per row.
- **ITEM-002** `⌘⇧A` / `⌥⌘A` reveals done items.
- **ITEM-003** Checking an item writes one version of that item and never touches
  the container.
- **ITEM-004** ↓ on the last text line moves to the first item, ↑/↓ walk the rows flattened
  across both levels, ↑ from the first row returns to the editor, ↓ past the last lands in the add
  field, and `⌘S` in a row is its Enter.
- **ITEM-005** A row shows the item's body without its metadata line and edits only that
  first line, so an inline edit cannot truncate a multi-line item; more lines show `…`.
- **ITEM-006** Two levels are shown inline; only a second-level item with children keeps a
  `▸` marker and deeper nesting is not drawn.
- **ITEM-007** `⌘⇧E` reveals and focuses the add row; `/todo` + Enter on a line starting with
  `/todo` removes that line and does the same.
- **ITEM-008** Adding needs a note with text: in a blank note it shows a hint and writes
  nothing.
- **ITEM-009** The note's text is committed before its first item, so the container's
  version precedes the item's.
- **ITEM-010** Enter creates the item and leaves a fresh empty row; an empty add row writes
  nothing.
- **ITEM-011** Opening a note that already has items lands in the add row; a note
  without items opens in the editor.
- **ITEM-012** A click in the empty space under a note that has items focuses the add
  row.
- **ITEM-013** A click in the empty space under a note without items focuses the
  editor at its last non-tag line.
- **ITEM-014** The section shows only when the note has items; show-done is a command,
  not stored state.
- **ITEM-015** With done visible, `unselect all` clears `#done` from the whole list, one
  version per item that carried the tag.
- **ITEM-016** The checkbox toggles `#done` and the delete button adds `#deleted`, each one
  version; a subtle button and `⌘/Ctrl+Enter` open the item as a full note with a path back, and a
  modified click opens it in a tab.
- **ITEM-017** Items are ordered by creation; the inline indent is presentation only.
- **ITEM-018** What is being typed lives in state (`edits`: row id → text), every write
  is followed by a read, and one commit path (`setItemText`) serves blur, Enter and `⌘S`.
- **ITEM-019** Enter puts the row on screen in the same frame the add field clears: an
  optimistic row carrying the item's real id, dropped once the reload has it.
- **ITEM-020** The item column keeps room below the add row, so focusing or arrowing to the
  placeholder never leaves it flush against the viewport edge.
- **ITEM-021** An open note shows its creation stamp in the viewport's bottom-left corner; a
  blank draft shows none.
- **ITEM-022** A note with a container shows a path back to it in the page footer.

## History

- **HIST-001** The version tree is read-only, drawn git-style from `parent_id` beside
  the selected version's body and a line diff against its parent; nothing on the screen writes.
- **HIST-002** An item's version tree is the same mechanism; a check-off is a version of
  that item and its container's history does not move.
- **HIST-003** Rows carry id, time and state only — no body or snippet — and a version's
  body is fetched when selected.
- **HIST-004** A row shows the absolute local time with the compact age in parentheses.
- **HIST-005** _(structural: the architecture is the evidence)_ History reads only the local log, so it works offline.

## Touch screens

A coarse pointer or a window under 700px has no keyboard, so the commands become a rail of icon
buttons.

- **TOUCH-001** _(manual: layout, checked by eye)_ The rail sits on the right edge, pinned near the top so the keyboard never
  covers it, and rides a sticky zero-height host over a normally-scrolling document.
- **TOUCH-002** A note's rail shows search, new note, add item, the done toggle (only once
  the note has items), save, save with today (touch only), delete and settings; a stream's shows
  search, new entry, save and settings.
- **TOUCH-003** Save commits the field in hand like Enter — a typed add row is written, a
  focused row hands off to the next empty row — and syncs, answering with a brief pulse.
- **TOUCH-004** Delete swaps to a crossed-out bin on a red disc for four seconds, which
  undoes it; after that the trash is back.
- **TOUCH-005** _(manual: layout, checked by eye)_ Touch has no versions or random button.
- **TOUCH-006** _(manual: layout, checked by eye)_ `viewport-fit=cover` and `env(safe-area-inset-*)` keep the rail clear of
  the edge and the sync dot clear of the home indicator; content stays full width.
- **TOUCH-007** _(manual: layout, checked by eye)_ Opening an existing note on touch does not take the caret; tapping the
  editor, opening search, and creating a note still focus.
- **TOUCH-008** A touch rail's clock button (under save) files the note under today
  (`#{local day}`) and saves it: the date is merged into the metadata line, shown in the editor at
  once, and the note lands in the due box. An empty draft is left unwritten, like save.
- **CLNT-011** _(manual: layout, checked by eye)_ On a keyboard screen the same rail sits fixed at the top right, shown by
  default, floating over the content's right edge.
- **CLNT-012** The help/settings appearance tab (second, after help) toggles the rail
  and the note's corner creation date, each remembered per device; touch ignores those settings and
  is not offered the tab.

## Sync UX

- **CLNT-013** `⌘/` opens help and settings as tabs of one overlay: the shortcut list, the
  sync tab, and an export and an import tab.
- **CLNT-014** Escape closes the help/settings overlay.
- **CLNT-017** In the help/settings overlay, Left/Right, Home/End, and Ctrl+H/L move the tab
  selection and focus, and Up/Down move focus through the open panel's controls (from a tab,
  down/up enters the panel); a text field keeps its own arrows for the caret, while Ctrl+H/L still
  switches tabs. The overlay takes the focus on open, so the keys work without a click.
- **SYNC-001** Sync status is a single line ("synced", "4 changes pending", "sync off").
- **SYNC-002** `⌘⇧S` runs one sync silently, without opening the overlay.
- **SYNC-003** _(manual: browser-only)_ There are no progress bars or conflict dialogs.
- **SYNC-004** A device with a token and an empty database pulls from cursor 0 and
  replays, so the post-eviction recovery feels like a first-run load.
- **SYNC-005** The pull runs behind `data-db="ready"`, so notes stream in while the app is
  usable.

## Sync

- **SYNC-006** _(structural: the architecture is the evidence)_ `ui/src/sync/` holds the client side (`crypto.ts`, `client.ts`, `engine.ts`,
  `keystore.ts`); the engine is created once in `App` and handed down through `SyncProvider`, so the
  settings tab is testable against a fake engine.
- **SYNC-007** The same status is a dot in the bottom-right corner on every screen: green
  after a good sync, a slow pulse while one runs, a hollow grey ring when the last attempt failed,
  and nothing when sync is off.
- **SYNC-008** Enrolment validates the key against the account before the first push
  with a pull probe, and refuses a join when every sampled op fails to open.
- **SYNC-009** Signup and enrolment rewind the stored log into an outbox, and account
  switches wait for a sync already in flight.
- **SYNC-010** Every trigger re-reads the keystore, so a switch made in one tab is picked
  up by the others.
- **SYNC-011** Not enrolled, the panel takes the token and the key in two fields with a
  filled primary button (`join this device`, disabled until both are pasted, Enter does the same)
  and a separate quiet `create a new account` below a rule.
- **SYNC-012** Signup answers with both strings on a screen that says the key is
  shown once and cannot be recovered; dismissing it leaves the enrolled view.
- **SYNC-013** `unlink this device` sits below the token, behind a second click, and
  forgets the token and derived key and turns the local op log back into an outbox (`pushed = 0`,
  cursor `0`, remote-dedup rows dropped); notes are never touched.
- **SYNC-014** `purge local data` is red and behind a second click: pending flushes land,
  flushing is sealed off, the account is forgotten, and every table but `meta` is emptied; the page
  reloads into a draft and the server's log is untouched.

## Export and import

- **EXP-001** Markdown export is readable and lossy: one `.md` per top-level note in a
  flat zip, the body verbatim with its items after it as a GFM checklist, a nested item indented
  under its parent; filenames are lower-cased
  slugs de-duped case-insensitively; it holds no history and cannot be imported back.
- **EXP-002** Account export is the whole op log as a plaintext JSON envelope
  (`format`, `version`, `device`, `ops`) ordered by `rowid`, reconstructs the account, refuses while
  `skipped_op` is non-empty, says out loud that it is plaintext, and carries no credentials.
- **IMP-001** Import merges by op id (idempotent), stores imported ops unpushed, and
  batches 2,000 ops per transaction; an unknown kind or unapplicable op aborts its batch instead of
  dropping data.
- **IMP-002** A restore reloads the page so no view or the sync dot stays stale, and on
  a linked device it asks first.
- **IMP-003** The fieldnotes one-off migration (`{notes:[…]}`) lives on the import
  tab and writes through the op log like any other write.

## PWA

- **PWA-001** `vite-plugin-pwa` precaches the app shell, including the sqlite wasm and
  worker chunks; there is no runtime caching of API responses.
- **PWA-002** _(manual: device/build, checked on release)_ Hashed bundles are served `immutable`, so the worker and wasm also sit in
  the HTTP cache.
- **PWA-003** A database that does not open renders the reason instead of a blank shell.
- **PWA-004** _(manual: device/build, checked on release)_ The installed iOS PWA is the primary mobile target and the shell works offline
  from the first launch after install.
- **PWA-005** _(manual: device/build, checked on release)_ `navigator.storage.persist()` is requested once and its refusal ignored.
- **PWA-006** _(manual: device/build, checked on release)_ Sync triggers on start/foreground/hidden plus a 60 s timer while visible;
  anything missed is caught up on next open.

## Debug overlay

- **DBG-001** `⌘/Ctrl+Shift+D` (or `?debug` in the URL) opens a read-only view of the local
  SQLite database: every table with its row count, the rows including the op log, and the selected
  row as pretty JSON.
- **DBG-002** The overlay is loaded through its own dynamic `import()`, mounted into a
  shadow root with its own stylesheet, wrapped in an `ErrorBoundary`, never reads a failed resource
  in the parent, and reads only through whitelisted `debugTables`/`debugRows` handlers.

## Tests

- **TEST-001** _(meta: describes the test harness)_ The data layer and components run under vitest against `node:sqlite` through
  `db/inProcess.ts`, which exposes the identical handler surface the worker serves.
- **TEST-002** _(meta: describes the test harness)_ Component tests substitute `editor/TextareaDouble`; the real editor's
  behaviour (continuation, nesting, highlighting) is covered by the browser tests.
- **TEST-003** _(meta: describes the test harness)_ Views are tested against the real repo, not a mock.
- **TEST-004** Scale has its own coverage (`db/scale.test.ts`, the palette and tag-stream
  tests, `e2e/scale.spec.ts`) against a seeded database of thousands: the paging and tag-operator
  reads are bounded, and a tag + text stream filters by an FTS subquery so it can stop at the page.
- **TEST-005** _(meta: describes the test harness)_ Flow-level behaviour runs in Playwright against a real server, since OPFS, Web
  Locks and BroadcastChannel only exist there; tests wait on `data-db="ready"`.
- **TEST-006** _(meta: describes the test harness)_ Chromium by default, Firefox via `VARIA_E2E_BROWSERS=firefox`; WebKit
  cannot run these tests and iOS is verified on a device instead.
- **TEST-007** _(meta: describes the test harness)_ Tests assert observable database effects rather than sleeping, since a
  save is asynchronous by design.

## UI rules

- **CLNT-015** `Cmd/Ctrl-K` opens search, `⌘⇧K` the stream, `⌥⌘T` activity stats (toggles the page), `Cmd/Ctrl-N` a
  new note, `⌥⌘R` a random live note, `⌘⇧H`/`⌥⌘H` versions, and `Esc` returns to the list; a letter
  whose character an Option key turned into a symbol still matches by its physical key.
- **CLNT-016** _(manual: layout, checked by eye)_ Everything tappable is keyboard-reachable, checkboxes are real checkboxes with
  labels, and motion respects `prefers-reduced-motion`.
- **CLNT-018** The browser tab is named after the open note's title (the body's first line), so
  several open notes are told apart; a draft with no title, an embedded/column note, or a non-note
  view leaves the default `varia`, and the default returns on unmount.
