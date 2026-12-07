# Sync

The server is an authenticated, ordered, encrypted op log. It has no note tables, no search, no
migrations of the data model, and no ability to read anything a human wrote. Its own two tables do
get migrated on open — see `005-service.md`. Each rule is an acceptance criterion, numbered
`SYNC-NNN` (continuing from `004-client.md`); a test that verifies one cites the id in its name.

## Accounts

- **SYNC-015** `POST /api/signup` creates a `user` and returns a token; registration is open, guarded
  by an IP rate limit (1/min) and a storage cap.
- **SYNC-016** _(manual: key handling, verified on device)_ The token is a random 32-byte value shown once, stored server-side as a SHA-256 hash,
  and used as a bearer credential on every sync call; one token per account, shared by its devices.
- **SYNC-017** Server tables are `user(id, token_hash, created)` and
  `op(owner, server_seq, op_id, device, kind, note_id, created, ciphertext)` with a unique
  `(owner, op_id)`, which is what makes a retried push harmless.
- **SYNC-018** Enrolment strips whitespace and lowercases the token before it is used, because a
  phone paste capitalises the first character and share sheets add spaces and newlines.
- **SYNC-019** A 401 says which 401 it was (`missing_token` vs `unknown_token`); the server logs the
  hash's first six hex characters and the panel shows the same six next to the endpoint.
- **SYNC-020** _(structural: the architecture is the evidence)_ A local database has no owner column; attribution only exists once ops reach the
  server.

## Keys

- **SYNC-021** The root key never leaves the device; `HKDF-SHA256(root, info="varia/op")` gives the
  AES-256-GCM key, and keys are imported non-extractable so the key itself cannot be exfiltrated.
- **SYNC-022** `getRandomValues(32)` produces the root key; it exists in memory only while the signup
  screen shows it and is never written anywhere.
- **SYNC-023** The account is two strings, never combined: the token (64 hex characters, identifies
  the account) and the key (32 bytes as 52 base32 characters, decrypts the log).
- **SYNC-024** The panel shows both once at signup, with a download of the pair and a warning that the
  key is unrecoverable; afterwards it shows the token only.
- **SYNC-025** _(manual: key handling, verified on device)_ The root exists in memory only while signup shows it, so losing the key loses the
  server copy of every note — there is no reset and no server-side recovery.

## Wire format

- **SYNC-026** An op travels as `{id, device, kind, note_id, created, ciphertext}`; the payload is
  `JSON → gzip → AES-256-GCM` with a random 12-byte nonce prepended, and `lamport` lives inside the
  encrypted payload.

## Endpoints

```
POST /api/signup   {}                          → {token}
POST /api/sync     {device, cursor, ops[]}     → {ops[], cursor, accepted, more, usage_bytes, cap_bytes}
```

- **SYNC-027** `/api/sync` pushes and pulls in one request; push is best-effort per op, duplicates are
  ignored, ordering is the server's `server_seq`, and `accepted` says how many of the request's ops
  (in order) the account now holds.
- **SYNC-028** Pull returns ops with `server_seq > cursor`, at most 2000 ops or 8 MB, with
  `more: true` when the client should immediately request again.
- **SYNC-029** A token holder who is not the user can read envelope metadata only; a forged
  ciphertext fails to authenticate on the client and is skipped, and no delete endpoint exists.
- **SYNC-030** A full account never errors: it accepts the prefix that fits (duplicates always count
  as accepted) and the pull in the same response always happens.

## Limits

- **SYNC-031** op ≤ 4 MB, request ≤ 16 MB, at most 2,048 ops per request (the client batches at most
  500).
- **SYNC-032** 500 MB of stored ciphertext per account, counted as `sum(length(ciphertext))`.
- **SYNC-033** `/api/sync` is a token bucket, burst 10, refill 30/min.
- **SYNC-034** `/api/signup` is 1/min per IP.

## When it runs

- **SYNC-035** Push immediately after a local write (a burst coalesces into at most one follow-up per
  round trip), pull on app start and on foreground, flush on `visibilitychange → hidden`, plus a 60 s
  timer while visible.
- **SYNC-036** Every trigger is best-effort: failure is silent and retried with backoff, and the UI
  carries the state ("synced", "3 changes pending", "never synced").
