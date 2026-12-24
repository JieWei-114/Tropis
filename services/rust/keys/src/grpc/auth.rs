//! Caller identity: every KeysService call carries the caller's
//! `x-service-token`, compared constant-time. Each calling backend role has
//! its own token, and each method names the callers it answers
//! (least privilege): the token of the admin role, which only issues partner
//! API keys, cannot mint a session, and the token that can is given to the
//! role people sign in through and to nobody else. Neither is the
//! `SERVICE_TOKEN` internal callers share. Health is not guarded, so probes
//! need no token.

use std::sync::Arc;

use subtle::ConstantTimeEq;
use tonic::service::Interceptor;
use tonic::{Request, Status};

use crate::error::{status, ErrorCode};

/// The header the caller's token travels in (`HEADERS.SERVICE_TOKEN` in
/// `@tropis/shared`).
pub const SERVICE_TOKEN_HEADER: &str = "x-service-token";

/// Who is calling, as its token proves.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Caller {
    /// `KEYS_SERVICE_TOKEN`: the role people sign in through.
    SignIn,
    /// `KEYS_ADMIN_TOKEN`: the role that issues partner API keys and keeps the
    /// points ledger, whose notes have a data key per person.
    Admin,
    /// `KEYS_DATA_TOKEN`: any role that reads user records, whose names,
    /// emails and ages have a data key per person.
    UserData,
}

/// Rejects a call whose `x-service-token` is missing or unknown with
/// `PermissionDenied` (catalog `FORBIDDEN`), as the backend's internal tier
/// does, and records the `Caller` of any other for `require`.
#[derive(Clone)]
pub struct ServiceTokenCheck {
    sign_in: Arc<[u8]>,
    admin: Arc<[u8]>,
    user_data: Arc<[u8]>,
}

impl ServiceTokenCheck {
    pub fn new(sign_in: &str, admin: &str, user_data: &str) -> Self {
        Self {
            sign_in: sign_in.as_bytes().into(),
            admin: admin.as_bytes().into(),
            user_data: user_data.as_bytes().into(),
        }
    }
}

impl Interceptor for ServiceTokenCheck {
    fn call(&mut self, mut request: Request<()>) -> Result<Request<()>, Status> {
        let given = request
            .metadata()
            .get(SERVICE_TOKEN_HEADER)
            .map(|v| v.as_bytes())
            .unwrap_or_default();
        // `ct_eq` on slices of different lengths is false in constant time
        // for the content; only the length can differ observably.
        let caller = if bool::from(given.ct_eq(&self.sign_in)) {
            Caller::SignIn
        } else if bool::from(given.ct_eq(&self.admin)) {
            Caller::Admin
        } else if bool::from(given.ct_eq(&self.user_data)) {
            Caller::UserData
        } else {
            tracing::warn!(
                peer = ?request.remote_addr(),
                token_present = !given.is_empty(),
                "caller rejected: missing or invalid x-service-token"
            );
            return Err(status(ErrorCode::Forbidden));
        };
        request.extensions_mut().insert(caller);
        Ok(request)
    }
}

/// Refuses `method` to a caller not in `allowed`, and to a request no
/// `ServiceTokenCheck` has seen.
pub fn require<T>(
    request: &Request<T>,
    method: &str,
    allowed: &[Caller],
) -> Result<Caller, Status> {
    let caller = request.extensions().get::<Caller>();
    if let Some(caller) = caller.filter(|c| allowed.contains(c)) {
        return Ok(*caller);
    }
    tracing::warn!(method, ?caller, "caller rejected: method not allowed");
    Err(status(ErrorCode::Forbidden))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(token: Option<&str>) -> Result<Option<Caller>, tonic::Code> {
        let mut request = Request::new(());
        if let Some(token) = token {
            request
                .metadata_mut()
                .insert(SERVICE_TOKEN_HEADER, token.parse().unwrap());
        }
        ServiceTokenCheck::new("the-sign-in-token", "the-admin-token", "the-data-token")
            .call(request)
            .map(|r| r.extensions().get::<Caller>().copied())
            .map_err(|s| s.code())
    }

    #[test]
    fn admits_the_configured_tokens_only_and_tells_them_apart() {
        assert_eq!(call(Some("the-sign-in-token")), Ok(Some(Caller::SignIn)));
        assert_eq!(call(Some("the-admin-token")), Ok(Some(Caller::Admin)));
        assert_eq!(call(Some("the-data-token")), Ok(Some(Caller::UserData)));
        for token in [
            None,
            Some(""),
            Some("the-wrong-token"),
            Some("the-admin-token!"),
        ] {
            assert_eq!(call(token), Err(tonic::Code::PermissionDenied), "{token:?}");
        }
    }

    #[test]
    fn a_request_nobody_identified_is_refused() {
        let refused = require(&Request::new(()), "M", &[Caller::SignIn, Caller::Admin]);
        assert_eq!(refused.unwrap_err().code(), tonic::Code::PermissionDenied);
    }
}
