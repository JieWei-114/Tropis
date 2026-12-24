//! tropis.keys.internal.v1.KeysService tonic handler: a thin transport
//! shell. Decodes requests, delegates to `domain/`, encodes the outcome.
//! Error mapping lives in `error.rs`. No log line carries a token, a tag or
//! an email.

use tonic::{Request, Response, Status};

use crate::config::Config;
use crate::domain::api_key::ApiKeySealer;
use crate::domain::data_key::DataKeys;
use crate::domain::keyed_hmac::{KeyedHmac, Purpose};
use crate::domain::sealer::Sealer;
use crate::domain::signature::{now_secs, verify, SigningInput, VerifyOutcome};
use crate::domain::token::{AccessTokenClaims, TokenSigner};
use crate::error::DomainError;
use crate::grpc::auth::{require, Caller};
use crate::observability::Metrics;
use crate::pb::keys_service_server::KeysService;
use crate::pb::{
    CreateDataKeyRequest, CreateDataKeyResponse, HmacPurpose, IssueApiKeySecretRequest,
    IssueApiKeySecretResponse, OpenDataKeyRequest, OpenDataKeyResponse, SignAccessTokenRequest,
    SignAccessTokenResponse, TagHmacRequest, TagHmacResponse, VerifyHmacRequest,
    VerifyHmacResponse, VerifySignatureRequest, VerifySignatureResponse,
};

/// gRPC facade over the domain.
#[derive(Clone)]
pub struct KeysServiceImpl {
    tokens: TokenSigner,
    hmac: KeyedHmac,
    api_keys: ApiKeySealer,
    data_keys: DataKeys,
    user_data_keys: DataKeys,
    metrics: Metrics,
}

impl KeysServiceImpl {
    pub fn new(config: &Config, metrics: Metrics) -> Self {
        let sealer = Sealer::new(
            &config.api_key_seal_key,
            config.api_key_seal_key_previous.as_ref(),
        );
        Self {
            tokens: TokenSigner::new(&config.jwt_private_key),
            hmac: KeyedHmac::new(
                &config.auth_hmac_key,
                config.auth_hmac_key_previous.as_deref(),
            ),
            api_keys: ApiKeySealer::new(sealer.clone()),
            data_keys: DataKeys::new(sealer),
            user_data_keys: DataKeys::new(Sealer::new(
                &config.user_data_key,
                config.user_data_key_previous.as_ref(),
            )),
            metrics,
        }
    }

    /// The data keys `caller` may use. User records have a wrapping key of their
    /// own, so the token every role holds opens nothing the admin role keeps.
    fn data_keys_of(&self, caller: Caller) -> &DataKeys {
        match caller {
            Caller::UserData => &self.user_data_keys,
            Caller::Admin | Caller::SignIn => &self.data_keys,
        }
    }

    /// Name of the key tokens are signed with (public; in every token).
    pub fn kid(&self) -> &str {
        self.tokens.kid()
    }
}

/// The domain purpose; an unset or unknown one is refused, never defaulted.
fn purpose(raw: i32) -> Result<Purpose, DomainError> {
    match HmacPurpose::try_from(raw) {
        Ok(HmacPurpose::RefreshToken) => Ok(Purpose::RefreshToken),
        Ok(HmacPurpose::OauthState) => Ok(Purpose::OauthState),
        Ok(HmacPurpose::Unspecified) | Err(_) => {
            Err(DomainError::InvalidRequest("purpose is required"))
        }
    }
}

fn refused(method: &str, err: DomainError) -> Status {
    tracing::warn!(method, reason = ?err, "request refused");
    err.into()
}

#[tonic::async_trait]
impl KeysService for KeysServiceImpl {
    async fn sign_access_token(
        &self,
        request: Request<SignAccessTokenRequest>,
    ) -> Result<Response<SignAccessTokenResponse>, Status> {
        require(&request, "SignAccessToken", &[Caller::SignIn])?;
        let req = request.into_inner();
        let claims = AccessTokenClaims {
            user_id: &req.user_id,
            email: &req.email,
            tenant_id: &req.tenant_id,
            token_id: &req.token_id,
            token_version: req.token_version,
            ttl_seconds: req.ttl_seconds.into(),
        };
        let token = self
            .tokens
            .sign(&claims, now_secs())
            .map_err(|e| refused("SignAccessToken", e))?;
        // The audit trail of every session this key ever opened.
        tracing::info!(
            user_id = %req.user_id,
            tenant_id = %req.tenant_id,
            token_id = %req.token_id,
            ttl_seconds = req.ttl_seconds,
            "access token signed"
        );
        Ok(Response::new(SignAccessTokenResponse { token }))
    }

