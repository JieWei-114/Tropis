//! Env parsing + validation. Fail fast at startup with a clear message that
//! names the key and the expected shape — mirrors the backend's Joi env
//! validation (`src/config/env.validation.ts`). No key with a secret has a
//! default: a service that starts without its keys would look healthy and
//! reject every call.
//!
//! Secrets arrive as environment variables injected by the platform
//! (Kubernetes: the Secret External Secrets Operator syncs from Vault; compose:
//! the dev values) — the service itself never talks to Vault.

use std::fmt;
use std::path::PathBuf;
use std::time::Duration;

use crate::domain::token::seed_from;

/// Shortest accepted `KEYS_SERVICE_TOKEN` and `AUTH_HMAC_KEY`, as the
/// backend's validation demands.
pub const SECRET_MIN_LEN: usize = 32;

/// Longest a request may run (`grpc/hardening.rs`); the drain must outlast it.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

/// Typed, validated service configuration. Built once in `main.rs`.
#[derive(Clone)]
pub struct Config {
    /// `JWT_PRIVATE_KEY`: signs access tokens (Ed25519, 32 random bytes in
    /// base64url). Verifiers hold its public half in `JWT_PUBLIC_KEYS`.
    pub(crate) jwt_private_key: [u8; 32],
    /// `AUTH_HMAC_KEY`: master key of the keyed HMAC.
    pub(crate) auth_hmac_key: String,
    /// `AUTH_HMAC_KEY_PREVIOUS`: the one before the last rotation, if any.
    pub(crate) auth_hmac_key_previous: Option<String>,
    /// `API_KEY_SEAL_KEY`: encrypts the partners' API key secrets the backend
    /// stores (32 random bytes in base64url).
    pub(crate) api_key_seal_key: [u8; 32],
    /// `API_KEY_SEAL_KEY_PREVIOUS`: the one before the last rotation, if any.
    pub(crate) api_key_seal_key_previous: Option<[u8; 32]>,
    /// `USER_DATA_KEY`: wraps the keys that people's names, emails and ages are
    /// encrypted with (32 random bytes in base64url).
    pub(crate) user_data_key: [u8; 32],
    /// `USER_DATA_KEY_PREVIOUS`: the one before the last rotation, if any.
    pub(crate) user_data_key_previous: Option<[u8; 32]>,
    /// `KEYS_SERVICE_TOKEN`: the `x-service-token` of the role people sign in
    /// through.
    pub service_token: String,
    /// `KEYS_ADMIN_TOKEN`: that of the role that issues partner API keys and
    /// data keys (`grpc/auth.rs` says what each may call).
    pub admin_token: String,
    /// `KEYS_DATA_TOKEN`: that of every role that reads user records. It opens
    /// their data keys and nothing else.
    pub data_token: String,
    /// Listen port from `GRPC_PORT` (default 50052).
    pub grpc_port: u16,
    /// `/metrics` port from `OPS_PORT` (default 9464), never routed by an
    /// ingress.
    pub ops_port: u16,
    /// `MTLS_DIR`: `tls.crt`, `tls.key` and `ca.crt`, as cert-manager writes
    /// them. Set, the gRPC port speaks TLS only, to callers whose certificate
    /// that CA signed. Unset, plaintext: for local development.
    pub mtls_dir: Option<PathBuf>,
    /// `SHUTDOWN_DELAY_MS` (default 10 000): how long the service keeps
    /// serving after it reports NOT_SERVING, so load balancers stop routing
    /// to it before it stops accepting.
    pub shutdown_delay: Duration,
    /// `DRAIN_TIMEOUT_MS` (default 10 000): the longest the in-flight calls
    /// may take to finish once accepting stopped. At least `REQUEST_TIMEOUT`.
    pub drain_timeout: Duration,
}

