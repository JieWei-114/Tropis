//! Graceful shutdown (services/README.md → "standard citizen"):
//! on SIGTERM health turns NOT_SERVING at once, calls keep being answered
//! through the shutdown delay, an in-flight call finishes, and the process
//! exits 0 within its budget. The drain bound holds even when a call never
//! finishes.

use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use keys::grpc::auth::SERVICE_TOKEN_HEADER;
use keys::grpc::hardening::Hardening;
use keys::observability::Metrics;
use keys::pb::keys_service_client::KeysServiceClient;
use keys::pb::keys_service_server::KeysService;
use keys::pb::{
    CreateDataKeyRequest, CreateDataKeyResponse, IssueApiKeySecretRequest,
    IssueApiKeySecretResponse, OpenDataKeyRequest, OpenDataKeyResponse, SignAccessTokenRequest,
    SignAccessTokenResponse, TagHmacRequest, TagHmacResponse, VerifyHmacRequest,
    VerifyHmacResponse, VerifySignatureRequest, VerifySignatureResponse,
};
use keys::server::{serve, Drain, ServeOptions};
use tokio_util::sync::CancellationToken;
use tonic::transport::Channel;
use tonic::{Request, Response, Status};
use tonic_health::pb::health_check_response::ServingStatus;
use tonic_health::pb::health_client::HealthClient;
use tonic_health::pb::HealthCheckRequest;

const TOKEN: &str = "service-token-for-shutdown-tests-32ch";
const ADMIN_TOKEN: &str = "admin-token-for-shutdown-tests-32-ch";
const DATA_TOKEN: &str = "data-token-for-shutdown-tests-of-32-chars";
const SERVICE: &str = "tropis.keys.internal.v1.KeysService";

/// A KeysService whose SignAccessToken takes `delay`.
#[derive(Clone)]
struct Slow {
    delay: Duration,
}

#[tonic::async_trait]
impl KeysService for Slow {
    async fn sign_access_token(
        &self,
        _: Request<SignAccessTokenRequest>,
    ) -> Result<Response<SignAccessTokenResponse>, Status> {
        tokio::time::sleep(self.delay).await;
        Ok(Response::new(SignAccessTokenResponse {
            token: "done".into(),
        }))
    }

    async fn issue_api_key_secret(
        &self,
        _: Request<IssueApiKeySecretRequest>,
    ) -> Result<Response<IssueApiKeySecretResponse>, Status> {
        Ok(Response::new(Default::default()))
    }

    async fn verify_signature(
        &self,
        _: Request<VerifySignatureRequest>,
    ) -> Result<Response<VerifySignatureResponse>, Status> {
        Ok(Response::new(VerifySignatureResponse {
            valid: true,
            ..Default::default()
        }))
    }

    async fn tag_hmac(
        &self,
        _: Request<TagHmacRequest>,
    ) -> Result<Response<TagHmacResponse>, Status> {
        Ok(Response::new(Default::default()))
    }

    async fn verify_hmac(
        &self,
        _: Request<VerifyHmacRequest>,
    ) -> Result<Response<VerifyHmacResponse>, Status> {
        Ok(Response::new(Default::default()))
    }

    async fn create_data_key(
        &self,
        _: Request<CreateDataKeyRequest>,
    ) -> Result<Response<CreateDataKeyResponse>, Status> {
        Ok(Response::new(Default::default()))
    }

    async fn open_data_key(
        &self,
        _: Request<OpenDataKeyRequest>,
    ) -> Result<Response<OpenDataKeyResponse>, Status> {
        Ok(Response::new(Default::default()))
    }
}

fn authed<T>(message: T) -> Request<T> {
    let mut req = Request::new(message);
    req.metadata_mut()
        .insert(SERVICE_TOKEN_HEADER, TOKEN.parse().unwrap());
    req
}

async fn channel(addr: &str) -> Channel {
    Channel::from_shared(addr.to_string())
        .unwrap()
        .connect()
        .await
        .unwrap()
}

async fn health(addr: &str) -> Result<ServingStatus, Status> {
    health_of(addr, SERVICE).await
}

/// The status of `service` ("" is the server as a whole).
async fn health_of(addr: &str, service: &str) -> Result<ServingStatus, Status> {
    let channel = Channel::from_shared(addr.to_string())
        .unwrap()
        .connect()
        .await
        .map_err(|e| Status::unavailable(e.to_string()))?;
    let mut client = HealthClient::new(channel);
    let resp = client
        .check(HealthCheckRequest {
            service: service.into(),
        })
        .await?;
    Ok(resp.into_inner().status())
}

/// Starts `serve` with `Slow` and returns its address, the shutdown token
/// and the serve task.
async fn start(
    slow: Duration,
    shutdown_delay: Duration,
    drain_timeout: Duration,
) -> (
    String,
    CancellationToken,
    tokio::task::JoinHandle<Result<Drain, tonic::transport::Error>>,
) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = format!("http://{}", listener.local_addr().unwrap());
    let shutdown = CancellationToken::new();
    let options = ServeOptions {
        service_token: TOKEN.into(),
        admin_token: ADMIN_TOKEN.into(),
        data_token: DATA_TOKEN.into(),
        tls: None,
        hardening: Hardening {
            request_timeout: Duration::from_secs(30),
            ..Hardening::DEFAULT
        },
        shutdown_delay,
        drain_timeout,
    };
    let task = tokio::spawn(serve(
        Slow { delay: slow },
        listener,
        Metrics::new(),
        options,
        shutdown.clone(),
    ));
    (addr, shutdown, task)
}

