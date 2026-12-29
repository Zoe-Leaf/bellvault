extern crate alloc;

use alloc::vec::Vec as StdVec;

use ml_dsa::{MlDsa44, MlDsa65, MlDsa87, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, Ledger},
    token::{Client as TokenClient, StellarAssetClient},
    Address, Bytes, BytesN, Env, MuxedAddress, Vec,
};
use stellar_strkey::{MuxedContract, Strkey};

use crate::crypto::{
    CTX_ASSET, CTX_LOCKDOWN, CTX_POLICY, CTX_ROTATE_PQ, CTX_SWEEP, CTX_SWEEP_SURPLUS,
    CTX_WHITELIST,
};
use crate::errors::VaultError;
use crate::types::{PqProof, PqScheme, SplitRule, DAILY_WINDOW_SECONDS};
use crate::{BellVault, BellVaultClient};

/// Generates a deterministic FIPS 204 verifying key and its 32-byte SHA-256 hash.
fn pq_keypair_hash(env: &Env, scheme: PqScheme, seed: u8) -> (StdVec<u8>, BytesN<32>) {
    let pk_vec = match scheme {
        PqScheme::MlDsa44 => SigningKey::<MlDsa44>::from_seed(&[seed; 32].into())
            .expanded_key()
            .verifying_key()
            .encode()
            .to_vec(),
        PqScheme::MlDsa65 => SigningKey::<MlDsa65>::from_seed(&[seed; 32].into())
            .expanded_key()
            .verifying_key()
            .encode()
            .to_vec(),
        PqScheme::MlDsa87 => SigningKey::<MlDsa87>::from_seed(&[seed; 32].into())
            .expanded_key()
            .verifying_key()
            .encode()
            .to_vec(),
    };
    let pk_bytes = Bytes::from_slice(env, &pk_vec);
    let pk_hash: BytesN<32> = env.crypto().sha256(&pk_bytes).to_bytes();
    (pk_vec, pk_hash)
}

/// Signs `digest` with deterministic FIPS 204 ML-DSA + domain-separation `context`.
fn sign_pq(
    env: &Env,
    scheme: PqScheme,
    seed: u8,
    digest: &BytesN<32>,
    context: &[u8],
    deadline: u64,
) -> PqProof {
    let msg = digest.to_array();
    let (pk_vec, sig_vec) = match scheme {
        PqScheme::MlDsa44 => {
            let sk = SigningKey::<MlDsa44>::from_seed(&[seed; 32].into());
            let exp = sk.expanded_key();
            let sig = exp.sign_deterministic(&msg, context).expect("sign 44");
            (exp.verifying_key().encode().to_vec(), sig.encode().to_vec())
        }
        PqScheme::MlDsa65 => {
            let sk = SigningKey::<MlDsa65>::from_seed(&[seed; 32].into());
            let exp = sk.expanded_key();
            let sig = exp.sign_deterministic(&msg, context).expect("sign 65");
            (exp.verifying_key().encode().to_vec(), sig.encode().to_vec())
        }
        PqScheme::MlDsa87 => {
            let sk = SigningKey::<MlDsa87>::from_seed(&[seed; 32].into());
            let exp = sk.expanded_key();
            let sig = exp.sign_deterministic(&msg, context).expect("sign 87");
            (exp.verifying_key().encode().to_vec(), sig.encode().to_vec())
        }
    };
    PqProof {
        scheme,
        public_key: Bytes::from_slice(env, &pk_vec),
        signature: Bytes::from_slice(env, &sig_vec),
        deadline,
    }
}

/// Builds a real Protocol 30 CAP-0084 `W...` MuxedContract address for `(contract_addr, muxed_id)`.
fn make_muxed_contract(env: &Env, contract_addr: &Address, muxed_id: u64) -> MuxedAddress {
    let c_str = contract_addr.to_string();
    let mut raw = [0u8; 64];
    let len = c_str.len() as usize;
    c_str.copy_into_slice(&mut raw[..len]);
    let s = core::str::from_utf8(&raw[..len]).expect("utf8 contract strkey");
    let contract_id = match Strkey::from_string(s).expect("parse contract strkey") {
        Strkey::Contract(c) => c.0,
        _ => panic!("expected C... contract strkey"),
    };
    let w = Strkey::MuxedContract(MuxedContract {
        contract_id,
        id: muxed_id,
    })
    .to_string();
    MuxedAddress::from_str(env, &w)
}

