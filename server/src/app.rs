// Routes: signup, one sync endpoint, health, and the bundled UI. No admin surface on purpose.
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::time::MissedTickBehavior;
use tower_http::catch_panic::CatchPanicLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::set_header::SetResponseHeaderLayer;

use crate::limits::Limiter;
use crate::store::{NewOp, Store};
use crate::wide::{self, Sink};

pub struct Config {
    pub cap_bytes: i64,
    pub pull_limit: usize,
    pub max_op_bytes: usize,
    pub max_request_bytes: usize,
    /// Ops accepted per request. A real client batches at most 500; a bigger push is a hostile
    /// or broken one, and the per-op work is not something a single request should unbounded.
    pub max_ops: usize,
    pub sync_burst: f64,
    pub sync_per_min: f64,
    pub signup_per_min: f64,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            cap_bytes: 500 * 1024 * 1024,
            pull_limit: 2000,
            max_op_bytes: 4 * 1024 * 1024,
            max_request_bytes: 16 * 1024 * 1024,
            max_ops: 2048,
            sync_burst: 10.0,
            sync_per_min: 30.0,
            signup_per_min: 1.0,
        }
    }
}

pub struct AppState {
    pub store: Store,
    pub cfg: Config,
    sync: Limiter,
    signup: Limiter,
}

impl AppState {
    pub fn new(store: Store, cfg: Config) -> Self {
        let sync = Limiter::new(cfg.sync_burst, cfg.sync_per_min);
        let signup = Limiter::new(1.0, cfg.signup_per_min);
        Self { store, cfg, sync, signup }
    }
}

pub fn router(state: Arc<AppState>, ui_dir: Option<PathBuf>, sink: Option<Sink>) -> Router {
    let api = Router::new().route("/signup", post(signup)).route("/sync", post(sync));
    let mut app = Router::new().route("/healthz", get(|| async { "ok" })).nest("/api", api);
    if let Some(dir) = ui_dir {
        // SPA fallback: a deep link like /note/<id> must serve the shell, not a 404.
        let index = dir.join("index.html");
        app = app.fallback_service(ServeDir::new(dir).fallback(ServeFile::new(index)));
    }
    let isolation = [
        ("cross-origin-opener-policy", "same-origin"),
        ("cross-origin-embedder-policy", "require-corp"),
        ("cross-origin-resource-policy", "same-origin"),
    ];
    let limit = state.cfg.max_request_bytes;
    let mut app = app.with_state(state).layer(DefaultBodyLimit::max(limit));
    for (name, value) in isolation {
        app = app.layer(SetResponseHeaderLayer::overriding(
            header::HeaderName::from_static(name),
            HeaderValue::from_static(value),
        ));
    }
    let mut app = app.layer(middleware::from_fn(cache_static));
    // Outermost, so a panicking API handler is caught while its event is still in
    // scope. `wide::middleware` itself no-ops outside `/api/`, so the SPA and its
    // assets are never observed.
    if let Some(sink) = sink {
        app = app
            .layer(CatchPanicLayer::custom(wide::panic_response))
            .layer(middleware::from_fn_with_state(sink, wide::middleware));
    }
    app
}

/// Emit one account-stats event now, then daily. Only spawned when export is
/// on, so a deployment without Acta never pays for the query.
pub async fn run_daily_stats(state: Arc<AppState>, sink: Sink) {
    let mut ticker = tokio::time::interval(Duration::from_secs(24 * 60 * 60));
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        ticker.tick().await; // the first tick fires immediately
        match state.store.account_stats() {
            Ok(stats) => {
                let event = wide::Event::new(sink.source());
                event.add("kind", "account_stats");
                event.add("accounts", stats.accounts);
                event.add("ops", stats.ops);
                event.add("bytes", stats.bytes);
                event.add("per_account", stats.per_account);
                sink.send(event);
            }
            Err(err) => eprintln!("wide: account stats failed: {err}"),
        }
    }
}

/// Content-addressed bundles never change under a url, so cache them for good: that also puts the
/// sqlite wasm and the workers in the HTTP cache, and an installed PWA can boot them offline even
/// when its service worker does not intercept a worker's own fetches. The shell keeps whatever the
/// static server gives it, so an update still lands.
async fn cache_static(req: Request, next: Next) -> Response {
    let asset = req.uri().path().starts_with("/assets/");
    let mut response = next.run(req).await;
    if asset {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
    }
    response
}

// ---------------------------------------------------------------- accounts

#[derive(Serialize)]
struct SignupResponse {
    token: String,
}

