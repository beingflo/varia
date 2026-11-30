// The service is one binary: the API, and the built UI from the same origin so COOP/COEP and the
// sync endpoint line up.
mod app;
mod backup;
mod limits;
mod store;
mod wide;

pub use app::{AppState, Config, router, run_daily_stats};
pub use backup::{BackupOptions, restore, run};
pub use store::Store;
pub use wide::{Exporter, Sink};
