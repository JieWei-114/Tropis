//! Integration tests: boot the real tonic server on an ephemeral port and
//! call it with the generated client — the Rust mirror of the backend's
//! `test/integration` suite (real transport, no mocks).

use std::time::{SystemTime, UNIX_EPOCH};

use std::time::Duration;

use keys::config::{Config, RawEnv};
use keys::grpc::auth::SERVICE_TOKEN_HEADER;
use keys::grpc::hardening::Hardening;
use keys::grpc::keys::KeysServiceImpl;
use keys::observability::Metrics;
use keys::pb::keys_service_client::KeysServiceClient;
use keys::pb::{
    CreateDataKeyRequest, HmacPurpose, IssueApiKeySecretRequest, IssueApiKeySecretResponse,
    OpenDataKeyRequest, SignAccessTokenRequest, TagHmacRequest, VerifyHmacRequest,
    VerifySignatureRequest,
};
use keys::server::{serve, ServeOptions};
use tokio_util::sync::CancellationToken;
use tonic::service::interceptor::InterceptedService;
use tonic::transport::Channel;

const KEY_ID: &str = "svc-test";
const TENANT: &str = "acme";
const METHOD: &str = "POST";
const PATH: &str = "/api/v1/track/secure";
const NONCE: &str = "7f9c24e5-1c4b-4c8a-9d3e-2f6a8b1c0d5e";
const BODY: &str = r#"{"events":[{"eventName":"button_click"}]}"#;
const TOKEN: &str = "service-token-for-integration-tests-32";
const ADMIN_TOKEN: &str = "admin-token-for-integration-tests-32-ch";
const DATA_TOKEN: &str = "data-token-for-integration-tests-32-chr";

type Client = KeysServiceClient<
    InterceptedService<
        Channel,
        fn(tonic::Request<()>) -> Result<tonic::Request<()>, tonic::Status>,
    >,
>;

fn with_token(mut req: tonic::Request<()>) -> Result<tonic::Request<()>, tonic::Status> {
    // A request `as_admin` made keeps its own.
    if !req.metadata().contains_key(SERVICE_TOKEN_HEADER) {
        req.metadata_mut()
            .insert(SERVICE_TOKEN_HEADER, TOKEN.parse().unwrap());
    }
    Ok(req)
}