fn setup_vault(scheme: PqScheme, daily_limit: i128) -> (Env, Address, Address, Address, Address, Address, u8) {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();
    env.ledger().with_mut(|l| {
        l.timestamp = 1_797_600_000;
        l.sequence_number = 100;
    });

    let admin = Address::generate(&env);
    let treasury = Address::generate(&env);
    let customer = Address::generate(&env);
    let sac_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(sac_admin);
    let asset_id = sac.address();

    let vault_id = env.register(BellVault, ());
    let pq_seed = 7u8;
    let (_pk, pk_hash) = pq_keypair_hash(&env, scheme, pq_seed);

    let client = BellVaultClient::new(&env, &vault_id);
    client.init(
        &admin,
        &scheme,
        &pk_hash,
        &daily_limit,
        &asset_id,
        &treasury,
    );

    StellarAssetClient::new(&env, &asset_id).mint(&customer, &10_000_000_000);
    (env, vault_id, admin, treasury, customer, asset_id, pq_seed)
}

// =============================================================================
// 1. Happy Path Lifecycle Tests (CAP-0084 + CAP-0087)
// =============================================================================

#[test]
fn test_full_cap0084_and_cap0087_lifecycle() {
    let (env, vault_id, _admin, treasury, customer, asset_id, pq_seed) =
        setup_vault(PqScheme::MlDsa65, 5_000_000);
    let client = BellVaultClient::new(&env, &vault_id);
    let token = TokenClient::new(&env, &asset_id);

    // 1. Bit-packed CAP-0084 ID & W... inspection
    let muxed_id = client.pack_route_id(&42, &1001);
    assert_eq!(client.unpack_route_id(&muxed_id), (42, 1001));
    let w_addr = make_muxed_contract(&env, &vault_id, muxed_id);
    let (base, decoded_id) = client.inspect_muxed(&w_addr);
    assert_eq!(base, vault_id);
    assert_eq!(decoded_id, Some(muxed_id));

    // 2. Register open deposit route & send active W... deposit
    client.register_route(&muxed_id, &asset_id, &0, &0, &false, &Vec::new(&env));
    let (accepted, unpulled) = client.deposit_muxed(&customer, &w_addr, &asset_id, &20_000_000);
    assert_eq!((accepted, unpulled), (20_000_000, 0));
    assert_eq!(client.get_sub_balance(&muxed_id, &asset_id), 20_000_000);

    // 3. Tier-1 Ed25519 operational sweep within 5_000_000 daily limit
    client.sweep_operational(&asset_id, &treasury, &muxed_id, &3_000_000);
    assert_eq!(token.balance(&treasury), 3_000_000);
    assert_eq!(client.get_sub_balance(&muxed_id, &asset_id), 17_000_000);

    // 4. Tier-2 Post-Quantum ML-DSA-65 sweep for 15_000_000 (3x daily limit!)
    let deadline = env.ledger().timestamp() + 300;
    let digest = client.digest_sweep(&0, &deadline, &asset_id, &treasury, &muxed_id, &15_000_000);
    let proof = sign_pq(&env, PqScheme::MlDsa65, pq_seed, &digest, CTX_SWEEP, deadline);
    client.sweep_post_quantum(&asset_id, &treasury, &muxed_id, &15_000_000, &proof);

    assert_eq!(token.balance(&treasury), 18_000_000);
    assert_eq!(client.get_sub_balance(&muxed_id, &asset_id), 2_000_000);
    assert_eq!(client.get_config().pq_nonce, 1);

    let snap = client.get_accounting_snapshot(&asset_id);
    assert_eq!(snap.actual_sac_balance, 2_000_000);
    assert_eq!(snap.total_accounted, 2_000_000);
    assert_eq!(snap.unreconciled_surplus, 0);
    assert_eq!(snap.total_swept, 18_000_000);
}

