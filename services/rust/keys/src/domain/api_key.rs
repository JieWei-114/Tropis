//! Partner API key secrets: made here, handed to the partner once, and kept
//! by the backend only as a sealed (encrypted) value it cannot open.
//!
//! Sealed and not hashed: checking an HMAC signature needs the secret
//! itself, which a hash does not give back.
//!
//! ```text
//! sealed = "v1." base64url(nonce[12] || AES-256-GCM(secret) || tag[16])
//! ```
//!
//! The tenant and the key id are the associated data: a sealed value copied
//! to another key's record, or a record moved to another tenant, does not
//! open, so writing to the database is not enough to act for a tenant.
//!
//! Byte-for-byte the backend's local adapter
//! (`apps/backend/src/infrastructure/crypto/adapters/local/api-key-sealer.ts`);
//! the conformance suite opens with one what the other sealed.

use std::fmt;

use aes_gcm::aead::rand_core::RngCore as _;
use aes_gcm::aead::{Aead as _, KeyInit as _, OsRng, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;

use crate::error::DomainError;

/// Marks a secret for what it is, for a person and for secret scanners.
const SECRET_PREFIX: &str = "tropis_sk_";
const SEALED_PREFIX: &str = "v1.";
const NONCE_LEN: usize = 12;

/// A new key's secret: shown to the partner once, and as it is stored.
pub(crate) struct IssuedSecret {
    pub(crate) secret: String,
    pub(crate) sealed: String,
}

/// Seals with the current key; opens what the previous one sealed too, so
/// `API_KEY_SEAL_KEY` can be rotated without breaking a partner.
#[derive(Clone)]
pub(crate) struct ApiKeySealer {
    current: Aes256Gcm,
    previous: Option<Aes256Gcm>,
}

impl fmt::Debug for ApiKeySealer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ApiKeySealer")
            .field("rotating", &self.previous.is_some())
            .finish_non_exhaustive()
    }
}

fn associated_data(tenant_id: &str, key_id: &str) -> Vec<u8> {
    format!("tropis/api-key/v1\0{tenant_id}\0{key_id}").into_bytes()
}

impl ApiKeySealer {
    pub(crate) fn new(current: &[u8; 32], previous: Option<&[u8; 32]>) -> Self {
        Self {
            current: Aes256Gcm::new(current.into()),
            previous: previous.map(|key| Aes256Gcm::new(key.into())),
        }
    }

    /// Makes the secret of a new key of a tenant.
    pub(crate) fn issue(&self, tenant_id: &str, key_id: &str) -> Result<IssuedSecret, DomainError> {
        // A NUL would make the associated data ambiguous.
        for (value, missing) in [
            (tenant_id, "tenant_id is required"),
            (key_id, "key_id is required"),
        ] {
            if value.is_empty() || value.contains('\0') {
                return Err(DomainError::InvalidRequest(missing));
            }
        }
        let mut random = [0u8; 32];
        OsRng.fill_bytes(&mut random);
        let secret = format!("{SECRET_PREFIX}{}", URL_SAFE_NO_PAD.encode(random));

        let mut nonce = [0u8; NONCE_LEN];
        OsRng.fill_bytes(&mut nonce);
        let ciphertext = self
            .current
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: secret.as_bytes(),
                    aad: &associated_data(tenant_id, key_id),
                },
            )
            .expect("a short message is within AES-GCM's limits");
        let sealed = format!(
            "{SEALED_PREFIX}{}",
            URL_SAFE_NO_PAD.encode([&nonce[..], &ciphertext].concat())
        );
        Ok(IssuedSecret { secret, sealed })
    }

    /// The secret, or None when the value was not sealed for this tenant and
    /// key id by a key this service holds.
    pub(crate) fn open(&self, tenant_id: &str, key_id: &str, sealed: &str) -> Option<String> {
        let raw = URL_SAFE_NO_PAD
            .decode(sealed.strip_prefix(SEALED_PREFIX)?)
            .ok()?;
        let (nonce, ciphertext) = raw.split_at_checked(NONCE_LEN)?;
        let aad = associated_data(tenant_id, key_id);
        std::iter::once(&self.current)
            .chain(&self.previous)
            .find_map(|key| {
                let payload = Payload {
                    msg: ciphertext,
                    aad: &aad,
                };
                key.decrypt(Nonce::from_slice(nonce), payload).ok()
            })
            .and_then(|secret| String::from_utf8(secret).ok())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sealed_secret_opens_for_its_tenant_and_key_only() {
        let sealer = ApiKeySealer::new(&[1; 32], None);
        let IssuedSecret { secret, sealed } = sealer.issue("acme", "ak_1").unwrap();
        assert!(secret.starts_with(SECRET_PREFIX));
        assert!(!sealed.contains(&secret));
        assert_eq!(sealer.open("acme", "ak_1", &sealed), Some(secret));
        assert_eq!(sealer.open("globex", "ak_1", &sealed), None);
        assert_eq!(sealer.open("acme", "ak_2", &sealed), None);
    }

    #[test]
    fn two_issues_share_nothing() {
        let sealer = ApiKeySealer::new(&[1; 32], None);
        let (a, b) = (
            sealer.issue("acme", "ak_1").unwrap(),
            sealer.issue("acme", "ak_1").unwrap(),
        );
        assert_ne!(a.secret, b.secret);
        assert_ne!(a.sealed, b.sealed);
    }

    #[test]
    fn a_malformed_or_altered_value_does_not_open() {
        let sealer = ApiKeySealer::new(&[1; 32], None);
        let sealed = sealer.issue("acme", "ak_1").unwrap().sealed;
        let altered = format!(
            "{}{}",
            &sealed[..sealed.len() - 2],
            if sealed.ends_with("AA") { "BA" } else { "AA" }
        );
        for bad in ["", "v1.", "v1.AAAA", "v2.AAAA", "v1.!!", &altered] {
            assert_eq!(sealer.open("acme", "ak_1", bad), None, "{bad}");
        }
    }

    #[test]
    fn a_rotation_opens_what_the_previous_key_sealed() {
        let old = ApiKeySealer::new(&[1; 32], None);
        let rotated = ApiKeySealer::new(&[2; 32], Some(&[1; 32]));
        let issued = old.issue("acme", "ak_1").unwrap();
        assert_eq!(
            rotated.open("acme", "ak_1", &issued.sealed),
            Some(issued.secret)
        );
        let new = rotated.issue("acme", "ak_1").unwrap();
        assert_eq!(old.open("acme", "ak_1", &new.sealed), None);
    }

    #[test]
    fn a_key_needs_a_tenant_and_an_id() {
        let sealer = ApiKeySealer::new(&[1; 32], None);
        for (tenant, key) in [("", "ak"), ("acme", ""), ("ac\0me", "ak")] {
            assert!(sealer.issue(tenant, key).is_err());
        }
    }
}
