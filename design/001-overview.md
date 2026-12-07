# Varia

Varia is a note-taking app: a SolidJS PWA with a local SQLite database, and an optional Rust
backend that stores an end-to-end encrypted history of everything the client has ever written.
This page is the map and the rationale; the numbered docs are the spec, where each rule is an
acceptance criterion (`AREA-NNN`) with a test that cites it.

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

The decisions live as addenda on the criteria they constrain — owner-scoped accounts and conflict
policy in `003-sync.md`, the single primitive and append-only log in `002-data-model.md`, the
worker/SQLite shape in `004-client.md`, the ciphertext-only server in `005-service.md`. Not repeated
here.

Detail and rationale per area:

- `002-data-model.md` — client tables, op kinds, materialisation, history and tree semantics.
- `003-sync.md` — accounts, encryption, endpoints, cursors, limits, conflict policy.
- `004-client.md` — frontend structure, worker boundary, editors, PWA behaviour.
- `005-service.md` — server, deployment, backups, operations.
- `006-future.md` — future possibilities discussed but not decided (reminders first).

### Open questions

Open design questions, decided-but-unbuilt work and planned features live in `006-future.md`, so the
numbered docs describe only what exists.