#[test]
fn test_active_deposit_overpayment_protection_and_exact_split_rounding() {
    let (env, vault_id, _admin, _treasury, customer, asset_id, _pq_seed) =
        setup_vault(PqScheme::MlDsa65, 1_000_000);
    let client = BellVaultClient::new(&env, &vault_id);
    let token = TokenClient::new(&env, &asset_id);

    let merchant = Address::generate(&env);
    let platform = Address::generate(&env);
    let affiliate = Address::generate(&env);
    let splits = Vec::from_array(
        &env,
        [
            SplitRule { recipient: merchant.clone(), bps: 9_650 },
            SplitRule { recipient: platform.clone(), bps: 250 },
            SplitRule { recipient: affiliate.clone(), bps: 100 },
        ],
    );

    // Prime invoice target so integer division has non-zero remainder!
    let target: i128 = 1_000_003;
    let muxed_id = client.pack_route_id(&1, &77);
    let w_addr = make_muxed_contract(&env, &vault_id, muxed_id);
    client.register_route(&muxed_id, &asset_id, &target, &0, &true, &splits);

    // Partial payment first (400_000), then overpaying second payment (900_000 -> only 600_003 pulled)
    let bal_before = token.balance(&customer);
    let (acc1, ov1) = client.deposit_muxed(&customer, &w_addr, &asset_id, &400_000);
    assert_eq!((acc1, ov1), (400_000, 0));
    assert_eq!(client.get_sub_balance(&muxed_id, &asset_id), 400_000);

    let (acc2, ov2) = client.deposit_muxed(&customer, &w_addr, &asset_id, &900_000);
    assert_eq!((acc2, ov2), (600_003, 299_997));
    assert_eq!(bal_before - token.balance(&customer), target);

    // Verify exact rounding conservation: sum(all splits) == 1_000_003, zero stroops left in vault
    let m_bal = token.balance(&merchant);
    let p_bal = token.balance(&platform);
    let a_bal = token.balance(&affiliate);
    assert_eq!(p_bal, (target * 250) / 10_000);
    assert_eq!(a_bal, (target * 100) / 10_000);
    assert_eq!(m_bal + p_bal + a_bal, target);
    assert_eq!(token.balance(&vault_id), 0);
    assert_eq!(client.get_sub_balance(&muxed_id, &asset_id), 0);
    assert!(client.get_route(&muxed_id).unwrap().settled);
}

#[test]
fn test_passive_w_address_sac_transfer_reconcile_quarantine_and_refund() {
    let (env, vault_id, _admin, treasury, customer, asset_id, pq_seed) =
        setup_vault(PqScheme::MlDsa65, 5_000_000);
    let client = BellVaultClient::new(&env, &vault_id);
    let token = TokenClient::new(&env, &asset_id);

    // Register route 100, leave route 999 unregistered
    client.register_route(&100, &asset_id, &0, &0, &false, &Vec::new(&env));
    let w_registered = make_muxed_contract(&env, &vault_id, 100);
    let w_unknown = make_muxed_contract(&env, &vault_id, 999);

    // External wallet sends directly via SAC transfer to W... (passive path!)
    token.transfer(&customer, &w_registered, &7_500_000);
    token.transfer(&customer, &w_unknown, &1_250_000);
    token.transfer(&customer, &vault_id, &500_000); // raw surplus

    let snap0 = client.get_accounting_snapshot(&asset_id);
    assert_eq!(snap0.actual_sac_balance, 9_250_000);
    assert_eq!(snap0.total_accounted, 0);
    assert_eq!(snap0.unreconciled_surplus, 9_250_000);

    // Reconcile registered deposit -> credits sub_balance (quarantined == false)
    let tx1 = BytesN::from_array(&env, &[1u8; 32]);
    assert!(!client.reconcile_passive_deposit(&asset_id, &100, &7_500_000, &tx1));
    assert_eq!(client.get_sub_balance(&100, &asset_id), 7_500_000);

    // Reconcile unregistered W... deposit -> quarantined safely!
    let tx2 = BytesN::from_array(&env, &[2u8; 32]);
    assert!(client.reconcile_passive_deposit(&asset_id, &999, &1_250_000, &tx2));
    assert_eq!(client.get_unallocated_balance(&999, &asset_id), 1_250_000);
    assert_eq!(client.get_sub_balance(&999, &asset_id), 0);

    // Refund quarantined customer deposit cleanly
    let cust_before = token.balance(&customer);
    client.refund_unallocated(&asset_id, &999, &customer, &1_250_000);
    assert_eq!(token.balance(&customer) - cust_before, 1_250_000);
    assert_eq!(client.get_unallocated_balance(&999, &asset_id), 0);

    // Sweep remaining 500_000 unreconciled surplus via PQ key without touching route 100
    let deadline = env.ledger().timestamp() + 300;
    let digest = client.digest_sweep_surplus(&0, &deadline, &asset_id, &treasury, &500_000);
    let proof = sign_pq(&env, PqScheme::MlDsa65, pq_seed, &digest, CTX_SWEEP_SURPLUS, deadline);
    client.sweep_surplus_post_quantum(&asset_id, &treasury, &500_000, &proof);

    assert_eq!(token.balance(&treasury), 500_000);
    assert_eq!(client.get_sub_balance(&100, &asset_id), 7_500_000);
    let snap1 = client.get_accounting_snapshot(&asset_id);
    assert_eq!(snap1.actual_sac_balance, 7_500_000);
    assert_eq!(snap1.total_accounted, 7_500_000);
    assert_eq!(snap1.unreconciled_surplus, 0);
}

