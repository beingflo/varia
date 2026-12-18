# Data model

Everything the client shows is materialised from an append-only log. The client owns the schema;
the server stores the same log encrypted and without a schema of its own (`003-sync.md`). Each rule
is an acceptance criterion, numbered `DATA-NNN`; a test that verifies one cites the id in its name.

## One primitive

A **note** is the only object. A note attached to another note is an **item**; the other note is its
**container**. A **top-level note** has no container. A list is just a note with items.

- **DATA-001** An op is identified by a random 128-bit `id` the client picks when it appends — never a
  counter, which is guessable and would be reissued by a second copy of a database. The server adds a
  per-owner `server_seq` used only as a pull cursor.
- **DATA-002** Every op writes one version of one note. `in` is the container's note id, absent for a
  top-level note, stated on every op and never inherited from the first version; `note_id` is the
  note being written (for an item, the item's own id, not its container's). Every op also carries
  `lamport` and a wall-clock `created` (display only).

| kind            | payload                                                        |
| --------------- | ------------------------------------------------------------- |
| `note_snapshot` | `{note_id, version_id, parent_version_id, in?, body}`          |
| `note_delta`    | `{note_id, version_id, parent_version_id, in?, ops, hash}`     |

- **DATA-003** Existence is a version: only a `note_snapshot` brings a note's row into being. A blank
  draft has no version and does not exist.
- **DATA-004** Current state is the head: a note's body **and** its container are those of its head
  version, chosen by the highest `(lamport, device)`. A version that changes `in` moves the note.
- **DATA-005** One op per action: create, edit, check off, delete and restore each write one version.
- **DATA-006** A kind the client does not know is not applied or admitted to the authoritative log;
  its raw wire op is quarantined and the pull cursor advances, so an old client keeps syncing.
- **DATA-007** `note_snapshot` carries a whole compressed body; `note_delta` carries an edit against
  its parent's stored body, so a small edit to a large note is small on the wire.

### Note-delta format (frozen)

History cannot be rewritten, so the format and the reader are permanent: any reader, in any language,
must rebuild the exact UTF-16 code units. Only the writer is replaceable.

- **DATA-008** `ops` entries are `[offset, length]` (a copy from the immutable parent) or a string (an
  insert); the new body is exactly the concatenation of each entry's contribution, so parent text no
  entry copies is deleted.
- **DATA-009** Offsets and lengths are **UTF-16 code units**, the unit a JS string is indexed in;
  another language must transcode before slicing.
- **DATA-010** The reader accepts any array whose entries are strings or two-integer arrays with
  `offset >= 0`, `length >= 0` and `offset + length <= parent.length`. Copies apply in list order;
  overlap, non-monotonic order, zero-length copies, empty strings and an empty `ops` array are valid.
- **DATA-011** Everything else — wrong type, wrong arity, a non-integer, an out-of-range span, or a
  missing `parent_version_id` — is rejected, never repaired or guessed, so two readers cannot
  disagree.
- **DATA-012** `hash` is FNV-1a 32-bit over the resulting body's UTF-16 code units, lowercase hex
  (not a UTF-8 byte hash, which would silently replace malformed halves).
- **DATA-013** `saveBody` writes a delta against the parent body stored in `version` — never the
  editor's copy — only when the new body is at least 256 bytes, the parent's `depth` is below 20,
  every insert is well-formed Unicode, the serialized ops are under half the body, and applying the
  delta to the parent rebuilds the new body exactly; otherwise it writes a snapshot.
- **DATA-014** A snapshot has depth 0 and a delta `parent.depth + 1`, so a hole is at most 20 versions
  from a self-contained snapshot.
- **DATA-015** `lamport` starts at 1 on a new device and is `max(all lamports seen) + 1` for a local
  change; ties break on device id. It is the only ordering authority; wall clocks are labels.

## Client tables

The log: every op this device wrote or pulled (doubles as the push outbox):

```
op(id, device, kind, note_id, payload, lamport, created, pushed)  -- PK(id), pushed = queued
skipped_op(account, id, wire)      -- raw remote op awaiting a successful repair, PK(account, id)
meta(cursor, cursor_account, kinds) -- pull position, valid only for the account it was pulled
                                     -- under, and the client's op kinds (the repair trigger)
sync_state(device, server_cursor, last_sync_at)
```

Materialised (rebuilt by replaying this device's log plus the account's):

