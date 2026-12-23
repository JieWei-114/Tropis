//! HMAC-SHA256 request-signature computation & verification.
//!
//! Implements the scheme from `docs/api-conventions.md`, byte-for-byte
//! compatible with the TypeScript implementations:
//!
//! - backend guard: `apps/backend/src/transport/http/guards/signature.guard.ts`
//! - SDK client:    `packages/sdk/src/signing/index.ts`
//!
//! Canonical string:
//!
//! ```text
//! METHOD \n PATH \n timestamp \n nonce \n SHA256(body) as lowercase hex
//! signature = hex(HMAC-SHA256(secret, canonical))
//! ```
//!
//! This service is *pure computation* and therefore stateless and
//! horizontally scalable — that is the point of the Rust example. Nonce
//! replay dedup (Redis `SET NX EX 300`) is deliberately NOT here: it is
//! owned by the gateway/backend caller, which has the Redis connection
//! and the request context.

use std::collections::HashMap;
use std::fmt;
use std::time::{SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::error::DomainError;

/// Signed requests are valid for ±300 s around the server clock — mirrors
/// `SIGNATURE_MAX_SKEW_SECONDS` in the backend guard. The window assumes the
/// nodes keep time with NTP: a clock off by more than it rejects every valid
/// request (ClockSkewHigh alerts at one second, infra/prometheus/alerts-k8s.yml).
pub(crate) const SIGNATURE_MAX_SKEW_SECONDS: u64 = 300;

/// Verification reason strings — the shared vocabulary with the TS guard
/// (`VerifySignatureResponse.reason` in the proto contract).
pub(crate) const REASON_OK: &str = "OK";
pub(crate) const REASON_SIGNATURE_EXPIRED: &str = "SIGNATURE_EXPIRED";
pub(crate) const REASON_API_KEY_UNKNOWN: &str = "API_KEY_UNKNOWN";
pub(crate) const REASON_SIGNATURE_INVALID: &str = "SIGNATURE_INVALID";

type HmacSha256 = Hmac<Sha256>;

/// A request to sign/verify, already decoded from the transport.
/// Plain data — keeps `domain/` free of proto/tonic types.
#[derive(Debug, Clone)]
pub(crate) struct SigningInput<'a> {
    pub method: &'a str,
    pub path: &'a str,
    pub timestamp: i64,
    pub nonce: &'a str,
    pub body: &'a [u8],
    pub key_id: &'a str,
}

/// Outcome of a verification — maps 1:1 onto the proto's `valid` + `reason`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum VerifyOutcome {
    Valid,
    Expired,
    UnknownKey,
    Invalid,
}

impl VerifyOutcome {
    pub(crate) fn is_valid(self) -> bool {
        matches!(self, Self::Valid)
    }

    pub(crate) fn reason(self) -> &'static str {
        match self {
            Self::Valid => REASON_OK,
            Self::Expired => REASON_SIGNATURE_EXPIRED,
            Self::UnknownKey => REASON_API_KEY_UNKNOWN,
            Self::Invalid => REASON_SIGNATURE_INVALID,
        }
    }
}

/// Builds the canonical string. Must match `buildCanonicalString` in the
/// backend guard and the SDK.
pub(crate) fn build_canonical_string(
    method: &str,
    path: &str,
    timestamp: i64,
    nonce: &str,
    body: &[u8],
) -> String {
    let body_hash = hex::encode(Sha256::digest(body));
    format!(
        "{}\n{}\n{}\n{}\n{}",
        method.to_uppercase(),
        path,
        timestamp,
        nonce,
        body_hash
    )
}

/// `hex(HMAC-SHA256(secret, canonical))`, lowercase.
pub(crate) fn compute_signature(secret: &str, canonical: &str) -> String {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(canonical.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Current unix time in seconds.
pub(crate) fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock before unix epoch")
        .as_secs() as i64
}

/// Key store: `{keyId: secret}` — the same JSON map format the backend
/// uses in the `API_KEYS` env var (parsed/validated in `config.rs`).
#[derive(Default, Clone)]
pub(crate) struct KeyStore {
    keys: HashMap<String, String>,
}

/// Secrets never print: the number of keys only.
impl fmt::Debug for KeyStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("KeyStore")
            .field("keys", &self.keys.len())
            .finish()
    }
}

