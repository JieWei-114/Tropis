//! Request-boundary layer around every RPC except health, outermost first:
//!
//! 1. trace — the call's span, child of the caller's W3C `traceparent`;
//! 2. load shed + concurrency limit — at `max_in_flight` calls a new one is
//!    answered `Unavailable` (catalog `SERVICE_UNAVAILABLE`, retryable) at
//!    once instead of queueing;
//! 3. timeout — past `request_timeout` the handler is dropped and the call
//!    answers `DeadlineExceeded` (`GATEWAY_TIMEOUT`);
//! 4. panic — a handler panic answers `Internal` (`INTERNAL`) and the
//!    process keeps serving;
//! 5. RED metrics by service, method and gRPC code, including the answers
//!    the steps above produced.
//!
//! Health stays outside every step: a probe is never shed, timed out or
//! counted, so an overloaded pod still answers its probes. The message size
//! limit is set on the service itself (`server.rs`).

use std::panic::AssertUnwindSafe;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use futures_util::FutureExt as _;
use http::{HeaderMap, Request, Response};
use opentelemetry::propagation::Extractor;
use opentelemetry::trace::TraceContextExt as _;
use tokio::sync::Semaphore;
use tonic::body::Body;
use tower::{Layer, Service};
use tracing::Instrument as _;
use tracing_opentelemetry::OpenTelemetrySpanExt as _;

use crate::error::{status, ErrorCode};
use crate::observability::Metrics;
use crate::pb::keys_service_server::SERVICE_NAME;

const HEALTH_PREFIX: &str = "/grpc.health.v1.Health/";
const METHODS: [&str; 7] = [
    "SignAccessToken",
    "TagHmac",
    "VerifyHmac",
    "IssueApiKeySecret",
    "VerifySignature",
    "CreateDataKey",
    "OpenDataKey",
];
const UNKNOWN: &str = "unknown";

/// The limits of one server.
#[derive(Debug, Clone, Copy)]
pub struct Hardening {
    pub request_timeout: Duration,
    pub max_in_flight: usize,
    /// Largest request message accepted (decoded size).
    pub max_message_bytes: usize,
}

impl Hardening {
    /// Every call is pure computation in microseconds; the timeout only bounds
    /// a stuck call. 1 MiB matches the backend's request body limit, the
    /// largest signed body a caller can ask to check.
    pub const DEFAULT: Self = Self {
        request_timeout: crate::config::REQUEST_TIMEOUT,
        max_in_flight: 1024,
        max_message_bytes: 1024 * 1024 + 64 * 1024,
    };
}

#[derive(Clone)]
pub struct HardeningLayer {
    hardening: Hardening,
    permits: Arc<Semaphore>,
    metrics: Metrics,
}

impl HardeningLayer {
    pub fn new(hardening: Hardening, metrics: Metrics) -> Self {
        Self {
            hardening,
            permits: Arc::new(Semaphore::new(hardening.max_in_flight)),
            metrics,
        }
    }
}

impl<S> Layer<S> for HardeningLayer {
    type Service = Hardened<S>;

    fn layer(&self, inner: S) -> Self::Service {
        Hardened {
            inner,
            layer: self.clone(),
        }
    }
}

#[derive(Clone)]
pub struct Hardened<S> {
    inner: S,
    layer: HardeningLayer,
}

impl<S> Service<Request<Body>> for Hardened<S>
where
    S: Service<Request<Body>, Response = Response<Body>> + Clone + Send + 'static,
    S::Future: Send,
    S::Error: Send + 'static,
{
    type Response = Response<Body>;
    type Error = S::Error;
    type Future = BoxFuture<'static, Result<Response<Body>, S::Error>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, req: Request<Body>) -> Self::Future {
        if req.uri().path().starts_with(HEALTH_PREFIX) {
            return Box::pin(self.inner.call(req));
        }
        // The clone that was polled ready serves this call.
        let clone = self.inner.clone();
        let mut inner = std::mem::replace(&mut self.inner, clone);
        let layer = self.layer.clone();
        let (service, method) = labels(req.uri().path());
        let span = call_span(service, method, req.headers());

        Box::pin(
            async move {
                let start = Instant::now();
                let response = match layer.permits.clone().try_acquire_owned() {
                    Err(_) => {
                        tracing::warn!(
                            max_in_flight = layer.hardening.max_in_flight,
                            "over capacity; call shed"
                        );
                        status(ErrorCode::ServiceUnavailable).into_http()
                    }
                    Ok(_permit) => {
                        let call = AssertUnwindSafe(inner.call(req)).catch_unwind();
                        match tokio::time::timeout(layer.hardening.request_timeout, call).await {
                            Ok(Ok(result)) => result?,
                            // The payload is not logged: it may carry request data.
                            Ok(Err(_)) => {
                                tracing::error!("handler panicked");
                                status(ErrorCode::Internal).into_http()
                            }
                            Err(_) => {
                                tracing::warn!(
                                    timeout_ms = layer.hardening.request_timeout.as_millis() as u64,
                                    "call timed out"
                                );
                                status(ErrorCode::GatewayTimeout).into_http()
                            }
                        }
                    }
                };
                let code = code_label(response.headers());
                let labels = [service, method, code];
                layer.metrics.rpc_requests.with_label_values(&labels).inc();
                layer
                    .metrics
                    .rpc_duration
                    .with_label_values(&labels)
                    .observe(start.elapsed().as_secs_f64());
                Ok(response)
            }
            .instrument(span),
        )
    }
}

