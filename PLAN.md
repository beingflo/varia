# Plan

Each phase is shippable on its own. Later phases must not force a change to the decisions in
`design/`; if one does, fix the doc first. Tests come with every change.

## Phase 0: Spike the two unknowns

- [x] sqlite-wasm `opfs` VFS in a worker: write, reload, and a second tab writing the same database
- [x] desktop Firefox: survives a restart, two sessions see each other, a non-extractable key in
      IndexedDB still decrypts
- [x] the same two checks on an installed iOS PWA
- [x] app shell loads and works offline under COOP/COEP with the service worker

## Phase 1: Local-only MVP

- [x] ops + materialisation, schema
- [x] notes: list, create, edit Markdown, delete, tag
- [x] items: a note attached to another, check/uncheck, append, hide-done toggle, show-done
- [x] history: versions of a note
- [x] search over note bodies and items: an FTS5 index, every word of the query matched as a
      prefix and all of them required (`design/002`, `design/004`)
- [x] PWA: installable, offline shell, persistence request (best effort)
- [x] debug overlay: every table incl. the op log, `⌘⇧D` or `?debug`, own chunk and error boundary,
      plus a search probe: documents vs notes, duplicates, the query plan and how long a search took

## Phase 2: Sync

- [x] service: signup, tokens, `/api/sync`, cap, rate limits, WAL, headers
- [x] client: key, envelope, enrolment code, outbox, cursors
- [x] client: triggers, enrolment overlay (`⌘⇧S`), sync status and manual sync
- [x] conflict policy: highest lamport head wins, both branches retained
- [x] single binary serving the bundled UI: container image, quadlet unit, `mise run deploy`

## Phase 3: Finalize

- [x] favicon and install icons
- [x] first run writes one welcome note per device (`varia:entered` flag), no separate landing route
- [x] sync state dot in the bottom-right corner on every screen
- [x] eviction recovery: an empty database reads its cursor as 0, so the whole log replays
- [x] Backup mechanism
- [x] due dates: a `#YYYY-MM-DD` tag is both an ordinary tag and a due date, surfaced in a
      bottom-left box on the note, stream and place views (`design/002` DATA-056, `design/004`
      CLNT-023)
- [x] quick search: `.../?q=bla` opens varia on the search view with `bla` prefilled and prefiltered
- [x] Add help overlay
- [x] Change sync shortcut, add sync settings to separate screen
- [x] export: markdown zip of notes and lists (readable, lossy) plus a plaintext op-log JSON; import tab restores an account from it
- [x] improve mobile view
- [x] Double check data format for forward compatibility
- [x] remove dashboards
- [x] named places: aliases, `/~<alias>` routes and dashboard, named-place search
- [x] observability in acta
- [x] check notes migration
- [x] test sync thoroughly
- [x] test multi tab behaviour

## Phase 4: Advanced, unordered

- [x] version tree view: lanes, fork markers, read-only body pane, diff against the parent
- [x] tags: the last line of a body names them (`#work #urgent`, nothing else on the line), derived
      into `note_tag` on every body write on every device, backfilled once for older notes; search
      lists top-level notes and items, ranking title (first-line) matches first, and lists tags, a
      note shows its tags as chips (`design/002`)
- [x] stream: `/stream?f=` lists the notes newest first, whole bodies clipped to 50 lines, a
      timestamp rail, `/` filters (an FTS query plus the `#tag` operator), `⌘J` files an entry
      tagged with the filter's tag; the tag stream is the filter `#name` (`design/004`)
- [x] `#deleted` shows deleted notes for recovery (and `#done` the archived ones)
- [x] context tag: one global tag per device filters search/stream/random and is stamped on new
      notes at creation, shown as a top-left chip with a picker (`design/004` CLNT-024, SRCH-018,
      TAG-025, EDIT-021)
- [x] date shorthands: `#2d`/`#3w`/`#6m` on the metadata line freeze to `#YYYY-MM-DD` on a local
      write, so the due list sees an absolute date (`design/002` DATA-057, `design/004` EDIT-022)
- [x] touch-only clock button: save the note filed under today, straight into the due box
      (`design/004` TOUCH-008)- [x] `note_delta` bodies: a line diff against the stored parent carried as copy/insert ops (`design/002`)

## Not planned

Collaboration, sharing, folders, server-side search (impossible under E2EE), CRDT merge, native apps,
end-to-end encryption of the local OPFS database.
