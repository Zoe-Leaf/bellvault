#![no_std]

pub mod crypto;
pub mod errors;
pub mod events;
pub mod storage;
pub mod types;

#[cfg(test)]
mod proptests;
#[cfg(test)]
mod tests;

use soroban_sdk::{
    contract, contractimpl, token, Address, BytesN, Env, MuxedAddress, Vec,
};

use crate::crypto::{
    build_asset_digest, build_lockdown_digest, build_policy_digest, build_rotate_pq_digest,
    build_sweep_digest, build_sweep_surplus_digest, build_whitelist_digest, verify_pq_proof,
    CTX_ASSET, CTX_LOCKDOWN, CTX_POLICY, CTX_ROTATE_PQ, CTX_SWEEP, CTX_SWEEP_SURPLUS,
    CTX_WHITELIST,
};
use crate::errors::VaultError;
use crate::events::{
    ActiveDepositRecorded, OperationalSweepExecuted, PassiveDepositReconciled,
    PostQuantumSurplusSwept, PostQuantumSweepExecuted, PqKeyRotated, QuantumLockdownChanged,
    RouteRegistered, UnallocatedRefunded, VaultInitialized,
};
use crate::storage::{
    get_route, get_sub_balance, get_total_accounted, get_total_swept, get_unallocated_balance,
    get_unallocated_total, has_config, is_asset_allowed, is_recipient_whitelisted,
    is_tx_reconciled, mark_tx_reconciled, read_config, set_asset_allowed,
    set_recipient_whitelisted, set_route, set_sub_balance, set_total_accounted, set_total_swept,
    set_unallocated_balance, set_unallocated_total, write_config,
};
use crate::types::{
    AccountingSnapshot, PqProof, PqScheme, RouteRule, SplitRule, VaultConfig, BPS_DENOMINATOR,
    DAILY_WINDOW_SECONDS, MAX_SPLITS,
};

#[contract]
pub struct BellVault;

#[contractimpl]
impl BellVault {
    // -------------------------------------------------------------------------
    // Initialization
    // -------------------------------------------------------------------------

    /// Initializes the vault with a fast Tier-1 operational admin, a hash-committed
    /// Protocol 30 ML-DSA post-quantum key (CAP-0087), an initial allowlisted asset,
    /// and a default whitelisted treasury destination.
    pub fn init(
        env: Env,
        admin: Address,
        pq_scheme: PqScheme,
        pq_pubkey_hash: BytesN<32>,
        daily_ed25519_limit: i128,
        initial_asset: Address,
        default_treasury: Address,
    ) -> Result<(), VaultError> {
        if has_config(&env) {
            return Err(VaultError::AlreadyInitialized);
        }
        if daily_ed25519_limit < 0 {
            return Err(VaultError::InvalidDailyLimit);
        }

        let config = VaultConfig {
            admin: admin.clone(),
            pq_scheme,
            pq_pubkey_hash: pq_pubkey_hash.clone(),
            daily_ed25519_limit,
            quantum_lockdown: false,
            pq_nonce: 0,
            daily_window_start: env.ledger().timestamp(),
            daily_spent: 0,
        };
        write_config(&env, &config);
        set_asset_allowed(&env, &initial_asset, true);
        set_recipient_whitelisted(&env, &default_treasury, true);

        VaultInitialized {
            admin,
            pq_scheme,
            pq_pubkey_hash,
            daily_ed25519_limit,
        }
        .publish(&env);

        Ok(())
    }

    // -------------------------------------------------------------------------
    // CAP-0084: Muxed Contract Address (W...) Routing & Dual-Path Deposits
    // -------------------------------------------------------------------------

    /// Packs `(merchant_id: u32, invoice_seq: u32)` into a deterministic 64-bit CAP-0084 muxed ID.
    pub fn pack_route_id(merchant_id: u32, invoice_seq: u32) -> u64 {
        ((merchant_id as u64) << 32) | (invoice_seq as u64)
    }

    /// Unpacks a 64-bit CAP-0084 muxed ID into `(merchant_id, invoice_seq)`.
    pub fn unpack_route_id(muxed_id: u64) -> (u32, u32) {
        ((muxed_id >> 32) as u32, (muxed_id & 0xFFFF_FFFF) as u32)
    }

