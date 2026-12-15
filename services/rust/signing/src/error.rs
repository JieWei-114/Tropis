//! Domain error enum + the single place mapping errors to transport codes.
//! Every error carries a code of the shared error catalog
//! (`packages/shared/src/errors/catalog.ts`): the gRPC status code and the
//! message are that entry's `rpcCode` and `publicMessage`, and a
//! `google.rpc.ErrorInfo { reason: <code>, domain: "tropis" }` detail names
//! the code and whether it is retryable, as the backend's RPC errors do
//! (`apps/backend/src/infrastructure/rpc/rpc-errors.ts`).

use tonic_types::{ErrorDetails, StatusExt};

/// `domain` of every ErrorInfo this system emits (catalog `ERROR_DOMAIN`).
pub(crate) const ERROR_DOMAIN: &str = "tropis";

/// Errors the domain layer can produce. Transport-free: no tonic types here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum DomainError {
    /// The requested `key_id` has no configured secret.
    UnknownApiKey,
}

/// The catalog codes this service answers with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ErrorCode {
    /// A `key_id` with no configured secret.
    ApiKeyUnknown,
    /// A call without the caller's `x-service-token`.
    Forbidden,
    /// A handler panicked.
    Internal,
    /// Over capacity: the call was shed.
    ServiceUnavailable,
    /// The call ran past the request timeout.
    GatewayTimeout,
}

/// One catalog entry: code, gRPC code, public message, retryable.
struct CatalogEntry {
    code: &'static str,
    rpc_code: tonic::Code,
    message: &'static str,
    retryable: bool,
}

fn catalog_entry(code: ErrorCode) -> CatalogEntry {
    let (code, rpc_code, message, retryable) = match code {
        ErrorCode::ApiKeyUnknown => (
            "API_KEY_UNKNOWN",
            tonic::Code::Unauthenticated,
            "The API key is not recognised.",
            false,
        ),
        ErrorCode::Forbidden => (
            "FORBIDDEN",
            tonic::Code::PermissionDenied,
            "You do not have permission to perform this action.",
            false,
        ),
        ErrorCode::Internal => (
            "INTERNAL",
            tonic::Code::Internal,
            "An internal error occurred.",
            false,
        ),
        ErrorCode::ServiceUnavailable => (
            "SERVICE_UNAVAILABLE",
            tonic::Code::Unavailable,
            "The service is temporarily unavailable.",
            true,
        ),
        ErrorCode::GatewayTimeout => (
            "GATEWAY_TIMEOUT",
            tonic::Code::DeadlineExceeded,
            "The request timed out.",
            true,
        ),
    };
    CatalogEntry {
        code,
        rpc_code,
        message,
        retryable,
    }
}

/// The gRPC status of a catalog code, with its ErrorInfo detail.
pub(crate) fn status(code: ErrorCode) -> tonic::Status {
    let entry = catalog_entry(code);
    let details = ErrorDetails::with_error_info(
        entry.code,
        ERROR_DOMAIN,
        [("retryable".to_string(), entry.retryable.to_string())],
    );
    tonic::Status::with_error_details(entry.rpc_code, entry.message, details)
}

/// domain error → gRPC status, in exactly one place.
impl From<DomainError> for tonic::Status {
    fn from(err: DomainError) -> Self {
        match err {
            DomainError::UnknownApiKey => status(ErrorCode::ApiKeyUnknown),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [ErrorCode; 5] = [
        ErrorCode::ApiKeyUnknown,
        ErrorCode::Forbidden,
        ErrorCode::Internal,
        ErrorCode::ServiceUnavailable,
        ErrorCode::GatewayTimeout,
    ];

    #[test]
    fn unknown_api_key_maps_to_unauthenticated_with_the_catalog_code() {
        let status: tonic::Status = DomainError::UnknownApiKey.into();
        assert_eq!(status.code(), tonic::Code::Unauthenticated);
        assert_eq!(status.message(), "The API key is not recognised.");
        let info = status.get_details_error_info().expect("ErrorInfo");
        assert_eq!(info.reason, "API_KEY_UNKNOWN");
        assert_eq!(info.domain, "tropis");
        assert_eq!(
            info.metadata.get("retryable").map(String::as_str),
            Some("false")
        );
    }

    /// Every entry must stay identical to the shared catalog's.
    #[test]
    fn catalog_entries_match_the_shared_catalog() {
        let catalog = include_str!("../../../../packages/shared/src/errors/catalog.ts");
        for code in ALL {
            let entry = catalog_entry(code);
            let start = catalog
                .find(&format!("  {}: {{", entry.code))
                .unwrap_or_else(|| panic!("{} in the catalog", entry.code));
            let text = &catalog[start..start + catalog[start..].find("},").unwrap()];
            let rpc_code = format!("{:?}", entry.rpc_code);
            assert!(text.contains(&format!("rpcCode: '{rpc_code}'")), "{text}");
            assert!(
                text.contains(&format!("publicMessage: '{}'", entry.message)),
                "{text}"
            );
            assert!(
                text.contains(&format!("retryable: {}", entry.retryable)),
                "{text}"
            );
        }
    }
}
