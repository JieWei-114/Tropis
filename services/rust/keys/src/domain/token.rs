//! Access tokens: JWTs signed with Ed25519 (`alg: EdDSA`), exactly as the
//! backend's local adapter makes them
//! (`apps/backend/src/infrastructure/crypto/adapters/local/local-tokens.adapter.ts`),
//! so an environment can switch between the two without signing anyone out.
//!
//! Asymmetric on purpose: every process that checks a token holds the public
//! key only, and can forge nothing. This service alone has the private half.

use std::fmt;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ed25519_dalek::{Signer as _, SigningKey};
use serde_json::json;
use sha2::{Digest as _, Sha256};

use crate::error::DomainError;

const ISSUER: &str = "tropis";
/// Marks the JWT as an access token (RFC 9068): a verifier refuses any other
/// kind this key may sign one day.
const TYPE: &str = "at+jwt";
/// Longest token lifetime this service signs: the refresh token's, 7 days. A
/// compromised caller cannot mint one that outlives the incident by years.
pub(crate) const MAX_TTL_SECONDS: i64 = 7 * 24 * 60 * 60;

/// Who a token is for. No roles: they are read from the member record on
/// every call, and a copy here would only be out of date.
#[derive(Debug, Clone)]
pub(crate) struct AccessTokenClaims<'a> {
    pub user_id: &'a str,
    pub email: &'a str,
    pub tenant_id: &'a str,
    pub token_id: &'a str,
    pub token_version: i64,
    pub ttl_seconds: i64,
}

/// The private key and its published name.
#[derive(Clone)]
pub(crate) struct TokenSigner {
    key: SigningKey,
    kid: String,
}

/// The key never prints; its `kid` is public.
impl fmt::Debug for TokenSigner {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TokenSigner")
            .field("kid", &self.kid)
            .finish_non_exhaustive()
    }
}

impl TokenSigner {
    pub(crate) fn new(seed: &[u8; 32]) -> Self {
        let key = SigningKey::from_bytes(seed);
        let kid = thumbprint(&URL_SAFE_NO_PAD.encode(key.verifying_key().as_bytes()));
        Self { key, kid }
    }

    pub(crate) fn kid(&self) -> &str {
        &self.kid
    }

    /// The compact JWT of `claims`, issued at `now` (unix seconds).
    pub(crate) fn sign(
        &self,
        claims: &AccessTokenClaims<'_>,
        now: i64,
    ) -> Result<String, DomainError> {
        for (value, problem) in [
            (claims.user_id, "user_id is required"),
            (claims.tenant_id, "tenant_id is required"),
            (claims.token_id, "token_id is required"),
        ] {
            if value.is_empty() {
                return Err(DomainError::InvalidRequest(problem));
            }
        }
        if !(1..=MAX_TTL_SECONDS).contains(&claims.ttl_seconds) {
            return Err(DomainError::InvalidRequest(
                "ttl_seconds must be 1 to 604800",
            ));
        }
        let header = json!({ "alg": "EdDSA", "typ": TYPE, "kid": self.kid });
        let payload = json!({
            "sub": claims.user_id,
            "email": claims.email,
            "tenantId": claims.tenant_id,
            "jti": claims.token_id,
            "tv": claims.token_version,
            "iss": ISSUER,
            "iat": now,
            "exp": now + claims.ttl_seconds,
        });
        let signed = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header.to_string()),
            URL_SAFE_NO_PAD.encode(payload.to_string())
        );
        let signature = self.key.sign(signed.as_bytes());
        Ok(format!(
            "{signed}.{}",
            URL_SAFE_NO_PAD.encode(signature.to_bytes())
        ))
    }
}

/// RFC 7638 thumbprint of an Ed25519 public key: the SHA-256 of its JWK with
/// the required members in alphabetical order. Any party derives the same
/// `kid` from the key alone, so nobody has to hand out key names.
fn thumbprint(x: &str) -> String {
    let jwk = format!(r#"{{"crv":"Ed25519","kty":"OKP","x":"{x}"}}"#);
    URL_SAFE_NO_PAD.encode(Sha256::digest(jwk))
}

/// The 32-byte private key from its base64url form.
pub(crate) fn seed_from(encoded: &str) -> Option<[u8; 32]> {
    URL_SAFE_NO_PAD.decode(encoded).ok()?.try_into().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signature, Verifier as _};

    /// The RFC 8037 appendix A example key, also used by the backend's tests.
    const RFC_KEY: &str = "nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A";

    fn signer() -> TokenSigner {
        TokenSigner::new(&seed_from(RFC_KEY).unwrap())
    }

    fn claims() -> AccessTokenClaims<'static> {
        AccessTokenClaims {
            user_id: "u1",
            email: "a@example.com",
            tenant_id: "acme",
            token_id: "t1",
            token_version: 3,
            ttl_seconds: 900,
        }
    }

    #[test]
    fn the_kid_is_the_rfc_8037_thumbprint() {
        assert_eq!(
            signer().kid(),
            "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k"
        );
    }

    #[test]
    fn signs_the_claims_verifiably() {
        let signer = signer();
        let token = signer.sign(&claims(), 1_700_000_000).unwrap();
        let (signed, signature) = token.rsplit_once('.').unwrap();
        let signature = Signature::from_slice(&URL_SAFE_NO_PAD.decode(signature).unwrap()).unwrap();
        signer
            .key
            .verifying_key()
            .verify(signed.as_bytes(), &signature)
            .unwrap();
        let payload = signed.split_once('.').unwrap().1;
        let payload: serde_json::Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).unwrap()).unwrap();
        assert_eq!(
            payload,
            json!({
                "sub": "u1", "email": "a@example.com", "tenantId": "acme",
                "jti": "t1", "tv": 3, "iss": "tropis",
                "iat": 1_700_000_000, "exp": 1_700_000_900,
            })
        );
    }

    #[test]
    fn refuses_a_token_for_nobody_or_for_too_long() {
        let refused = |c: AccessTokenClaims<'_>| signer().sign(&c, 0).is_err();
        assert!(refused(AccessTokenClaims {
            user_id: "",
            ..claims()
        }));
        assert!(refused(AccessTokenClaims {
            tenant_id: "",
            ..claims()
        }));
        assert!(refused(AccessTokenClaims {
            token_id: "",
            ..claims()
        }));
        for ttl_seconds in [0, -1, MAX_TTL_SECONDS + 1] {
            assert!(refused(AccessTokenClaims {
                ttl_seconds,
                ..claims()
            }));
        }
    }

    #[test]
    fn debug_never_prints_the_key() {
        let printed = format!("{:?}", signer());
        assert!(printed.contains("kPrK_"), "{printed}");
        assert!(!printed.contains(RFC_KEY), "{printed}");
        assert!(!printed.contains("157"), "a key byte: {printed}");
    }
}
