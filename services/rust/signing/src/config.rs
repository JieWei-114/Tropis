//! Env parsing + validation. Fail fast at startup with a clear message that
//! names the key and the expected shape — mirrors the backend's Joi env
//! validation (`src/config/env.validation.ts`). No key with a secret has a
//! default: a service that starts without its keys would look healthy and
//! reject every call.
//!
//! Secrets arrive as environment variables injected by the platform
//! (Kubernetes: the Secret External Secrets Operator syncs from Vault; compose:
//! the dev values) — the service itself never talks to Vault.

use std::collections::{BTreeSet, HashMap};
use std::fmt;
use std::time::Duration;

use serde_json::Value;

/// The `API_KEYS` shape, quoted in every error about it.
const API_KEYS_SHAPE: &str = r#"a JSON map {"<keyId>": {"secret": "<secret>", "tenantId": "<tenant>"}} (or keyId -> bare secret) with at least one key"#;

/// Shortest accepted `SERVICE_TOKEN`, as for the backend's `JWT_SECRET`.
pub const SERVICE_TOKEN_MIN_LEN: usize = 32;

/// Longest a request may run (`grpc/hardening.rs`); the drain must outlast it.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

/// Secret of one `API_KEYS` entry: the backend's `{secret, tenantId}` object,
/// or a bare secret string. Only the secret matters here; the tenant binding
/// is enforced by the backend.
fn entry_secret(id: &str, entry: Value) -> Result<String, String> {
    let secret = match entry {
        Value::String(secret) => secret,
        Value::Object(mut fields) => match fields.remove("secret") {
            Some(Value::String(secret)) => secret,
            _ => {
                return Err(format!(
                    "API_KEYS entry {id} has no string secret; expected {API_KEYS_SHAPE}"
                ))
            }
        },
        _ => {
            return Err(format!(
                "API_KEYS entry {id} is neither a secret nor an object; expected {API_KEYS_SHAPE}"
            ))
        }
    };
    if secret.is_empty() {
        return Err(format!("API_KEYS entry {id} has an empty secret"));
    }
    Ok(secret)
}

/// Typed, validated service configuration. Built once in `main.rs`.
#[derive(Clone)]
pub struct Config {
    /// keyId -> secret, from the `API_KEYS` JSON map the backend also reads.
    pub api_keys: HashMap<String, String>,
    /// `SERVICE_TOKEN`: every SigningService call must carry it in
    /// `x-service-token` (the backend's internal-tier identity).
    pub service_token: String,
    /// Listen port from `GRPC_PORT` (default 50052).
    pub grpc_port: u16,
    /// `/metrics` port from `OPS_PORT` (default 9464), never routed by an
    /// ingress.
    pub ops_port: u16,
    /// `SHUTDOWN_DELAY_MS` (default 10 000): how long the service keeps
    /// serving after it reports NOT_SERVING, so load balancers stop routing
    /// to it before it stops accepting.
    pub shutdown_delay: Duration,
    /// `DRAIN_TIMEOUT_MS` (default 10 000): the longest the in-flight calls
    /// may take to finish once accepting stopped. At least `REQUEST_TIMEOUT`.
    pub drain_timeout: Duration,
}

/// Secrets never print: key ids and lengths only.
impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let key_ids: BTreeSet<&str> = self.api_keys.keys().map(String::as_str).collect();
        f.debug_struct("Config")
            .field("api_key_ids", &key_ids)
            .field("service_token", &"<redacted>")
            .field("grpc_port", &self.grpc_port)
            .field("ops_port", &self.ops_port)
            .field("shutdown_delay", &self.shutdown_delay)
            .field("drain_timeout", &self.drain_timeout)
            .finish()
    }
}

/// The raw environment values `Config::parse` validates.
#[derive(Default)]
pub struct RawEnv<'a> {
    pub api_keys: Option<&'a str>,
    pub service_token: Option<&'a str>,
    pub grpc_port: Option<&'a str>,
    pub ops_port: Option<&'a str>,
    pub shutdown_delay_ms: Option<&'a str>,
    pub drain_timeout_ms: Option<&'a str>,
}

impl Config {
    /// Reads and validates the configuration from the environment.
    pub fn from_env() -> Result<Self, String> {
        let var = |key: &str| std::env::var(key).ok();
        let (keys, token, grpc, ops, delay, drain) = (
            var("API_KEYS"),
            var("SERVICE_TOKEN"),
            var("GRPC_PORT"),
            var("OPS_PORT"),
            var("SHUTDOWN_DELAY_MS"),
            var("DRAIN_TIMEOUT_MS"),
        );
        Self::parse(&RawEnv {
            api_keys: keys.as_deref(),
            service_token: token.as_deref(),
            grpc_port: grpc.as_deref(),
            ops_port: ops.as_deref(),
            shutdown_delay_ms: delay.as_deref(),
            drain_timeout_ms: drain.as_deref(),
        })
    }

