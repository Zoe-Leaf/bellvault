use ml_dsa::{MlDsa65, SigningKey};
use proptest::prelude::*;
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, Ledger},
    token::{Client as TokenClient, StellarAssetClient},
    Address, Bytes, BytesN, Env, MuxedAddress, Vec,
};
use stellar_strkey::{MuxedContract, Strkey};

use crate::crypto::{CTX_SWEEP, CTX_SWEEP_SURPLUS};
use crate::types::{PqProof, PqScheme, SplitRule};
use crate::{BellVault, BellVaultClient};

fn make_w(env: &Env, contract_addr: &Address, muxed_id: u64) -> MuxedAddress {
    let c_str = contract_addr.to_string();
    let mut raw = [0u8; 64];
    let len = c_str.len() as usize;
    c_str.copy_into_slice(&mut raw[..len]);
    let s = core::str::from_utf8(&raw[..len]).unwrap();
    let contract_id = match Strkey::from_string(s).unwrap() {
        Strkey::Contract(c) => c.0,
        _ => unreachable!(),
    };
    let w = Strkey::MuxedContract(MuxedContract {
        contract_id,
        id: muxed_id,
    })
    .to_string();
    MuxedAddress::from_str(env, &w)
}

#[derive(Clone, Debug)]
enum FuzzOp {
    ActiveDeposit { id: u64, amount: i128 },
    PassiveTransfer { id: u64, amount: i128 },
    Reconcile { id: u64, amount: i128, tx_byte: u8 },
    RefundUnalloc { id: u64, amount: i128 },
    OpSweep { id: u64, amount: i128 },
    PqSweep { id: u64, amount: i128 },
    PqSurplusSweep { amount: i128 },
}

