use soroban_sdk::{contractevent, Address, BytesN};

use crate::types::PqScheme;

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultInitialized {
    pub admin: Address,
    pub pq_scheme: PqScheme,
    pub pq_pubkey_hash: BytesN<32>,
    pub daily_ed25519_limit: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouteRegistered {
    #[topic]
    pub muxed_id: u64,
    #[topic]
    pub asset: Address,
    pub expected_amount: i128,
    pub expires_at: u64,
    pub auto_split: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ActiveDepositRecorded {
    #[topic]
    pub muxed_id: u64,
    #[topic]
    pub asset: Address,
    pub from: Address,
    pub accepted_amount: i128,
    pub refunded_overpayment: i128,
    pub auto_settled: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PassiveDepositReconciled {
    #[topic]
    pub muxed_id: u64,
    #[topic]
    pub asset: Address,
    pub tx_ref: BytesN<32>,
    pub amount: i128,
    pub quarantined: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnallocatedRefunded {
    #[topic]
    pub muxed_id: u64,
    #[topic]
    pub asset: Address,
    pub refund_to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OperationalSweepExecuted {
    #[topic]
    pub muxed_id: u64,
    #[topic]
    pub asset: Address,
    pub recipient: Address,
    pub amount: i128,
    pub daily_spent: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PostQuantumSweepExecuted {
    #[topic]
    pub muxed_id: u64,
    #[topic]
    pub asset: Address,
    pub recipient: Address,
    pub amount: i128,
    pub pq_scheme: PqScheme,
    pub pq_nonce: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PostQuantumSurplusSwept {
    #[topic]
    pub asset: Address,
    pub recipient: Address,
    pub amount: i128,
    pub pq_scheme: PqScheme,
    pub pq_nonce: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuantumLockdownChanged {
    pub enabled: bool,
    pub by_post_quantum: bool,
    pub pq_nonce: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PqKeyRotated {
    pub new_scheme: PqScheme,
    pub new_pubkey_hash: BytesN<32>,
    pub pq_nonce: u64,
}