/// Spawns the server (the same `serve` main.rs runs) on 127.0.0.1:0 and
/// returns its address and the metrics it records.
async fn spawn() -> (String, Metrics) {
    let config = Config::parse(&RawEnv {
        jwt_private_key: Some("nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A"),
        auth_hmac_key: Some("hmac-key-for-integration-tests-32-chars"),
        api_key_seal_key: Some("AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI"),
        user_data_key: Some("AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM"),
        service_token: Some(TOKEN),
        admin_token: Some(ADMIN_TOKEN),
        data_token: Some(DATA_TOKEN),
        ..RawEnv::default()
    })
    .unwrap();
    let metrics = Metrics::new();
    let service = KeysServiceImpl::new(&config, metrics.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let options = ServeOptions {
        service_token: TOKEN.into(),
        admin_token: ADMIN_TOKEN.into(),
        data_token: DATA_TOKEN.into(),
        tls: None,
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
    KeysServiceClient::with_interceptor(channel, with_token as fn(_) -> _)
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

/// What a partner sends: the documented scheme, written out independently of
/// the service's own code.
fn partner_signature(secret: &str, timestamp: i64) -> String {
    use hmac::{Hmac, Mac};
    use sha2::{Digest, Sha256};
    let body_hash = hex::encode(Sha256::digest(BODY));
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(format!("{METHOD}\n{PATH}\n{timestamp}\n{NONCE}\n{body_hash}").as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn token_req() -> SignAccessTokenRequest {
    SignAccessTokenRequest {
        user_id: "u1".into(),
        email: "a@example.com".into(),
        tenant_id: TENANT.into(),
        token_id: "t1".into(),
        token_version: 0,
        ttl_seconds: 900,
    }
}

/// `message` as the admin role sends it.
fn as_admin<T>(message: T) -> tonic::Request<T> {
    let mut request = tonic::Request::new(message);
    request
        .metadata_mut()
        .insert(SERVICE_TOKEN_HEADER, ADMIN_TOKEN.parse().unwrap());
    request
}

fn issue_req() -> IssueApiKeySecretRequest {
    IssueApiKeySecretRequest {
        tenant_id: TENANT.into(),
        key_id: KEY_ID.into(),
    }
}

/// A new key of TENANT, as the backend's registry asks for one.
async fn issue(client: &mut Client) -> IssueApiKeySecretResponse {
    client
        .issue_api_key_secret(as_admin(issue_req()))
        .await
        .unwrap()
        .into_inner()
}

fn verify_req(sealed: &str, timestamp: i64, signature: &str) -> VerifySignatureRequest {
    VerifySignatureRequest {
        method: METHOD.into(),
        path: PATH.into(),
        timestamp,
        nonce: NONCE.into(),
        body: BODY.as_bytes().to_vec(),
        key_id: KEY_ID.into(),
        signature: signature.into(),
        tenant_id: TENANT.into(),
        sealed_secret: sealed.into(),
    }
}

#[tokio::test]
async fn verify_accepts_what_the_holder_of_an_issued_secret_signed() {
    let mut client = spawn_server().await;
    let now = now_secs();

    let key = issue(&mut client).await;
    let sig = partner_signature(&key.secret, now);

    let req = verify_req(&key.sealed_secret, now, &sig);
    let resp = client
        .verify_signature(req.clone())
        .await
        .unwrap()
        .into_inner();
    assert!(resp.valid);
    assert_eq!(resp.reason, "OK");

    // The same key record moved to another tenant acts for nobody.
    let moved = VerifySignatureRequest {
        tenant_id: "globex".into(),
        ..req
    };
    let resp = client.verify_signature(moved).await.unwrap().into_inner();
    assert!(!resp.valid);
    assert_eq!(resp.reason, "API_KEY_UNKNOWN");
}

#[tokio::test]
async fn verify_rejects_a_bad_signature() {
    let mut client = spawn_server().await;
    let now = now_secs();

    let key = issue(&mut client).await;
    let resp = client
        .verify_signature(verify_req(&key.sealed_secret, now, &"0".repeat(64)))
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

    let key = issue(&mut client).await;
    let sig = partner_signature(&key.secret, stale);
    let resp = client
        .verify_signature(verify_req(&key.sealed_secret, stale, &sig))
        .await
        .unwrap()
        .into_inner();
    assert!(!resp.valid);
    assert_eq!(resp.reason, "SIGNATURE_EXPIRED");
}

#[tokio::test]
async fn verify_reports_a_secret_it_did_not_seal() {
    let mut client = spawn_server().await;

    let resp = client
        .verify_signature(verify_req("v1.nope", now_secs(), &"0".repeat(64)))
        .await
        .unwrap()
        .into_inner();
    assert!(!resp.valid);
    assert_eq!(resp.reason, "API_KEY_UNKNOWN");
}

#[tokio::test]
async fn signs_a_token_and_refuses_an_incomplete_one() {
    use tonic_types::StatusExt;

    let mut client = spawn_server().await;
    let token = client
        .sign_access_token(token_req())
        .await
        .unwrap()
        .into_inner()
        .token;
    assert_eq!(token.split('.').count(), 3);

    let status = client
        .sign_access_token(SignAccessTokenRequest {
            tenant_id: String::new(),
            ..token_req()
        })
        .await
        .unwrap_err();
    assert_eq!(status.code(), tonic::Code::InvalidArgument);
    let info = status.get_details_error_info().expect("ErrorInfo detail");
    assert_eq!(info.reason, "VALIDATION_FAILED");
    assert_eq!(info.domain, "tropis");
}

#[tokio::test]
async fn an_hmac_tag_verifies_for_its_purpose_only() {
    let mut client = spawn_server().await;
    let tag = client
        .tag_hmac(TagHmacRequest {
            purpose: HmacPurpose::RefreshToken.into(),
            data: "data".into(),
        })
        .await
        .unwrap()
        .into_inner()
        .tag;
    for (purpose, valid) in [
        (HmacPurpose::RefreshToken, true),
        (HmacPurpose::OauthState, false),
    ] {
        let resp = client
            .verify_hmac(VerifyHmacRequest {
                purpose: purpose.into(),
                data: "data".into(),
                tag: tag.clone(),
            })
            .await
            .unwrap()
            .into_inner();
        assert_eq!(resp.valid, valid, "{purpose:?}");
    }
    // An unset purpose is refused, never defaulted to one.
    let status = client
        .tag_hmac(TagHmacRequest::default())
        .await
        .unwrap_err();
    assert_eq!(status.code(), tonic::Code::InvalidArgument);
}

#[tokio::test]
async fn a_call_without_the_service_token_is_permission_denied() {
    use tonic_types::StatusExt;

    let (addr, _) = spawn().await;
    let mut client = KeysServiceClient::connect(addr).await.unwrap();

    let status = client.sign_access_token(token_req()).await.unwrap_err();
    assert_eq!(status.code(), tonic::Code::PermissionDenied);
    let info = status.get_details_error_info().expect("ErrorInfo detail");
    assert_eq!(info.reason, "FORBIDDEN");

    let mut wrong = tonic::Request::new(verify_req("", now_secs(), "00"));
    wrong
        .metadata_mut()
        .insert(SERVICE_TOKEN_HEADER, "not-the-token".parse().unwrap());
    let status = client.verify_signature(wrong).await.unwrap_err();
    assert_eq!(status.code(), tonic::Code::PermissionDenied);
}

// Both roles sent one token before, so a leak of the admin role's could open
// a session as anyone.
#[tokio::test]
async fn each_caller_reaches_its_own_methods_only() {
    let mut client = spawn_server().await;
    let denied = |status: tonic::Status| {
        assert_eq!(status.code(), tonic::Code::PermissionDenied, "{status:?}");
    };

    denied(
        client
            .sign_access_token(as_admin(token_req()))
            .await
            .unwrap_err(),
    );
    denied(
        client
            .tag_hmac(as_admin(TagHmacRequest::default()))
            .await
            .unwrap_err(),
    );
    denied(
        client
            .verify_hmac(as_admin(VerifyHmacRequest::default()))
            .await
            .unwrap_err(),
    );
    denied(client.issue_api_key_secret(issue_req()).await.unwrap_err());
    denied(
        client
            .create_data_key(CreateDataKeyRequest::default())
            .await
            .unwrap_err(),
    );
    denied(
        client
            .open_data_key(OpenDataKeyRequest::default())
            .await
            .unwrap_err(),
    );

    client.sign_access_token(token_req()).await.unwrap();
    client
        .issue_api_key_secret(as_admin(issue_req()))
        .await
        .unwrap();
    // The admin role's health probe.
    client
        .verify_signature(as_admin(verify_req("", now_secs(), "00")))
        .await
        .unwrap();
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
            service: "tropis.keys.internal.v1.KeysService".into(),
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
    let mut client = KeysServiceClient::with_interceptor(channel, with_token as fn(_) -> _);
    client
        .verify_signature(verify_req("", now_secs(), &"0".repeat(64)))
        .await
        .unwrap();
    let mut anonymous = KeysServiceClient::connect(addr).await.unwrap();
    anonymous.sign_access_token(token_req()).await.unwrap_err();

    let text = metrics.render();
    assert!(
        text.contains(r#"tropis_rpc_server_requests_total{code="ok",method="VerifySignature",service="tropis.keys.internal.v1.KeysService"} 1"#),
        "{text}"
    );
    assert!(
        text.contains(r#"tropis_rpc_server_requests_total{code="permission_denied",method="SignAccessToken",service="tropis.keys.internal.v1.KeysService"} 1"#),
        "{text}"
    );
    assert!(
        text.contains(r#"tropis_keys_signature_verify_total{reason="API_KEY_UNKNOWN"} 1"#),
        "{text}"
    );
}