#[tokio::test]
async fn an_in_flight_call_completes_and_health_flips_first() {
    let (addr, shutdown, task) = start(
        Duration::from_millis(1500),
        Duration::from_millis(500),
        Duration::from_secs(5),
    )
    .await;
    assert_eq!(health(&addr).await.unwrap(), ServingStatus::Serving);

    // One call in flight when the shutdown starts.
    let mut client = KeysServiceClient::new(channel(&addr).await);
    let in_flight = tokio::spawn(async move {
        client
            .sign_access_token(authed(SignAccessTokenRequest::default()))
            .await
    });
    tokio::time::sleep(Duration::from_millis(100)).await;
    let started = Instant::now();
    shutdown.cancel();

    // Stage 1: NOT_SERVING within a second, new calls still answered.
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(health(&addr).await.unwrap(), ServingStatus::NotServing);
    // Reproduces the gap: only the named service flipped, so a probe that
    // names none (the k8s default) still read SERVING during the drain.
    assert_eq!(
        health_of(&addr, "").await.unwrap(),
        ServingStatus::NotServing
    );
    let mut late = KeysServiceClient::new(channel(&addr).await);
    assert!(
        late.verify_signature(authed(VerifySignatureRequest::default()))
            .await
            .unwrap()
            .into_inner()
            .valid
    );

    // Stage 2: the in-flight call finishes, then serve returns.
    let answer = in_flight.await.unwrap().unwrap().into_inner();
    assert_eq!(answer.token, "done");
    let drain = task.await.unwrap().unwrap();
    assert_eq!(drain, Drain::Complete);
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "{:?}",
        started.elapsed()
    );
}

#[tokio::test]
async fn the_drain_is_bounded() {
    let (addr, shutdown, task) = start(
        Duration::from_secs(60),
        Duration::ZERO,
        Duration::from_millis(500),
    )
    .await;
    let mut client = KeysServiceClient::new(channel(&addr).await);
    let _stuck = tokio::spawn(async move {
        client
            .sign_access_token(authed(SignAccessTokenRequest::default()))
            .await
    });
    tokio::time::sleep(Duration::from_millis(100)).await;

    let started = Instant::now();
    shutdown.cancel();
    let drain = task.await.unwrap().unwrap();
    assert_eq!(drain, Drain::TimedOut);
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "{:?}",
        started.elapsed()
    );
}

/// Kills the child on drop, so a failed assertion leaves no process behind.
struct Process(Child);

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
    }
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

/// The real binary under SIGTERM: health flips, calls keep working during
/// the delay, the process exits 0 within delay + drain.
#[cfg(unix)]
#[tokio::test]
async fn the_binary_drains_on_sigterm_and_exits_zero() {
    let (grpc, ops) = (free_port(), free_port());
    let mut child = Process(
        Command::new(env!("CARGO_BIN_EXE_keys"))
            .env(
                "API_KEY_SEAL_KEY",
                "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI",
            )
            .env(
                "JWT_PRIVATE_KEY",
                "nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A",
            )
            .env("AUTH_HMAC_KEY", "hmac-key-for-shutdown-tests-32-chars!")
            .env("KEYS_SERVICE_TOKEN", TOKEN)
            .env("KEYS_ADMIN_TOKEN", ADMIN_TOKEN)
            .env("KEYS_DATA_TOKEN", DATA_TOKEN)
            .env(
                "USER_DATA_KEY",
                "AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM",
            )
            .env("GRPC_PORT", grpc.to_string())
            .env("OPS_PORT", ops.to_string())
            .env("SHUTDOWN_DELAY_MS", "1500")
            .env("DRAIN_TIMEOUT_MS", "5000")
            .env("RUST_LOG", "warn")
            .env_remove("OTEL_EXPORTER_OTLP_ENDPOINT")
            .env_remove("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")
            .stdout(Stdio::null())
            .spawn()
            .expect("spawn the keys binary"),
    );
    let addr = format!("http://127.0.0.1:{grpc}");
    let deadline = Instant::now() + Duration::from_secs(20);
    while health(&addr).await.ok() != Some(ServingStatus::Serving) {
        assert!(Instant::now() < deadline, "the binary never became healthy");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    // What the kubelet asks, whose gRPC probe speaks no TLS.
    assert!(http_get(ops, "/ready").await.starts_with("HTTP/1.1 200"));

    let started = Instant::now();
    let pid = child.0.id().to_string();
    assert!(Command::new("kill")
        .args(["-TERM", &pid])
        .status()
        .unwrap()
        .success());

    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(health(&addr).await.unwrap(), ServingStatus::NotServing);
    assert!(http_get(ops, "/ready").await.starts_with("HTTP/1.1 503"));
    let mut client = KeysServiceClient::new(channel(&addr).await);
    let token = client
        .sign_access_token(authed(SignAccessTokenRequest {
            user_id: "u1".into(),
            tenant_id: "t".into(),
            token_id: "j1".into(),
            ttl_seconds: 60,
            ..Default::default()
        }))
        .await
        .expect("served during the shutdown delay");
    assert_eq!(token.into_inner().token.split('.').count(), 3);
    let metrics = http_get(ops, "/metrics").await;
    assert!(
        metrics.contains("tropis_rpc_server_requests_total"),
        "{metrics}"
    );

    let status = loop {
        if let Some(status) = child.0.try_wait().unwrap() {
            break status;
        }
        assert!(
            started.elapsed() < Duration::from_secs(8),
            "still running after the shutdown budget"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    assert!(status.success(), "exit status {status}");
    assert!(
        started.elapsed() >= Duration::from_millis(1500),
        "left before the delay"
    );
}

/// `GET path` over a raw socket (no HTTP client dependency for one call).
async fn http_get(port: u16, path: &str) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    stream
        .write_all(
            format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
                .as_bytes(),
        )
        .await
        .unwrap();
    let mut body = String::new();
    stream.read_to_string(&mut body).await.unwrap();
    body
}
