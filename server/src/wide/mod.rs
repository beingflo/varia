//! Wide events: JSON objects buffered and sent to Acta.
//!
//! The only event the server emits is the daily `account_stats` (see
//! `run_daily_stats`): every account's stored op count and bytes plus the
//! totals, through `Event`/`Sink`. The request path emits nothing.
//!
//! **No note content ever enters an event.** The server stores only ciphertext,
//! and the stats event carries counts and byte sizes, never a body or payload.

pub(crate) mod event;
mod sink;

pub use event::Event;
pub use sink::{Exporter, Sink};