    /// Decodes any Soroban `MuxedAddress` (including Protocol 30 `W...` muxed contract addresses)
    /// into its base `Address` and optional 64-bit multiplexing ID.
    pub fn inspect_muxed(dest: MuxedAddress) -> (Address, Option<u64>) {
        (dest.address(), dest.id())
    }

    /// Registers a deposit route or invoice bound to a 64-bit `muxed_id`.
    ///
    /// If `splits` is non-empty, basis points must sum to `10_000` (100%) with at most `5` splits.
    pub fn register_route(
        env: Env,
        muxed_id: u64,
        asset: Address,
        expected_amount: i128,
        expires_at: u64,
        auto_split: bool,
        splits: Vec<SplitRule>,
    ) -> Result<(), VaultError> {
        let config = read_config(&env)?;
        config.admin.require_auth();

        if !is_asset_allowed(&env, &asset) {
            return Err(VaultError::AssetNotAllowed);
        }
        if expected_amount < 0 {
            return Err(VaultError::InvalidAmount);
        }

        if let Some(existing) = get_route(&env, muxed_id) {
            if existing.total_deposited > 0 || existing.settled {
                return Err(VaultError::RouteAlreadySettled);
            }
        }

        if auto_split && splits.is_empty() {
            return Err(VaultError::InvalidSplitConfig);
        }
        if !splits.is_empty() {
            if splits.len() > MAX_SPLITS {
                return Err(VaultError::InvalidSplitConfig);
            }
            let mut sum_bps: u32 = 0;
            for rule in splits.iter() {
                if rule.bps == 0 {
                    return Err(VaultError::InvalidSplitConfig);
                }
                sum_bps = sum_bps
                    .checked_add(rule.bps)
                    .ok_or(VaultError::InvalidSplitConfig)?;
            }
            if sum_bps != BPS_DENOMINATOR {
                return Err(VaultError::InvalidSplitConfig);
            }
        }

        let route = RouteRule {
            muxed_id,
            asset: asset.clone(),
            expected_amount,
            expires_at,
            auto_split,
            splits,
            active: true,
            total_deposited: 0,
            settled: false,
        };
        set_route(&env, &route);

        RouteRegistered {
            muxed_id,
            asset,
            expected_amount,
            expires_at,
            auto_split,
        }
        .publish(&env);

        Ok(())
    }

    /// Deactivates a route so future active deposits are rejected.
    pub fn deactivate_route(env: Env, muxed_id: u64) -> Result<(), VaultError> {
        let config = read_config(&env)?;
        config.admin.require_auth();

        let mut route = get_route(&env, muxed_id).ok_or(VaultError::RouteNotFound)?;
        route.active = false;
        set_route(&env, &route);
        Ok(())
    }

