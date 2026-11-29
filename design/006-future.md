# Future features

**Nothing here is decided, implemented or scheduled.** These are planned, decided-but-not-built or
merely possible directions, kept out of the numbered docs because those describe what exists. A
feature moves out of this file into the matching doc once it ships. `PLAN.md` is still the roadmap;
this file is the design-level detail behind it.

## Reminders

Surface a note or a todo item at a future date. A body or item text containing `@remind[2026-03-01]`
is the whole feature: the text is the reminder, and removing the text is dismissing it.

### Syntax

- `@remind[<absolute date/time>]`, in a note body and in a todo item's text.
- **Absolute on purpose.** A relative shorthand (`@remind[2w]`) has no shared anchor: every device's
  clock, and every later body edit, would move the due time. An absolute date derives identically
  everywhere with nothing stored, so the text stays the single source of truth.
- Relative shorthand is only worth adding if it is resolved to an absolute time at write time
  (see the alternative below), never derived.

### No format change

Reminders are the third derived index over text, beside tags (`note_tag`) and search (`note_fts`):

- A derived `reminder` table, rebuilt on every write that touches the text — the body paths
  (`applySnapshot`, `applyTodoOp`) and both kinds' text, notes and todo items alike — plus a
  one-time backfill flag in `meta`, as `tags_indexed` already does.
- **No new op kind, no payload change, no server change, no migration.** Syncing the text is
  syncing the reminder.
- Editing `@remind[…]` out removes the reminder on every device in the same op, so dismissal needs
  no state of its own. The version tree keeps the old text.

### Dismissal

Removing the block from the body (`note_snapshot`) or the item text (`todo_item`) is the dismissal
action — an ordinary edit.

- Chosen over a **local flag**: that would fire the same reminder once per device and re-show it on
  the next one.
- Chosen over a **synced done-flag keyed to a reminder id**: it adds an op kind and a second source
  of truth, and an old client removing the text could not emit it, so a reminder could outlive its
  text.
- Two devices dismissing at once converge: both edits drop the block, last writer wins, same result.

### Surfacing

A query for `due <= now` over the derived table, shown somewhere in the app while it runs. No push
and no OS notification: an iOS PWA has none reliable, so a reminder is checked on open and fires
late on a wrong clock, never wrong. *Where* it shows — a search section, a list indicator, a popup —
is undecided and deliberately not constrained by the data model.

### Alternative not taken: a `reminder` op kind

If relative syntax is ever wanted, the due time must be frozen when it is written, and pure
derivation cannot. That is a new op kind beside `note_snapshot`, payload `{id, due, …}`, which old
clients skip and a repair re-pulls — no migration either way. Its cost is the second source of
truth described above, which is why it is not chosen while absolute syntax works.

### Still open

- A reminder's identity for display and dedupe when the same text appears twice.
- The removal gesture in the editor and in a todo row, and how a due reminder is drawn.
- Whether dismissing the last content of a note should be allowed to leave an empty note.

## Future op kinds

Beside the three kinds that exist, two are designed but not built. Both slot in without a migration:
an old client skips an unknown kind and re-applies it after an upgrade or a repair.

- `note_chunked` — a body as a manifest of content-addressed chunks (below), for bodies too large
  to keep sending whole.
- `checkpoint` — materialised state up to a `server_seq`, for fast fresh-device bootstrap. Only
  worth it once a real account is large enough that replaying the log is the bottleneck; the pull
  page size is the lever before that.

Not `note_patch`: a stored diff makes every future reader depend on one diff implementation.

## Chunked bodies: decided, not built

Deferred until measured growth says so (`PLAN.md`): months of real use, then the two numbers —
`navigator.storage.estimate()` locally and "X of Y MB used" in the sync panel.

- A new kind `note_chunked` beside `note_snapshot`, which stays for tiny bodies and whenever the
  chunked payload is not smaller. Never a payload change to `note_snapshot`: an old client knows that
  kind, would read `body` as `undefined`, and skipping unknown kinds cannot save it.