#[test]
fn test_pq_key_rotation_across_all_three_mldsa_levels() {
    let (env, vault_id, _admin, treasury, customer, asset_id, seed_65) =
        setup_vault(PqScheme::MlDsa65, 100);
    let client = BellVaultClient::new(&env, &vault_id);

    let w_addr = make_muxed_contract(&env, &vault_id, 5);
    client.deposit_muxed(&customer, &w_addr, &asset_id, &3_000_000);

    // Rotate ML-DSA-65 -> ML-DSA-87 (NIST Category 5 upgrade!)
    let seed_87 = 87u8;
    let (_pk87, hash_87) = pq_keypair_hash(&env, PqScheme::MlDsa87, seed_87);
    let dl = env.ledger().timestamp() + 600;
    let d_rot1 = client.digest_rotate_pq(&0, &dl, &PqScheme::MlDsa87, &hash_87);
    let p_rot1 = sign_pq(&env, PqScheme::MlDsa65, seed_65, &d_rot1, CTX_ROTATE_PQ, dl);
    client.rotate_pq_key_pq(&PqScheme::MlDsa87, &hash_87, &p_rot1);
    assert_eq!(client.get_config().pq_scheme, PqScheme::MlDsa87);

    // Execute sweep signed with ML-DSA-87
    let d_sw87 = client.digest_sweep(&1, &dl, &asset_id, &treasury, &5, &1_000_000);
    let p_sw87 = sign_pq(&env, PqScheme::MlDsa87, seed_87, &d_sw87, CTX_SWEEP, dl);
    client.sweep_post_quantum(&asset_id, &treasury, &5, &1_000_000, &p_sw87);

    // Rotate ML-DSA-87 -> ML-DSA-44 and sweep again
    let seed_44 = 44u8;
    let (_pk44, hash_44) = pq_keypair_hash(&env, PqScheme::MlDsa44, seed_44);
    let d_rot2 = client.digest_rotate_pq(&2, &dl, &PqScheme::MlDsa44, &hash_44);
    let p_rot2 = sign_pq(&env, PqScheme::MlDsa87, seed_87, &d_rot2, CTX_ROTATE_PQ, dl);
    client.rotate_pq_key_pq(&PqScheme::MlDsa44, &hash_44, &p_rot2);

    let d_sw44 = client.digest_sweep(&3, &dl, &asset_id, &treasury, &5, &1_000_000);
    let p_sw44 = sign_pq(&env, PqScheme::MlDsa44, seed_44, &d_sw44, CTX_SWEEP, dl);
    client.sweep_post_quantum(&asset_id, &treasury, &5, &1_000_000, &p_sw44);

    assert_eq!(TokenClient::new(&env, &asset_id).balance(&treasury), 2_000_000);
    assert_eq!(client.get_config().pq_nonce, 4);
}