    async fn tag_hmac(
        &self,
        request: Request<TagHmacRequest>,
    ) -> Result<Response<TagHmacResponse>, Status> {
        require(&request, "TagHmac", &[Caller::SignIn])?;
        let req = request.into_inner();
        let purpose = purpose(req.purpose).map_err(|e| refused("TagHmac", e))?;
        let tag = self.hmac.tag(purpose, &req.data);
        Ok(Response::new(TagHmacResponse { tag }))
    }

    async fn verify_hmac(
        &self,
        request: Request<VerifyHmacRequest>,
    ) -> Result<Response<VerifyHmacResponse>, Status> {
        require(&request, "VerifyHmac", &[Caller::SignIn])?;
        let req = request.into_inner();
        let purpose = purpose(req.purpose).map_err(|e| refused("VerifyHmac", e))?;
        let valid = self.hmac.verify(purpose, &req.data, &req.tag);
        if !valid {
            tracing::warn!(?purpose, "hmac tag rejected");
        }
        Ok(Response::new(VerifyHmacResponse { valid }))
    }

    async fn issue_api_key_secret(
        &self,
        request: Request<IssueApiKeySecretRequest>,
    ) -> Result<Response<IssueApiKeySecretResponse>, Status> {
        require(&request, "IssueApiKeySecret", &[Caller::Admin])?;
        let req = request.into_inner();
        let issued = self
            .api_keys
            .issue(&req.tenant_id, &req.key_id)
            .map_err(|e| refused("IssueApiKeySecret", e))?;
        tracing::info!(key_id = %req.key_id, tenant_id = %req.tenant_id, "api key secret issued");
        Ok(Response::new(IssueApiKeySecretResponse {
            secret: issued.secret,
            sealed_secret: issued.sealed,
        }))
    }

    async fn verify_signature(
        &self,
        request: Request<VerifySignatureRequest>,
    ) -> Result<Response<VerifySignatureResponse>, Status> {
        // Both: it signs nothing, and the admin role probes with it.
        require(
            &request,
            "VerifySignature",
            &[Caller::SignIn, Caller::Admin],
        )?;
        let req = request.into_inner();
        let input = SigningInput {
            method: &req.method,
            path: &req.path,
            timestamp: req.timestamp,
            nonce: &req.nonce,
            body: &req.body,
        };
        let secret = self
            .api_keys
            .open(&req.tenant_id, &req.key_id, &req.sealed_secret);
        let outcome = verify(&input, secret.as_deref(), &req.signature, now_secs());
        let reason = outcome.reason();
        self.metrics
            .verify_outcomes
            .with_label_values(&[reason])
            .inc();
        let valid = outcome == VerifyOutcome::Valid;
        if valid {
            tracing::info!(key_id = %req.key_id, tenant_id = %req.tenant_id, method = %req.method, path = %req.path, "signature verified");
        } else {
            tracing::warn!(key_id = %req.key_id, tenant_id = %req.tenant_id, method = %req.method, path = %req.path, reason, "signature rejected");
        }
        Ok(Response::new(VerifySignatureResponse {
            valid,
            reason: reason.to_string(),
        }))
    }

    async fn create_data_key(
        &self,
        request: Request<CreateDataKeyRequest>,
    ) -> Result<Response<CreateDataKeyResponse>, Status> {
        let caller = require(
            &request,
            "CreateDataKey",
            &[Caller::Admin, Caller::UserData],
        )?;
        let req = request.into_inner();
        let made = self
            .data_keys_of(caller)
            .create(&req.tenant_id, &req.subject)
            .map_err(|e| refused("CreateDataKey", e))?;
        tracing::info!(tenant_id = %req.tenant_id, subject = %req.subject, "data key created");
        Ok(Response::new(CreateDataKeyResponse {
            key: made.key.to_vec(),
            wrapped_key: made.wrapped,
        }))
    }

    async fn open_data_key(
        &self,
        request: Request<OpenDataKeyRequest>,
    ) -> Result<Response<OpenDataKeyResponse>, Status> {
        let caller = require(&request, "OpenDataKey", &[Caller::Admin, Caller::UserData])?;
        let req = request.into_inner();
        let opened = self
            .data_keys_of(caller)
            .open(&req.tenant_id, &req.subject, &req.wrapped_key);
        // The trail of who read what: the data itself is not read here.
        if let Some(opened) = opened {
            // Every reader of user records opens keys all day long: a line for
            // each would bury the ones that matter.
            if caller != Caller::UserData {
                tracing::info!(tenant_id = %req.tenant_id, subject = %req.subject, rewrapped = opened.rewrapped.is_some(), "data key opened");
            }
            return Ok(Response::new(OpenDataKeyResponse {
                key: opened.key,
                rewrapped_key: opened.rewrapped.unwrap_or_default(),
            }));
        }
        tracing::warn!(tenant_id = %req.tenant_id, subject = %req.subject, "data key does not open");
        Ok(Response::new(OpenDataKeyResponse::default()))
    }
}