/// Bounded `service` / `method` labels: a path no method has is `unknown`,
/// so a caller cannot grow the label set.
fn labels(path: &str) -> (&'static str, &'static str) {
    let mut parts = path.trim_start_matches('/').splitn(2, '/');
    let (service, method) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    match METHODS.iter().find(|m| **m == method) {
        Some(m) if service == SERVICE_NAME => (SERVICE_NAME, m),
        _ => (UNKNOWN, UNKNOWN),
    }
}

/// The call's span, parented to the caller's `traceparent`. `trace_id` is
/// recorded on the span so every log line of the call carries it, exported
/// or not.
fn call_span(service: &'static str, method: &'static str, headers: &HeaderMap) -> tracing::Span {
    let parent =
        opentelemetry::global::get_text_map_propagator(|p| p.extract(&HeaderExtractor(headers)));
    let span = tracing::info_span!(
        "rpc",
        rpc.service = service,
        rpc.method = method,
        trace_id = tracing::field::Empty
    );
    let _ = span.set_parent(parent.clone());
    let own = span.context().span().span_context().trace_id();
    let inherited = parent.span().span_context().trace_id();
    let trace_id = if own != opentelemetry::trace::TraceId::INVALID {
        own
    } else {
        inherited
    };
    if trace_id != opentelemetry::trace::TraceId::INVALID {
        span.record("trace_id", tracing::field::display(trace_id));
    }
    span
}

struct HeaderExtractor<'a>(&'a HeaderMap);

impl Extractor for HeaderExtractor<'_> {
    fn get(&self, key: &str) -> Option<&str> {
        self.0.get(key).and_then(|v| v.to_str().ok())
    }

    fn keys(&self) -> Vec<&str> {
        self.0.keys().map(|k| k.as_str()).collect()
    }
}

/// The gRPC code of a unary answer: an error is trailers-only, so its
/// `grpc-status` is a header; a success carries it in the trailers.
fn code_label(headers: &HeaderMap) -> &'static str {
    let code = headers
        .get("grpc-status")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<i32>().ok())
        .map_or(tonic::Code::Ok, tonic::Code::from_i32);
    code_name(code)
}

/// The Connect code names the backend's RPC metrics use.
fn code_name(code: tonic::Code) -> &'static str {
    use tonic::Code::*;
    match code {
        Ok => "ok",
        Cancelled => "canceled",
        Unknown => "unknown",
        InvalidArgument => "invalid_argument",
        DeadlineExceeded => "deadline_exceeded",
        NotFound => "not_found",
        AlreadyExists => "already_exists",
        PermissionDenied => "permission_denied",
        ResourceExhausted => "resource_exhausted",
        FailedPrecondition => "failed_precondition",
        Aborted => "aborted",
        OutOfRange => "out_of_range",
        Unimplemented => "unimplemented",
        Internal => "internal",
        Unavailable => "unavailable",
        DataLoss => "data_loss",
        Unauthenticated => "unauthenticated",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_are_bounded_to_the_known_methods() {
        assert_eq!(
            labels("/tropis.keys.internal.v1.KeysService/VerifySignature"),
            (SERVICE_NAME, "VerifySignature")
        );
        assert_eq!(
            labels("/tropis.keys.internal.v1.KeysService/Nope"),
            (UNKNOWN, UNKNOWN)
        );
        assert_eq!(labels("/evil.Service/VerifySignature"), (UNKNOWN, UNKNOWN));
        assert_eq!(labels("/"), (UNKNOWN, UNKNOWN));
    }

    // Reproduces the gap: calls of three methods were counted as `unknown`.
    #[test]
    fn every_method_of_the_contract_has_its_label() {
        let proto = include_str!("../../../../../proto/keys/internal/v1/keys.proto");
        let methods: Vec<&str> = proto
            .lines()
            .filter_map(|line| line.trim().strip_prefix("rpc "))
            .map(|rest| rest.split([' ', '(']).next().unwrap())
            .collect();
        assert_eq!(methods, METHODS);
    }

    #[test]
    fn the_code_comes_from_a_trailers_only_answer() {
        let mut headers = HeaderMap::new();
        assert_eq!(code_label(&headers), "ok");
        headers.insert("grpc-status", "7".parse().unwrap());
        assert_eq!(code_label(&headers), "permission_denied");
    }
}