#[test]
fn test_pq_governance_whitelist_asset_and_policy_window_reset() {
    let (env, vault_id, _admin, _treasury, customer, asset_id, pq_seed) =
        setup_vault(PqScheme::MlDsa65, 1_000_000);
    let client = BellVaultClient::new(&env, &vault_id);

    let w_addr = make_muxed_contract(&env, &vault_id, 10);
    client.deposit_muxed(&customer, &w_addr, &asset_id, &5_000_000);

    let new_recipient = Address::generate(&env);
    let new_admin = Address::generate(&env);
    let new_asset = Address::generate(&env);
    let dl = env.ledger().timestamp() + 300;

    // Whitelist new recipient via PQ
    let d_wl = client.digest_whitelist(&0, &dl, &new_recipient, &true);
    let p_wl = sign_pq(&env, PqScheme::MlDsa65, pq_seed, &d_wl, CTX_WHITELIST, dl);
    client.set_recipient_whitelist_pq(&new_recipient, &true, &p_wl);
    assert!(client.is_recipient_whitelisted(&new_recipient));

    // Allowlist new asset via PQ
    let d_as = client.digest_asset(&1, &dl, &new_asset, &true);
    let p_as = sign_pq(&env, PqScheme::MlDsa65, pq_seed, &d_as, CTX_ASSET, dl);
    client.set_asset_allowed_pq(&new_asset, &true, &p_as);
    assert!(client.is_asset_allowed(&new_asset));

    // Update policy via PQ
    let d_pol = client.digest_policy(&2, &dl, &new_admin, &2_000_000);
    let p_pol = sign_pq(&env, PqScheme::MlDsa65, pq_seed, &d_pol, CTX_POLICY, dl);
    client.update_policy_pq(&new_admin, &2_000_000, &p_pol);
    assert_eq!(client.get_config().admin, new_admin);

    // Exhaust full 2M daily cap, then advance 24h and verify rolling window resets cleanly
    client.sweep_operational(&asset_id, &new_recipient, &10, &2_000_000);
    assert_eq!(
        client.try_sweep_operational(&asset_id, &new_recipient, &10, &1),
        Err(Ok(VaultError::ExceedsDailyLimit))
    );
    env.ledger().with_mut(|l| l.timestamp += DAILY_WINDOW_SECONDS);
    client.sweep_operational(&asset_id, &new_recipient, &10, &2_000_000);
    assert_eq!(TokenClient::new(&env, &asset_id).balance(&new_recipient), 4_000_000);
}

// =============================================================================
// 2. Adversarial Security Attack Suite (12 Explicit Attack Vectors)
// =============================================================================

#[test]
#[should_panic]
fn adversarial_01_1bit_signature_flip_traps_host() {
    let (env, vault_id, _admin, treasury, customer, asset_id, pq_seed) =
        setup_vault(PqScheme::MlDsa65, 100);
    let client = BellVaultClient::new(&env, &vault_id);
    let w_addr = make_muxed_contract(&env, &vault_id, 1);
    client.deposit_muxed(&customer, &w_addr, &asset_id, &500_000);

    let dl = env.ledger().timestamp() + 300;
    let digest = client.digest_sweep(&0, &dl, &asset_id, &treasury, &1, &500_000);
    let mut proof = sign_pq(&env, PqScheme::MlDsa65, pq_seed, &digest, CTX_SWEEP, dl);

    // Flip 1 bit in signature byte 0
    let mut sig_arr = [0u8; 3309];
    proof.signature.copy_into_slice(&mut sig_arr);
    sig_arr[0] ^= 0x01;
    proof.signature = Bytes::from_slice(&env, &sig_arr);

    client.sweep_post_quantum(&asset_id, &treasury, &1, &500_000, &proof);
}

#[test]
#[should_panic]
fn adversarial_02_wrong_fips204_context_cross_action_replay_traps_host() {
    let (env, vault_id, _admin, treasury, customer, asset_id, pq_seed) =
        setup_vault(PqScheme::MlDsa65, 100);
    let client = BellVaultClient::new(&env, &vault_id);
    let w_addr = make_muxed_contract(&env, &vault_id, 1);
    client.deposit_muxed(&customer, &w_addr, &asset_id, &500_000);

    let dl = env.ledger().timestamp() + 300;
    let digest = client.digest_sweep(&0, &dl, &asset_id, &treasury, &1, &500_000);
    // Valid signature over the EXACT digest, but using CTX_POLICY instead of CTX_SWEEP!
    let proof = sign_pq(&env, PqScheme::MlDsa65, pq_seed, &digest, CTX_POLICY, dl);

    client.sweep_post_quantum(&asset_id, &treasury, &1, &500_000, &proof);
}

