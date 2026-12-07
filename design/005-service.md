# Service

One Rust binary: axum serving `/api/*` and the built frontend from the same origin. Because it
stores only ciphertext, its job is little more than an ordered log with authentication. Each rule is
an acceptance criterion, numbered `SVC-NNN`; a test that verifies one cites the id (a `/// SVC-NNN`
doc comment on the Rust test — function names cannot carry brackets).

## Routes

```
POST /api/signup   {}                        → {token}
POST /api/sync     {device, cursor, ops[]}   → {ops[], cursor, accepted, more, usage, cap}
GET  /*                                      → ui/dist (SPA fallback)
```

- **SVC-001** `POST /api/signup` creates an account and returns a token.
- **SVC-002** `POST /api/sync` pushes and pulls in one request.
- **SVC-003** `GET /*` serves the built frontend with an SPA fallback.
- **SVC-004** _(structural: the architecture is the evidence)_ There is no admin UI, no user listing and no search endpoint; anything else the client
  needs is a local query.
- **SVC-005** `/healthz` is unauthenticated and open.

## Storage

One SQLite file in WAL mode on a volume:

```
user(id, token_hash, created)
op(owner, server_seq INTEGER PK, op_id, device, kind, note_id, created, ciphertext BLOB,
   UNIQUE(owner, op_id))
```

- **SVC-006** `server_seq` is a per-owner monotonic counter assigned on insert, and the unique
  `(owner, op_id)` makes retries idempotent; identity is the op id, never the device.
- **SVC-007** Pulling is `WHERE owner = ? AND server_seq > ? ORDER BY server_seq LIMIT 500`.
- **SVC-008** Every response also reports `head`, the owner's highest `server_seq`, so a client can
  notice the log is shorter than what it already pulled.
- **SVC-009** _(structural: the architecture is the evidence)_ Schema changes migrate in place: `PRAGMA user_version` is 1, version 0 is migrated
  transactionally, existing users and ciphertext are preserved, and a newer or unrecognisable shape
  fails startup without a delete-or-reset path.
- **SVC-010** _(structural: the architecture is the evidence)_ A push the table refuses is not counted as accepted, so the client cannot mark it
  pushed and lose it.
- **SVC-011** _(structural: the architecture is the evidence)_ `rusqlite` with the `bundled` feature (no FTS5; search is client-side), WAL, short
  statement timeouts, and one connection behind a mutex for reads and writes.

## Limits and abuse

- **SVC-012** A token bucket per token on `/api/sync` (burst 10, refill 30/min) and per IP on
  `/api/signup` (1/min), held in memory (a restart empties it).
- **SVC-013** Storage cap 500 MB per account, checked at push time against
  `sum(length(ciphertext))`; over the cap the push accepts a prefix (duplicates always count as
  accepted) and the pull still happens.
- **SVC-014** Per-op and per-request size ceilings are enforced before the body is buffered, and at
  most 2,048 ops per request.
- **SVC-015** _(manual: deployment/ops, checked at release)_ TLS only, behind Caddy; nothing may leak note content into logs, and no op body is ever
  logged at any level.
- **SVC-016** _(manual: deployment/ops, checked at release)_ The binary binds `127.0.0.1` unless `VARIA_ADDR` says otherwise; loopback plus Caddy is
  the supported posture.

## Observability

- **SVC-017** Every `/api/*` call emits one wide event (a JSON object pushed to Acta); the SPA and its
  assets are not observed.
- **SVC-018** A clean `/api/sync` poll with no ops in or out is suppressed; a 401 or 429 is always
  exported.
- **SVC-019** _(structural: the architecture is the evidence)_ An event's `account` is the first six hex characters of the token's SHA-256, never the
  token — the same label the client panel shows.
- **SVC-020** _(structural: the architecture is the evidence)_ No note content ever enters an event: the server holds only ciphertext and the field
  allowlist has no body, payload or header dump.
- **SVC-021** _(structural: the architecture is the evidence)_ A daily `account_stats` event carries every account's stored op count and bytes plus
  the totals.
- **SVC-022** _(structural: the architecture is the evidence)_ Export is off unless `ACTA_URL` is set.

## Operations

- **SVC-023** _(manual: deployment/ops, checked at release)_ Resetting the server is stop, remove the volume, start; each device then needs unlink
  this device before signing up again.
- **SVC-024** _(manual: deployment/ops, checked at release)_ `mise run deploy` builds and ships the image, installs the quadlet unit, restarts it,
  and checks that the container is running, `127.0.0.1:$VARIA_PORT/healthz` answers, and
  `https://$VARIA_DOMAIN/` carries the shell and its assets.
- **SVC-025** _(manual: deployment/ops, checked at release)_ `mise run dev` runs both dev servers with job control; the service listens on
  `127.0.0.1:8099` and writes `.varia-dev.sqlite`.
- **SVC-026** _(manual: deployment/ops, checked at release)_ `www.varia.page` redirects to `varia.page`, because OPFS is per origin and a second
  hostname would be a second, empty notebook.

## Backup

- **SVC-027** _(manual: deployment/ops, checked at release)_ The service uploads a daily snapshot of the whole SQLite file to an S3-compatible
  bucket when `VARIA_BACKUP=on` (which the deploy sets exactly when `VARIA_S3_BUCKET` is).
- **SVC-028** _(manual: deployment/ops, checked at release)_ `VACUUM INTO` takes a consistent standalone copy from a second connection, so the sync
  path's mutex is never held; the copy is encrypted to an age recipient before it leaves the host and
  the plaintext snapshot is deleted after every pass.
- **SVC-029** _(manual: deployment/ops, checked at release)_ The bucket holds a ring of `VARIA_BACKUP_SLOTS` objects (default 7 daily); each pass
  fills the first empty slot, then overwrites the oldest by `last-modified`, so a corruption noticed
  a day later still leaves an earlier copy.
- **SVC-030** _(manual: deployment/ops, checked at release)_ The age identity is only in 1Password, so the server can write the archive but not read
  it; restore is `mise run restore` plus `mise run deploy:seed` on a laptop.
- **SVC-031** _(manual: deployment/ops, checked at release)_ An error-free pass pings `VARIA_BACKUP_PING_URL` if one is configured.
- **SVC-032** Health is an unauthenticated `/healthz` and the backup's own log lines.

## Implementation notes

- **SVC-033** _(structural: the architecture is the evidence)_ One `Mutex<Connection>` for reads and writes, not a pool.
- **SVC-034** `server_seq` is `MAX + 1` per owner inside the push transaction, not a counter column;
  insert order is the sequence order and a retried push keeps its row.
- **SVC-035** A push does not return its own ops: the pull floor is the highest sequence that request
  wrote, so a client never re-receives what it just sent, even at cursor 0.
- **SVC-036** The signup rate limit is keyed on `X-Forwarded-For`, which only Caddy off-host sets.
- **SVC-037** Envelope checks run before anything is stored: labels (`id`, `device`, `note_id`,
  `kind`) non-empty, printable and bounded, `created > 0`, ciphertext 28 bytes to 4 MiB. A rejected
  request writes nothing.
- **SVC-038** Partial pushes are allowed up to the cap: the ops that fit are stored, the response
  answers `403 storage_cap`, and the client keeps the rest pending.

## Tests

- **SVC-039** _(manual: deployment/ops, checked at release)_ The server suite covers push/pull cursors, duplicate pushes, cap enforcement, rate
  limits, envelope validation, and one end-to-end test that signs up, pushes ops, pulls them back on
  a second device and replays them into a fresh client database (`server/tests/api.rs`).
