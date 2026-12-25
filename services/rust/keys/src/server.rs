//! The gRPC server and its shutdown, shared by `main.rs` and the tests.
//!
//! Shutdown is a two-stage drain (services/README.md → "standard citizen"):
//!
//! 1. the shutdown token fires (SIGTERM): health turns NOT_SERVING, but the
//!    server keeps accepting and answering for `shutdown_delay`, so load
//!    balancers and clients that probe health stop routing here first;
//! 2. accepting stops and the in-flight calls finish, bounded by
//!    `drain_timeout` (at least the request timeout, so every call admitted
//!    before the stop can complete). Past it the remaining connections are
//!    dropped.
//!
//! The caller then flushes telemetry, last.

use std::path::Path;
use std::time::Duration;

use tokio::net::TcpListener;
use tokio_stream::wrappers::TcpListenerStream;
use tokio_util::sync::CancellationToken;
use tonic::service::interceptor::InterceptedService;
use tonic::transport::{Certificate, Identity, ServerTlsConfig};
use tonic_health::server::health_reporter;

use crate::grpc::auth::ServiceTokenCheck;
use crate::grpc::hardening::{Hardening, HardeningLayer};
use crate::observability::Metrics;
use crate::pb::keys_service_server::{KeysService, KeysServiceServer};

/// HTTP/2 keepalive: a dead peer is detected within interval + timeout.
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(30);
const KEEPALIVE_TIMEOUT: Duration = Duration::from_secs(10);
/// Long-lived client connections are closed after this age (GOAWAY, then
/// `MAX_CONNECTION_AGE_GRACE` for their calls), so callers reconnect and
/// spread over new replicas after a scale-out.
const MAX_CONNECTION_AGE: Duration = Duration::from_secs(300);
const MAX_CONNECTION_AGE_GRACE: Duration = Duration::from_secs(10);

/// How the server is run.
#[derive(Clone)]
pub struct ServeOptions {
    pub service_token: String,
    pub admin_token: String,
    /// The one the roles that read user records send.
    pub data_token: String,
    /// `mutual_tls`; none is plaintext.
    pub tls: Option<ServerTlsConfig>,
    pub hardening: Hardening,
    pub shutdown_delay: Duration,
    pub drain_timeout: Duration,
}

/// By hand, like `Config`'s: a derived Debug would print the tokens
/// the moment anyone logs the options.
impl std::fmt::Debug for ServeOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServeOptions")
            .field("service_token", &"<redacted>")
            .field("admin_token", &"<redacted>")
            .field("data_token", &"<redacted>")
            .field("tls", &self.tls.is_some())
            .field("hardening", &self.hardening)
            .field("shutdown_delay", &self.shutdown_delay)
            .field("drain_timeout", &self.drain_timeout)
            .finish()
    }
}

/// TLS with the certificate in `dir`, for callers whose own certificate the
/// same CA signed (the backend's `mutualTls`). A renewed certificate is read at
/// the next start, which Reloader brings about.
pub fn mutual_tls(dir: &Path) -> std::io::Result<ServerTlsConfig> {
    let read = |name: &str| {
        let file = dir.join(name);
        std::fs::read(&file)
            .map_err(|e| std::io::Error::new(e.kind(), format!("{}: {e}", file.display())))
    };
    Ok(ServerTlsConfig::new()
        .identity(Identity::from_pem(read("tls.crt")?, read("tls.key")?))
        .client_ca_root(Certificate::from_pem(read("ca.crt")?)))
}

/// How the drain ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Drain {
    /// Every in-flight call finished.
    Complete,
    /// `drain_timeout` passed first; the remaining calls were dropped.
    TimedOut,
}

/// Serves `service` on `listener` until `shutdown` fires, then drains.
/// Generic over the `KeysService` implementation so the drain can be
/// tested with a deliberately slow one.
pub async fn serve<S: KeysService>(
    service: S,
    listener: TcpListener,
    metrics: Metrics,
    options: ServeOptions,
    shutdown: CancellationToken,
) -> Result<Drain, tonic::transport::Error> {
    let (health, health_service) = health_reporter();
    health.set_serving::<KeysServiceServer<S>>().await;

    let keys = InterceptedService::new(
        KeysServiceServer::new(service)
            .max_decoding_message_size(options.hardening.max_message_bytes),
        ServiceTokenCheck::new(
            &options.service_token,
            &options.admin_token,
            &options.data_token,
        ),
    );
    let stop = CancellationToken::new();
    let mut builder = tonic::transport::Server::builder();
    if let Some(tls) = options.tls {
        builder = builder.tls_config(tls)?;
    }
    let server = builder
        .http2_keepalive_interval(Some(KEEPALIVE_INTERVAL))
        .http2_keepalive_timeout(Some(KEEPALIVE_TIMEOUT))
        .max_connection_age(MAX_CONNECTION_AGE)
        .max_connection_age_grace(MAX_CONNECTION_AGE_GRACE)
        .layer(HardeningLayer::new(options.hardening, metrics))
        .add_service(health_service)
        .add_service(keys)
        .serve_with_incoming_shutdown(
            TcpListenerStream::new(listener),
            stop.clone().cancelled_owned(),
        );
    tokio::pin!(server);

    tokio::select! {
        result = &mut server => return result.map(|()| Drain::Complete),
        () = shutdown.cancelled() => {}
    }

    // Stage 1: out of rotation, still serving. Both the named service and the
    // server-wide "" status flip: a probe that names no service (the default
    // of a k8s grpc probe) reads "", which would otherwise stay SERVING.
    health.set_not_serving::<KeysServiceServer<S>>().await;
    health
        .set_service_status("", tonic_health::ServingStatus::NotServing)
        .await;
    tracing::info!(
        delay_ms = options.shutdown_delay.as_millis() as u64,
        "shutdown: health NOT_SERVING, still serving while load balancers converge"
    );
    tokio::select! {
        result = &mut server => return result.map(|()| Drain::Complete),
        () = tokio::time::sleep(options.shutdown_delay) => {}
    }

    // Stage 2: stop accepting, drain in-flight calls within the budget.
    tracing::info!(
        timeout_ms = options.drain_timeout.as_millis() as u64,
        "shutdown: stopped accepting, draining in-flight calls"
    );
    stop.cancel();
    match tokio::time::timeout(options.drain_timeout, &mut server).await {
        Ok(result) => {
            result?;
            tracing::info!("shutdown: drained");
            Ok(Drain::Complete)
        }
        Err(_) => {
            tracing::warn!("shutdown: drain timed out; dropping the remaining calls");
            Ok(Drain::TimedOut)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Reproduces the gap: the derived Debug printed the service token.
    #[test]
    fn debug_never_prints_a_token() {
        let options = ServeOptions {
            service_token: "s3cret-token".to_owned(),
            admin_token: "s3cret-admin".to_owned(),
            data_token: "s3cret-data".to_owned(),
            tls: None,
            hardening: Hardening::DEFAULT,
            shutdown_delay: Duration::from_secs(1),
            drain_timeout: Duration::from_secs(1),
        };
        let printed = format!("{options:?}");
        assert!(!printed.contains("s3cret"), "{printed}");
        assert!(printed.contains("<redacted>"));
    }
}
