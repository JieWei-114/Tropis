//! tropis.signing.v1.SigningService tonic handler — thin transport shell.
//! Decodes requests into `domain::signature::SigningInput`, delegates, and
//! encodes the outcome. Error mapping lives in `error.rs`.

use tonic::{Request, Response, Status};

use crate::config::Config;
use crate::domain::signature::{now_secs, KeyStore, SigningInput};
use crate::observability::Metrics;
use crate::pb::signing_service_server::SigningService;
use crate::pb::{
    ComputeSignatureRequest, ComputeSignatureResponse, VerifySignatureRequest,
    VerifySignatureResponse,
};

/// gRPC facade over the domain `KeyStore`. `Debug` prints the key count
/// only (`KeyStore`'s own `Debug`).
#[derive(Clone)]
pub struct SigningServiceImpl {
    store: KeyStore,
    metrics: Metrics,
}

impl std::fmt::Debug for SigningServiceImpl {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SigningServiceImpl")
            .field("store", &self.store)
            .finish_non_exhaustive()
    }
}

impl SigningServiceImpl {
    pub fn new(config: &Config, metrics: Metrics) -> Self {
        Self {
            store: KeyStore::new(config.api_keys.clone()),
            metrics,
        }
    }
}

fn signing_input<'a>(
    method: &'a str,
    path: &'a str,
    timestamp: i64,
    nonce: &'a str,
    body: &'a [u8],
    key_id: &'a str,
) -> SigningInput<'a> {
    SigningInput {
        method,
        path,
        timestamp,
        nonce,
        body,
        key_id,
    }
}

#[tonic::async_trait]
impl SigningService for SigningServiceImpl {
    async fn compute_signature(
        &self,
        request: Request<ComputeSignatureRequest>,
    ) -> Result<Response<ComputeSignatureResponse>, Status> {
        let req = request.into_inner();
        let input = signing_input(
            &req.method,
            &req.path,
            req.timestamp,
            &req.nonce,
            &req.body,
            &req.key_id,
        );
        match self.store.compute(&input) {
            Ok(signature) => {
                tracing::info!(key_id = %req.key_id, method = %req.method, path = %req.path, "signature computed");
                Ok(Response::new(ComputeSignatureResponse { signature }))
            }
            Err(err) => {
                tracing::warn!(key_id = %req.key_id, reason = ?err, "compute rejected");
                Err(err.into())
            }
        }
    }

    async fn verify_signature(
        &self,
        request: Request<VerifySignatureRequest>,
    ) -> Result<Response<VerifySignatureResponse>, Status> {
        let req = request.into_inner();
        let input = signing_input(
            &req.method,
            &req.path,
            req.timestamp,
            &req.nonce,
            &req.body,
            &req.key_id,
        );
        let outcome = self.store.verify(&input, &req.signature, now_secs());
        let reason = outcome.reason();
        self.metrics
            .verify_outcomes
            .with_label_values(&[reason])
            .inc();
        if outcome.is_valid() {
            tracing::info!(key_id = %req.key_id, method = %req.method, path = %req.path, "signature verified");
        } else {
            tracing::warn!(key_id = %req.key_id, method = %req.method, path = %req.path, reason, "signature rejected");
        }
        Ok(Response::new(VerifySignatureResponse {
            valid: outcome.is_valid(),
            reason: reason.to_string(),
        }))
    }
}