#[test]
fn adversarial_03_pubkey_substitution_hash_mismatch_rejected() {
    let (env, vault_id, _admin, treasury, customer, asset_id, _pq_seed) =
        setup_vault(PqScheme::MlDsa65, 100);
    let client = BellVaultClient::new(&env, &vault_id);
    let w_addr = make_muxed_contract(&env, &vault_id, 1);
    client.deposit_muxed(&customer, &w_addr, &asset_id, &500_000);

    let dl = env.ledger().timestamp() + 300;
    let digest = client.digest_sweep(&0, &dl, &asset_id, &treasury, &1, &500_000);
    // Attacker signs validly with their own ML-DSA keypair (seed 99 != vault seed 7)
    let attacker_proof = sign_pq(&env, PqScheme::MlDsa65, 99, &digest, CTX_SWEEP, dl);

    let res = client.try_sweep_post_quantum(&asset_id, &treasury, &1, &500_000, &attacker_proof);
    assert_eq!(res, Err(Ok(VaultError::PqPublicKeyMismatch)));
}

#[test]
#[should_panic]
fn adversarial_04_nonce_replay_traps_host_even_on_same_second_ledger() {
    let (env, vault_id, _admin, treasury, customer, asset_id, pq_seed) =
        setup_vault(PqScheme::MlDsa65, 100);
    let client = BellVaultClient::new(&env, &vault_id);
    let w_addr = make_muxed_contract(&env, &vault_id, 1);
    client.deposit_muxed(&customer, &w_addr, &asset_id, &2_000_000);

    let dl = env.ledger().timestamp() + 300;
    let digest = client.digest_sweep(&0, &dl, &asset_id, &treasury, &1, &500_000);
    let proof = sign_pq(&env, PqScheme::MlDsa65, pq_seed, &digest, CTX_SWEEP, dl);

    // First call succeeds
    client.sweep_post_quantum(&asset_id, &treasury, &1, &500_000, &proof);
    // Simulate CAP-0088 sub-second consecutive ledger (sequence + 1, SAME whole-second timestamp!)
    env.ledger().with_mut(|l| l.sequence_number += 1);
    // Replaying exact same proof must fail because pq_nonce incremented to 1 -> digest differs
    client.sweep_post_quantum(&asset_id, &treasury, &1, &500_000, &proof);
}

#[test]
fn adversarial_05_expired_signature_deadline_rejected() {
    let (env, vault_id, _admin, treasury, customer, asset_id, pq_seed) =
        setup_vault(PqScheme::MlDsa65, 100);
    let client = BellVaultClient::new(&env, &vault_id);
    let w_addr = make_muxed_contract(&env, &vault_id, 1);
    client.deposit_muxed(&customer, &w_addr, &asset_id, &500_000);

    let past_deadline = env.ledger().timestamp() - 1;
    let digest = client.digest_sweep(&0, &past_deadline, &asset_id, &treasury, &1, &500_000);
    let proof = sign_pq(&env, PqScheme::MlDsa65, pq_seed, &digest, CTX_SWEEP, past_deadline);

    let res = client.try_sweep_post_quantum(&asset_id, &treasury, &1, &500_000, &proof);
    assert_eq!(res, Err(Ok(VaultError::SignatureExpired)));
}

#[test]
fn adversarial_06_hot_key_daily_limit_splitting_bypass_rejected() {
    let (env, vault_id, _admin, treasury, customer, asset_id, _pq_seed) =
        setup_vault(PqScheme::MlDsa65, 1_000_000);
    let client = BellVaultClient::new(&env, &vault_id);
    let w_addr = make_muxed_contract(&env, &vault_id, 1);
    client.deposit_muxed(&customer, &w_addr, &asset_id, &5_000_000);

    client.sweep_operational(&asset_id, &treasury, &1, &600_000);
    client.sweep_operational(&asset_id, &treasury, &1, &400_000);
    // Even 1 extra stroop within 24h must fail
    assert_eq!(
        client.try_sweep_operational(&asset_id, &treasury, &1, &1),
        Err(Ok(VaultError::ExceedsDailyLimit))
    );
}