    /// Active CAP-0084 deposit path: accepts a Protocol 30 `W...` `MuxedAddress` directly,
    /// validates it points to this vault contract, pulls the exact required token amount via SAC,
    /// protects against invoice overpayment, and executes rounding-exact atomic splits if configured.
    ///
    /// Returns `(accepted_amount, unpulled_overpayment)`.
    pub fn deposit_muxed(
        env: Env,
        from: Address,
        to: MuxedAddress,
        asset: Address,
        amount: i128,
    ) -> Result<(i128, i128), VaultError> {
        let _config = read_config(&env)?;
        from.require_auth();

        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        if to.address() != env.current_contract_address() {
            return Err(VaultError::InvalidMuxedContract);
        }
        let muxed_id = to.id().ok_or(VaultError::MissingMuxedId)?;
        if !is_asset_allowed(&env, &asset) {
            return Err(VaultError::AssetNotAllowed);
        }

        let maybe_route = get_route(&env, muxed_id);
        let mut accepted = amount;
        let mut unpulled_overpayment: i128 = 0;

        if let Some(ref route) = maybe_route {
            if !route.active {
                return Err(VaultError::RouteInactive);
            }
            if route.settled {
                return Err(VaultError::RouteAlreadySettled);
            }
            if route.asset != asset {
                return Err(VaultError::AssetNotAllowed);
            }
            if route.expires_at > 0 && env.ledger().timestamp() > route.expires_at {
                return Err(VaultError::RouteExpired);
            }
            if route.expected_amount > 0 {
                let remaining = route
                    .expected_amount
                    .checked_sub(route.total_deposited)
                    .ok_or(VaultError::ArithmeticOverflow)?;
                if remaining <= 0 {
                    return Err(VaultError::RouteAlreadySettled);
                }
                if amount > remaining {
                    accepted = remaining;
                    unpulled_overpayment = amount
                        .checked_sub(remaining)
                        .ok_or(VaultError::ArithmeticOverflow)?;
                }
            }
        }

        let vault_addr = env.current_contract_address();
        let token_client = token::Client::new(&env, &asset);

        // Determine if this deposit triggers atomic auto-split settlement
        let mut auto_settled = false;
        let mut splits_to_pay: Option<(i128, Vec<SplitRule>)> = None;

        if let Some(mut route) = maybe_route {
            let new_total = route
                .total_deposited
                .checked_add(accepted)
                .ok_or(VaultError::ArithmeticOverflow)?;
            let target_reached = route.expected_amount == 0 || new_total >= route.expected_amount;

            if route.auto_split && target_reached {
                let prev_sub = get_sub_balance(&env, muxed_id, &asset);
                let pool = prev_sub
                    .checked_add(accepted)
                    .ok_or(VaultError::ArithmeticOverflow)?;

                // Update state before external token transfers (checks-effects-interactions)
                if prev_sub > 0 {
                    set_sub_balance(&env, muxed_id, &asset, 0);
                    let prev_accounted = get_total_accounted(&env, &asset);
                    let new_accounted = prev_accounted
                        .checked_sub(prev_sub)
                        .ok_or(VaultError::ArithmeticOverflow)?;
                    set_total_accounted(&env, &asset, new_accounted);
                }
                route.total_deposited = new_total;
                if route.expected_amount > 0 {
                    route.settled = true;
                }
                let splits = route.splits.clone();
                set_route(&env, &route);

                auto_settled = true;
                splits_to_pay = Some((pool, splits));
            } else {
                let prev_sub = get_sub_balance(&env, muxed_id, &asset);
                let new_sub = prev_sub
                    .checked_add(accepted)
                    .ok_or(VaultError::ArithmeticOverflow)?;
                let new_accounted = get_total_accounted(&env, &asset)
                    .checked_add(accepted)
                    .ok_or(VaultError::ArithmeticOverflow)?;

                set_sub_balance(&env, muxed_id, &asset, new_sub);
                set_total_accounted(&env, &asset, new_accounted);

                route.total_deposited = new_total;
                if route.expected_amount > 0 && new_total >= route.expected_amount {
                    route.settled = true;
                }
                set_route(&env, &route);
            }
        } else {
            // Open deposit without pre-registered route: credit directly to sub-account ledger
            let prev_sub = get_sub_balance(&env, muxed_id, &asset);
            let new_sub = prev_sub
                .checked_add(accepted)
                .ok_or(VaultError::ArithmeticOverflow)?;
            let new_accounted = get_total_accounted(&env, &asset)
                .checked_add(accepted)
                .ok_or(VaultError::ArithmeticOverflow)?;
            set_sub_balance(&env, muxed_id, &asset, new_sub);
            set_total_accounted(&env, &asset, new_accounted);
        }

        // Execute SAC pull
        token_client.transfer(&from, &vault_addr, &accepted);

        // Execute rounding-exact split distribution if auto-settled:
        // Index 0 absorbs integer division remainder so zero stroops are ever lost.
        if let Some((pool, splits)) = splits_to_pay {
            let mut allocated_tail: i128 = 0;
            let len = splits.len();
            for i in 1..len {
                let rule = splits.get(i).unwrap();
                let share = pool
                    .checked_mul(rule.bps as i128)
                    .ok_or(VaultError::ArithmeticOverflow)?
                    / (BPS_DENOMINATOR as i128);
                allocated_tail = allocated_tail
                    .checked_add(share)
                    .ok_or(VaultError::ArithmeticOverflow)?;
                if share > 0 {
                    token_client.transfer(&vault_addr, &rule.recipient, &share);
                }
            }
            let primary_rule = splits.get(0).unwrap();
            let primary_share = pool
                .checked_sub(allocated_tail)
                .ok_or(VaultError::ArithmeticOverflow)?;
            if primary_share > 0 {
                token_client.transfer(&vault_addr, &primary_rule.recipient, &primary_share);
            }
        }

        ActiveDepositRecorded {
            muxed_id,
            asset,
            from,
            accepted_amount: accepted,
            refunded_overpayment: unpulled_overpayment,
            auto_settled,
        }
        .publish(&env);

        Ok((accepted, unpulled_overpayment))
    }

