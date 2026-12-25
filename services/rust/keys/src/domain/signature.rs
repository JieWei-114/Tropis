//! HMAC-SHA256 request-signature verification.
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
//! Verification only: a method that signed on request would let any caller
//! act as any partner. Nonce replay dedup (a Redis `SET NX` that
//! outlasts the window, `NONCE_TTL_SECONDS` in the backend) stays with the caller, which has the Redis connection and the request context.

use std::time::{SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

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
}

/// Outcome of a verification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum VerifyOutcome {
    Valid,
    Expired,
    /// No secret to check it with: the sealed one did not open.
    UnknownKey,
    Invalid,
}

impl VerifyOutcome {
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

/// Verifies `signature` against `input` at time `now`:
///
/// 1. Timestamp window ±300 s (mirrors the TS guard order; header
///    presence is the transport's concern — proto fields exist). The
///    distance is taken as an unsigned `abs_diff`, so no timestamp — not
///    even `i64::MIN` — can overflow it into a value inside the window.
/// 2. The key's secret (`domain/api_key.rs` opens it).
/// 3. Recompute and compare constant-time (`subtle::ConstantTimeEq`).
pub(crate) fn verify(
    input: &SigningInput<'_>,
    secret: Option<&str>,
    signature: &str,
    now: i64,
) -> VerifyOutcome {
    if now.abs_diff(input.timestamp) > SIGNATURE_MAX_SKEW_SECONDS {
        return VerifyOutcome::Expired;
    }
    let Some(secret) = secret else {
        return VerifyOutcome::UnknownKey;
    };
    let expected = compute_signature(secret, &canonical(input));
    if bool::from(expected.as_bytes().ct_eq(signature.as_bytes())) {
        VerifyOutcome::Valid
    } else {
        VerifyOutcome::Invalid
    }
}

fn canonical(input: &SigningInput<'_>) -> String {
    build_canonical_string(
        input.method,
        input.path,
        input.timestamp,
        input.nonce,
        input.body,
    )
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
            secret: field("secret"),
            body_sha256: field("bodySha256"),
            expected_signature: field("expectedSignature"),
        }
    });

    /// `verify` with the vector's secret.
    fn check(input: &SigningInput<'_>, signature: &str, now: i64) -> VerifyOutcome {
        verify(input, Some(VECTOR.secret), signature, now)
    }

    const VALID: VerifyOutcome = VerifyOutcome::Valid;

    /// What the partner holding the vector's secret sends.
    fn sign(input: &SigningInput<'_>) -> String {
        compute_signature(VECTOR.secret, &canonical(input))
    }

    fn input(timestamp: i64) -> SigningInput<'static> {
        SigningInput {
            method: VECTOR.method,
            path: VECTOR.path,
            timestamp,
            nonce: VECTOR.nonce,
            body: VECTOR.body.as_bytes(),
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
    fn verify_rejects_expired_timestamp() {
        // Vector timestamp is 2023 — far outside ±300 s of "now".
        let outcome = check(
            &input(VECTOR.timestamp),
            VECTOR.expected_signature,
            now_secs(),
        );
        assert_eq!(outcome.reason(), REASON_SIGNATURE_EXPIRED);
    }

    #[test]
    fn verify_accepts_a_fresh_valid_signature_and_rejects_tampering() {
        let now = now_secs();
        let req = input(now);
        let sig = sign(&req);

        assert_eq!(check(&req, &sig, now), VALID);
        assert_eq!(VALID.reason(), REASON_OK);

        let mut tampered = req.clone();
        tampered.body = b"tampered";
        let bad = check(&tampered, &sig, now);
        assert_eq!(bad.reason(), REASON_SIGNATURE_INVALID);
    }

    #[test]
    fn verify_rejects_a_key_whose_secret_did_not_open() {
        let now = now_secs();
        let req = input(now);
        let outcome = verify(&req, None, &sign(&req), now);
        assert_eq!(outcome.reason(), REASON_API_KEY_UNKNOWN);
    }

    #[test]
    fn timestamp_window_boundary_is_inclusive() {
        let now = now_secs();
        let skew = SIGNATURE_MAX_SKEW_SECONDS as i64;
        let req = input(now - skew);
        let sig = sign(&req);
        assert_eq!(check(&req, &sig, now), VALID);

        let req = input(now + skew);
        let sig = sign(&req);
        assert_eq!(check(&req, &sig, now), VALID);

        let req = input(now - skew - 1);
        let sig = sign(&req);
        assert_eq!(check(&req, &sig, now), VerifyOutcome::Expired);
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
            let sig = sign(&req);
            assert_eq!(
                check(&req, &sig, now),
                VerifyOutcome::Expired,
                "timestamp {timestamp}"
            );
        }
    }
}