/// Secrets never print.
impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Config")
            .field("jwt_private_key", &"<redacted>")
            .field("auth_hmac_key", &"<redacted>")
            .field("hmac_rotating", &self.auth_hmac_key_previous.is_some())
            .field("api_key_seal_key", &"<redacted>")
            .field("seal_rotating", &self.api_key_seal_key_previous.is_some())
            .field("user_data_key", &"<redacted>")
            .field("user_data_rotating", &self.user_data_key_previous.is_some())
            .field("service_token", &"<redacted>")
            .field("admin_token", &"<redacted>")
            .field("data_token", &"<redacted>")
            .field("grpc_port", &self.grpc_port)
            .field("ops_port", &self.ops_port)
            .field("mtls_dir", &self.mtls_dir)
            .field("shutdown_delay", &self.shutdown_delay)
            .field("drain_timeout", &self.drain_timeout)
            .finish()
    }
}

/// The raw environment values `Config::parse` validates.
#[derive(Default)]
pub struct RawEnv<'a> {
    pub jwt_private_key: Option<&'a str>,
    pub auth_hmac_key: Option<&'a str>,
    pub auth_hmac_key_previous: Option<&'a str>,
    pub api_key_seal_key: Option<&'a str>,
    pub api_key_seal_key_previous: Option<&'a str>,
    pub user_data_key: Option<&'a str>,
    pub user_data_key_previous: Option<&'a str>,
    pub service_token: Option<&'a str>,
    pub admin_token: Option<&'a str>,
    pub data_token: Option<&'a str>,
    pub grpc_port: Option<&'a str>,
    pub ops_port: Option<&'a str>,
    pub mtls_dir: Option<&'a str>,
    pub shutdown_delay_ms: Option<&'a str>,
    pub drain_timeout_ms: Option<&'a str>,
}

impl Config {
    /// Reads and validates the configuration from the environment.
    pub fn from_env() -> Result<Self, String> {
        let var = |key: &str| std::env::var(key).ok();
        Self::parse(&RawEnv {
            jwt_private_key: var("JWT_PRIVATE_KEY").as_deref(),
            auth_hmac_key: var("AUTH_HMAC_KEY").as_deref(),
            auth_hmac_key_previous: var("AUTH_HMAC_KEY_PREVIOUS").as_deref(),
            api_key_seal_key: var("API_KEY_SEAL_KEY").as_deref(),
            api_key_seal_key_previous: var("API_KEY_SEAL_KEY_PREVIOUS").as_deref(),
            user_data_key: var("USER_DATA_KEY").as_deref(),
            user_data_key_previous: var("USER_DATA_KEY_PREVIOUS").as_deref(),
            service_token: var("KEYS_SERVICE_TOKEN").as_deref(),
            admin_token: var("KEYS_ADMIN_TOKEN").as_deref(),
            data_token: var("KEYS_DATA_TOKEN").as_deref(),
            grpc_port: var("GRPC_PORT").as_deref(),
            ops_port: var("OPS_PORT").as_deref(),
            mtls_dir: var("MTLS_DIR").as_deref(),
            shutdown_delay_ms: var("SHUTDOWN_DELAY_MS").as_deref(),
            drain_timeout_ms: var("DRAIN_TIMEOUT_MS").as_deref(),
        })
    }

