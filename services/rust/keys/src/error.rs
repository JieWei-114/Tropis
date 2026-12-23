//! Domain error enum + the single place mapping errors to transport codes.
//! Every error carries a code of the shared error catalog
//! (`packages/contracts-errors/src/catalog.json`): the gRPC status code and the
//! message are that entry's `rpcCode` and `publicMessage`, and a
//! `google.rpc.ErrorInfo { reason: <code>, domain: "tropis" }` detail names
//! the code and whether it is retryable, as the backend's RPC errors do
//! (`apps/backend/src/transport/rpc/rpc-errors.ts`).

use tonic_types::{ErrorDetails, StatusExt};

/// `domain` of every ErrorInfo this system emits (catalog `ERROR_DOMAIN`).
pub(crate) const ERROR_DOMAIN: &str = "tropis";

/// Errors the domain layer can produce. Transport-free: no tonic types here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum DomainError {
    /// A field is missing or out of range; the caller is at fault.
    InvalidRequest(&'static str),
}

/// The catalog codes this service answers with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ErrorCode {
    /// A request with a missing or out-of-range field.
    ValidationFailed,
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
        ErrorCode::ValidationFailed => (
            "VALIDATION_FAILED",
            tonic::Code::InvalidArgument,
            "One or more fields are invalid.",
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
            // The reason names a field, never its value; it is logged where
            // the call is refused.
            DomainError::InvalidRequest(_) => status(ErrorCode::ValidationFailed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [ErrorCode; 5] = [
        ErrorCode::ValidationFailed,
        ErrorCode::Forbidden,
        ErrorCode::Internal,
        ErrorCode::ServiceUnavailable,
        ErrorCode::GatewayTimeout,
    ];

    #[test]
    fn an_invalid_request_maps_to_the_catalog_code() {
        let status: tonic::Status = DomainError::InvalidRequest("x").into();
        assert_eq!(status.code(), tonic::Code::InvalidArgument);
        assert_eq!(status.message(), "One or more fields are invalid.");
        let info = status.get_details_error_info().expect("ErrorInfo");
        assert_eq!(info.reason, "VALIDATION_FAILED");
        assert_eq!(info.domain, "tropis");
        assert_eq!(
            info.metadata.get("retryable").map(String::as_str),
            Some("false")
        );
    }

    /// Every entry, and the ErrorInfo domain, must stay identical to the
    /// shared catalog's (packages/contracts-errors/src/catalog.json, the one
    /// source every language reads). The gRPC code is compared by number:
    /// the catalog names them as Connect does (`Canceled`), tonic as gRPC
    /// does (`Cancelled`).
    #[test]
    fn catalog_entries_match_the_shared_catalog() {
        let catalog: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../packages/contracts-errors/src/catalog.json"
        ))
        .expect("catalog.json is JSON");
        assert_eq!(catalog["domain"], ERROR_DOMAIN);
        for code in ALL {
            let entry = catalog_entry(code);
            let shared = &catalog["errors"][entry.code];
            assert!(shared.is_object(), "{} in the catalog", entry.code);
            let rpc_name = shared["rpcCode"].as_str().expect("rpcCode");
            let rpc_number = catalog["rpcCodes"][rpc_name]
                .as_i64()
                .expect("known rpcCode");
            assert_eq!(entry.rpc_code as i64, rpc_number, "{}", entry.code);
            assert_eq!(shared["publicMessage"], entry.message, "{}", entry.code);
            assert_eq!(shared["retryable"], entry.retryable, "{}", entry.code);
        }
    }
}
