# Data model

Everything the client shows is materialised from an append-only log. The client owns the schema;
the server stores the same log encrypted and without a schema of its own (`003-sync.md`).

## One primitive

A **note** is the only object. A note attached to another note is an **item**; the other note is its
**container**. A **top-level note** has no container. A list is just a note with items.

An op is one immutable change, identified by a random 128-bit `id` the client picks when it appends.
Not a counter: a counter is guessable (a stolen token could squat a device's next number and have the
server dedupe swallow the real op) and two copies of one database would reissue the same numbers.
The server adds a per-owner `server_seq` used only as a pull cursor.

| kind            | payload                                                        |
| --------------- | ------------------------------------------------------------- |
| `note_snapshot` | `{note_id, version_id, parent_version_id, in?, body}`          |
| `note_delta`    | `{note_id, version_id, parent_version_id, in?, ops, hash}`     |

Every op writes one version of one note. `in` is the container's note id, absent for a top-level
note; it is stated on every op and never inherited from the first version. `note_id` is the note
being written — for an item, the item's own id, not its container's. Every op also carries `lamport`
and a wall-clock `created` (display only).

- **Existence is a version.** Nothing else creates a note: a `note_snapshot` is what brings its row
  into being. A blank draft has no version and so does not exist.
- **Current state is the head.** A note's body *and* its container are those of its head version,
  chosen by the highest `(lamport, device)`. The container is never read from the first version, so a
  version that changes `in` moves the note (no interface writes one yet, but every reader follows it).
- **One op per action.** Create, edit, check off, delete and restore each write one version. An item
  op is roughly the item text plus four ids.
- **Unknown fields are ignored.** A kind a client does not know is not applied or admitted to the
  authoritative op log: its raw wire op is quarantined and the pull cursor advances, so an old
  client keeps syncing and an upgrade can repair it.

`note_snapshot` carries a whole compressed body and `parent_version_id` points at the version it was
written from. `note_delta` carries an edit against its parent's stored body instead of the whole
body, so a small edit to a large note is small on the wire. Items are below its 1 KB floor, so they
are always snapshots; a state change on a large note is a small delta.

### Note-delta format (frozen)

History cannot be rewritten, so the format and the reader are permanent: any reader, in any
language, must rebuild the exact UTF-16 code units. Only the writer is replaceable.

- `ops` entries are either `[offset, length]`, a copy from the immutable parent, or a string, an
  insert; the new body is exactly the concatenation of each entry's contribution, so parent text no
  entry copies is deleted. Offsets and lengths are **UTF-16 code units**, the unit a JS string is
  indexed in; another language must transcode before slicing. Any in-range cut is valid.
- The reader accepts any array whose entries are strings or two-integer arrays with `offset >= 0`,
  `length >= 0` and `offset + length <= parent.length`. Copies are applied in list order; overlap,
  non-monotonic order, zero-length copies, empty strings and an empty `ops` array are all valid.
  Everything else — wrong type, wrong arity, a non-integer, an out-of-range span, or a missing
  `parent_version_id` — is rejected, never repaired or guessed. Two readers cannot disagree.
- `hash` is FNV-1a 32-bit over the resulting body's UTF-16 code units, lowercase hex. It is not a
  UTF-8 byte hash, because a UTF-8 conversion silently replaces malformed halves. It guards apply
  bugs and reader divergence, not an attacker.

Writer rules (replaceable). `saveBody` writes a delta against the parent body stored in `version` —
never the editor's copy — only when the new body is at least 256 bytes, the parent's `depth` is
below 20, every insert is well-formed Unicode, the serialized ops are under half the body, and
applying the delta to the parent rebuilds the new body exactly. Otherwise it writes a snapshot. The
last gate runs the same interpreter the reader runs, so a writer bug can cost bytes, never a wrong
version. The diff is the history pane's line diff; within a changed region each removed line is
paired with the added line in the same position and that pair is trimmed. Adjacent same-type entries
merge, and several edits within one line are one span over the region they span. A snapshot has
depth 0, a delta `parent.depth + 1`, so a hole is at most 20 versions from a self-contained snapshot.