    /// Pure parse/validate step, separated from env access for testability.
    pub fn parse(env: &RawEnv<'_>) -> Result<Self, String> {
        let jwt_private_key = env.jwt_private_key.and_then(seed_from).ok_or(
            "JWT_PRIVATE_KEY is required: 32 bytes in base64url (`make auth-keys` prints a set)",
        )?;
        let auth_hmac_key = secret("AUTH_HMAC_KEY", env.auth_hmac_key)?;
        let auth_hmac_key_previous = match env.auth_hmac_key_previous.filter(|v| !v.is_empty()) {
            None => None,
            previous => Some(secret("AUTH_HMAC_KEY_PREVIOUS", previous)?),
        };

        let api_key_seal_key = seal_key("API_KEY_SEAL_KEY", env.api_key_seal_key)?;
        let api_key_seal_key_previous =
            previous_seal_key("API_KEY_SEAL_KEY_PREVIOUS", env.api_key_seal_key_previous)?;
        let user_data_key = seal_key("USER_DATA_KEY", env.user_data_key)?;
        let user_data_key_previous =
            previous_seal_key("USER_DATA_KEY_PREVIOUS", env.user_data_key_previous)?;

        let service_token = secret("KEYS_SERVICE_TOKEN", env.service_token)?;
        let admin_token = secret("KEYS_ADMIN_TOKEN", env.admin_token)?;
        let data_token = secret("KEYS_DATA_TOKEN", env.data_token)?;
        // One value for two would hand one role the rights of the other.
        if admin_token == service_token || data_token == service_token || data_token == admin_token
        {
            return Err(
                "KEYS_SERVICE_TOKEN, KEYS_ADMIN_TOKEN and KEYS_DATA_TOKEN must differ".into(),
            );
        }

        let drain_timeout = millis("DRAIN_TIMEOUT_MS", env.drain_timeout_ms, 10_000)?;
        if drain_timeout < REQUEST_TIMEOUT {
            return Err(format!(
                "DRAIN_TIMEOUT_MS must be at least the request timeout ({} ms)",
                REQUEST_TIMEOUT.as_millis()
            ));
        }
        Ok(Self {
            jwt_private_key,
            auth_hmac_key,
            auth_hmac_key_previous,
            api_key_seal_key,
            api_key_seal_key_previous,
            user_data_key,
            user_data_key_previous,
            service_token,
            admin_token,
            data_token,
            grpc_port: port("GRPC_PORT", env.grpc_port, 50052)?,
            ops_port: port("OPS_PORT", env.ops_port, 9464)?,
            mtls_dir: env.mtls_dir.filter(|v| !v.is_empty()).map(PathBuf::from),
            shutdown_delay: millis("SHUTDOWN_DELAY_MS", env.shutdown_delay_ms, 10_000)?,
            drain_timeout,
        })
    }
}

fn secret(key: &str, raw: Option<&str>) -> Result<String, String> {
    raw.filter(|v| v.len() >= SECRET_MIN_LEN)
        .map(str::to_owned)
        .ok_or_else(|| format!("{key} is required: at least {SECRET_MIN_LEN} characters"))
}

fn seal_key(key: &str, raw: Option<&str>) -> Result<[u8; 32], String> {
    raw.and_then(seed_from).ok_or_else(|| {
        format!("{key} is required: 32 bytes in base64url (`make auth-keys` prints a set)")
    })
}