impl KeyStore {
    pub(crate) fn new(keys: HashMap<String, String>) -> Self {
        Self { keys }
    }

    fn secret(&self, key_id: &str) -> Option<&str> {
        self.keys.get(key_id).map(String::as_str)
    }

    /// Computes the signature for `input`, or `UnknownApiKey` if the key
    /// id has no configured secret.
    pub(crate) fn compute(&self, input: &SigningInput<'_>) -> Result<String, DomainError> {
        let secret = self
            .secret(input.key_id)
            .ok_or(DomainError::UnknownApiKey)?;
        let canonical = build_canonical_string(
            input.method,
            input.path,
            input.timestamp,
            input.nonce,
            input.body,
        );
        Ok(compute_signature(secret, &canonical))
    }

    /// Verifies `signature` against `input` at time `now`:
    ///
    /// 1. Timestamp window ±300 s (mirrors the TS guard order; header
    ///    presence is the transport's concern — proto fields exist). The
    ///    distance is taken as an unsigned `abs_diff`, so no timestamp — not
    ///    even `i64::MIN` — can overflow it into a value inside the window.
    /// 2. Key lookup.
    /// 3. Recompute and compare constant-time (`subtle::ConstantTimeEq`).
    ///    Nonce replay dedup is the caller's concern — see module docs.
    pub(crate) fn verify(
        &self,
        input: &SigningInput<'_>,
        signature: &str,
        now: i64,
    ) -> VerifyOutcome {
        if now.abs_diff(input.timestamp) > SIGNATURE_MAX_SKEW_SECONDS {
            return VerifyOutcome::Expired;
        }
        let Ok(expected) = self.compute(input) else {
            return VerifyOutcome::UnknownKey;
        };
        if bool::from(expected.as_bytes().ct_eq(signature.as_bytes())) {
            VerifyOutcome::Valid
        } else {
            VerifyOutcome::Invalid
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The request-signing test vector every implementation's tests read
    /// (testdata/signing/vector.json): the backend guard and adapters, the TS
    /// SDK and this service pin the same canonical string → signature pair
    /// from one copy, so they cannot drift apart.
    struct Vector {
        method: &'static str,
        path: &'static str,
        timestamp: i64,
        nonce: &'static str,
        body: &'static str,
        key_id: &'static str,
        secret: &'static str,
        body_sha256: &'static str,
        expected_signature: &'static str,
    }

    static VECTOR: std::sync::LazyLock<Vector> = std::sync::LazyLock::new(|| {
        let json: serde_json::Value =
            serde_json::from_str(include_str!("../../../../../testdata/signing/vector.json"))
                .expect("testdata/signing/vector.json is JSON");
        // Leaked once per test binary: the tests hold the fields as
        // &'static str, as the inputs they build borrow them.
        let field = |name: &str| -> &'static str {
            let value = json[name]
                .as_str()
                .unwrap_or_else(|| panic!("vector.json has no string {name}"));
            Box::leak(value.to_owned().into_boxed_str())
        };
        Vector {
            method: field("method"),
            path: field("path"),
            timestamp: json["timestamp"].as_i64().expect("vector.json timestamp"),
            nonce: field("nonce"),
            body: field("body"),
            key_id: field("keyId"),
            secret: field("secret"),
            body_sha256: field("bodySha256"),
            expected_signature: field("expectedSignature"),
        }
    });

    fn store() -> KeyStore {
        KeyStore::new(HashMap::from([(
            VECTOR.key_id.to_string(),
            VECTOR.secret.to_string(),
        )]))
    }

    fn input(timestamp: i64) -> SigningInput<'static> {
        SigningInput {
            method: VECTOR.method,
            path: VECTOR.path,
            timestamp,
            nonce: VECTOR.nonce,
            body: VECTOR.body.as_bytes(),
            key_id: VECTOR.key_id,
        }
    }

