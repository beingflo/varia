# Data model

Everything the client shows is materialised from an append-only log. The client owns the schema;
the server stores the same log encrypted and without a schema of its own (`003-sync.md`).

## Ops

An op is one immutable change, identified by a random 128-bit `id` the client picks when it appends.
Not a counter: a counter is guessable (a stolen token could squat a device's next number and have the
server dedupe swallow the real op) and two copies of one database would reissue the same numbers.
The server adds a per-owner `server_seq` used only as a pull cursor.

| kind            | payload                                              |
| --------------- | ---------------------------------------------------- |
| `note_meta`     | `{note_id, kind, title, deleted}`                    |
| `note_snapshot` | `{note_id, version_id, parent_version_id, body}`     |
| `note_delta`    | `{note_id, version_id, parent_version_id, ops, hash}`|
| `todo_item`     | `{note_id, item_id, text?, done?, ordering?, depth?, deleted?}` |

Every op also carries `lamport` and a wall-clock `created` (display only).

`note_id` names the note an op is about, and is empty on an account-scoped kind — a future
`checkpoint` — which names no note. The envelope is otherwise unchanged, so no server column moves.

- `note_meta` is last-writer-wins as a whole object: it creates a note, and covers rename and the
  tombstone.
- `note_snapshot` carries a whole compressed body, `parent_version_id` pointing at the version it
  was written from, and is only written when the body differs from that parent.
- `todo_item` carries only the fields it changes, so a check-off is a few dozen bytes.

`note_delta` carries an edit against its parent's stored body instead of the whole body, so a small
edit to a large note is small on the wire. It is only written when it is smaller than a snapshot;
snapshots remain for small bodies, roots, deep chains and anything the writer is unsure of.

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
applying the
delta to the parent rebuilds the new body exactly. Otherwise it writes a snapshot. The last gate
runs the same interpreter the reader runs, so a writer bug can cost bytes, never a wrong version.
The diff is the history pane's line diff; within a changed region each removed line is paired with
the added line in the same position and that pair is trimmed, so two edited lines become two small
spans while an uneven count leaves whole lines inserted or deleted. Adjacent same-type entries
merge, and several edits within one line are one span over the region they span. A snapshot has
depth 0, a delta `parent.depth + 1`, so a hole
is at most 20 versions from a self-contained snapshot.

A kind a client does not know is skipped, not an error, and deliberately not stored in the log: the
pull cursor still advances, so an old client keeps syncing. The device heals itself on upgrade:
every sync stamps the client's kinds in `meta`, and a sync by a client that knows kinds the stamp
does not name forgets the pull position once — in the same transaction it reads the cursor, so no
other tab's page lands over the reset — and re-pulls the skipped op without a button. The manual
re-pull in the panel remains the backstop for what the stamp cannot see: an op that could not
apply.

`lamport` starts at 1 on a new device and is `max(all lamports seen) + 1` for any local change.
Ties break on device id. It is the only ordering authority; wall clocks are for labels.

## Client tables

The log: every op this device wrote or pulled (doubles as the push outbox):

```
op(id, device, kind, note_id, payload, lamport, created, pushed)  -- PK(id), pushed = queued
meta(cursor, cursor_account, kinds) -- pull position, valid only for the account it was pulled
                                     -- under, and the client's op kinds (the repair trigger)
sync_state(device, server_cursor, last_sync_at)
```

Materialised (rebuilt by replaying this device's log plus the account's):

```
note(id, kind, title, body, created, updated, deleted, lamport, device)
version(id, note_id, parent_id, body, depth, lamport, device, created)
todo_item(id, note_id, text, done, ordering, deleted, lamport, device)
todo_item_op(id, item_id, note_id, fields, lamport, device, created)  -- per-item history index
tag(name), note_tag(note_id, name)
```

`op` is the account's log as this device knows it: a local change appends to it, a pulled op is
stored in it too (`pushed = 1`, since the account already holds it) in the same transaction that
applies it. There is no separate "applied" marker — an op that is in the log has been applied, and
one that could not be applied is deliberately left out so a repair retries it. The log is what lets
an account switch carry the *history* to a new account: `resetSync` sets `pushed = 0` for all of it
and the next sync pushes the whole log (`003-sync.md`).

Every change therefore writes the op and updates the materialised rows in one transaction. Nothing
in the materialised tables is authoritative: it can be dropped and rebuilt from the log.

**The schema is declared once, from scratch.** The project has no real users yet, so there are no
migration steps: an incompatible shape change means wiping local storage. `migration1` and the
steps that followed it no longer exist.

### Tags

A tag is body text, never an op of its own: the last line of a body, and only when that line is
nothing but tags (`#work #urgent`) names them. `note_tag` is an **index over the body**, written by
both paths that write one — a local `note_snapshot` and a pulled one — so a note re-derives the same
way whichever device wrote it, and deleting the line is untagging. `tag` is the name table the
palette lists.

Every tag is indexed the same way; nothing is special about any of them in the data model.

### Search

`note_fts` is the second index over the body, derived exactly like `note_tag`: one FTS5 document per
note holding its title, body and live item texts, so a term in the body and a term in an item match
the same note. Triggers on `note` and `todo_item` maintain it, which covers every writer — a local
save, a pulled op, an import — and it is contentless and positionless (`detail=none`), so it stores
no text and answers prefixed terms only, never phrases. That is what a query means: every word of
it, as a prefix, in any order (`design/004`).

## Note history

`version.parent_id` makes the history of a note a tree.

- **Heads** are the leaves: `SELECT … WHERE id NOT IN (SELECT parent_id FROM version WHERE parent_id
IS NOT NULL)`. One indexed query, no recursion.
- **Current body** is the head with the highest `(lamport, device)`. With two heads, the lower one
  stays reachable in history and the note view says so.
- **Reading history writes nothing.** The tree lists ids and times only; a selected version is
  fetched with the body it was written from (`versionPair`), one small query that feeds both the
  text and a line diff against its parent — never one body per row.
- **There is no resolve action.** A second head appears when another device wrote from the same
  version (design/003); the tree shows it, and the user resolves it by editing or by copying text out
  of the preview. No merge op exists, none is planned, and nothing tracks "which branch I have seen":
  the log is the whole record, and an old version can always be brought back by editing.
- **Branches are permanent.** A branch head stays a head until someone writes on top of it; there is
  no order in which they collapse, and the note shows the head with the highest `(lamport, device)`.

## Todo history

Each item change is an op, so a `work` list that has run for years keeps its ops small and its item
history complete. Materialisation is per field: a field takes the value of the highest-lamport op
that set it, so concurrent check-off and rename do not fight.

- `deleted` is a tombstone: the item disappears from the list, its ops stay.
- `ordering` is a fractional value; inserting between neighbours uses the midpoint, with no renumbering.
  Two devices appending offline from the same list choose the same value, so `(ordering, id)` is the
  order — the id alone breaks the tie, and arrival order is never part of it.
- Done items are hidden by default in the UI, not deleted.

## Sizes

A `note_snapshot` is the fallback, not the default: a body under 256 bytes, a root, a chain past
depth 20 or anything the writer cannot prove smaller. A `note_delta` sends only the changed span, so a
typo in a large note is a few dozen bytes instead of the whole body — the version row still stores
the full body on the device, as before. Todo ops are ~100 bytes.