    /// Passive CAP-0084 reconciliation path:
    /// When an external wallet/exchange sends tokens directly to `W...` via standard SAC `transfer`,
    /// the vault's on-chain SAC balance increases and the SAC event emits `to_muxed_id`.
    /// This function idempotently reconciles that exact surplus into either:
    /// - the registered route's `sub_balance`, OR
    /// - the safe `unallocated_balance` quarantine queue if no matching active route exists.
    ///
    /// Strictly bounded by `actual_sac_balance - total_accounted` so phantom credits are impossible.
    pub fn reconcile_passive_deposit(
        env: Env,
        asset: Address,
        muxed_id: u64,
        amount: i128,
        tx_ref: BytesN<32>,
    ) -> Result<bool, VaultError> {
        let config = read_config(&env)?;
        config.admin.require_auth();

        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        if !is_asset_allowed(&env, &asset) {
            return Err(VaultError::AssetNotAllowed);
        }
        if is_tx_reconciled(&env, &tx_ref) {
            return Err(VaultError::DuplicateReconciliation);
        }

        let token_client = token::Client::new(&env, &asset);
        let actual_balance = token_client.balance(&env.current_contract_address());
        let prev_accounted = get_total_accounted(&env, &asset);
        let unreconciled = actual_balance
            .checked_sub(prev_accounted)
            .ok_or(VaultError::ArithmeticOverflow)?;

        if amount > unreconciled {
            return Err(VaultError::InsufficientUnreconciledBalance);
        }

        let new_accounted = prev_accounted
            .checked_add(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;

        let mut quarantined = true;
        if let Some(mut route) = get_route(&env, muxed_id) {
            if route.active && route.asset == asset {
                let prev_sub = get_sub_balance(&env, muxed_id, &asset);
                let new_sub = prev_sub
                    .checked_add(amount)
                    .ok_or(VaultError::ArithmeticOverflow)?;
                set_sub_balance(&env, muxed_id, &asset, new_sub);

                route.total_deposited = route
                    .total_deposited
                    .checked_add(amount)
                    .ok_or(VaultError::ArithmeticOverflow)?;
                if route.expected_amount > 0 && route.total_deposited >= route.expected_amount {
                    route.settled = true;
                }
                set_route(&env, &route);
                quarantined = false;
            }
        }

        if quarantined {
            let prev_unalloc = get_unallocated_balance(&env, muxed_id, &asset);
            let new_unalloc = prev_unalloc
                .checked_add(amount)
                .ok_or(VaultError::ArithmeticOverflow)?;
            set_unallocated_balance(&env, muxed_id, &asset, new_unalloc);

            let prev_unalloc_total = get_unallocated_total(&env, &asset);
            let new_unalloc_total = prev_unalloc_total
                .checked_add(amount)
                .ok_or(VaultError::ArithmeticOverflow)?;
            set_unallocated_total(&env, &asset, new_unalloc_total);
        }

        set_total_accounted(&env, &asset, new_accounted);
        mark_tx_reconciled(&env, &tx_ref);

        PassiveDepositReconciled {
            muxed_id,
            asset,
            tx_ref,
            amount,
            quarantined,
        }
        .publish(&env);

        Ok(quarantined)
    }

    /// Refunds quarantined deposits sent to an unregistered or mismatched `W...` muxed ID.
    /// Blocked while `quantum_lockdown` is engaged.
    pub fn refund_unallocated(
        env: Env,
        asset: Address,
        muxed_id: u64,
        refund_to: Address,
        amount: i128,
    ) -> Result<(), VaultError> {
        let config = read_config(&env)?;
        config.admin.require_auth();

        if config.quantum_lockdown {
            return Err(VaultError::QuantumLockdownActive);
        }
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }

        let prev_unalloc = get_unallocated_balance(&env, muxed_id, &asset);
        if amount > prev_unalloc {
            return Err(VaultError::InsufficientUnallocatedBalance);
        }

        let new_unalloc = prev_unalloc
            .checked_sub(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;
        let new_unalloc_total = get_unallocated_total(&env, &asset)
            .checked_sub(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;
        let new_accounted = get_total_accounted(&env, &asset)
            .checked_sub(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;

        set_unallocated_balance(&env, muxed_id, &asset, new_unalloc);
        set_unallocated_total(&env, &asset, new_unalloc_total);
        set_total_accounted(&env, &asset, new_accounted);

        let token_client = token::Client::new(&env, &asset);
        token_client.transfer(&env.current_contract_address(), &refund_to, &amount);

        UnallocatedRefunded {
            muxed_id,
            asset,
            refund_to,
            amount,
        }
        .publish(&env);

        Ok(())
    }

    // -------------------------------------------------------------------------
    // CAP-0087: Tiered Ed25519 / Post-Quantum ML-DSA Treasury Controls
    // -------------------------------------------------------------------------

    /// Tier-1 operational sweep authorized by the Ed25519 `admin` key.
    /// Enforces:
    /// 1. `quantum_lockdown == false`
    /// 2. `recipient` is on the PQ-controlled whitelist
    /// 3. Rolling 24-hour `daily_spent + amount <= daily_ed25519_limit`
    pub fn sweep_operational(
        env: Env,
        asset: Address,
        recipient: Address,
        muxed_id: u64,
        amount: i128,
    ) -> Result<(), VaultError> {
        let mut config = read_config(&env)?;
        config.admin.require_auth();

        if config.quantum_lockdown {
            return Err(VaultError::QuantumLockdownActive);
        }
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        if !is_recipient_whitelisted(&env, &recipient) {
            return Err(VaultError::RecipientNotWhitelisted);
        }

        let now = env.ledger().timestamp();
        if now >= config.daily_window_start.saturating_add(DAILY_WINDOW_SECONDS) {
            config.daily_window_start = now;
            config.daily_spent = 0;
        }

        let new_daily_spent = config
            .daily_spent
            .checked_add(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;
        if new_daily_spent > config.daily_ed25519_limit {
            return Err(VaultError::ExceedsDailyLimit);
        }

        let prev_sub = get_sub_balance(&env, muxed_id, &asset);
        if amount > prev_sub {
            return Err(VaultError::InsufficientSubBalance);
        }

        let new_sub = prev_sub
            .checked_sub(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;
        let new_accounted = get_total_accounted(&env, &asset)
            .checked_sub(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;
        let new_swept = get_total_swept(&env, &asset)
            .checked_add(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;

        config.daily_spent = new_daily_spent;
        write_config(&env, &config);
        set_sub_balance(&env, muxed_id, &asset, new_sub);
        set_total_accounted(&env, &asset, new_accounted);
        set_total_swept(&env, &asset, new_swept);

        let token_client = token::Client::new(&env, &asset);
        token_client.transfer(&env.current_contract_address(), &recipient, &amount);

        OperationalSweepExecuted {
            muxed_id,
            asset,
            recipient,
            amount,
            daily_spent: new_daily_spent,
        }
        .publish(&env);

        Ok(())
    }

    /// Asymmetric fail-safe panic switch: the hot admin can immediately engage
    /// `quantum_lockdown` to freeze all Ed25519 hot-key outflows.
    /// Only a valid ML-DSA post-quantum signature (`set_quantum_lockdown_pq`) can lift it.
    pub fn engage_emergency_lockdown(env: Env) -> Result<(), VaultError> {
        let mut config = read_config(&env)?;
        config.admin.require_auth();

        config.quantum_lockdown = true;
        let nonce = config.pq_nonce;
        write_config(&env, &config);

        QuantumLockdownChanged {
            enabled: true,
            by_post_quantum: false,
            pq_nonce: nonce,
        }
        .publish(&env);

        Ok(())
    }

    /// Tier-2 post-quantum treasury sweep verified natively on-chain via CAP-0087 ML-DSA.
    /// Succeeds for unlimited amounts and remains operable even during `quantum_lockdown`.
    pub fn sweep_post_quantum(
        env: Env,
        asset: Address,
        recipient: Address,
        muxed_id: u64,
        amount: i128,
        proof: PqProof,
    ) -> Result<(), VaultError> {
        let mut config = read_config(&env)?;
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        if !is_recipient_whitelisted(&env, &recipient) {
            return Err(VaultError::RecipientNotWhitelisted);
        }

        let used_nonce = config.pq_nonce;
        let digest = build_sweep_digest(
            &env,
            used_nonce,
            proof.deadline,
            &asset,
            &recipient,
            muxed_id,
            amount,
        );
        verify_pq_proof(&env, &config, &proof, &digest, CTX_SWEEP)?;

        let prev_sub = get_sub_balance(&env, muxed_id, &asset);
        if amount > prev_sub {
            return Err(VaultError::InsufficientSubBalance);
        }

        let new_sub = prev_sub
            .checked_sub(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;
        let new_accounted = get_total_accounted(&env, &asset)
            .checked_sub(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;
        let new_swept = get_total_swept(&env, &asset)
            .checked_add(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;

        // Checks-effects-interactions: increment pq_nonce and mutate state before external transfer
        config.pq_nonce = used_nonce
            .checked_add(1)
            .ok_or(VaultError::ArithmeticOverflow)?;
        write_config(&env, &config);
        set_sub_balance(&env, muxed_id, &asset, new_sub);
        set_total_accounted(&env, &asset, new_accounted);
        set_total_swept(&env, &asset, new_swept);

        let token_client = token::Client::new(&env, &asset);
        token_client.transfer(&env.current_contract_address(), &recipient, &amount);

        PostQuantumSweepExecuted {
            muxed_id,
            asset,
            recipient,
            amount,
            pq_scheme: proof.scheme,
            pq_nonce: used_nonce,
        }
        .publish(&env);

        Ok(())
    }

    /// Sweeps unreconciled SAC surplus (`actual_sac_balance - total_accounted`) under ML-DSA auth
    /// without disturbing any customer's reconciled or quarantined sub-balance.
    pub fn sweep_surplus_post_quantum(
        env: Env,
        asset: Address,
        recipient: Address,
        amount: i128,
        proof: PqProof,
    ) -> Result<(), VaultError> {
        let mut config = read_config(&env)?;
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        if !is_recipient_whitelisted(&env, &recipient) {
            return Err(VaultError::RecipientNotWhitelisted);
        }

        let used_nonce = config.pq_nonce;
        let digest = build_sweep_surplus_digest(
            &env,
            used_nonce,
            proof.deadline,
            &asset,
            &recipient,
            amount,
        );
        verify_pq_proof(&env, &config, &proof, &digest, CTX_SWEEP_SURPLUS)?;

        let token_client = token::Client::new(&env, &asset);
        let actual_balance = token_client.balance(&env.current_contract_address());
        let total_accounted = get_total_accounted(&env, &asset);
        let unreconciled = actual_balance
            .checked_sub(total_accounted)
            .ok_or(VaultError::ArithmeticOverflow)?;

        if amount > unreconciled {
            return Err(VaultError::InsufficientUnreconciledBalance);
        }

        let new_swept = get_total_swept(&env, &asset)
            .checked_add(amount)
            .ok_or(VaultError::ArithmeticOverflow)?;

        config.pq_nonce = used_nonce
            .checked_add(1)
            .ok_or(VaultError::ArithmeticOverflow)?;
        write_config(&env, &config);
        set_total_swept(&env, &asset, new_swept);

        token_client.transfer(&env.current_contract_address(), &recipient, &amount);

        PostQuantumSurplusSwept {
            asset,
            recipient,
            amount,
            pq_scheme: proof.scheme,
            pq_nonce: used_nonce,
        }
        .publish(&env);

        Ok(())
    }

    /// Post-quantum governance: adds or removes a whitelisted treasury recipient.
    pub fn set_recipient_whitelist_pq(
        env: Env,
        recipient: Address,
        allowed: bool,
        proof: PqProof,
    ) -> Result<(), VaultError> {
        let mut config = read_config(&env)?;
        let used_nonce = config.pq_nonce;
        let digest =
            build_whitelist_digest(&env, used_nonce, proof.deadline, &recipient, allowed);
        verify_pq_proof(&env, &config, &proof, &digest, CTX_WHITELIST)?;

        config.pq_nonce = used_nonce
            .checked_add(1)
            .ok_or(VaultError::ArithmeticOverflow)?;
        write_config(&env, &config);
        set_recipient_whitelisted(&env, &recipient, allowed);
        Ok(())
    }

    /// Post-quantum governance: adds or removes an allowlisted SAC asset.
    pub fn set_asset_allowed_pq(
        env: Env,
        asset: Address,
        allowed: bool,
        proof: PqProof,
    ) -> Result<(), VaultError> {
        let mut config = read_config(&env)?;
        let used_nonce = config.pq_nonce;
        let digest = build_asset_digest(&env, used_nonce, proof.deadline, &asset, allowed);
        verify_pq_proof(&env, &config, &proof, &digest, CTX_ASSET)?;

        config.pq_nonce = used_nonce
            .checked_add(1)
            .ok_or(VaultError::ArithmeticOverflow)?;
        write_config(&env, &config);
        set_asset_allowed(&env, &asset, allowed);
        Ok(())
    }

    /// Post-quantum governance: updates operational admin hot key and daily Ed25519 cap.
    pub fn update_policy_pq(
        env: Env,
        new_admin: Address,
        new_daily_limit: i128,
        proof: PqProof,
    ) -> Result<(), VaultError> {
        let mut config = read_config(&env)?;
        if new_daily_limit < 0 {
            return Err(VaultError::InvalidDailyLimit);
        }
        let used_nonce = config.pq_nonce;
        let digest = build_policy_digest(
            &env,
            used_nonce,
            proof.deadline,
            &new_admin,
            new_daily_limit,
        );
        verify_pq_proof(&env, &config, &proof, &digest, CTX_POLICY)?;

        config.admin = new_admin;
        config.daily_ed25519_limit = new_daily_limit;
        config.pq_nonce = used_nonce
            .checked_add(1)
            .ok_or(VaultError::ArithmeticOverflow)?;
        write_config(&env, &config);
        Ok(())
    }

    /// Post-quantum governance: engages or lifts `quantum_lockdown`.
    pub fn set_quantum_lockdown_pq(
        env: Env,
        enabled: bool,
        proof: PqProof,
    ) -> Result<(), VaultError> {
        let mut config = read_config(&env)?;
        let used_nonce = config.pq_nonce;
        let digest = build_lockdown_digest(&env, used_nonce, proof.deadline, enabled);
        verify_pq_proof(&env, &config, &proof, &digest, CTX_LOCKDOWN)?;

        config.quantum_lockdown = enabled;
        config.pq_nonce = used_nonce
            .checked_add(1)
            .ok_or(VaultError::ArithmeticOverflow)?;
        write_config(&env, &config);

        QuantumLockdownChanged {
            enabled,
            by_post_quantum: true,
            pq_nonce: used_nonce,
        }
        .publish(&env);

        Ok(())
    }

    /// Post-quantum governance: rotates the ML-DSA key hash and optionally upgrades/changes
    /// the NIST FIPS 204 security level (`MlDsa44` <-> `MlDsa65` <-> `MlDsa87`).
    pub fn rotate_pq_key_pq(
        env: Env,
        new_scheme: PqScheme,
        new_pubkey_hash: BytesN<32>,
        proof: PqProof,
    ) -> Result<(), VaultError> {
        let mut config = read_config(&env)?;
        let used_nonce = config.pq_nonce;
        let digest = build_rotate_pq_digest(
            &env,
            used_nonce,
            proof.deadline,
            new_scheme,
            &new_pubkey_hash,
        );
        verify_pq_proof(&env, &config, &proof, &digest, CTX_ROTATE_PQ)?;

        config.pq_scheme = new_scheme;
        config.pq_pubkey_hash = new_pubkey_hash.clone();
        config.pq_nonce = used_nonce
            .checked_add(1)
            .ok_or(VaultError::ArithmeticOverflow)?;
        write_config(&env, &config);

        PqKeyRotated {
            new_scheme,
            new_pubkey_hash,
            pq_nonce: used_nonce,
        }
        .publish(&env);

        Ok(())
    }

    // -------------------------------------------------------------------------
    // Read-Only Queries & Canonical Digest Parity Helpers
    // -------------------------------------------------------------------------

    pub fn get_config(env: Env) -> Result<VaultConfig, VaultError> {
        read_config(&env)
    }

    pub fn is_asset_allowed(env: Env, asset: Address) -> bool {
        is_asset_allowed(&env, &asset)
    }

    pub fn is_recipient_whitelisted(env: Env, recipient: Address) -> bool {
        is_recipient_whitelisted(&env, &recipient)
    }

    pub fn get_route(env: Env, muxed_id: u64) -> Option<RouteRule> {
        get_route(&env, muxed_id)
    }

    pub fn get_sub_balance(env: Env, muxed_id: u64, asset: Address) -> i128 {
        get_sub_balance(&env, muxed_id, &asset)
    }

    pub fn get_unallocated_balance(env: Env, muxed_id: u64, asset: Address) -> i128 {
        get_unallocated_balance(&env, muxed_id, &asset)
    }

    pub fn is_tx_reconciled(env: Env, tx_ref: BytesN<32>) -> bool {
        is_tx_reconciled(&env, &tx_ref)
    }

    pub fn get_accounting_snapshot(env: Env, asset: Address) -> Result<AccountingSnapshot, VaultError> {
        let _config = read_config(&env)?;
        let token_client = token::Client::new(&env, &asset);
        let actual_sac_balance = token_client.balance(&env.current_contract_address());
        let total_accounted = get_total_accounted(&env, &asset);
        let unreconciled_surplus = actual_sac_balance
            .checked_sub(total_accounted)
            .ok_or(VaultError::ArithmeticOverflow)?;
        let unallocated_total = get_unallocated_total(&env, &asset);
        let total_swept = get_total_swept(&env, &asset);

        Ok(AccountingSnapshot {
            actual_sac_balance,
            total_accounted,
            unreconciled_surplus,
            unallocated_total,
            total_swept,
        })
    }

    pub fn digest_sweep(
        env: Env,
        nonce: u64,
        deadline: u64,
        asset: Address,
        recipient: Address,
        muxed_id: u64,
        amount: i128,
    ) -> BytesN<32> {
        build_sweep_digest(&env, nonce, deadline, &asset, &recipient, muxed_id, amount)
    }

    pub fn digest_sweep_surplus(
        env: Env,
        nonce: u64,
        deadline: u64,
        asset: Address,
        recipient: Address,
        amount: i128,
    ) -> BytesN<32> {
        build_sweep_surplus_digest(&env, nonce, deadline, &asset, &recipient, amount)
    }

    pub fn digest_whitelist(
        env: Env,
        nonce: u64,
        deadline: u64,
        recipient: Address,
        allowed: bool,
    ) -> BytesN<32> {
        build_whitelist_digest(&env, nonce, deadline, &recipient, allowed)
    }

    pub fn digest_asset(
        env: Env,
        nonce: u64,
        deadline: u64,
        asset: Address,
        allowed: bool,
    ) -> BytesN<32> {
        build_asset_digest(&env, nonce, deadline, &asset, allowed)
    }

    pub fn digest_policy(
        env: Env,
        nonce: u64,
        deadline: u64,
        new_admin: Address,
        new_daily_limit: i128,
    ) -> BytesN<32> {
        build_policy_digest(&env, nonce, deadline, &new_admin, new_daily_limit)
    }

    pub fn digest_lockdown(env: Env, nonce: u64, deadline: u64, enabled: bool) -> BytesN<32> {
        build_lockdown_digest(&env, nonce, deadline, enabled)
    }

    pub fn digest_rotate_pq(
        env: Env,
        nonce: u64,
        deadline: u64,
        new_scheme: PqScheme,
        new_pubkey_hash: BytesN<32>,
    ) -> BytesN<32> {
        build_rotate_pq_digest(&env, nonce, deadline, new_scheme, &new_pubkey_hash)
    }
}