```
note(id, container, title, body, done, deleted, created, created_lamport, created_device,
     updated, lamport, device, rank_updated)
version(id, note_id, parent_id, body, container, depth, lamport, device, created)
tag(name), note_tag(note_id, name)
note_alias(note_id, name)
```

- **DATA-016** A pulled op is stored in the log (`pushed = 1`) in the same transaction that applies
  it; there is no separate "applied" marker.
- **DATA-017** An op that could not be applied is deliberately left out of the log so a repair retries
  it; its raw wire op stays in `skipped_op` until that repair succeeds.
- **DATA-018** `resetSync` sets `pushed = 0` for the whole log and drops the old account's quarantine,
  so the next sync pushes the whole history to a new account.
- **DATA-019** Every change writes the op and updates the materialised rows in one transaction.
- **DATA-020** Nothing in the materialised tables is authoritative: it can be dropped and rebuilt from
  the log.
- **DATA-021** `note.container` is the head's `in`; `version.container` keeps each version's, so a
  head's `in` and a move are readable from the tree.
- **DATA-022** `note.done`/`note.deleted` are the effective reserved state (own tag or inherited),
  derived and never written by an op; `note.lamport`/`device` are the head stamp.
- **DATA-023** `created_*` is the first version's stamp, which orders items.
- **DATA-024** `rank_updated` is the note's own `updated`, or its newest live direct child's when that
  is later — derived, never written by an op.
- **DATA-025** There are no per-field stamps: the whole head is the unit of last-writer-wins.
- **DATA-052** The device id is generated once and kept across opens, and survives a purge.
- **DATA-053** A note's title is its first non-empty line with heading marks stripped and the tag
  line skipped; long titles are truncated.

### Migrations

- **DATA-026** The schema migrates in place; `PRAGMA user_version` is 7. Version 2 adds `skipped_op`;
  version 3 adds the `note(deleted, done, created|updated)` indexes; version 4 adds
  `note.rank_updated`, backfills it and swaps the display index; version 5 adds the
  `note(container, deleted, updated)` child index and drops the plain `container` index; version 6
  adds the `note_tag(name)` lookup index and purges already-orphaned `tag` names; version 7 adds
  `note_alias(note_id, name)` and its `name` lookup index, with no backfill because existing notes
  predate the syntax.
- **DATA-027** Each migration is transactional and preserves the op log; a database from a newer
  client is refused without modification.
- **DATA-028** The op log stays authoritative, so future projection changes rebuild materialised
  tables rather than rewrite note history.

### Tags and aliases

- **DATA-029** A tag is body text, never an op of its own. The **metadata line** is the last line of
  the body, and only when every token on it is a tag or an alias (`#work #urgent @as[wk]`), and
  never the first line; a body that is only `#idea` is plain text.
- **DATA-030** The metadata-line rule is one function (`metadataOfLastLine`), reused by `db/ops.ts`,
  the database write path and `editor/Editor.tsx`, so tags and aliases cannot disagree; rewriting
  tags (`addTag`/`removeTag`) preserves alias tokens.
- **DATA-031** `note_tag` is an index over the body, written by both a local and a pulled
  `note_snapshot`, so a note re-derives the same way whichever device wrote it; deleting the line is
  untagging. `tag` is the name table the palette lists: a name carried by no **live** note (own or
  inherited done/deleted excluded) is removed with the last note that dropped it, so a tag nothing
  visible uses cannot linger as a suggestion. The sweep runs after the inheritance cascade because
  it reads `note.done`/`note.deleted`; an item that becomes live under a restored container
  re-enters the palette when its own body is next written.

### Aliases

- **DATA-054** An alias is a lowercase ASCII slug written in the metadata line as `@as[<slug>]`
  (`[a-z0-9][a-z0-9_-]*`); one line may carry several tags and aliases, and all tokens must be
  valid. Old clients do not know aliases and treat a metadata line with one as body text; tags on
  such a note degrade there, accepted for this feature.
- **DATA-055** `note_alias(note_id, name)` is derived from the head body on both a local and a
  pulled snapshot or delta, never a new op kind: editing the line updates the index, history keeps
  the old alias text, and aliases on items or done/deleted notes remain in the index.

### Due dates

