//! Logs, traces and metrics.
//!
//! - Logs: JSON lines on stdout; every line inside a call carries the call's
//!   span (`rpc.service`, `rpc.method`, `trace_id`), so the backend's trace id
//!   joins its lines with ours.
//! - Traces: the W3C `traceparent` of each call is the parent of its span
//!   (`grpc/hardening.rs`). With `OTEL_EXPORTER_OTLP_ENDPOINT` (a base URL,
//!   `/v1/traces` is appended) or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` (the
//!   full URL) set, spans are exported over OTLP/HTTP; unset, nothing is
//!   exported. Sampling follows the standard `OTEL_TRACES_SAMPLER` variables.
//! - Metrics: the backend's RED names and labels
//!   (`apps/backend/src/kernel/observability/metrics.ts`) plus the verify
//!   outcomes, served at `:OPS_PORT/metrics`.

use std::time::Duration;

use opentelemetry::trace::TracerProvider as _;
use opentelemetry_sdk::propagation::TraceContextPropagator;
use opentelemetry_sdk::trace::SdkTracerProvider;
use opentelemetry_sdk::Resource;
use prometheus::{
    Encoder, HistogramOpts, HistogramVec, IntCounterVec, Opts, Registry, TextEncoder,
};
use tokio_util::sync::CancellationToken;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::EnvFilter;

pub const RPC_REQUESTS_METRIC: &str = "tropis_rpc_server_requests_total";
pub const RPC_DURATION_METRIC: &str = "tropis_rpc_server_duration_seconds";
pub const VERIFY_OUTCOMES_METRIC: &str = "tropis_keys_signature_verify_total";

/// Same buckets as the backend's RED histograms.
const DURATION_BUCKETS: [f64; 11] = [
    0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0,
];

const DEFAULT_SERVICE_NAME: &str = "tropis-keys";

/// The tracer provider to flush at exit; `None` when nothing is exported.
pub struct Telemetry {
    provider: Option<SdkTracerProvider>,
}

impl Telemetry {
    /// Installs the global subscriber and the W3C propagator. Call before
    /// the async runtime starts: the OTLP/HTTP exporter uses a blocking
    /// client that must not be built or dropped on a runtime thread.
    pub fn init() -> Result<Self, String> {
        opentelemetry::global::set_text_map_propagator(TraceContextPropagator::new());
        let provider = if exporting() {
            let exporter = opentelemetry_otlp::SpanExporter::builder()
                .with_http()
                .build()
                .map_err(|e| {
                    format!("OTEL_EXPORTER_OTLP_ENDPOINT: exporter failed to build: {e}")
                })?;
            let service_name = std::env::var("OTEL_SERVICE_NAME")
                .ok()
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| DEFAULT_SERVICE_NAME.to_string());
            Some(
                SdkTracerProvider::builder()
                    .with_batch_exporter(exporter)
                    .with_resource(Resource::builder().with_service_name(service_name).build())
                    .build(),
            )
        } else {
            None
        };
        let otel = provider
            .as_ref()
            .map(|p| tracing_opentelemetry::layer().with_tracer(p.tracer("keys")));
        tracing_subscriber::registry()
            .with(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
            .with(
                tracing_subscriber::fmt::layer()
                    .json()
                    .with_current_span(true),
            )
            .with(otel)
            .try_init()
            .map_err(|e| format!("tracing subscriber: {e}"))?;
        Ok(Self { provider })
    }

    /// Exports the spans still buffered. The last step of shutdown, after
    /// the drain, so the spans of drained calls are not lost.
    pub fn shutdown(self) {
        if let Some(provider) = self.provider {
            match provider.shutdown_with_timeout(Duration::from_secs(5)) {
                Ok(()) => tracing::info!("telemetry flushed"),
                Err(e) => tracing::warn!(error = %e, "telemetry flush failed; buffered spans lost"),
            }
        }
    }
}

fn exporting() -> bool {
    [
        "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
        "OTEL_EXPORTER_OTLP_ENDPOINT",
    ]
    .iter()
    .any(|key| std::env::var(key).is_ok_and(|v| !v.is_empty()))
}

/// The service's Prometheus instruments, on their own registry.
#[derive(Clone)]
pub struct Metrics {
    registry: Registry,
    pub(crate) rpc_requests: IntCounterVec,
    pub(crate) rpc_duration: HistogramVec,
    pub(crate) verify_outcomes: IntCounterVec,
}

impl Metrics {
    pub fn new() -> Self {
        let registry = Registry::new();
        let labels = ["service", "method", "code"];
        let rpc_requests = IntCounterVec::new(
            Opts::new(
                RPC_REQUESTS_METRIC,
                "RPCs served, by service, method and gRPC code",
            ),
            &labels,
        )
        .expect("valid metric");
        let rpc_duration = HistogramVec::new(
            HistogramOpts::new(
                RPC_DURATION_METRIC,
                "RPC duration in seconds, by service, method and gRPC code",
            )
            .buckets(DURATION_BUCKETS.to_vec()),
            &labels,
        )
        .expect("valid metric");
        let verify_outcomes = IntCounterVec::new(
            Opts::new(
                VERIFY_OUTCOMES_METRIC,
                "VerifySignature answers, by reason (OK or why it was rejected)",
            ),
            &["reason"],
        )
        .expect("valid metric");
        for collector in [
            Box::new(rpc_requests.clone()) as Box<dyn prometheus::core::Collector>,
            Box::new(rpc_duration.clone()),
            Box::new(verify_outcomes.clone()),
        ] {
            registry
                .register(collector)
                .expect("metric registered once");
        }
        Self {
            registry,
            rpc_requests,
            rpc_duration,
            verify_outcomes,
        }
    }

    /// The registry in the Prometheus text format.
    pub fn render(&self) -> String {
        let mut out = Vec::new();
        TextEncoder::new()
            .encode(&self.registry.gather(), &mut out)
            .expect("text encoding cannot fail");
        String::from_utf8(out).expect("text format is UTF-8")
    }
}

impl Default for Metrics {
    fn default() -> Self {
        Self::new()
    }
}

/// The ops listener: `GET /metrics`, and `GET /ready`, 503 once `shutdown`
/// fires as the gRPC health service turns NOT_SERVING. The kubelet asks here,
/// since its gRPC probe speaks no TLS. Never routed by an ingress.
pub fn ops_router(metrics: Metrics, shutdown: CancellationToken) -> axum::Router {
    let ready = move || {
        let status = if shutdown.is_cancelled() {
            http::StatusCode::SERVICE_UNAVAILABLE
        } else {
            http::StatusCode::OK
        };
        async move { status }
    };
    let metrics_route = axum::Router::new().route(
        "/metrics",
        axum::routing::get(move || {
            let metrics = metrics.clone();
            async move {
                (
                    [(http::header::CONTENT_TYPE, prometheus::TEXT_FORMAT)],
                    metrics.render(),
                )
            }
        }),
    );
    metrics_route.route("/ready", axum::routing::get(ready))
}