async fn signup(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Result<Json<SignupResponse>, ApiError> {
    if let Err(wait) = state.signup.check(&client_ip(&headers)) {
        return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited").retry_after(wait));
    }
    let token = state.store.signup()?;
    wide::add("account", state.store.token_prefix(&token));
    Ok(Json(SignupResponse { token }))
}

// ---------------------------------------------------------------- sync

#[derive(Deserialize)]
struct SyncRequest {
    #[serde(default)]
    cursor: i64,
    #[serde(default)]
    ops: Vec<WireOp>,
}

#[derive(Deserialize)]
struct WireOp {
    /// Random op id from the client; the server only uses it to ignore duplicates.
    id: String,
    device: String,
    kind: String,
    note_id: String,
    created: i64,
    /// JSON → gzip → AES-GCM, base64 for the wire: the server never looks inside.
    ciphertext: String,
}

#[derive(Serialize)]
struct SyncResponse {
    ops: Vec<PulledOp>,
    cursor: i64,
    /// Highest sequence in the account. Below a client's cursor, that client must rewind.
    head: i64,
    /// How many of the request's ops the account now holds, in request order.
    accepted: usize,
    more: bool,
    usage_bytes: i64,
    cap_bytes: i64,
}

#[derive(Serialize)]
struct PulledOp {
    server_seq: i64,
    id: String,
    device: String,
    kind: String,
    note_id: String,
    created: i64,
    ciphertext: String,
}

async fn sync(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(request): Json<SyncRequest>,
) -> Result<Json<SyncResponse>, ApiError> {
    let token = bearer(&headers)?;
    wide::add("account", state.store.token_prefix(&token));
    if let Err(wait) = state.sync.check(&token) {
        return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited").retry_after(wait));
    }
    let owner = match state.store.owner_for(&token)? {
        Some(owner) => owner,
        None => {
            // Which 401 this is decides what to do next: a mistyped token, a token from another
            // server, or a database that was recreated. The hash prefix matches what the client
            // panel shows, so the two logs can be lined up without either side seeing the token.
            let unknown = state.store.describe_unknown(&token)?;
            wide::add("unknown_token", true);
            eprintln!(
                "unknown token {}…: {} account(s) on this server",
                unknown.hash_prefix, unknown.accounts
            );
            return Err(ApiError::new(StatusCode::UNAUTHORIZED, "unknown_token"));
        }
    };
    wide::add("ops_in", request.ops.len());
    wide::add("cursor_in", request.cursor);
    if request.ops.len() > state.cfg.max_ops {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "too_many_ops"));
    }

    let mut incoming = Vec::with_capacity(request.ops.len());
    let mut payloads: Vec<Bytes> = Vec::with_capacity(request.ops.len());
    for op in &request.ops {
        check_label("id", &op.id, 64)?;
        check_label("device", &op.device, 64)?;
        // `note_id` is empty on an account-scoped kind (a future `checkpoint`): allow it, and keep
        // the length and control-char bounds for the kinds that do name a note.
        if !op.note_id.is_empty() {
            check_label("note_id", &op.note_id, 64)?;
        }
        check_label("kind", &op.kind, 32)?;
        if op.created <= 0 {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "bad_op"));
        }
        let payload = B64.decode(&op.ciphertext).map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "bad_op"))?;
        // 12-byte nonce plus a 16-byte GCM tag is the smallest payload that can be real.
        if payload.len() < 28 || payload.len() > state.cfg.max_op_bytes {
            return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "op_too_large"));
        }
        payloads.push(Bytes::from(payload));
    }
    for (op, payload) in request.ops.iter().zip(&payloads) {
        incoming.push(NewOp {
            id: &op.id,
            device: &op.device,
            kind: &op.kind,
            note_id: &op.note_id,
            created: op.created,
            ciphertext: payload,
        });
    }

    // A full account accepts a prefix of the push — never the whole request — and the pull below
    // always happens, so a device with pending writes can still receive everything.
    let pushed = state.store.push(&owner, &incoming, state.cfg.cap_bytes)?;
    wide::add("ops_accepted", pushed.accepted);

    // Pull what the client is missing. Always allowed, even over the cap.
    let limit = state.cfg.pull_limit;
    // Do not hand back what this very request just wrote — but only when the client was already
    // caught up before pushing. A client that was behind (two devices writing while offline) has
    // unseen ops in between: jumping the floor to its own last sequence would hide them for good,
    // because the cursor it stores afterwards sits above them.
    let floor = if request.cursor >= pushed.base {
        request.cursor.max(pushed.written)
    } else {
        request.cursor.max(0)
    };
    let mut ops = state.store.pull(&owner, floor, limit + 1)?;
    let more = ops.len() > limit;
    ops.truncate(limit);
    let cursor = ops.last().map(|op| op.server_seq).unwrap_or(floor);
    let usage = state.store.usage(&owner)?;
    wide::add("ops_out", ops.len());
    wide::add("cursor_out", cursor);
    wide::add("more", more);
    wide::add("usage_bytes", usage);
    // A poll with nothing to push or pull is not worth an event. Errors never
    // reach this point, so a 401/429 is still exported.
    if request.ops.is_empty() && ops.is_empty() {
        wide::suppress();
    }

    let response = SyncResponse {
        ops: ops
            .into_iter()
            .map(|op| PulledOp {
                server_seq: op.server_seq,
                id: op.id,
                device: op.device,
                kind: op.kind,
                note_id: op.note_id,
                created: op.created,
                ciphertext: B64.encode(op.ciphertext),
            })
            .collect(),
        cursor,
        head: state.store.head(&owner)?,
        more,
        usage_bytes: usage,
        cap_bytes: state.cfg.cap_bytes,
        accepted: pushed.accepted,
    };
    Ok(Json(response))
}

