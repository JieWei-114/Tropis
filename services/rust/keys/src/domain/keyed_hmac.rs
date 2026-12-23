//! Keyed HMAC for values the system hands out and gets back (a refresh
//! token, the OAuth state): proof that it wrote them. Each purpose has its
//! own key, derived (HKDF) from one master key, so a value made for one
//! purpose never passes as another.
//!
//! Byte-for-byte the backend's local adapter
//! (`apps/backend/src/infrastructure/crypto/adapters/local/local-keyed-hmac.adapter.ts`);
//! the conformance suite compares the two.

use std::fmt;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use hkdf::Hkdf;
use hmac::{Hmac, Mac as _};
use sha2::Sha256;
use subtle::ConstantTimeEq as _;

/// What a tagged value is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Purpose {
    RefreshToken,
    OauthState,
}

/// One 32-byte key per purpose, derived once.
#[derive(Clone)]
struct DerivedKeys {
    refresh_token: [u8; 32],
    oauth_state: [u8; 32],
}

impl DerivedKeys {
    fn new(master: &str) -> Self {
        let derive = |purpose: &str| {
            let mut key = [0u8; 32];
            Hkdf::<Sha256>::new(None, master.as_bytes())
                .expand(format!("tropis/{purpose}/v1").as_bytes(), &mut key)
                .expect("32 bytes is a valid HKDF-SHA256 length");
            key
        };
        Self {
            refresh_token: derive("refresh-token"),
            oauth_state: derive("oauth-state"),
        }
    }

    fn tag(&self, purpose: Purpose, data: &str) -> String {
        let key = match purpose {
            Purpose::RefreshToken => &self.refresh_token,
            Purpose::OauthState => &self.oauth_state,
        };
        let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts any key length");
        mac.update(data.as_bytes());
        URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
    }
}

/// Tags with the current key; accepts the previous one too, so a rotation
/// signs nobody out.
#[derive(Clone)]
pub(crate) struct KeyedHmac {
    current: DerivedKeys,
    previous: Option<DerivedKeys>,
}

impl fmt::Debug for KeyedHmac {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("KeyedHmac")
            .field("rotating", &self.previous.is_some())
            .finish_non_exhaustive()
    }
}

impl KeyedHmac {
    pub(crate) fn new(current: &str, previous: Option<&str>) -> Self {
        Self {
            current: DerivedKeys::new(current),
            previous: previous.map(DerivedKeys::new),
        }
    }

    pub(crate) fn tag(&self, purpose: Purpose, data: &str) -> String {
        self.current.tag(purpose, data)
    }

    pub(crate) fn verify(&self, purpose: Purpose, data: &str, tag: &str) -> bool {
        std::iter::once(&self.current)
            .chain(&self.previous)
            .any(|keys| {
                keys.tag(purpose, data)
                    .as_bytes()
                    .ct_eq(tag.as_bytes())
                    .into()
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tag_holds_for_its_purpose_and_data_only() {
        let hmac = KeyedHmac::new("master-key-1", None);
        let tag = hmac.tag(Purpose::RefreshToken, "data");
        assert!(hmac.verify(Purpose::RefreshToken, "data", &tag));
        assert!(!hmac.verify(Purpose::RefreshToken, "date", &tag));
        assert!(!hmac.verify(Purpose::OauthState, "data", &tag));
        assert!(!hmac.verify(Purpose::RefreshToken, "data", ""));
    }

    #[test]
    fn a_rotation_accepts_the_previous_key_and_tags_with_the_new_one() {
        let old = KeyedHmac::new("master-key-1", None);
        let rotated = KeyedHmac::new("master-key-2", Some("master-key-1"));
        let tag = old.tag(Purpose::RefreshToken, "data");
        assert!(rotated.verify(Purpose::RefreshToken, "data", &tag));
        let tag = rotated.tag(Purpose::RefreshToken, "data");
        assert!(!old.verify(Purpose::RefreshToken, "data", &tag));
    }
}
