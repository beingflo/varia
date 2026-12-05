# Varia

Varia is a note-taking app: a SolidJS PWA with a local SQLite database, and an optional Rust
backend that stores an end-to-end encrypted history of everything the client has ever written.

### Live

Varia is deployed and holds real notes on real devices. Any change to the data model, the op kinds,
the sync wire format or anything else an existing client depends on must be surfaced explicitly — in
the change and in the matching design doc — together with what it breaks and how existing clients
are handled. The numbered docs describe shipped behaviour, so such a change edits them.

### Use cases

Personal notes, todo lists and lab-notebook-style capture, used daily on a phone and on a desktop
browser. Colleagues may run their own account on the same instance; they never see your notes.
Local use requires no account, no network and no server.

### Shape

- **Local-first.** The client's OPFS SQLite database is the truth while you work. Every change is
  an immutable op in an append-only log; the visible notes are materialised from it.
- **One primitive.** Everything is a note. A note attached to another note is an item, so a list
  is a note with items; each item has its own version tree. Journal-style capture is ordinary notes
  plus tags, not a type.
- **Fine-grained history, kept forever.** Debounced whole-body snapshots for notes (parented, so the
  history of a note is a tree), one op per checklist item change for todos. Nothing is pruned.
- **Encrypted sync.** Ops are compressed, then AES-GCM encrypted on the client with a key the server
  never sees, and pushed to a Rust service that stores only ciphertext plus an opaque envelope. The
  account is two strings — a server token and a key that decrypts the log — and a second device is
  enrolled by pasting both.
- **Search is client-side**, because the server cannot read the notes.
- **Targets**: installed PWA on iOS/iPadOS, tabs on current Firefox and Chromium.

### Operation

A single Rust binary serves both the API and the bundled frontend on one origin, so the service
worker and the sync endpoint line up. State is one SQLite file on a volume. Deployment mirrors
`../acta`: container, Quadlet unit, Caddy terminating TLS in front.

### Layout

```
design/     these documents
PLAN.md     phases
service/    axum + SQLite (server)
ui/         SolidJS + Vite PWA (client)
```

### Decisions

D1 Owner-scoped accounts, no collaboration or sharing. Conflicts only ever happen between your own
devices.
D2 One primitive. A note is Markdown text, edited as text; an item is a note whose head version
names a container. The source is shown with syntax highlighting rather than rendered into a separate
view. No `journal` type.
D3 History is an append-only op log, kept forever; snapshots only when the body changed; concurrent
text edits stay as sibling branches.
D4 Client is SQLite (WASM) over the `opfs-sahpool` VFS in a dedicated worker. Sahpool takes
exclusive access handles, so one worker per origin holds the connection and serves the other tabs;
no cross-origin isolation is needed. Safari 17+.
D5 Server is axum + SQLite: an encrypted op log with auth, no note schema, no migrations of your
data model.
D6 Local storage is best-effort — iOS deletes script-writable storage for unused origins after ~7
days. The log on the server (or an export) is the real copy.
D7 Flat notes, client-side search; no folders. Tags are derived from the note body: the last line of
a note, when it is nothing but `#tag`s, names that note's tags, and a tag stream is the view.
D8 End-to-end encryption with a client-generated root key, HKDF subkeys, non-extractable at rest.
Losing every device and the enrolment code loses the data permanently.
D9 One op log for all note types, one push/pull cursor protocol, client-side materialisation.
D10 Every action writes one version of one note. Checking an item off is a version of that item,
never a whole-list snapshot.

Detail and rationale per area:

- `002-data-model.md` — client tables, op kinds, materialisation, history and tree semantics.
- `003-sync.md` — accounts, encryption, endpoints, cursors, limits, conflict policy.
- `004-client.md` — frontend structure, worker boundary, editors, PWA behaviour.
- `005-service.md` — server, deployment, backups, operations.
- `006-future.md` — future possibilities discussed but not decided (reminders first).

### Open questions

Open design questions, decided-but-unbuilt work and planned features live in `006-future.md`, so the
numbered docs describe only what exists.
