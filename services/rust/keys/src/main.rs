//! Bootstrap ONLY: telemetry, config, listeners, signals, and the shutdown
//! order. Everything else lives in the layers — see src/lib.rs and
//! docs/project-structure.md → "Rust service anatomy".
//!
//! Shutdown order: signal → health NOT_SERVING → keep serving for
//! SHUTDOWN_DELAY_MS → stop accepting → drain (DRAIN_TIMEOUT_MS) → stop the
//! ops listener → flush telemetry → exit 0 (src/server.rs).

use std::future::IntoFuture as _;
use std::process::ExitCode;

use keys::config::Config;
use keys::grpc::hardening::Hardening;
use keys::grpc::keys::KeysServiceImpl;
use keys::observability::{ops_router, Metrics, Telemetry};
use keys::server::{mutual_tls, serve, ServeOptions};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

fn main() -> ExitCode {
    // Before the runtime: the OTLP/HTTP exporter's blocking client must not
    // be built or dropped on a runtime thread.
    let telemetry = match Telemetry::init() {
        Ok(t) => t,
        Err(e) => {
            eprintln!("keys: telemetry failed to start: {e}");
            return ExitCode::FAILURE;
        }
    };
    // Fail fast on invalid env (mirrors the backend's Joi validation).
    let code = match Config::from_env() {
        Ok(config) => run(config),
        Err(e) => {
            tracing::error!(error = %e, "invalid configuration");
            ExitCode::FAILURE
        }
    };
    telemetry.shutdown();
    code
}

fn run(config: Config) -> ExitCode {
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(rt) => rt,
        Err(e) => {
            tracing::error!(error = %e, "tokio runtime failed to start");
            return ExitCode::FAILURE;
        }
    };
    runtime.block_on(async move {
        match serve_until_signal(config).await {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                tracing::error!(error = %e, "keys service failed");
                ExitCode::FAILURE
            }
        }
    })
}

async fn serve_until_signal(config: Config) -> Result<(), Box<dyn std::error::Error>> {
    let metrics = Metrics::new();
    let service = KeysServiceImpl::new(&config, metrics.clone());
    let tls = config.mtls_dir.as_deref().map(mutual_tls).transpose()?;
    let grpc = TcpListener::bind(("0.0.0.0", config.grpc_port)).await?;
    let ops = TcpListener::bind(("0.0.0.0", config.ops_port)).await?;
    tracing::info!(
        grpc_port = config.grpc_port,
        ops_port = config.ops_port,
        mutual_tls = tls.is_some(),
        kid = service.kid(),
        "keys service listening"
    );

    let shutdown = CancellationToken::new();
    tokio::spawn(shutdown_signal(shutdown.clone()));

    // The ops listener outlives the drain, so the last scrape sees it.
    let ops_stop = CancellationToken::new();
    let ops_server = tokio::spawn(
        axum::serve(ops, ops_router(metrics.clone(), shutdown.clone()))
            .with_graceful_shutdown(ops_stop.clone().cancelled_owned())
            .into_future(),
    );

    let options = ServeOptions {
        service_token: config.service_token.clone(),
        admin_token: config.admin_token.clone(),
        data_token: config.data_token.clone(),
        tls,
        hardening: Hardening::DEFAULT,
        shutdown_delay: config.shutdown_delay,
        drain_timeout: config.drain_timeout,
    };
    let drain = serve(service, grpc, metrics, options, shutdown).await?;

    ops_stop.cancel();
    if let Err(e) = ops_server.await? {
        tracing::warn!(error = %e, "ops listener stopped with an error");
    }
    tracing::info!(?drain, "keys service stopped");
    Ok(())
}

/// Fires `token` on SIGTERM (k8s/compose stop) or SIGINT (Ctrl-C).
async fn shutdown_signal(token: CancellationToken) {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let (Ok(mut sigterm), Ok(mut sigint)) = (
            signal(SignalKind::terminate()),
            signal(SignalKind::interrupt()),
        ) else {
            tracing::error!("signal handlers failed to install; shutting down");
            token.cancel();
            return;
        };
        tokio::select! {
            _ = sigterm.recv() => tracing::info!(signal = "SIGTERM", "shutdown signal received"),
            _ = sigint.recv() => tracing::info!(signal = "SIGINT", "shutdown signal received"),
        }
    }
    #[cfg(not(unix))]
    if tokio::signal::ctrl_c().await.is_ok() {
        tracing::info!(signal = "Ctrl-C", "shutdown signal received");
    }
    token.cancel();
}