    #[test]
    fn canonical_string_matches_the_shared_vector() {
        let canonical = build_canonical_string(
            VECTOR.method,
            VECTOR.path,
            VECTOR.timestamp,
            VECTOR.nonce,
            VECTOR.body.as_bytes(),
        );
        assert_eq!(
            canonical,
            format!(
                "POST\n{}\n{}\n{}\n{}",
                VECTOR.path, VECTOR.timestamp, VECTOR.nonce, VECTOR.body_sha256
            )
        );
    }

    #[test]
    fn signature_matches_the_ts_backend_and_sdk() {
        let canonical = build_canonical_string(
            VECTOR.method,
            VECTOR.path,
            VECTOR.timestamp,
            VECTOR.nonce,
            VECTOR.body.as_bytes(),
        );
        assert_eq!(
            compute_signature(VECTOR.secret, &canonical),
            VECTOR.expected_signature
        );
    }

    #[test]
    fn compute_returns_the_vector_signature() {
        let sig = store().compute(&input(VECTOR.timestamp)).unwrap();
        assert_eq!(sig, VECTOR.expected_signature);
    }

    #[test]
    fn compute_rejects_unknown_key() {
        let mut req = input(VECTOR.timestamp);
        req.key_id = "nope";
        assert_eq!(store().compute(&req), Err(DomainError::UnknownApiKey));
    }

    #[test]
    fn verify_rejects_expired_timestamp() {
        // Vector timestamp is 2023 — far outside ±300 s of "now".
        let outcome = store().verify(
            &input(VECTOR.timestamp),
            VECTOR.expected_signature,
            now_secs(),
        );
        assert!(!outcome.is_valid());
        assert_eq!(outcome.reason(), REASON_SIGNATURE_EXPIRED);
    }

    #[test]
    fn verify_accepts_a_fresh_valid_signature_and_rejects_tampering() {
        let now = now_secs();
        let req = input(now);
        let sig = store().compute(&req).unwrap();

        let ok = store().verify(&req, &sig, now);
        assert!(ok.is_valid());
        assert_eq!(ok.reason(), REASON_OK);

        let mut tampered = req.clone();
        tampered.body = b"tampered";
        let bad = store().verify(&tampered, &sig, now);
        assert!(!bad.is_valid());
        assert_eq!(bad.reason(), REASON_SIGNATURE_INVALID);
    }

    #[test]
    fn verify_rejects_unknown_key() {
        let now = now_secs();
        let mut req = input(now);
        req.key_id = "nope";
        let outcome = store().verify(&req, VECTOR.expected_signature, now);
        assert!(!outcome.is_valid());
        assert_eq!(outcome.reason(), REASON_API_KEY_UNKNOWN);
    }

    #[test]
    fn timestamp_window_boundary_is_inclusive() {
        let now = now_secs();
        let skew = SIGNATURE_MAX_SKEW_SECONDS as i64;
        let req = input(now - skew);
        let sig = store().compute(&req).unwrap();
        assert!(store().verify(&req, &sig, now).is_valid());

        let req = input(now + skew);
        let sig = store().compute(&req).unwrap();
        assert!(store().verify(&req, &sig, now).is_valid());

        let req = input(now - skew - 1);
        let sig = store().compute(&req).unwrap();
        assert_eq!(store().verify(&req, &sig, now), VerifyOutcome::Expired);
    }

    /// Regression: `(now - timestamp).abs()` overflowed for a timestamp 2^63
    /// below now — it wrapped to `i64::MIN`, whose `abs()` stays negative,
    /// so the signature passed the window and stayed valid forever (and
    /// panicked in a debug build).
    #[test]
    fn extreme_timestamps_are_expired_not_wrapped_into_the_window() {
        let now = now_secs();
        for timestamp in [i64::MIN, now.wrapping_add(i64::MIN), i64::MAX] {
            let req = input(timestamp);
            let sig = store().compute(&req).unwrap();
            assert_eq!(
                store().verify(&req, &sig, now),
                VerifyOutcome::Expired,
                "timestamp {timestamp}"
            );
        }
    }

    #[test]
    fn debug_never_prints_a_secret() {
        let printed = format!("{:?}", store());
        assert!(!printed.contains(VECTOR.secret), "{printed}");
        assert!(printed.contains("keys: 1"), "{printed}");
    }
}