- Payload `{version_id, parent_version_id, chunks[], blobs{hash: text}}`. `chunks` is the complete,
  ordered manifest of that version's body; `blobs` carries only chunks not already in the parent's
  manifest. Complete manifest plus sparse blobs is what keeps the log self-describing — any version
  rebuilds from its own ancestry, so another implementation may skip the store and walk the chain
  instead. Sending only the changed *slots* would put a reading algorithm back in the code path,
  which is what rules out `note_patch`.
- Local materialisation: `chunk(hash, text)` and `version_chunk(version_id, ord, hash)`, both
  rebuildable; `version.body` retires and `versionBody` becomes one ordered join. The store is an
  index, not the truth.
- Wire dedupe reaches no further than the note's own ancestry; the local store still dedupes across
  all notes, which is where the storage win is. Global wire dedupe saves little and lets one lost op
  break versions in other notes.
- Keyframes: every ~20 versions of a note, and at any child of a fork, `blobs` carries the whole
  manifest, so a hole costs at most 20 versions of one note.
- The hash is frozen forever (manifests reference it). The chunker is not: a different one costs
  dedupe, never correctness.

### Shrinking the server log

Chunking cannot shrink what the server already holds. The log is append-only and the service cannot
tell a redundant op from a needed one, so old full-body ops stay and every fresh device re-pulls them
fat. A device can compact retroactively — rewrite old `op.payload` into manifests, dedupe the texts,
same op ids, nothing re-pushed — which is why shipping the writer early is worth it. Shrinking the
server log needs its own decision: a prune with a client-declared watermark (which rewrites D6,
bootstrap and eviction recovery), or a rebase onto a new account, which is what export/import would
make safe. Neither is planned.

A diff view needs none of this: it is a function of two bodies, both available today.

## Crypto agility

The sealed blob carries no scheme tag, and never needs one shipped ahead of time: the blob is pure
base64 and `.` is not in that alphabet, so a later scheme tags itself (`v2.`), anything untagged is
the current scheme, and the reader tries the tag first and falls back — no legacy blob can be
mistaken for a tagged one.

- A scheme change is client code only: the local log is plaintext and the server stores the blob
  opaque.
- **Rotation never happens in place.** The server dedupes on the op id, so a re-sealed op pushed
  under its old id is ignored, and under fresh ids it doubles stored bytes and history rows while
  the old blobs stay for ever. The clean rotation is a new account — unlink → link re-seals the
  whole rewound log — or export/import; both exist.
- The enrolment probe refuses a key whose first eight ops all fail to open. Once one account can
  hold two schemes, that probe must try both before it refuses.

## Envelope signing

A token holder who is not the user can read envelope metadata and can waste the account's cap and
pull budget by pushing garbage that fails to authenticate. Signing the envelope with a per-device key
derived from the root would close that waste as well. It is a phase 4 option, not something the log
needs today.

## Token revocation and multiple tokens

One token per account today, shared by its devices. Revocation, and more than one token per account,
are a later feature; the server already stores the token as a hash, so nothing about the shape blocks
it.

## At-rest encryption

Local data (OPFS) is unencrypted; only the server copy is. Whether to rely on device encryption or
add a passphrase to unlock OPFS is an open question.

## Conflict resolution state

`"mark conflict resolved"` cannot be derived from the version tree, so it needs stored state when
that UI is built — a new op kind, or a client-only flag. Open.

## Rate limits and the storage cap

The rate limits and the 500 MB cap are first guesses; tune them against real sync volume.

## Vim mode

A possible later addition to the note editor (the editor is behind one component, so it is a local
change). CodeMirror was chosen partly with this in mind.

## OPFS write durability

The `opfs` VFS can lose the last write if the page reloads within tens of milliseconds of it. If it
ever bites in practice, the fix is to flush at `pagehide` inside the worker — close and reopen the
connection, or hold the unload for a settle delay. Not done: it costs a DB lifecycle change for a
window no user hits on purpose, and it should be measured again against the real worker first.
