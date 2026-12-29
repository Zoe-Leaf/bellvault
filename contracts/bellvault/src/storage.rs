use soroban_sdk::{contracttype, Address, BytesN, Env};

use crate::errors::VaultError;
use crate::types::{RouteRule, VaultConfig};

const INSTANCE_TTL_THRESHOLD: u32 = 17_280; // ~1 day at 5s ledgers
const INSTANCE_TTL_EXTEND: u32 = 518_400; // ~30 days
const PERSISTENT_TTL_THRESHOLD: u32 = 17_280;
const PERSISTENT_TTL_EXTEND: u32 = 518_400;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    // Instance keys (global vault config, allowlists, asset aggregates)
    Config,
    AssetAllowed(Address),
    RecipientWhitelisted(Address),
    TotalAccounted(Address),
    UnallocatedTotal(Address),
    TotalSwept(Address),

    // Persistent keys (unbounded per-muxed-ID / per-tx records)
    Route(u64),
    SubBalance(u64, Address),
    UnallocatedBalance(u64, Address),
    ReconciledTx(BytesN<32>),
}

pub fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);
}

pub fn bump_persistent(env: &Env, key: &DataKey) {
    if env.storage().persistent().has(key) {
        env.storage()
            .persistent()
            .extend_ttl(key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND);
    }
}

pub fn has_config(env: &Env) -> bool {
    env.storage().instance().has(&DataKey::Config)
}

pub fn read_config(env: &Env) -> Result<VaultConfig, VaultError> {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .ok_or(VaultError::NotInitialized)
}

pub fn write_config(env: &Env, config: &VaultConfig) {
    env.storage().instance().set(&DataKey::Config, config);
    bump_instance(env);
}

pub fn is_asset_allowed(env: &Env, asset: &Address) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::AssetAllowed(asset.clone()))
        .unwrap_or(false)
}

pub fn set_asset_allowed(env: &Env, asset: &Address, allowed: bool) {
    env.storage()
        .instance()
        .set(&DataKey::AssetAllowed(asset.clone()), &allowed);
    bump_instance(env);
}

pub fn is_recipient_whitelisted(env: &Env, recipient: &Address) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::RecipientWhitelisted(recipient.clone()))
        .unwrap_or(false)
}

pub fn set_recipient_whitelisted(env: &Env, recipient: &Address, allowed: bool) {
    env.storage()
        .instance()
        .set(&DataKey::RecipientWhitelisted(recipient.clone()), &allowed);
    bump_instance(env);
}

pub fn get_total_accounted(env: &Env, asset: &Address) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::TotalAccounted(asset.clone()))
        .unwrap_or(0)
}

pub fn set_total_accounted(env: &Env, asset: &Address, amount: i128) {
    env.storage()
        .instance()
        .set(&DataKey::TotalAccounted(asset.clone()), &amount);
    bump_instance(env);
}

pub fn get_unallocated_total(env: &Env, asset: &Address) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::UnallocatedTotal(asset.clone()))
        .unwrap_or(0)
}

pub fn set_unallocated_total(env: &Env, asset: &Address, amount: i128) {
    env.storage()
        .instance()
        .set(&DataKey::UnallocatedTotal(asset.clone()), &amount);
    bump_instance(env);
}

pub fn get_total_swept(env: &Env, asset: &Address) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::TotalSwept(asset.clone()))
        .unwrap_or(0)
}

pub fn set_total_swept(env: &Env, asset: &Address, amount: i128) {
    env.storage()
        .instance()
        .set(&DataKey::TotalSwept(asset.clone()), &amount);
    bump_instance(env);
}

pub fn get_route(env: &Env, muxed_id: u64) -> Option<RouteRule> {
    let key = DataKey::Route(muxed_id);
    let val = env.storage().persistent().get(&key);
    if val.is_some() {
        bump_persistent(env, &key);
    }
    val
}

pub fn set_route(env: &Env, route: &RouteRule) {
    let key = DataKey::Route(route.muxed_id);
    env.storage().persistent().set(&key, route);
    bump_persistent(env, &key);
}

pub fn get_sub_balance(env: &Env, muxed_id: u64, asset: &Address) -> i128 {
    let key = DataKey::SubBalance(muxed_id, asset.clone());
    env.storage().persistent().get(&key).unwrap_or(0)
}

pub fn set_sub_balance(env: &Env, muxed_id: u64, asset: &Address, amount: i128) {
    let key = DataKey::SubBalance(muxed_id, asset.clone());
    env.storage().persistent().set(&key, &amount);
    bump_persistent(env, &key);
}

pub fn get_unallocated_balance(env: &Env, muxed_id: u64, asset: &Address) -> i128 {
    let key = DataKey::UnallocatedBalance(muxed_id, asset.clone());
    env.storage().persistent().get(&key).unwrap_or(0)
}

pub fn set_unallocated_balance(env: &Env, muxed_id: u64, asset: &Address, amount: i128) {
    let key = DataKey::UnallocatedBalance(muxed_id, asset.clone());
    env.storage().persistent().set(&key, &amount);
    bump_persistent(env, &key);
}

pub fn is_tx_reconciled(env: &Env, tx_ref: &BytesN<32>) -> bool {
    let key = DataKey::ReconciledTx(tx_ref.clone());
    env.storage().persistent().has(&key)
}

pub fn mark_tx_reconciled(env: &Env, tx_ref: &BytesN<32>) {
    let key = DataKey::ReconciledTx(tx_ref.clone());
    env.storage().persistent().set(&key, &true);
    bump_persistent(env, &key);
}
