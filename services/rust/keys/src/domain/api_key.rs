//! Partner API key secrets: made here, handed to the partner once, and kept
//! by the backend only as a sealed (encrypted) value it cannot open.
//!
//! Sealed and not hashed: checking an HMAC signature needs the secret
//! itself, which a hash does not give back.
//!
//! The tenant and the key id are its context (`sealer.rs`): a sealed value
//! copied to another key's record, or a record moved to another tenant, does
//! not open, so writing to the database is not enough to act for a tenant.

use aes_gcm::aead::rand_core::RngCore as _;
use aes_gcm::aead::OsRng;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;

use super::sealer::{check_part, context, Sealer};
use crate::error::DomainError;

/// Marks a secret for what it is, for a person and for secret scanners.
const SECRET_PREFIX: &str = "tropis_sk_";
const PURPOSE: &str = "tropis/api-key/v1";

/// A new key's secret: shown to the partner once, and as it is stored.
pub(crate) struct IssuedSecret {
    pub(crate) secret: String,
    pub(crate) sealed: String,
}

#[derive(Clone, Debug)]
pub(crate) struct ApiKeySealer(Sealer);

impl ApiKeySealer {
    pub(crate) fn new(sealer: Sealer) -> Self {
        Self(sealer)
    }

    /// Makes the secret of a new key of a tenant.
    pub(crate) fn issue(&self, tenant_id: &str, key_id: &str) -> Result<IssuedSecret, DomainError> {
        check_part(tenant_id, "tenant_id is required")?;
        check_part(key_id, "key_id is required")?;
        let mut random = [0u8; 32];
        OsRng.fill_bytes(&mut random);
        let secret = format!("{SECRET_PREFIX}{}", URL_SAFE_NO_PAD.encode(random));
        let sealed = self
            .0
            .seal(&context(PURPOSE, tenant_id, key_id), secret.as_bytes());
        Ok(IssuedSecret { secret, sealed })
    }

    /// The secret, or None when the value was not sealed for this tenant and
    /// key id by a key this service holds.
    pub(crate) fn open(&self, tenant_id: &str, key_id: &str, sealed: &str) -> Option<String> {
        let opened = self.0.open(&context(PURPOSE, tenant_id, key_id), sealed)?;
        String::from_utf8(opened.plaintext).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sealed_secret_opens_for_its_tenant_and_key_only() {
        let sealer = ApiKeySealer::new(Sealer::new(&[1; 32], None));
        let IssuedSecret { secret, sealed } = sealer.issue("acme", "ak_1").unwrap();
        assert!(secret.starts_with(SECRET_PREFIX));
        assert!(!sealed.contains(&secret));
        assert_eq!(sealer.open("acme", "ak_1", &sealed), Some(secret));
        assert_eq!(sealer.open("globex", "ak_1", &sealed), None);
        assert_eq!(sealer.open("acme", "ak_2", &sealed), None);
    }

    #[test]
    fn two_issues_share_nothing() {
        let sealer = ApiKeySealer::new(Sealer::new(&[1; 32], None));
        let (a, b) = (
            sealer.issue("acme", "ak_1").unwrap(),
            sealer.issue("acme", "ak_1").unwrap(),
        );
        assert_ne!(a.secret, b.secret);
        assert_ne!(a.sealed, b.sealed);
    }

    #[test]
    fn a_malformed_or_altered_value_does_not_open() {
        let sealer = ApiKeySealer::new(Sealer::new(&[1; 32], None));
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
        let old = ApiKeySealer::new(Sealer::new(&[1; 32], None));
        let rotated = ApiKeySealer::new(Sealer::new(&[2; 32], Some(&[1; 32])));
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
        let sealer = ApiKeySealer::new(Sealer::new(&[1; 32], None));
        for (tenant, key) in [("", "ak"), ("acme", ""), ("ac\0me", "ak")] {
            assert!(sealer.issue(tenant, key).is_err());
        }
    }
}
