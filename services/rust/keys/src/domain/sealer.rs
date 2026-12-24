//! Sealing: authenticated encryption (AES-256-GCM) of a small value the
//! backend stores and only this service opens.
//!
//! ```text
//! sealed = "v1." base64url(nonce[12] || ciphertext || tag[16])
//! ```
//!
//! Every value is bound to a context (GCM's associated data) that says what
//! it is and whose. The context is not secret and not stored: whoever opens
//! the value states it again, so one copied to another record, another tenant
//! or another use does not open. That is also why one key can seal for more
//! than one purpose.
//!
//! Byte-for-byte the backend's `sealer.ts`
//! (`apps/backend/src/infrastructure/crypto/sealer.ts`); the conformance
//! suite opens with one what the other sealed.

use std::fmt;

use aes_gcm::aead::rand_core::RngCore as _;
use aes_gcm::aead::{Aead as _, KeyInit as _, OsRng, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;

use crate::error::DomainError;

const SEALED_PREFIX: &str = "v1.";
const NONCE_LEN: usize = 12;

/// Seals with the current key; opens what the previous one sealed too, so
/// `API_KEY_SEAL_KEY` can be rotated without losing what it sealed.
#[derive(Clone)]
pub(crate) struct Sealer {
    current: Aes256Gcm,
    previous: Option<Aes256Gcm>,
}

impl fmt::Debug for Sealer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Sealer")
            .field("rotating", &self.previous.is_some())
            .finish_non_exhaustive()
    }
}

/// An opened value, and whether the previous key had sealed it.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Opened {
    pub(crate) plaintext: Vec<u8>,
    pub(crate) by_previous: bool,
}

/// The context of a value: what it is (`tropis/<use>/v1`), whose tenant's,
/// and which one.
pub(crate) fn context(purpose: &str, tenant_id: &str, id: &str) -> Vec<u8> {
    format!("{purpose}\0{tenant_id}\0{id}").into_bytes()
}

/// Refuses an empty part, and a NUL, which would make the context ambiguous.
pub(crate) fn check_part(value: &str, missing: &'static str) -> Result<(), DomainError> {
    if value.is_empty() || value.contains('\0') {
        return Err(DomainError::InvalidRequest(missing));
    }
    Ok(())
}

impl Sealer {
    pub(crate) fn new(current: &[u8; 32], previous: Option<&[u8; 32]>) -> Self {
        Self {
            current: Aes256Gcm::new(current.into()),
            previous: previous.map(|key| Aes256Gcm::new(key.into())),
        }
    }

    pub(crate) fn seal(&self, context: &[u8], plaintext: &[u8]) -> String {
        // A nonce must never repeat under one key; random, it is safe for
        // about four billion values.
        let mut nonce = [0u8; NONCE_LEN];
        OsRng.fill_bytes(&mut nonce);
        let payload = Payload {
            msg: plaintext,
            aad: context,
        };
        let ciphertext = self
            .current
            .encrypt(Nonce::from_slice(&nonce), payload)
            .expect("a short message is within AES-GCM's limits");
        format!(
            "{SEALED_PREFIX}{}",
            URL_SAFE_NO_PAD.encode([&nonce[..], &ciphertext].concat())
        )
    }

    /// None when the value was not sealed for this context by a key held here.
    pub(crate) fn open(&self, context: &[u8], sealed: &str) -> Option<Opened> {
        let raw = URL_SAFE_NO_PAD
            .decode(sealed.strip_prefix(SEALED_PREFIX)?)
            .ok()?;
        let (nonce, ciphertext) = raw.split_at_checked(NONCE_LEN)?;
        let with = |key: &Aes256Gcm| {
            let payload = Payload {
                msg: ciphertext,
                aad: context,
            };
            key.decrypt(Nonce::from_slice(nonce), payload).ok()
        };
        if let Some(plaintext) = with(&self.current) {
            return Some(Opened {
                plaintext,
                by_previous: false,
            });
        }
        let plaintext = with(self.previous.as_ref()?)?;
        Some(Opened {
            plaintext,
            by_previous: true,
        })
    }
}