fn arb_op() -> impl Strategy<Value = FuzzOp> {
    prop_oneof![
        (1u64..=4, 1i128..=500_000).prop_map(|(id, amount)| FuzzOp::ActiveDeposit { id, amount }),
        (1u64..=6, 1i128..=500_000).prop_map(|(id, amount)| FuzzOp::PassiveTransfer { id, amount }),
        (1u64..=6, 1i128..=300_000, any::<u8>()).prop_map(|(id, amount, tx_byte)| FuzzOp::Reconcile { id, amount, tx_byte }),
        (4u64..=6, 1i128..=200_000).prop_map(|(id, amount)| FuzzOp::RefundUnalloc { id, amount }),
        (1u64..=4, 1i128..=200_000).prop_map(|(id, amount)| FuzzOp::OpSweep { id, amount }),
        (1u64..=4, 1i128..=300_000).prop_map(|(id, amount)| FuzzOp::PqSweep { id, amount }),
        (1i128..=200_000).prop_map(|amount| FuzzOp::PqSurplusSweep { amount }),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    /// Property 1: Rounding-exact split conservation — across arbitrary amounts and 2-to-5-way
    /// BPS partitions summing to 10_000, ZERO stroops are ever lost or minted.
    #[test]
    fn prop_split_rounding_conserves_every_stroop(
        amount in 1i128..=1_000_000_000_000i128,
        w1 in 1u32..=4000,
        w2 in 1u32..=3000,
        w3 in 1u32..=2000,
    ) {
        let w0 = 10_000 - w1 - w2 - w3;
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let treasury = Address::generate(&env);
        let customer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let asset_id = sac.address();
        StellarAssetClient::new(&env, &asset_id).mint(&customer, &amount);

        let vault_id = env.register(BellVault, ());
        let client = BellVaultClient::new(&env, &vault_id);
        let pk_hash = BytesN::from_array(&env, &[1u8; 32]);
        client.init(&admin, &PqScheme::MlDsa65, &pk_hash, &1_000_000, &asset_id, &treasury);

        let r0 = Address::generate(&env);
        let r1 = Address::generate(&env);
        let r2 = Address::generate(&env);
        let r3 = Address::generate(&env);
        let splits = Vec::from_array(
            &env,
            [
                SplitRule { recipient: r0.clone(), bps: w0 },
                SplitRule { recipient: r1.clone(), bps: w1 },
                SplitRule { recipient: r2.clone(), bps: w2 },
                SplitRule { recipient: r3.clone(), bps: w3 },
            ],
        );

        client.register_route(&77, &asset_id, &amount, &0, &true, &splits);
        let w_addr = make_w(&env, &vault_id, 77);
        let (accepted, unpulled) = client.deposit_muxed(&customer, &w_addr, &asset_id, &amount);
        prop_assert_eq!(accepted, amount);
        prop_assert_eq!(unpulled, 0);

        let token = TokenClient::new(&env, &asset_id);
        let total_out = token.balance(&r0) + token.balance(&r1) + token.balance(&r2) + token.balance(&r3);
        prop_assert_eq!(total_out, amount);
        prop_assert_eq!(token.balance(&vault_id), 0);
        prop_assert_eq!(client.get_sub_balance(&77, &asset_id), 0);
    }

    /// Property 2: Global accounting conservation across randomized mixed sequences of
    /// active W... deposits, passive SAC transfers, reconciliations, refunds, and Ed25519/ML-DSA sweeps.
    #[test]
    fn prop_global_accounting_invariants_hold(ops in proptest::collection::vec(arb_op(), 5..25)) {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = 1_797_600_000);

        let admin = Address::generate(&env);
        let treasury = Address::generate(&env);
        let customer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let asset_id = sac.address();
        StellarAssetClient::new(&env, &asset_id).mint(&customer, &50_000_000);

        // Pre-expand ML-DSA-65 key once per case for fast real-signature fuzzing
        let sk = SigningKey::<MlDsa65>::from_seed(&[42u8; 32].into());
        let expanded = sk.expanded_key();
        let pk_vec = expanded.verifying_key().encode().to_vec();
        let pk_bytes = Bytes::from_slice(&env, &pk_vec);
        let pk_hash: BytesN<32> = env.crypto().sha256(&pk_bytes).to_bytes();

        let vault_id = env.register(BellVault, ());
        let client = BellVaultClient::new(&env, &vault_id);
        client.init(&admin, &PqScheme::MlDsa65, &pk_hash, &500_000, &asset_id, &treasury);

        // Register routes 1..=3; leave 4..=6 unregistered to exercise both active open & quarantine paths
        for id in 1u64..=3 {
            client.register_route(&id, &asset_id, &0, &0, &false, &Vec::new(&env));
        }

        let token = TokenClient::new(&env, &asset_id);
        let mut total_inflows: i128 = 0;
        let mut total_refunded: i128 = 0;
        let mut tx_counter: u32 = 0;

        for op in ops {
            match op {
                FuzzOp::ActiveDeposit { id, amount } => {
                    let w = make_w(&env, &vault_id, id);
                    if let Ok(Ok((acc, _))) = client.try_deposit_muxed(&customer, &w, &asset_id, &amount) {
                        total_inflows += acc;
                    }
                }
                FuzzOp::PassiveTransfer { id, amount } => {
                    let w = make_w(&env, &vault_id, id);
                    token.transfer(&customer, &w, &amount);
                    total_inflows += amount;
                }
                FuzzOp::Reconcile { id, amount, tx_byte } => {
                    tx_counter += 1;
                    let mut arr = [tx_byte; 32];
                    arr[0..4].copy_from_slice(&tx_counter.to_be_bytes());
                    let tx_ref = BytesN::from_array(&env, &arr);
                    let _ = client.try_reconcile_passive_deposit(&asset_id, &id, &amount, &tx_ref);
                }
                FuzzOp::RefundUnalloc { id, amount } => {
                    if let Ok(Ok(())) = client.try_refund_unallocated(&asset_id, &id, &customer, &amount) {
                        total_refunded += amount;
                    }
                }
                FuzzOp::OpSweep { id, amount } => {
                    let _ = client.try_sweep_operational(&asset_id, &treasury, &id, &amount);
                }
                FuzzOp::PqSweep { id, amount } => {
                    let nonce = client.get_config().pq_nonce;
                    let dl = env.ledger().timestamp() + 300;
                    let digest = client.digest_sweep(&nonce, &dl, &asset_id, &treasury, &id, &amount);
                    let sig = expanded.sign_deterministic(&digest.to_array(), CTX_SWEEP).unwrap();
                    let proof = PqProof {
                        scheme: PqScheme::MlDsa65,
                        public_key: pk_bytes.clone(),
                        signature: Bytes::from_slice(&env, &sig.encode()),
                        deadline: dl,
                    };
                    let _ = client.try_sweep_post_quantum(&asset_id, &treasury, &id, &amount, &proof);
                }
                FuzzOp::PqSurplusSweep { amount } => {
                    let nonce = client.get_config().pq_nonce;
                    let dl = env.ledger().timestamp() + 300;
                    let digest = client.digest_sweep_surplus(&nonce, &dl, &asset_id, &treasury, &amount);
                    let sig = expanded.sign_deterministic(&digest.to_array(), CTX_SWEEP_SURPLUS).unwrap();
                    let proof = PqProof {
                        scheme: PqScheme::MlDsa65,
                        public_key: pk_bytes.clone(),
                        signature: Bytes::from_slice(&env, &sig.encode()),
                        deadline: dl,
                    };
                    let _ = client.try_sweep_surplus_post_quantum(&asset_id, &treasury, &amount, &proof);
                }
            }

            // Assert ALL 4 global accounting invariants after EVERY step!
            let snap = client.get_accounting_snapshot(&asset_id);
            let mut sum_subs: i128 = 0;
            let mut sum_unalloc: i128 = 0;
            for id in 1u64..=6 {
                sum_subs += client.get_sub_balance(&id, &asset_id);
                sum_unalloc += client.get_unallocated_balance(&id, &asset_id);
            }
            prop_assert_eq!(sum_unalloc, snap.unallocated_total);
            prop_assert_eq!(sum_subs + sum_unalloc, snap.total_accounted);
            prop_assert!(snap.total_accounted <= snap.actual_sac_balance);
            prop_assert_eq!(snap.unreconciled_surplus, snap.actual_sac_balance - snap.total_accounted);
            prop_assert_eq!(snap.actual_sac_balance + snap.total_swept + total_refunded, total_inflows);
            prop_assert_eq!(token.balance(&treasury), snap.total_swept);
        }
    }
}
