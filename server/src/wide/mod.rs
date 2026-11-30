//! Wide events: one JSON object per API call, buffered and sent to Acta.
//!
//! # Async context
//!
//! The current event lives in a [`tokio::task_local`], not a thread-local.
//! `middleware` runs the rest of the request inside that scope, so the event is
//! bound for every poll of the request future and restored when the future
//! yields. Two requests sharing a worker thread therefore never see each
//! other's event.
//!
//! `tokio::spawn` starts a new task with fresh task-local storage, exactly like
//! a new thread would. Code that needs the request event from a spawned task
//! must opt in and carry the handle along:
//!
//! ```ignore
//! let event = wide::current();
//! tokio::spawn(async move {
//!     if let Some(event) = event {
//!         event.scope(async { wide::add("background", true) }).await;
//!     }
//! });
//! ```
//!
//! # What an event contains
//!
//! The middleware adds `method`, `path`, `user_agent`, `request_bytes`,
//! `status`, `content_type`, `response_bytes` and `latency_ns`. The handlers add
//! the API-specific fields: `account` (the first six hex characters of the
//! token's SHA-256, the same label the client panel shows — never the token),
//! and on `/api/sync` `ops_in`, `ops_accepted`, `ops_out`, `cursor_in`,
//! `cursor_out`, `more` and `usage_bytes`. `ApiError` adds `error_code` and, for
//! a rate limit, `retry_after`.
//!
//! **No note content ever enters an event.** The server stores only ciphertext
//! and the field allowlist above has no body, payload or header dump in it.
//!
//! The event is closed when the response headers are ready. Work that has to be
//! part of the event must therefore finish before the handler returns; a
//! detached task that writes later is ignored. A handler can call
//! [`suppress`] for an uneventful request (a clean sync with no ops), and the
//! middleware then drops it instead of exporting.
//!
//! # Daily stats
//!
//! `Store::account_stats` is emitted once a day by `run_daily_stats` as a
//! single `kind: "account_stats"` event carrying every account plus the totals,
//! through the same `Event`/`Sink` used on the request path.

pub(crate) mod event;
mod request;
mod sink;

#[allow(unused_imports)] // the event handle API is for request-path code
pub use event::{Event, add, current, error, scope, suppress};
pub use request::{middleware, panic_response};
pub use sink::{Exporter, Sink};

#[cfg(test)]
pub(crate) use sink::test_sink;