#[test]
fn adversarial_07_compromised_admin_non_whitelisted_drain_rejected() {
    let (env, vault_id, _admin, _treasury, customer, asset_id, _pq_seed) =
        setup_vault(PqScheme::MlDsa65, 10_000_000);
    let client = BellVaultClient::new(&env, &vault_id);
    let w_addr = make_muxed_contract(&env, &vault_id, 1);
    client.deposit_muxed(&customer, &w_addr, &asset_id, &5_000_000);

    let attacker = Address::generate(&env);
    assert_eq!(
        client.try_sweep_operational(&asset_id, &attacker, &1, &1),
        Err(Ok(VaultError::RecipientNotWhitelisted))
    );
}

#[test]
fn adversarial_08_quantum_lockdown_blocks_ed25519_while_mldsa_remains_operable() {
    let (env, vault_id, _admin, treasury, customer, asset_id, pq_seed) =
        setup_vault(PqScheme::MlDsa65, 10_000_000);
    let client = BellVaultClient::new(&env, &vault_id);
    let w_addr = make_muxed_contract(&env, &vault_id, 1);
    client.deposit_muxed(&customer, &w_addr, &asset_id, &5_000_000);

    // Hot admin hits asymmetric emergency panic switch
    client.engage_emergency_lockdown();
    assert!(client.get_config().quantum_lockdown);

    // Compromised Ed25519 hot key cannot move even 1 stroop
    assert_eq!(
        client.try_sweep_operational(&asset_id, &treasury, &1, &1),
        Err(Ok(VaultError::QuantumLockdownActive))
    );

    // Cold ML-DSA-65 key CAN still evacuate funds during lockdown!
    let dl = env.ledger().timestamp() + 300;
    let d_sw = client.digest_sweep(&0, &dl, &asset_id, &treasury, &1, &3_000_000);
    let p_sw = sign_pq(&env, PqScheme::MlDsa65, pq_seed, &d_sw, CTX_SWEEP, dl);
    client.sweep_post_quantum(&asset_id, &treasury, &1, &3_000_000, &p_sw);
    assert_eq!(TokenClient::new(&env, &asset_id).balance(&treasury), 3_000_000);

    // Only ML-DSA can lift lockdown
    let d_unlock = client.digest_lockdown(&1, &dl, &false);
    let p_unlock = sign_pq(&env, PqScheme::MlDsa65, pq_seed, &d_unlock, CTX_LOCKDOWN, dl);
    client.set_quantum_lockdown_pq(&false, &p_unlock);
    assert!(!client.get_config().quantum_lockdown);

    // Now Ed25519 resumes working
    client.sweep_operational(&asset_id, &treasury, &1, &500_000);
    assert_eq!(TokenClient::new(&env, &asset_id).balance(&treasury), 3_500_000);
}

#[test]
fn adversarial_09_phantom_passive_reconciliation_and_double_credit_rejected() {
    let (env, vault_id, _admin, _treasury, customer, asset_id, _pq_seed) =
        setup_vault(PqScheme::MlDsa65, 1_000_000);
    let client = BellVaultClient::new(&env, &vault_id);
    let token = TokenClient::new(&env, &asset_id);

    client.register_route(&7, &asset_id, &0, &0, &false, &Vec::new(&env));
    let w_addr = make_muxed_contract(&env, &vault_id, 7);
    token.transfer(&customer, &w_addr, &1_000_000);

    // Attempt to fabricate 1_000_001 when only 1_000_000 exists on-chain -> rejected!
    let tx_bad = BytesN::from_array(&env, &[9u8; 32]);
    assert_eq!(
        client.try_reconcile_passive_deposit(&asset_id, &7, &1_000_001, &tx_bad),
        Err(Ok(VaultError::InsufficientUnreconciledBalance))
    );

    // Valid reconcile succeeds once
    let tx_ok = BytesN::from_array(&env, &[8u8; 32]);
    client.reconcile_passive_deposit(&asset_id, &7, &1_000_000, &tx_ok);

    // Second transfer arrives, but replaying tx_ok must still fail idempotency check!
    token.transfer(&customer, &w_addr, &1_000_000);
    assert_eq!(
        client.try_reconcile_passive_deposit(&asset_id, &7, &1_000_000, &tx_ok),
        Err(Ok(VaultError::DuplicateReconciliation))
    );
}

