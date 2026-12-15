//! Integration tests: boot the real tonic server on an ephemeral port and
//! call it with the generated client — the Rust mirror of the backend's
//! `test/integration` suite (real transport, no mocks).

use std::time::{SystemTime, UNIX_EPOCH};

use std::time::Duration;

use signing::config::{Config, RawEnv};
use signing::grpc::auth::SERVICE_TOKEN_HEADER;
use signing::grpc::hardening::Hardening;
use signing::grpc::signing::SigningServiceImpl;
use signing::observability::Metrics;
use signing::pb::signing_service_client::SigningServiceClient;
use signing::pb::{ComputeSignatureRequest, VerifySignatureRequest};
use signing::server::{serve, ServeOptions};
use tokio_util::sync::CancellationToken;
use tonic::service::interceptor::InterceptedService;
use tonic::transport::Channel;

const KEY_ID: &str = "svc-test";
const SECRET: &str = "test-secret-material-for-hmac-vector";
const METHOD: &str = "POST";
const PATH: &str = "/api/v1/track/secure";
const NONCE: &str = "7f9c24e5-1c4b-4c8a-9d3e-2f6a8b1c0d5e";
const BODY: &str = r#"{"events":[{"eventName":"button_click"}]}"#;
const TOKEN: &str = "service-token-for-integration-tests-32";

type Client = SigningServiceClient<
    InterceptedService<
        Channel,
        fn(tonic::Request<()>) -> Result<tonic::Request<()>, tonic::Status>,
    >,
>;

fn with_token(mut req: tonic::Request<()>) -> Result<tonic::Request<()>, tonic::Status> {
    req.metadata_mut()
        .insert(SERVICE_TOKEN_HEADER, TOKEN.parse().unwrap());
    Ok(req)
}

