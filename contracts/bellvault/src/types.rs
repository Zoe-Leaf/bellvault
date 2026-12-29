use soroban_sdk::{contracttype, Address, Bytes, BytesN, Vec};

pub const BPS_DENOMINATOR: u32 = 10_000;
pub const MAX_SPLITS: u32 = 5;
pub const DAILY_WINDOW_SECONDS: u64 = 86_400;

/// Supported NIST FIPS 204 ML-DSA parameter sets verified natively via Protocol 30 CAP-0087.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PqScheme {
    MlDsa44 = 44,
    MlDsa65 = 65,
    MlDsa87 = 87,
}

impl PqScheme {
    pub const fn pk_len(self) -> u32 {
        match self {
            PqScheme::MlDsa44 => 1312,
            PqScheme::MlDsa65 => 1952,
            PqScheme::MlDsa87 => 2592,
        }
    }

    pub const fn sig_len(self) -> u32 {
        match self {
            PqScheme::MlDsa44 => 2420,
            PqScheme::MlDsa65 => 3309,
            PqScheme::MlDsa87 => 4627,
        }
    }

    pub const fn code(self) -> u32 {
        match self {
            PqScheme::MlDsa44 => 44,
            PqScheme::MlDsa65 => 65,
            PqScheme::MlDsa87 => 87,
        }
    }
}

/// Core vault configuration.
///
/// Storage optimization: Only the 32-byte SHA-256 hash of the ML-DSA public key is persisted
/// on-chain (98.4% reduction vs storing a 1,952-byte ML-DSA-65 key in persistent storage).
///
/// CAP-0088 note: Consecutive Protocol 30 ledgers may share the same whole-second timestamp.
/// Replay protection therefore relies strictly on the monotonically incremented `pq_nonce`
/// rather than ledger timestamp ordering.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultConfig {
    pub admin: Address,
    pub pq_scheme: PqScheme,
    pub pq_pubkey_hash: BytesN<32>,
    pub daily_ed25519_limit: i128,
    pub quantum_lockdown: bool,
    pub pq_nonce: u64,
    pub daily_window_start: u64,
    pub daily_spent: i128,
}

/// Single recipient share inside an atomic deposit split rule.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SplitRule {
    pub recipient: Address,
    pub bps: u32,
}

/// On-chain routing and invoice specification bound to a 64-bit CAP-0084 muxed contract ID.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouteRule {
    pub muxed_id: u64,
    pub asset: Address,
    /// `0` = open deposit account; `> 0` = invoice target amount (in asset stroops).
    pub expected_amount: i128,
    /// `0` = no expiry; `> 0` = Unix timestamp in seconds.
    pub expires_at: u64,
    /// If true and `splits` is non-empty, active deposits reaching `expected_amount` split atomically.
    pub auto_split: bool,
    pub splits: Vec<SplitRule>,
    pub active: bool,
    pub total_deposited: i128,
    pub settled: bool,
}

/// Post-quantum signature bundle presented by the caller for Tier-2 / governance actions.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqProof {
    pub scheme: PqScheme,
    /// Full FIPS 204 public key bytes; hashed on-chain and checked against `pq_pubkey_hash`.
    pub public_key: Bytes,
    /// Full FIPS 204 ML-DSA signature bytes verified via native Protocol 30 host functions.
    pub signature: Bytes,
    /// Signature expiration (Unix timestamp in seconds).
    pub deadline: u64,
}

/// Complete on-chain accounting snapshot for a single asset.
///
/// Global conservation invariants enforced on every state mutation:
/// - `total_accounted == sum(sub_balances) + unallocated_total`
/// - `total_accounted <= actual_sac_balance`
/// - `unreconciled_surplus == actual_sac_balance - total_accounted >= 0`
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountingSnapshot {
    pub actual_sac_balance: i128,
    pub total_accounted: i128,
    pub unreconciled_surplus: i128,
    pub unallocated_total: i128,
    pub total_swept: i128,
}