fn check_label(field: &'static str, value: &str, max: usize) -> Result<(), ApiError> {
    if value.is_empty() || value.len() > max || value.chars().any(|c| c.is_control()) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, field));
    }
    Ok(())
}

fn bearer(headers: &HeaderMap) -> Result<String, ApiError> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::to_owned)
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "missing_token"))
}

/// Rate limiting key. The service is published on loopback behind Caddy, which sets the header, so
/// nothing off-host can forge it.
fn client_ip(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "direct".to_owned())
}

// ---------------------------------------------------------------- errors

/// Boring on purpose: a status and a machine-readable code, never a detail an attacker can use.
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    retry_after: Option<u64>,
}

impl ApiError {
    fn new(status: StatusCode, code: &'static str) -> Self {
        Self { status, code, retry_after: None }
    }


    fn retry_after(mut self, seconds: u64) -> Self {
        self.retry_after = Some(seconds.max(1));
        self
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(err: rusqlite::Error) -> Self {
        eprintln!("storage error: {err}");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "storage")
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        wide::add("error_code", self.code);
        if let Some(seconds) = self.retry_after {
            wide::add("retry_after", seconds);
        }
        let mut response = (self.status, Json(json!({ "error": self.code }))).into_response();
        if let Some(seconds) = self.retry_after {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(seconds as u32));
        }
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request as HttpRequest;
    use tower::ServiceExt;

    #[tokio::test]
    async fn api_calls_emit_wide_events_with_api_fields() {
        let sink = crate::wide::test_sink(16);
        let state = Arc::new(AppState::new(Store::open_in_memory().unwrap(), Config::default()));
        let app = router(state, None, Some(sink.clone()));

        let signup = app
            .clone()
            .oneshot(
                HttpRequest::post("/api/signup")
                    .header("x-forwarded-for", "10.1.1.1")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(signup.status(), StatusCode::OK);

        let denied = app
            .oneshot(
                HttpRequest::post("/api/sync")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);

        let events = sink.take_events();
        assert_eq!(events.len(), 2);

        let signup = events.iter().find(|event| event.data["path"] == "/api/signup").unwrap();
        assert_eq!(signup.data["method"], "POST");
        assert_eq!(signup.data["status"], 200);
        assert_eq!(signup.data["account"].as_str().unwrap().len(), 6);
        assert!(signup.data["latency_ns"].as_i64().unwrap() >= 0);

        let denied = events.iter().find(|event| event.data["path"] == "/api/sync").unwrap();
        assert_eq!(denied.data["status"], 401);
        assert_eq!(denied.data["error_code"], "missing_token");
    }

    #[tokio::test]
    async fn hashed_bundles_are_immutable_but_the_shell_is_left_alone() {
        let app = Router::new()
            .route("/assets/x.js", get(|| async { "js" }))
            .route("/index.html", get(|| async { "html" }))
            .layer(middleware::from_fn(cache_static));

        let asset = app
            .clone()
            .oneshot(HttpRequest::builder().uri("/assets/x.js").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(asset.headers()[header::CACHE_CONTROL], "public, max-age=31536000, immutable");

        let shell = app
            .oneshot(HttpRequest::builder().uri("/index.html").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert!(shell.headers().get(header::CACHE_CONTROL).is_none());
    }
}