/// Spawns the server (the same `serve` main.rs runs) on 127.0.0.1:0 and
/// returns its address and the metrics it records.
async fn spawn() -> (String, Metrics) {
    let keys = format!(r#"{{"{KEY_ID}":"{SECRET}"}}"#);
    let config = Config::parse(&RawEnv {
        api_keys: Some(&keys),
        service_token: Some(TOKEN),
        ..RawEnv::default()
    })
    .unwrap();
    let metrics = Metrics::new();
    let service = SigningServiceImpl::new(&config, metrics.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let options = ServeOptions {
        service_token: TOKEN.into(),
        hardening: Hardening::DEFAULT,
        shutdown_delay: Duration::ZERO,
        drain_timeout: Duration::from_secs(5),
    };
    let served = metrics.clone();
    tokio::spawn(async move {
        serve(service, listener, served, options, CancellationToken::new())
            .await
            .unwrap();
    });
    (format!("http://{addr}"), metrics)
}

/// A client that sends the service token.
async fn spawn_server() -> Client {
    let (addr, _) = spawn().await;
    let channel = Channel::from_shared(addr).unwrap().connect().await.unwrap();
    SigningServiceClient::with_interceptor(channel, with_token as fn(_) -> _)
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

fn compute_req(key_id: &str, timestamp: i64) -> ComputeSignatureRequest {
    ComputeSignatureRequest {
        method: METHOD.into(),
        path: PATH.into(),
        timestamp,
        nonce: NONCE.into(),
        body: BODY.as_bytes().to_vec(),
        key_id: key_id.into(),
    }
}

fn verify_req(key_id: &str, timestamp: i64, signature: &str) -> VerifySignatureRequest {
    VerifySignatureRequest {
        method: METHOD.into(),
        path: PATH.into(),
        timestamp,
        nonce: NONCE.into(),
        body: BODY.as_bytes().to_vec(),
        key_id: key_id.into(),
        signature: signature.into(),
    }
}

#[tokio::test]
async fn compute_then_verify_round_trips_a_valid_signature() {
    let mut client = spawn_server().await;
    let now = now_secs();

    let sig = client
        .compute_signature(compute_req(KEY_ID, now))
        .await
        .unwrap()
        .into_inner()
        .signature;
    assert_eq!(sig.len(), 64, "hex-encoded HMAC-SHA256");

    let resp = client
        .verify_signature(verify_req(KEY_ID, now, &sig))
        .await
        .unwrap()
        .into_inner();
    assert!(resp.valid);
    assert_eq!(resp.reason, "OK");
}

#[tokio::test]
async fn verify_rejects_a_bad_signature() {
    let mut client = spawn_server().await;
    let now = now_secs();

    let resp = client
        .verify_signature(verify_req(KEY_ID, now, &"0".repeat(64)))
        .await
        .unwrap()
        .into_inner();
    assert!(!resp.valid);
    assert_eq!(resp.reason, "SIGNATURE_INVALID");
}

#[tokio::test]
async fn verify_rejects_an_expired_timestamp() {
    let mut client = spawn_server().await;
    let stale = now_secs() - 301;

    let sig = client
        .compute_signature(compute_req(KEY_ID, stale))
        .await
        .unwrap()
        .into_inner()
        .signature;
    let resp = client
        .verify_signature(verify_req(KEY_ID, stale, &sig))
        .await
        .unwrap()
        .into_inner();
    assert!(!resp.valid);
    assert_eq!(resp.reason, "SIGNATURE_EXPIRED");
}

#[tokio::test]
async fn verify_reports_an_unknown_key() {
    let mut client = spawn_server().await;

    let resp = client
        .verify_signature(verify_req("nope", now_secs(), &"0".repeat(64)))
        .await
        .unwrap()
        .into_inner();
    assert!(!resp.valid);
    assert_eq!(resp.reason, "API_KEY_UNKNOWN");
}

#[tokio::test]
async fn compute_rejects_an_unknown_key_with_the_catalog_code() {
    use tonic_types::StatusExt;

    let mut client = spawn_server().await;

    let status = client
        .compute_signature(compute_req("nope", now_secs()))
        .await
        .unwrap_err();
    assert_eq!(status.code(), tonic::Code::Unauthenticated);
    assert_eq!(status.message(), "The API key is not recognised.");
    let info = status
        .get_details_error_info()
        .expect("google.rpc.ErrorInfo detail");
    assert_eq!(info.reason, "API_KEY_UNKNOWN");
    assert_eq!(info.domain, "tropis");
}

#[tokio::test]
async fn a_call_without_the_service_token_is_permission_denied() {
    use tonic_types::StatusExt;

    let (addr, _) = spawn().await;
    let mut client = SigningServiceClient::connect(addr).await.unwrap();

    let status = client
        .compute_signature(compute_req(KEY_ID, now_secs()))
        .await
        .unwrap_err();
    assert_eq!(status.code(), tonic::Code::PermissionDenied);
    let info = status.get_details_error_info().expect("ErrorInfo detail");
    assert_eq!(info.reason, "FORBIDDEN");

    let mut wrong = tonic::Request::new(verify_req(KEY_ID, now_secs(), "00"));
    wrong
        .metadata_mut()
        .insert(SERVICE_TOKEN_HEADER, "not-the-token".parse().unwrap());
    let status = client.verify_signature(wrong).await.unwrap_err();
    assert_eq!(status.code(), tonic::Code::PermissionDenied);
}

#[tokio::test]
async fn health_needs_no_token() {
    use tonic_health::pb::health_client::HealthClient;
    use tonic_health::pb::{health_check_response::ServingStatus, HealthCheckRequest};

    let (addr, _) = spawn().await;
    let channel = Channel::from_shared(addr).unwrap().connect().await.unwrap();
    let mut health = HealthClient::new(channel);
    let resp = health
        .check(HealthCheckRequest {
            service: "tropis.signing.v1.SigningService".into(),
        })
        .await
        .unwrap()
        .into_inner();
    assert_eq!(resp.status(), ServingStatus::Serving);
}

#[tokio::test]
async fn red_metrics_count_calls_by_method_and_code() {
    let (addr, metrics) = spawn().await;
    let channel = Channel::from_shared(addr.clone())
        .unwrap()
        .connect()
        .await
        .unwrap();
    let mut client = SigningServiceClient::with_interceptor(channel, with_token as fn(_) -> _);
    client
        .verify_signature(verify_req(KEY_ID, now_secs(), &"0".repeat(64)))
        .await
        .unwrap();
    let mut anonymous = SigningServiceClient::connect(addr).await.unwrap();
    anonymous
        .compute_signature(compute_req(KEY_ID, now_secs()))
        .await
        .unwrap_err();

    let text = metrics.render();
    assert!(
        text.contains(r#"tropis_rpc_server_requests_total{code="ok",method="VerifySignature",service="tropis.signing.v1.SigningService"} 1"#),
        "{text}"
    );
    assert!(
        text.contains(r#"tropis_rpc_server_requests_total{code="permission_denied",method="ComputeSignature",service="tropis.signing.v1.SigningService"} 1"#),
        "{text}"
    );
    assert!(
        text.contains(r#"tropis_signing_verify_total{reason="SIGNATURE_INVALID"} 1"#),
        "{text}"
    );
}