- **DATA-056** A due date is an ordinary tag whose name is `YYYY-MM-DD` and a real calendar day
  (`2026-02-30`, `2026-3-1` and `2026-13-01` are plain tags, never clamped to the day they would
  have fallen on). It stays in `note_tag`, so it chips, streams and searches like any tag; the due
  list is a read, not a table — no schema change and no backfill of its own. `dueNotes(today)` is
  every live note, item or top-level, whose due tag is on or before the device's local calendar day,
  earliest first, one row per `(note, date)`. `isDueDate` is the one date test, using pure calendar
  arithmetic with no epoch, so a DST boundary cannot move it.
- **DATA-057** On the metadata line, a tag that is exactly `#<1-2 digits>[dwm]` (lowercase) is
  rewritten in place to the absolute `#YYYY-MM-DD` it means, before the op is built, on every local
  body write (`saveBody`, `createNote`, `addItem`); pulled and imported bodies are stored verbatim,
  so a literal shorthand from an older client is never resolved against another device's clock
  until that note is next edited here. `d` is days, `w` weeks, `m` months clamped to a real day;
  `#0d` is today. Anything else — `#2D`, `#123d`, `#2d` mid-body, a body that is only `#2d` — is an
  ordinary tag. The result is a strict date, so `DATA-056`'s due list picks it up.

### Reserved tags and inheritance

`#done` and `#deleted` are reserved tags on the metadata line, indexed in `note_tag` like any tag; what is
special is how they are read.

- **DATA-032** Check off adds `#done` and unchecking removes it; delete adds `#deleted` and restore
  removes it; a tag line left empty is removed with it.
- **DATA-033** An item inherits done and deleted from its container down the whole chain. This lives
  in the derived `note.done`/`note.deleted` columns only: `writeTags` recomputes a note as own tag
  **or** its container's effective state, then cascades to its children — no text is written and no
  op is sent.
- **DATA-034** The note list, item lists, streams and search exclude notes carrying either tag, own
  or inherited; the reserved `#done` and `#deleted` streams list them including inherited items, and
  an inherited entry says it was deleted with its container and is restored through it.
- **DATA-035** Typing `#done` on a top-level note's tag line archives it (with the accepted
  consequence that deleting a 300-item list puts 301 entries in the `#deleted` stream).

### Structure

- **DATA-036** An item needs an existing container and the note's text is committed before its first
  item, so the container's version precedes the item's.
- **DATA-037** A missing container or a container loop is shown as a top-level note so it cannot
  vanish; `safeContainer` refuses to write a container that would close a loop.
- **DATA-038** Items are ordered by creation — the first version's `(lamport, device)`; there is no
  manual order and no indent field.
- **DATA-039** The format allows items of items; the first build renders one level and deeper levels
  are reached by opening an item.

### Search

- **DATA-040** `note_fts` is a second index over the body, derived exactly like `note_tag`: one FTS5
  document per note, holding its title and body, so an item is indexed on its own and a hit carries
  its container.
- **DATA-041** `note_fts` is contentless and positionless (`detail=none`): it stores no text and
  answers prefixed terms only, never phrases — every query word, as a prefix, in any order
  (`004-client.md`).
- **DATA-042** Done and deleted notes (own or inherited) are excluded from search.

## History

- **DATA-043** `version.parent_id` makes a note's history a tree, and every note — item or not — has
  one. Heads are the leaves, one indexed query with no recursion.
- **DATA-044** Current body and container are the head with the highest `(lamport, device)`; with two
  heads the lower one stays reachable in history and the note view says so.
- **DATA-045** Heads with the same body and the same `in` count as one and are never shown as a
  conflict; both still appear in the tree, since history is append-only.
- **DATA-046** Reading history writes nothing: the tree lists ids and times only, and a selected
  version is fetched with the body it was written from (`versionPair`), one small query that feeds
  both the text and a line diff against its parent.
- **DATA-047** There is no resolve action and no merge op: a second head is shown and the user
  resolves it by editing or copying text out; nothing tracks "which branch I have seen".
- **DATA-048** A branch head stays a head until someone writes on top of it.
- **DATA-049** A container's history does not change when its items change, and an item change does
  not bump the container's `updated`.

## Sizes

- **DATA-050** A `note_snapshot` is the fallback: a body under 256 bytes, a root, a chain past depth
  20, or anything the writer cannot prove smaller; an item's body is below the floor, so an item op is
  always a snapshot (roughly its text plus a few ids).
- **DATA-051** A `note_delta` sends only the changed span, so a typo in a large note is a few dozen
  bytes; the version row still stores the full body on the device.
