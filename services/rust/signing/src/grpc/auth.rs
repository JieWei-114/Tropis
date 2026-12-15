//! Caller identity: every SigningService call carries the caller's
//! `x-service-token`, compared constant-time against `SERVICE_TOKEN` — the
//! backend's internal-tier identity
//! (`apps/backend/src/infrastructure/rpc/interceptors/service-identity.interceptor.ts`).
//! Without it ComputeSignature would be a signing oracle for every key to
//! anyone who reaches the port. Health is not guarded, so probes need no
//! token.

use std::sync::Arc;

use subtle::ConstantTimeEq;
use tonic::service::Interceptor;
use tonic::{Request, Status};

use crate::error::{status, ErrorCode};

/// The header the caller's token travels in (`HEADERS.SERVICE_TOKEN` in
/// `@tropis/shared`).
pub const SERVICE_TOKEN_HEADER: &str = "x-service-token";

/// Rejects a call whose `x-service-token` is missing or wrong with
/// `PermissionDenied` (catalog `FORBIDDEN`), as the backend's internal tier
/// does.
#[derive(Clone)]
pub struct ServiceTokenCheck {
    expected: Arc<[u8]>,
}

impl ServiceTokenCheck {
    pub fn new(expected: &str) -> Self {
        Self {
            expected: expected.as_bytes().into(),
        }
    }
}

impl Interceptor for ServiceTokenCheck {
    fn call(&mut self, request: Request<()>) -> Result<Request<()>, Status> {
        let given = request
            .metadata()
            .get(SERVICE_TOKEN_HEADER)
            .map(|v| v.as_bytes())
            .unwrap_or_default();
        // `ct_eq` on slices of different lengths is false in constant time
        // for the content; only the length can differ observably.
        if bool::from(given.ct_eq(&self.expected)) {
            return Ok(request);
        }
        tracing::warn!(
            peer = ?request.remote_addr(),
            token_present = !given.is_empty(),
            "caller rejected: missing or invalid x-service-token"
        );
        Err(status(ErrorCode::Forbidden))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(token: Option<&str>) -> Result<(), tonic::Code> {
        let mut request = Request::new(());
        if let Some(token) = token {
            request
                .metadata_mut()
                .insert(SERVICE_TOKEN_HEADER, token.parse().unwrap());
        }
        ServiceTokenCheck::new("the-right-token")
            .call(request)
            .map(|_| ())
            .map_err(|s| s.code())
    }

    #[test]
    fn admits_the_configured_token_only() {
        assert_eq!(call(Some("the-right-token")), Ok(()));
        for token in [
            None,
            Some(""),
            Some("the-wrong-token"),
            Some("the-right-token!"),
        ] {
            assert_eq!(call(token), Err(tonic::Code::PermissionDenied), "{token:?}");
        }
    }
}