fn previous_seal_key(key: &str, raw: Option<&str>) -> Result<Option<[u8; 32]>, String> {
    match raw.filter(|v| !v.is_empty()) {
        None => Ok(None),
        previous => seal_key(key, previous).map(Some),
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
    const ADMIN_TOKEN: &str = "admin-token-for-unit-tests-of-32-chars";
    const DATA_TOKEN: &str = "data-token-for-unit-tests-of-32-chars!";
    const USER_KEY: &str = "AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM";
    const HMAC_KEY: &str = "hmac-key-for-unit-tests-of-32-chars!!";
    const JWT_KEY: &str = "nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A";
    const SEAL_KEY: &str = "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI";

    fn env() -> RawEnv<'static> {
        RawEnv {
            jwt_private_key: Some(JWT_KEY),
            auth_hmac_key: Some(HMAC_KEY),
            api_key_seal_key: Some(SEAL_KEY),
            user_data_key: Some(USER_KEY),
            service_token: Some(TOKEN),
            admin_token: Some(ADMIN_TOKEN),
            data_token: Some(DATA_TOKEN),
            ..RawEnv::default()
        }
    }

    fn refusal(env: RawEnv<'_>) -> String {
        Config::parse(&env).unwrap_err()
    }

    #[test]
    fn parses_defaults() {
        let cfg = Config::parse(&env()).unwrap();
        assert_eq!(cfg.grpc_port, 50052);
        assert_eq!(cfg.ops_port, 9464);
        assert_eq!(cfg.shutdown_delay, Duration::from_secs(10));
        assert_eq!(cfg.drain_timeout, Duration::from_secs(10));
        assert_eq!(cfg.service_token, TOKEN);
        assert_eq!(cfg.admin_token, ADMIN_TOKEN);
        assert!(cfg.auth_hmac_key_previous.is_none());
        assert_eq!(cfg.api_key_seal_key, [2; 32]);
        assert!(cfg.api_key_seal_key_previous.is_none());
        assert_eq!(cfg.user_data_key, [3; 32]);
        assert!(cfg.user_data_key_previous.is_none());
    }

    #[test]
    fn parses_ports() {
        let cfg = Config::parse(&RawEnv {
            grpc_port: Some("50099"),
            ops_port: Some("9999"),
            shutdown_delay_ms: Some("0"),
            ..env()
        })
        .unwrap();
        assert_eq!(cfg.grpc_port, 50099);
        assert_eq!(cfg.ops_port, 9999);
        assert_eq!(cfg.shutdown_delay, Duration::ZERO);
    }

    #[test]
    fn a_missing_or_malformed_secret_is_refused_by_name() {
        for bad in [None, Some(""), Some("short")] {
            let err = refusal(RawEnv {
                jwt_private_key: bad,
                ..env()
            });
            assert!(err.starts_with("JWT_PRIVATE_KEY is required"), "{err}");
            let err = refusal(RawEnv {
                auth_hmac_key: bad,
                ..env()
            });
            assert!(err.starts_with("AUTH_HMAC_KEY is required"), "{err}");
            let err = refusal(RawEnv {
                service_token: bad,
                ..env()
            });
            assert!(err.starts_with("KEYS_SERVICE_TOKEN is required"), "{err}");
            let err = refusal(RawEnv {
                admin_token: bad,
                ..env()
            });
            assert!(err.starts_with("KEYS_ADMIN_TOKEN is required"), "{err}");
            let err = refusal(RawEnv {
                api_key_seal_key: bad,
                ..env()
            });
            assert!(err.starts_with("API_KEY_SEAL_KEY is required"), "{err}");
            let err = refusal(RawEnv {
                user_data_key: bad,
                ..env()
            });
            assert!(err.starts_with("USER_DATA_KEY is required"), "{err}");
            let err = refusal(RawEnv {
                data_token: bad,
                ..env()
            });
            assert!(err.starts_with("KEYS_DATA_TOKEN is required"), "{err}");
        }
        let err = refusal(RawEnv {
            api_key_seal_key_previous: Some("short"),
            ..env()
        });
        assert!(err.starts_with("API_KEY_SEAL_KEY_PREVIOUS"), "{err}");
        let err = refusal(RawEnv {
            auth_hmac_key_previous: Some("short"),
            ..env()
        });
        assert!(err.starts_with("AUTH_HMAC_KEY_PREVIOUS"), "{err}");
    }

    #[test]
    fn no_two_callers_share_a_token() {
        for (admin, data) in [
            (TOKEN, DATA_TOKEN),
            (ADMIN_TOKEN, TOKEN),
            (DATA_TOKEN, DATA_TOKEN),
        ] {
            let err = refusal(RawEnv {
                admin_token: Some(admin),
                data_token: Some(data),
                ..env()
            });
            assert!(err.contains("must differ"), "{err}");
            assert!(!err.contains(TOKEN), "{err}");
        }
    }

    #[test]
    fn rejects_invalid_port() {
        let err = Config::parse(&RawEnv {
            grpc_port: Some("banana"),
            ..env()
        })
        .unwrap_err();
        assert!(err.contains("GRPC_PORT is not a valid port"), "{err}");
    }

    #[test]
    fn the_drain_outlasts_a_request() {
        let err = Config::parse(&RawEnv {
            drain_timeout_ms: Some("1000"),
            ..env()
        })
        .unwrap_err();
        assert!(err.starts_with("DRAIN_TIMEOUT_MS"), "{err}");
    }

    #[test]
    fn debug_never_prints_a_secret() {
        let printed = format!("{:?}", Config::parse(&env()).unwrap());
        // 157 is the private key's first byte; the seal key is all twos.
        for secret in [
            SEAL_KEY,
            "2, 2",
            USER_KEY,
            "3, 3",
            TOKEN,
            ADMIN_TOKEN,
            DATA_TOKEN,
            HMAC_KEY,
            JWT_KEY,
            "157",
        ] {
            assert!(!printed.contains(secret), "{printed}");
        }
    }
}
