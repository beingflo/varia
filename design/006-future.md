# Future features

**Nothing here is decided, implemented or scheduled.** These are planned, decided-but-not-built or
merely possible directions, kept out of the numbered docs because those describe what exists. A
feature moves out of this file into the matching doc once it ships. `PLAN.md` is still the roadmap;
this file is the design-level detail behind it.

## Future op kinds

Beside the two kinds that exist (`note_snapshot`, `note_delta`), one is designed but not built. It slots in without a migration: an
old client skips an unknown kind and re-applies it after an upgrade or a repair.

- `checkpoint` — materialised state up to a `server_seq`, for fast fresh-device bootstrap. Only
  worth it once a real account passes roughly 5k ops and replaying the log is the bottleneck; the
  pull page size is the lever before that.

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