    /// Pure parse/validate step, separated from env access for testability.
    pub fn parse(env: &RawEnv<'_>) -> Result<Self, String> {
        let raw_keys = env
            .api_keys
            .filter(|v| !v.trim().is_empty())
            .ok_or_else(|| format!("API_KEYS is required: {API_KEYS_SHAPE}"))?;
        let entries: HashMap<String, Value> = serde_json::from_str(raw_keys)
            .map_err(|e| format!("API_KEYS is not a JSON map ({e}); expected {API_KEYS_SHAPE}"))?;
        if entries.is_empty() {
            return Err(format!("API_KEYS has no key; expected {API_KEYS_SHAPE}"));
        }
        let api_keys = entries
            .into_iter()
            .map(|(id, entry)| entry_secret(&id, entry).map(|secret| (id, secret)))
            .collect::<Result<HashMap<_, _>, _>>()?;

        let service_token = env.service_token.unwrap_or_default().to_string();
        if service_token.len() < SERVICE_TOKEN_MIN_LEN {
            return Err(format!(
                "SERVICE_TOKEN is required: at least {SERVICE_TOKEN_MIN_LEN} characters, the same value the calling backend sends in x-service-token"
            ));
        }

        let drain_timeout = millis("DRAIN_TIMEOUT_MS", env.drain_timeout_ms, 10_000)?;
        if drain_timeout < REQUEST_TIMEOUT {
            return Err(format!(
                "DRAIN_TIMEOUT_MS must be at least the request timeout ({} ms)",
                REQUEST_TIMEOUT.as_millis()
            ));
        }
        Ok(Self {
            api_keys,
            service_token,
            grpc_port: port("GRPC_PORT", env.grpc_port, 50052)?,
            ops_port: port("OPS_PORT", env.ops_port, 9464)?,
            shutdown_delay: millis("SHUTDOWN_DELAY_MS", env.shutdown_delay_ms, 10_000)?,
            drain_timeout,
        })
    }
}

fn port(key: &str, raw: Option<&str>, default: u16) -> Result<u16, String> {
    raw.map_or(Ok(default), |p| {
        p.parse()
            .map_err(|e| format!("{key} is not a valid port ({e}): expected 1-65535"))
    })
}

fn millis(key: &str, raw: Option<&str>, default: u64) -> Result<Duration, String> {
    raw.map_or(Ok(default), |v| {
        v.parse()
            .map_err(|e| format!("{key} is not a whole number of milliseconds ({e})"))
    })
    .map(Duration::from_millis)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "service-token-for-unit-tests-32chars!";

    fn env<'a>(keys: &'a str) -> RawEnv<'a> {
        RawEnv {
            api_keys: Some(keys),
            service_token: Some(TOKEN),
            ..RawEnv::default()
        }
    }

    #[test]
    fn parses_defaults() {
        let cfg = Config::parse(&env(r#"{"svc":"secret"}"#)).unwrap();
        assert_eq!(cfg.grpc_port, 50052);
        assert_eq!(cfg.ops_port, 9464);
        assert_eq!(cfg.shutdown_delay, Duration::from_secs(10));
        assert_eq!(cfg.drain_timeout, Duration::from_secs(10));
        assert_eq!(cfg.service_token, TOKEN);
    }

    #[test]
    fn parses_keys_and_ports() {
        let cfg = Config::parse(&RawEnv {
            grpc_port: Some("50099"),
            ops_port: Some("9999"),
            shutdown_delay_ms: Some("0"),
            ..env(r#"{"svc":"secret"}"#)
        })
        .unwrap();
        assert_eq!(cfg.api_keys.get("svc").map(String::as_str), Some("secret"));
        assert_eq!(cfg.grpc_port, 50099);
        assert_eq!(cfg.ops_port, 9999);
        assert_eq!(cfg.shutdown_delay, Duration::ZERO);
    }

    #[test]
    fn parses_tenant_bound_keys() {
        let cfg = Config::parse(&env(r#"{"svc":{"secret":"s3","tenantId":"acme"}}"#)).unwrap();
        assert_eq!(cfg.api_keys.get("svc").map(String::as_str), Some("s3"));
    }

    #[test]
    fn requires_api_keys_and_names_the_shape() {
        for keys in [None, Some(""), Some("{}")] {
            let err = Config::parse(&RawEnv {
                api_keys: keys,
                ..env("")
            })
            .unwrap_err();
            assert!(err.starts_with("API_KEYS"), "{err}");
            assert!(err.contains(r#"{"<keyId>": {"secret""#), "{err}");
        }
    }

    #[test]
    fn rejects_invalid_api_keys() {
        let err = Config::parse(&env("not-json")).unwrap_err();
        assert!(err.contains("API_KEYS is not a JSON map"), "{err}");
        let err = Config::parse(&env(r#"{"svc":{"secret":""}}"#)).unwrap_err();
        assert!(err.contains("empty secret"), "{err}");
    }

    #[test]
    fn requires_a_service_token() {
        for token in [None, Some(""), Some("short")] {
            let err = Config::parse(&RawEnv {
                service_token: token,
                ..env(r#"{"svc":"s"}"#)
            })
            .unwrap_err();
            assert!(err.starts_with("SERVICE_TOKEN is required"), "{err}");
        }
    }

    #[test]
    fn rejects_invalid_port() {
        let err = Config::parse(&RawEnv {
            grpc_port: Some("banana"),
            ..env(r#"{"svc":"s"}"#)
        })
        .unwrap_err();
        assert!(err.contains("GRPC_PORT is not a valid port"), "{err}");
    }

    #[test]
    fn the_drain_outlasts_a_request() {
        let err = Config::parse(&RawEnv {
            drain_timeout_ms: Some("1000"),
            ..env(r#"{"svc":"s"}"#)
        })
        .unwrap_err();
        assert!(err.starts_with("DRAIN_TIMEOUT_MS"), "{err}");
    }

    #[test]
    fn debug_never_prints_a_secret() {
        let cfg = Config::parse(&env(r#"{"svc":"super-secret-value"}"#)).unwrap();
        let printed = format!("{cfg:?}");
        assert!(printed.contains("svc"), "{printed}");
        assert!(!printed.contains("super-secret-value"), "{printed}");
        assert!(!printed.contains(TOKEN), "{printed}");
    }
}