- **SYNC-037** `onLocalWrite` (a write this tab made) schedules the next push; `onChange` (any change,
  a pulled page included) tells views to re-read; remote applies notify the second only.
- **SYNC-038** The account (token plus the non-extractable AES key) lives in IndexedDB, the only place
  a CryptoKey can be stored without exporting it; the root key is never written.

## Implementation notes

- **SYNC-039** The outbox is the op log itself: `op.pushed` is the queue flag on both written and
  pulled ops (`pushed = 1` for pulled), `markPushed` runs only after the server answered and only for
  the prefix it reports (`accepted`), and a failed push leaves everything pending.
- **SYNC-040** The outbox is pushed in insert order, not wall-clock order, so a clock stepped
  backwards cannot push a child before its parent.
- **SYNC-041** An op that cannot be opened or applied is quarantined in `skipped_op` while the cursor
  advances, so one bad op cannot pin the account; re-pulling clears each entry only when that op
  decrypts and applies, and a delta and its parent in one page apply in order inside the page's one
  transaction.
- **SYNC-042** A write over ~4.5 MB of payload is refused at the write, and an oversized op already in
  the log is counted, left pending and shown, never dropped and never allowed to pin the ops behind
  it; pushes are batched by bytes.
- **SYNC-043** A pulled page is decrypted in parallel and applied in one transaction.
- **SYNC-044** At most five push/pull rounds per call, so a large backlog drains over several syncs.
- **SYNC-045** The local lamport clock is raised to the remote one when an op is applied.

## The cursor can be wrong, so it is never trusted alone

- **SYNC-046** Applied and advanced together: a page and the cursor it stands for are written in one
  worker call and one transaction (`applyRemotePage`), so a crash cannot leave the cursor ahead of the
  ops.
- **SYNC-047** Bound to its account: the cursor is stored with a non-secret fingerprint of the token
  (`accountTag`), and a cursor from another account reads as `0`, so a lost keystore or a different
  bucket self-heals instead of skipping history.
- **SYNC-048** Compared with the server's head: if the response's `head` is below our cursor the server
  has lost ops, so the client rewinds the outbox, re-pushes its whole log, and pulls from zero.
- **SYNC-049** A push never skips what it did not see: the pull floor skips a request's own writes only
  when `cursor >= base`.
- **SYNC-050** `re-pull the log` in the sync panel forgets the cursor for the account and keeps every
  op, quarantine entry and pushed flag; the next sync walks the whole log again.

## Two histories, one account

- **SYNC-051** Linking a device that already has notes is a merge, not an upload: enrolment rewinds
  the outbox (`pushed = 0`, cursor `0`), so the whole local log goes up and the whole account log comes
  down, and both devices end with the union ordered by `(lamport, device)`.
- **SYNC-052** Before the first push, enrolment asks the account for one page and checks the key
  against a few ops; a wrong key refuses the join, because the id dedupe would otherwise keep the
  garbage forever.
- **SYNC-053** Account switches (link, unlink, re-pull) wait for a sync already in flight, and every
  trigger re-reads the keystore, so a switch in one tab is picked up by the others.
- **SYNC-054** Different items never conflict: item ids are random and minted per device, and a
  check-off is a version of the item alone, so two independent changes touch disjoint notes.
- **SYNC-055** The same note only exists on both sides if the database was cloned; edits then meet as
  whole heads under last-writer-wins decided by lamport (not wall clock), both devices converge, and
  the losing version survives in the tree.
- **SYNC-056** Only ops new to the account are stored: the server dedupes on the op id, so a history
  already up there is re-pushed harmlessly and its `pushed` flags go back to 1.

## Conflict

- **SYNC-057** When a pull lands a note whose server head is not an ancestor of the local head, both
  branches stay in the log and the note shows the head with the highest `(lamport, device)` — body and
  container both; `writeBodyVersion` only overwrites when the op beats its head stamp, and `heads()`
  reports every leaf, so every device materialises the same tree.
- **SYNC-058** There is no resolve action and no "seen" state: the version tree shows the fork, the
  user reads either branch and resolves it by editing, which writes a new snapshot and leaves the
  other branch in the tree. Wall clocks never decide anything.
- **SYNC-059** A check-off of an item never bumps the container's own timestamp; an item change is a
  version of the item.
