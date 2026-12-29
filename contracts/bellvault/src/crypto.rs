use soroban_sdk::{xdr::ToXdr, Address, Bytes, BytesN, Env};

use crate::errors::VaultError;
use crate::types::{PqProof, PqScheme, VaultConfig};

/// Distinct NIST FIPS 204 domain-separation contexts (CAP-0087 `context` parameter).
///
/// Cryptographically prevents cross-action signature replay even if payload bytes collided.
pub const CTX_SWEEP: &[u8] = b"bellvault:v1:sweep";
pub const CTX_SWEEP_SURPLUS: &[u8] = b"bellvault:v1:sweep_surplus";
pub const CTX_WHITELIST: &[u8] = b"bellvault:v1:whitelist";
pub const CTX_ASSET: &[u8] = b"bellvault:v1:asset";
pub const CTX_POLICY: &[u8] = b"bellvault:v1:policy";
pub const CTX_LOCKDOWN: &[u8] = b"bellvault:v1:lockdown";
pub const CTX_ROTATE_PQ: &[u8] = b"bellvault:v1:rotate_pq";

fn init_envelope(env: &Env, nonce: u64, deadline: u64) -> Bytes {
    let mut buf = Bytes::new(env);
    // 1. Bind to exact Stellar network passphrase hash (32B) — blocks Testnet->Mainnet replay
    let net_id: BytesN<32> = env.ledger().network_id();
    buf.append(&Bytes::from_slice(env, &net_id.to_array()));
    // 2. Bind to exact vault contract ScVal::Address XDR — blocks cross-vault replay
    let vault_xdr = env.current_contract_address().to_xdr(env);
    buf.append(&vault_xdr);
    // 3. Strictly monotonic nonce (8B big-endian) — immune to CAP-0088 same-second ledgers
    buf.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
    // 4. Signature expiration deadline (8B big-endian)
    buf.append(&Bytes::from_slice(env, &deadline.to_be_bytes()));
    buf
}

pub fn build_sweep_digest(
    env: &Env,
    nonce: u64,
    deadline: u64,
    asset: &Address,
    recipient: &Address,
    muxed_id: u64,
    amount: i128,
) -> BytesN<32> {
    let mut buf = init_envelope(env, nonce, deadline);
    buf.append(&asset.to_xdr(env));
    buf.append(&recipient.to_xdr(env));
    buf.append(&Bytes::from_slice(env, &muxed_id.to_be_bytes()));
    buf.append(&Bytes::from_slice(env, &amount.to_be_bytes()));
    env.crypto().sha256(&buf).to_bytes()
}

pub fn build_sweep_surplus_digest(
    env: &Env,
    nonce: u64,
    deadline: u64,
    asset: &Address,
    recipient: &Address,
    amount: i128,
) -> BytesN<32> {
    let mut buf = init_envelope(env, nonce, deadline);
    buf.append(&asset.to_xdr(env));
    buf.append(&recipient.to_xdr(env));
    buf.append(&Bytes::from_slice(env, &amount.to_be_bytes()));
    env.crypto().sha256(&buf).to_bytes()
}

pub fn build_whitelist_digest(
    env: &Env,
    nonce: u64,
    deadline: u64,
    recipient: &Address,
    allowed: bool,
) -> BytesN<32> {
    let mut buf = init_envelope(env, nonce, deadline);
    buf.append(&recipient.to_xdr(env));
    buf.append(&Bytes::from_slice(env, &[u8::from(allowed)]));
    env.crypto().sha256(&buf).to_bytes()
}

pub fn build_asset_digest(
    env: &Env,
    nonce: u64,
    deadline: u64,
    asset: &Address,
    allowed: bool,
) -> BytesN<32> {
    let mut buf = init_envelope(env, nonce, deadline);
    buf.append(&asset.to_xdr(env));
    buf.append(&Bytes::from_slice(env, &[u8::from(allowed)]));
    env.crypto().sha256(&buf).to_bytes()
}

