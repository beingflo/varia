use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use varia::{AppState, BackupOptions, Config, Exporter, Store, router, run_daily_stats};

#[tokio::main]
async fn main() {
    // Loopback unless exposure is asked for in so many words: plaintext HTTP plus a trusted
    // X-Forwarded-For are only safe behind the reverse proxy on the host.
    let addr: SocketAddr =
        std::env::var("VARIA_ADDR").unwrap_or_else(|_| "127.0.0.1:8080".into()).parse().expect("VARIA_ADDR");
    let db = std::env::var("VARIA_DB").unwrap_or_else(|_| "/data/varia.sqlite".into());
    let ui = std::env::var("VARIA_UI_DIR").ok().map(PathBuf::from);

    // Read before anything is served, so a backup misconfiguration fails the start rather than
    // quietly running with no archive. The identity that reads it back is not on this host.
    let backup = BackupOptions::from_env().expect("invalid backup configuration");

    // `varia restore [--force]`: decrypt the newest archive object into VARIA_DB. Run with the
    // service stopped; a restore is not a hot operation.
    if std::env::args().nth(1).as_deref() == Some("restore") {
        let force = std::env::args().any(|arg| arg == "--force");
        if let Err(err) = varia::restore(&PathBuf::from(&db), &backup, force).await {
            eprintln!("restore failed: {err}");
            std::process::exit(1);
        }
        return;
    }

    let store = Store::open(&db).expect("cannot open the database");
    let state = Arc::new(AppState::new(store, Config::default()));

    // Start the wide-event exporter before anything is served. A bad ACTA_*
    // setting disables export with a log line rather than failing the start.
    let exporter = match Exporter::from_env() {
        Ok(exporter) => exporter,
        Err(error) => {
            eprintln!("wide: {error}");
            eprintln!("wide: request event export is disabled");
            None
        }
    };
    let app = router(state.clone(), ui, exporter.as_ref().map(Exporter::sink));

    if backup.enabled {
        tokio::spawn(varia::run(PathBuf::from(&db), backup));
    }
    if let Some(exporter) = &exporter {
        tokio::spawn(run_daily_stats(state, exporter.sink()));
    }

    let listener = tokio::net::TcpListener::bind(addr).await.expect("cannot bind");
    eprintln!("varia listening on {addr}");
    // Ctrl-C in dev, SIGTERM from `systemctl stop`: both stop accepting requests and let the
    // Store drop, which checkpoints the WAL on close. Without the SIGTERM arm the process is
    // killed by default action, exit 143, and systemd marks the unit failed on every stop.
    let shutdown = async {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("cannot install the SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    };
    let served = axum::serve(listener, app).with_graceful_shutdown(shutdown).await;
    // Flush the event queue even if the server itself stopped with an error.
    if let Some(exporter) = exporter {
        exporter.shutdown().await;
    }
    served.expect("server failed");
}