`lamport` starts at 1 on a new device and is `max(all lamports seen) + 1` for any local change.
Ties break on device id. It is the only ordering authority; wall clocks are for labels.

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
```

`note.container` is the head's `in`; `version.container` keeps each version's, so a head's `in` and a
move are readable from the tree. `note.lamport`/`device` are the head stamp. `done` and `deleted` are
the effective reserved state (own tag or inherited), derived, never written by an op. `created_*` is
the first version's stamp, which is how items are ordered. `rank_updated` is the list's sort key:
the note's own `updated`, or its newest live direct child's when that is later, so a parent ranks by
a child without the child moving the parent's own timestamp — also derived, never written by an op.
There are no per-field stamps: the whole head is the unit of last-writer-wins.

`op` is the account's log as this device knows it: a local change appends to it, a pulled op is
stored in it too (`pushed = 1`, since the account already holds it) in the same transaction that
applies it. There is no separate "applied" marker — an op that is in the log has been applied, and
one that could not be applied is deliberately left out so a repair retries it; its raw wire op stays
in `skipped_op` until that repair succeeds. The log is what lets an account switch carry the *history*
to a new account: `resetSync` sets `pushed = 0` for all of it and drops the old account's quarantine,
and the next sync pushes the whole log (`003-sync.md`).

Every change therefore writes the op and updates the materialised rows in one transaction. Nothing
in the materialised tables is authoritative: it can be dropped and rebuilt from the log.

**The schema migrates in place.** `PRAGMA user_version` is 5. Version 1 is the original shape;
version 2 adds `skipped_op`; version 3 adds the `note(deleted, done, created|updated)` indexes that
keep a stream or list from sorting every note (and materialising each row's counts) before its
limit; version 4 adds `note.rank_updated`, backfills it from the already-materialised rows, and swaps
the `updated` display index for a `rank_updated` one; version 5 adds the
`note(container, deleted, updated)` child index, which the parent lookup and the v4 backfill both
need to seek instead of scanning every live note, and drops the plain `container` index it subsumes.
Each migration is transactional and preserves the op log. A database from a newer client is
refused without modification. The op log remains authoritative, so future projection changes can
rebuild materialised tables rather than rewrite note history.

### Tags

A tag is body text, never an op of its own. The **tag line** is the last line of the body, and only
when that line is nothing but tags (`#work #urgent`) — and it is never the first line. So a body that
is only `#idea` is plain text, while an empty first line lets a note without text carry a tag line.
The rule is one function, identical in `db/ops.ts` and `editor/Editor.tsx`, so the two cannot
disagree.

`note_tag` is an **index over the body**, written by both paths that write one — a local
`note_snapshot` and a pulled one — so a note re-derives the same way whichever device wrote it, and
deleting the line is untagging. `tag` is the name table the palette lists.

### Reserved tags and inheritance

`#done` and `#deleted` are reserved tags on the tag line, indexed in `note_tag` like any tag. Nothing
is special about them in `note_tag`; what is special is how they are read.

- **Check off** adds `#done`; unchecking removes it. **Delete** adds `#deleted`; **restore** removes
  it. A tag line left empty is removed with it.
- **Inheritance.** An item inherits done and deleted from its container, down the whole chain. This
  lives in the derived `note.done`/`note.deleted` columns only: `writeTags` recomputes a note as own
  tag **or** its container's effective state, then cascades to its children. Nothing is written to
  the item's text and no op is sent.
- **Hidden by default.** The note list, item lists, streams and search exclude notes carrying either
  tag, own or inherited. `/tag/done` and `/tag/deleted` list them, including inherited items; an
  inherited entry says it was deleted with its container and is restored through it.
- **Top-level notes.** Typing `#done` on a top-level note's tag line archives it. Accepted
  consequences: deleting a list of 300 items puts 301 entries in `/tag/deleted`; archiving a list
  makes its open items appear in `/tag/done`.

### Structure

- An item needs an existing container: an item can be added only to a note that has a version, and
  the note's text is committed before its first item, so the container's version precedes the item's.
- A missing container or a container loop is abnormal: the note is shown as a top-level note so it
  cannot vanish. `safeContainer` refuses to write a container that would close a loop.
- Items are ordered by creation — the first version's `(lamport, device)`. There is no manual order
  and no indent field.
- The format allows items of items. The first build renders one level; deeper levels are reached by
  opening an item.

### Search

`note_fts` is a second index over the body, derived exactly like `note_tag`: **one FTS5 document per
note**, holding its title and body. An item is a note, so it is indexed on its own and a hit carries
its container, drawn as `container › item`. It is contentless and positionless (`detail=none`), so it
stores no text and answers prefixed terms only, never phrases. That is what a query means: every word
of it, as a prefix, in any order (`design/004`). Done and deleted notes (own or inherited) are
excluded.

## History

`version.parent_id` makes the history of a note a tree. Every note — item or not — has one, and the
same history pane.

- **Heads** are the leaves: `SELECT … WHERE id NOT IN (SELECT parent_id FROM version WHERE parent_id
IS NOT NULL)`. One indexed query, no recursion.
- **Current body and container** are the head with the highest `(lamport, device)`. With two heads,
  the lower one stays reachable in history and the note view says so.
- **Identical heads.** Heads with the same body *and* the same `in` count as one and are never shown
  as a conflict; both still appear in the tree, since history is append-only.
- **Reading history writes nothing.** The tree lists ids and times only; a selected version is
  fetched with the body it was written from (`versionPair`), one small query that feeds both the
  text and a line diff against its parent — never one body per row.
- **There is no resolve action.** A second head appears when another device wrote from the same
  version (`003-sync.md`); the tree shows it, and the user resolves it by editing or by copying text
  out of the preview. No merge op exists, none is planned, and nothing tracks "which branch I have
  seen".
- **Branches are permanent.** A branch head stays a head until someone writes on top of it.
- **A container's history does not change when its items change.** An item change is a version of the
  item, and it does not bump the container's `updated` either.

## Sizes

A `note_snapshot` is the fallback, not the default: a body under 256 bytes, a root, a chain past
depth 20 or anything the writer cannot prove smaller. A `note_delta` sends only the changed span, so a
typo in a large note is a few dozen bytes instead of the whole body — the version row still stores
the full body on the device, as before. An item's body is below the floor, so an item op is always a
snapshot and is roughly its text plus a few ids.
