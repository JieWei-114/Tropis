//! Data keys: envelope encryption for data the backend stores.
//!
//! The backend encrypts a person's data with a key of that person's own, and
//! stores the key next to it, wrapped (encrypted) by the seal key, which only
//! this service holds. Two things follow:
//!
//! - Rotating the seal key rewraps small keys and never touches the data.
//! - Deleting one wrapped key makes everything it encrypted unreadable,
//!   backups and copies included (crypto-shredding). It is how a record that
//!   may never change can still forget a person.

use aes_gcm::aead::rand_core::RngCore as _;
use aes_gcm::aead::OsRng;

use super::sealer::{check_part, context, Sealer};
use crate::error::DomainError;

const PURPOSE: &str = "tropis/data-key/v1";

pub(crate) struct NewDataKey {
    pub(crate) key: [u8; 32],
    pub(crate) wrapped: String,
}

pub(crate) struct OpenedDataKey {
    pub(crate) key: Vec<u8>,
    /// The key wrapped again, when the previous seal key had wrapped it.
    pub(crate) rewrapped: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct DataKeys(Sealer);

impl DataKeys {
    pub(crate) fn new(sealer: Sealer) -> Self {
        Self(sealer)
    }

    pub(crate) fn create(&self, tenant_id: &str, subject: &str) -> Result<NewDataKey, DomainError> {
        check_part(tenant_id, "tenant_id is required")?;
        check_part(subject, "subject is required")?;
        let mut key = [0u8; 32];
        OsRng.fill_bytes(&mut key);
        let wrapped = self.0.seal(&context(PURPOSE, tenant_id, subject), &key);
        Ok(NewDataKey { key, wrapped })
    }

    pub(crate) fn open(
        &self,
        tenant_id: &str,
        subject: &str,
        wrapped: &str,
    ) -> Option<OpenedDataKey> {
        let context = context(PURPOSE, tenant_id, subject);
        let opened = self.0.open(&context, wrapped)?;
        let rewrapped = opened
            .by_previous
            .then(|| self.0.seal(&context, &opened.plaintext));
        Some(OpenedDataKey {
            key: opened.plaintext,
            rewrapped,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::api_key::ApiKeySealer;
    use super::*;

    fn keys(current: u8, previous: Option<u8>) -> DataKeys {
        DataKeys::new(Sealer::new(
            &[current; 32],
            previous.map(|p| [p; 32]).as_ref(),
        ))
    }

    #[test]
    fn a_wrapped_key_opens_for_its_tenant_and_subject_only() {
        let keys = keys(1, None);
        let made = keys.create("acme", "points/u1").unwrap();
        let opened = keys.open("acme", "points/u1", &made.wrapped).unwrap();
        assert_eq!(opened.key, made.key);
        assert_eq!(opened.rewrapped, None);
        assert!(keys.open("globex", "points/u1", &made.wrapped).is_none());
        assert!(keys.open("acme", "points/u2", &made.wrapped).is_none());
        for (tenant, subject) in [("", "s"), ("acme", ""), ("ac\0me", "s")] {
            assert!(keys.create(tenant, subject).is_err());
        }
    }

    // Both are sealed by one key: without the purpose in the context, this
    // method would hand out partner secrets.
    #[test]
    fn a_partner_secret_does_not_open_as_a_data_key() {
        let sealed = ApiKeySealer::new(Sealer::new(&[1; 32], None))
            .issue("acme", "ak_1")
            .unwrap()
            .sealed;
        assert!(keys(1, None).open("acme", "ak_1", &sealed).is_none());
    }

    #[test]
    fn after_a_rotation_an_old_key_comes_back_wrapped_by_the_new_one() {
        let made = keys(1, None).create("acme", "points/u1").unwrap();
        let opened = keys(2, Some(1))
            .open("acme", "points/u1", &made.wrapped)
            .unwrap();
        assert_eq!(opened.key, made.key);
        let again = keys(2, None)
            .open("acme", "points/u1", &opened.rewrapped.unwrap())
            .unwrap();
        assert_eq!(again.key, made.key);
    }
}