#[test]
fn adversarial_10_wrong_muxed_contract_base_and_missing_id_rejected() {
    let (env, vault_id, _admin, _treasury, customer, asset_id, _pq_seed) =
        setup_vault(PqScheme::MlDsa65, 1_000_000);
    let client = BellVaultClient::new(&env, &vault_id);

    // Plain vault address (no muxed ID) -> MissingMuxedId
    let plain_mux = MuxedAddress::from(vault_id.clone());
    assert_eq!(
        client.try_deposit_muxed(&customer, &plain_mux, &asset_id, &100_000),
        Err(Ok(VaultError::MissingMuxedId))
    );

    // Valid W... address belonging to a DIFFERENT contract -> InvalidMuxedContract
    let other_vault = env.register(BellVault, ());
    let wrong_w = make_muxed_contract(&env, &other_vault, 42);
    assert_eq!(
        client.try_deposit_muxed(&customer, &wrong_w, &asset_id, &100_000),
        Err(Ok(VaultError::InvalidMuxedContract))
    );
}

#[test]
fn adversarial_11_expired_and_inactive_route_rejected() {
    let (env, vault_id, _admin, _treasury, customer, asset_id, _pq_seed) =
        setup_vault(PqScheme::MlDsa65, 1_000_000);
    let client = BellVaultClient::new(&env, &vault_id);

    let expiry = env.ledger().timestamp() + 60;
    client.register_route(&11, &asset_id, &1_000_000, &expiry, &false, &Vec::new(&env));
    let w11 = make_muxed_contract(&env, &vault_id, 11);

    env.ledger().with_mut(|l| l.timestamp = expiry + 1);
    assert_eq!(
        client.try_deposit_muxed(&customer, &w11, &asset_id, &500_000),
        Err(Ok(VaultError::RouteExpired))
    );

    // Deactivated route rejected
    client.register_route(&12, &asset_id, &0, &0, &false, &Vec::new(&env));
    client.deactivate_route(&12);
    let w12 = make_muxed_contract(&env, &vault_id, 12);
    assert_eq!(
        client.try_deposit_muxed(&customer, &w12, &asset_id, &500_000),
        Err(Ok(VaultError::RouteInactive))
    );
}

#[test]
fn adversarial_12_invalid_splits_and_scheme_mismatch_rejected() {
    let (env, vault_id, _admin, treasury, customer, asset_id, pq_seed) =
        setup_vault(PqScheme::MlDsa65, 100);
    let client = BellVaultClient::new(&env, &vault_id);

    // Splits summing to 9999 instead of 10000 -> InvalidSplitConfig
    let bad_splits = Vec::from_array(
        &env,
        [
            SplitRule { recipient: Address::generate(&env), bps: 9_000 },
            SplitRule { recipient: Address::generate(&env), bps: 999 },
        ],
    );
    assert_eq!(
        client.try_register_route(&20, &asset_id, &1_000, &0, &true, &bad_splits),
        Err(Ok(VaultError::InvalidSplitConfig))
    );

    // Scheme mismatch: vault configured for MlDsa65, caller presents MlDsa44 proof
    let w = make_muxed_contract(&env, &vault_id, 21);
    client.deposit_muxed(&customer, &w, &asset_id, &500_000);
    let dl = env.ledger().timestamp() + 300;
    let d = client.digest_sweep(&0, &dl, &asset_id, &treasury, &21, &500_000);
    let wrong_scheme_proof = sign_pq(&env, PqScheme::MlDsa44, pq_seed, &d, CTX_SWEEP, dl);
    assert_eq!(
        client.try_sweep_post_quantum(&asset_id, &treasury, &21, &500_000, &wrong_scheme_proof),
        Err(Ok(VaultError::PqSchemeMismatch))
    );
}