pub fn build_policy_digest(
    env: &Env,
    nonce: u64,
    deadline: u64,
    new_admin: &Address,
    new_daily_limit: i128,
) -> BytesN<32> {
    let mut buf = init_envelope(env, nonce, deadline);
    buf.append(&new_admin.to_xdr(env));
    buf.append(&Bytes::from_slice(env, &new_daily_limit.to_be_bytes()));
    env.crypto().sha256(&buf).to_bytes()
}

pub fn build_lockdown_digest(env: &Env, nonce: u64, deadline: u64, enabled: bool) -> BytesN<32> {
    let mut buf = init_envelope(env, nonce, deadline);
    buf.append(&Bytes::from_slice(env, &[u8::from(enabled)]));
    env.crypto().sha256(&buf).to_bytes()
}

pub fn build_rotate_pq_digest(
    env: &Env,
    nonce: u64,
    deadline: u64,
    new_scheme: PqScheme,
    new_pubkey_hash: &BytesN<32>,
) -> BytesN<32> {
    let mut buf = init_envelope(env, nonce, deadline);
    buf.append(&Bytes::from_slice(env, &new_scheme.code().to_be_bytes()));
    buf.append(&Bytes::from_slice(env, &new_pubkey_hash.to_array()));
    env.crypto().sha256(&buf).to_bytes()
}

/// Verifies a hash-committed NIST FIPS 204 ML-DSA proof against the vault's configured key
/// and Protocol 30's native host verification functions (`CAP-0087`).
pub fn verify_pq_proof(
    env: &Env,
    config: &VaultConfig,
    proof: &PqProof,
    digest: &BytesN<32>,
    context: &[u8],
) -> Result<(), VaultError> {
    if proof.scheme != config.pq_scheme {
        return Err(VaultError::PqSchemeMismatch);
    }
    if env.ledger().timestamp() > proof.deadline {
        return Err(VaultError::SignatureExpired);
    }
    if proof.public_key.len() != proof.scheme.pk_len()
        || proof.signature.len() != proof.scheme.sig_len()
    {
        return Err(VaultError::InvalidPqKeyOrSigLength);
    }

    // Hash-committed key check: avoids storing 1,312–2,592 bytes on-chain while binding exact key.
    let provided_hash: BytesN<32> = env.crypto().sha256(&proof.public_key).to_bytes();
    if provided_hash != config.pq_pubkey_hash {
        return Err(VaultError::PqPublicKeyMismatch);
    }

    let msg_bytes = Bytes::from_slice(env, &digest.to_array());
    let ctx_bytes = Bytes::from_slice(env, context);

    match proof.scheme {
        PqScheme::MlDsa44 => {
            let pk = BytesN::<1312>::try_from(proof.public_key.clone())
                .map_err(|_| VaultError::InvalidPqKeyOrSigLength)?;
            let sig = BytesN::<2420>::try_from(proof.signature.clone())
                .map_err(|_| VaultError::InvalidPqKeyOrSigLength)?;
            env.crypto()
                .ml_dsa_44_verify(&pk, &msg_bytes, &sig, &ctx_bytes);
        }
        PqScheme::MlDsa65 => {
            let pk = BytesN::<1952>::try_from(proof.public_key.clone())
                .map_err(|_| VaultError::InvalidPqKeyOrSigLength)?;
            let sig = BytesN::<3309>::try_from(proof.signature.clone())
                .map_err(|_| VaultError::InvalidPqKeyOrSigLength)?;
            env.crypto()
                .ml_dsa_65_verify(&pk, &msg_bytes, &sig, &ctx_bytes);
        }
        PqScheme::MlDsa87 => {
            let pk = BytesN::<2592>::try_from(proof.public_key.clone())
                .map_err(|_| VaultError::InvalidPqKeyOrSigLength)?;
            let sig = BytesN::<4627>::try_from(proof.signature.clone())
                .map_err(|_| VaultError::InvalidPqKeyOrSigLength)?;
            env.crypto()
                .ml_dsa_87_verify(&pk, &msg_bytes, &sig, &ctx_bytes);
        }
    }

    Ok(())
}
