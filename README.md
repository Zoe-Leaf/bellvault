# BellVault

[![CI](https://github.com/Zoe-Leaf/bellvault/actions/workflows/ci.yml/badge.svg)](https://github.com/Zoe-Leaf/bellvault/actions/workflows/ci.yml)
[![Live Testnet Demo](https://img.shields.io/badge/Live%20Testnet%20Console-GitHub%20Pages-0284c7)](https://zoe-leaf.github.io/bellvault/)
[![Protocol 30 Bell](https://img.shields.io/badge/Stellar-Protocol%2030%20%22Bell%22-34d399)](https://lab.stellar.org/smart-contracts/contract-explorer?$=network$id=testnet&label=Testnet&horizonUrl=https:////horizon-testnet.stellar.org&rpcUrl=https:////soroban-testnet.stellar.org&passphrase=Test%20SDF%20Network%20/;%20September%202015;&smartContracts$explorer$contractId=CAKQXG54MFPK3O7MMXVLO6Z4NSQQS6OSQXRMBX3JQKE4DYRPU5NHA4CN;;)

**One Stellar contract for invoice payments, split payouts and treasury controls.**

Marketplaces can give each invoice a unique payment address without asking customers to enter a memo. With BellVault's checkout, the contract collects only the amount due and pays the merchant, platform and affiliate in one transaction. Direct wallet transfers follow a separate reconciliation path. Operators can pause hot withdrawals while keeping a post-quantum treasury key available.

[Explore the recorded run](https://zoe-leaf.github.io/bellvault/) · [Start a fresh testnet vault](https://zoe-leaf.github.io/bellvault/#sandbox) · [Compare signature costs](https://zoe-leaf.github.io/bellvault/#benchmarks)

## How to run

From the repository root with Node.js 22.12+ and npm, run the following command. No environment variables, private keys, wallet extension or Rust installation are needed for the web app.

```bash
npm --prefix packages/sdk ci && npm --prefix packages/sdk run build && npm --prefix apps/web ci && npm --prefix apps/web run dev
```

Open [localhost:5173](http://localhost:5173). **Overview** and **Benchmarks** use a [recorded testnet run](artifacts/testnet-verification.json) and the [verifier's invoice inputs](scripts/verify-testnet.mjs). Payouts are calculated using the contract's rounding rule. Transaction links open StellarExpert. The contract opens in Stellar Lab. These views work without an RPC connection.

### Try a live payment

1. Choose **Launch sandbox → Deploy testnet vault**. Friendbot funds temporary accounts. Keys stay in the tab, so reloading ends the session. The sandbox uses test XLM only.
2. In **Deposit**, register invoice #1002 and send 0.5 XLM. The vault balance increases before the invoice balance does. **Scan & reconcile** credits the invoice and clears the pending amount. To test a refund, send to #9999 under **Try an unknown address**, scan again, then refund the quarantined amount.
3. In **Treasury**, engage lockdown. The Ed25519 button becomes unavailable. Choose **Sign with ML-DSA-65** to sweep 0.1 XLM during lockdown. Check the new balance and nonce. Rotate the key, then sign to lift lockdown.
4. In **Auto-split**, pay invoice #1001. The contract pulls 0.1000003 of the 0.15 XLM offered. The merchant gets 0.0965003 XLM, the platform 0.0025 XLM and the affiliate 0.001 XLM. The excess stays in the customer's account.

Confirmed writes have receipt links in **Session activity**. Reads and rejected simulations have no transaction hash. If Friendbot or RPC is unavailable, the recorded run remains accessible. A fresh deployment checks for the WASM on testnet and uploads the bundled file after verifying its SHA-256 if needed.

## Protocol 30 integration

1. **Memo-free payments (CAP-0084)** Each `W...` address combines the contract with a 64-bit ID derived from the merchant and invoice numbers. Checkout calls `deposit_muxed` for an atomic split. A compatible external wallet can also transfer XLM directly to a `W...` address. In that path, the operator scans SAC events, reconciles deposits and handles refunds. Direct transfers do not trigger automatic splits or enforce checkout amount limits.
2. **Outbound Post-Quantum Security (`CAP-0087` Native ML-DSA):** Because pooled customer funds sit inside one vault contract, outbound treasury control uses a tiered model:
   - **Tier-1 (Fast Operational):** Hot Ed25519 `admin` sweeps use a 24-hour spending window, a PQ-governed recipient whitelist and an emergency lockdown switch.
   - **Tier-2 (Cold Treasury & Governance):** Native Protocol 30 **NIST FIPS 204 ML-DSA (`ML-DSA-44` / `ML-DSA-65` / `ML-DSA-87`)** verified on-chain via `env.crypto().ml_dsa_*_verify` with distinct FIPS 204 domain-separation `context` strings and **32-byte SHA-256 public-key hash commitment** (saving **97.6%–98.8%** persistent ledger storage vs storing 1,312–2,592-byte raw keys on-chain).

---

## Verified Stellar Testnet Deployment (Protocol 30 "Bell")

All end-to-end flows, adversarial rejections, and benchmarks were executed live on Stellar Testnet against Protocol 30 (`stellar-cli 30.0.1`, `soroban-sdk 30.1.0`, `@stellar/stellar-sdk 17.4.0`):

- **Contract ID:** `CAKQXG54MFPK3O7MMXVLO6Z4NSQQS6OSQXRMBX3JQKE4DYRPU5NHA4CN`
  - [Stellar Lab contract explorer](https://lab.stellar.org/smart-contracts/contract-explorer?$=network$id=testnet&label=Testnet&horizonUrl=https:////horizon-testnet.stellar.org&rpcUrl=https:////soroban-testnet.stellar.org&passphrase=Test%20SDF%20Network%20/;%20September%202015;&smartContracts$explorer$contractId=CAKQXG54MFPK3O7MMXVLO6Z4NSQQS6OSQXRMBX3JQKE4DYRPU5NHA4CN;;)
- **Optimized WASM (`54,358 bytes`) SHA-256:** `65aede327d5072fb4e059809529b0530cf0cbb3fde16aecd871e8f4e259305c2`
- **Full machine-readable proof artifact:** [`artifacts/testnet-verification.json`](artifacts/testnet-verification.json)

### Key On-Chain Proof Transactions

| Proof | Transaction Hash / `W...` Address | Receipt |
| :--- | :--- | :--- |
| Upload WASM (`54,358 B`) | `b5d44f6a4c0e2c16078f900294064e0fd82d0e2eac739c19323010c9e1cbe4dc` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/b5d44f6a4c0e2c16078f900294064e0fd82d0e2eac739c19323010c9e1cbe4dc) |
| Deploy Contract Instance | `47ef8686d035b4ce83bfbf95080b92eed87ad40688fa84e1aa21661f400af9b8` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/47ef8686d035b4ce83bfbf95080b92eed87ad40688fa84e1aa21661f400af9b8) |
| Initialize Vault (ML-DSA-65, 32B key hash) | `8af7c8f0c033f78c3bfa88846cea13c10aa9df4f1443e71a70e86352b35641c9` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/8af7c8f0c033f78c3bfa88846cea13c10aa9df4f1443e71a70e86352b35641c9) |
| CAP-0084 Active `W...` Deposit (3-way exact split + overpayment guard) | `aed3db184f71761c37d5223aadee15f7306ae7cd03d07dcea990725321dfdc07` (`WAKQXG54...D5F7SE`) | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/aed3db184f71761c37d5223aadee15f7306ae7cd03d07dcea990725321dfdc07) |
| CAP-0084 Passive SAC Transfer to Registered `W...` | `e24939dca53deaa6ef121a95f2e7467c7ea289c2bb09e891083766daf159993c` (`WAKQXG54...D5IOBE`) | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/e24939dca53deaa6ef121a95f2e7467c7ea289c2bb09e891083766daf159993c) |
| CAP-0084 Passive SAC Transfer to Unregistered `W...` (Quarantined) | `d53e4045910fe5cdcb272115e5b17885b2c1191782776154a895f7cd9dd1c181` (`WAKQXG54...HB6MHO`) | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/d53e4045910fe5cdcb272115e5b17885b2c1191782776154a895f7cd9dd1c181) |
| Reconcile Registered `to_muxed_id` Deposit | `5ab83a95cc237865021f913ca2088a9440032138b638e7a4b53d114f2ca70318` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/5ab83a95cc237865021f913ca2088a9440032138b638e7a4b53d114f2ca70318) |
| Quarantine Unknown `W...` Deposit | `2163f96e465ba89131eafe164410681046389576697a70a5e7cf2b85c0cd3a89` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/2163f96e465ba89131eafe164410681046389576697a70a5e7cf2b85c0cd3a89) |
| Refund Unknown `W...` Deposit | `d9b5772c2db734e742c3de77f06e1e9c21be24bc489fca4754b832c46dd5028c` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/d9b5772c2db734e742c3de77f06e1e9c21be24bc489fca4754b832c46dd5028c) |
| Engage Emergency Quantum Lockdown | `7cc8b5946be47b3baa4f72fbf65d3b1b3cbb8d903f3039072427e3dfb391bea0` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/7cc8b5946be47b3baa4f72fbf65d3b1b3cbb8d903f3039072427e3dfb391bea0) |
| CAP-0087 ML-DSA-65 Sweep **During Lockdown** | `e3eb6f70bca8a335bff23c67966908cec0645f39c17ef903c4480a8e43ff4517` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/e3eb6f70bca8a335bff23c67966908cec0645f39c17ef903c4480a8e43ff4517) |
| CAP-0087 Key Rotation (`ML-DSA-65` → `ML-DSA-87`) | `a01f619c0e2d15d5d400cb08a4aa588e23e98e368bafae88b19c5b9218c4a030` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/a01f619c0e2d15d5d400cb08a4aa588e23e98e368bafae88b19c5b9218c4a030) |
| CAP-0087 Lift Lockdown (`ML-DSA-44`) | `b743ed193d408a49658f3fc45efcc9da14acea7a1a3ca0f86879fa570cdc4f46` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/b743ed193d408a49658f3fc45efcc9da14acea7a1a3ca0f86879fa570cdc4f46) |

---

## Live Protocol 30 Benchmarks (Ed25519 vs ML-DSA-44 / 65 / 87)

Recorded by `npm run verify:testnet`. CPU instruction budgets and minimum resource fees come from RPC simulation for each confirmed sweep. The XDR column measures the length of the base64-encoded signed transaction.

| Scheme | Public Key | Signature | On-Chain Key Storage | CPU Instruction Budget | Min Resource Fee | Tx XDR (base64) | Live TX |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **Ed25519 (Tier-1 Hot)** | 32 B | 64 B | 32 B | `1,394,250` | `35,581` stroops* | `1,324 B` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/881285b28a1fec213dc7aec7ae34302c2bcd336084a5ddfe5c6d3388e876d760) |
| **ML-DSA-44 (NIST Cat 2)** | 1,312 B | 2,420 B | **32 B** (-97.6%) | `3,346,019` (2.40×) | `24,683` stroops (~0.0025 XLM) | `6,204 B` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/3502d09cc9bdc0b7f0ad2984a98e0e1de7dcb1c9a50f20678e63602ae5201564) |
| **ML-DSA-65 (NIST Cat 3)** | 1,952 B | 3,309 B | **32 B** (-98.4%) | `4,441,842` (3.19×) | `28,685` stroops (~0.0029 XLM) | `8,248 B` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/e3eb6f70bca8a335bff23c67966908cec0645f39c17ef903c4480a8e43ff4517) |
| **ML-DSA-87 (NIST Cat 5)** | 2,592 B | 4,627 B | **32 B** (-98.8%) | `6,204,698` (4.45×) | `33,905` stroops (~0.0034 XLM) | `10,856 B` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/692d67d8c773f1c45691b4b5ba5d83e474f6f15233e6dea2c99ad6dd48874cb7) |

*\*Transparent measurement note: Ed25519 Tier-1 uses 3.2×–4.5× fewer CPU instructions than ML-DSA-65/87, but its first execution in the test sequence created the `TotalSwept` instance entry and extended TTL, resulting in a slightly higher one-time resource fee than subsequent ML-DSA sweeps on already-warmed storage.*

---

## Reproduce the verification

### Prerequisites
- **Node.js `>= 22.12`** (tested on `v22.14.0`)
- *(Optional, only to recompile Rust contracts or run Rust unit/fuzz tests)* **Rust `stable`** with target `wasm32v1-none` and **Stellar CLI `30.0.1`**

### Web input, receipt and accounting tests
After the SDK and web install steps above, run
```bash
node --experimental-strip-types --test apps/web/test/amounts.test.mjs
```

### Automated live testnet verifier and benchmark
```bash
npm install && npm --prefix packages/sdk install && npm --prefix packages/sdk run build && npm run verify:testnet
```
Deploys `artifacts/bellvault.wasm` to Stellar Testnet, funds fresh Friendbot accounts, verifies cross-language TS↔Rust canonical digest parity, executes active & passive `W...` flows, tests 5 live adversarial rejections, benchmarks Ed25519 vs ML-DSA-44/65/87, and writes `artifacts/testnet-verification.json`.

### Rust contract and SDK tests
```bash
# 19 Rust tests: 5 lifecycle + 12 adversarial attacks + 2x64 proptest randomized fuzz invariants
cargo test

# 5 TypeScript SDK tests (CAP-0084 codec + FIPS 204 ML-DSA-44/65/87 + digest domain binding)
node --test packages/sdk/test/sdk.test.mjs

# Rebuild optimized Protocol 30 WASM
stellar contract build --optimize
```

---

## Architecture & Security Design

```
Customer / Exchange Wallet
   │
   ├─ Passive SAC transfer(from, W..., amount) ──► SAC balance increases + emits `to_muxed_id`
   │                                                  │
   │                                                  ▼
   │                                         RPC `getEvents` Reconciler (@bellvault/sdk)
   │                                                  │  idempotent tx_ref + surplus check
   │                                                  ▼
   └─ Active deposit_muxed(from, W..., amount) ─► BellVault Contract (Soroban SDK 30)
                                                      ├── Sub-Account Ledger (per muxed_id)
                                                      ├── Atomic Split Engine (remainder -> idx 0)
                                                      ├── Unknown-W Quarantine & Refund Queue
                                                      ├── Tier-1 Ed25519 Sweep (daily cap + whitelist)
                                                      └── Tier-2 CAP-0087 ML-DSA Auth
                                                            • 32B SHA-256 pubkey hash on-chain
                                                            • Network ID + Contract ID + Nonce + Deadline
                                                            • Distinct FIPS 204 `context` per action
                                                            • Asymmetric Emergency Quantum Lockdown
```

### Security Invariants & Adversarial Coverage
- **Global Accounting Conservation (Fuzzed via `proptest`):** On every state transition:
  - `sum(sub_balances) + unallocated_total == total_accounted`
  - `total_accounted <= actual_sac_balance`
  - `unreconciled_surplus == actual_sac_balance - total_accounted >= 0`
  - Atomic split rounding assigns integer division remainders to split index `0`, so zero stroops are ever stranded.
- **CAP-0088 Sub-Second Ledger Safety:** Because Protocol 30 allows consecutive ledgers to close within the same whole second, replay protection never relies on timestamp monotonicity—only strictly incremented `pq_nonce` (`u64`), verified in `adversarial_04_nonce_replay_traps_host_even_on_same_second_ledger`.
- **12 Explicit Rust Adversarial Tests:** 1-bit signature flip, cross-action FIPS 204 context replay (`bellvault:v1:policy` → `bellvault:v1:sweep`), public-key substitution, nonce replay, expired deadline, daily cap splitting bypass, non-whitelisted drain, quantum lockdown enforcement, phantom reconciliation / double-credit, wrong `W...` base contract, expired/inactive route, and invalid split BPS / scheme mismatch.

---

## Honest Scope, Assumptions & Limitations

1. **Testnet Deployment:** BellVault is deployed and verified on Stellar Testnet only. It has **not** undergone an independent third-party smart-contract audit and should not custody production mainnet funds without a formal audit.
2. **Authorization scope:** The sandbox uses Ed25519 for outer transactions. The Soroban contract verifies ML-DSA for post-quantum sweeps and governance. Outside lockdown, the admin can sweep within its cap to allowlisted destinations and refund quarantined funds. The cap applies to operational sweeps only. The admin also manages invoice routes and split destinations. Lockdown blocks operational sweeps and refunds. The demo holds both keys in one browser tab and provides no cold-storage isolation.
3. **Passive Reconciliation Trust Assumption:** Passive SAC transfers to `W...` addresses do not invoke the receiving contract. Therefore, `reconcile_passive_deposit` relies on the `admin` operator (running the `getEvents` reconciler) to attribute `unreconciled_surplus` to the matching `muxed_id`. The contract strictly prevents phantom inflation (`amount <= actual_sac_balance - total_accounted`) and duplicate credits (`ReconciledTx(tx_ref)`), and routes unknown IDs into an explicit quarantine balance.
4. **RPC `queryEvents` Availability:** Public `https://soroban-testnet.stellar.org` returned `method not found` for `queryEvents` during testing; the SDK reconciler therefore uses `getEvents` (which reliably returns Protocol 30 SAC `to_muxed_id` event payloads).
5. **Clawback-Enabled Assets:** If a vault allowlists a Stellar asset with `AUTH_CLAWBACK_ENABLED`, an issuer clawback could reduce `actual_sac_balance` below `total_accounted`. BellVault includes `inspectStellarAssetFlags()` (and a live Horizon flag inspector in the web UI) to flag clawback/auth-required assets before allowlisting.

---

## Repository Layout

- `contracts/bellvault/` — Soroban Rust contract, 17 unit/adversarial tests, and 2 `proptest` fuzz suites
- `packages/sdk/` — `@bellvault/sdk` zero-Node-polyfill TypeScript SDK (CAP-0084 codec, FIPS 204 ML-DSA signer/digests, SAC `getEvents` reconciler, Horizon asset flag inspector) + unit tests
- `apps/web/` — Pure-frontend React + Vite Live Testnet Sandbox Console (zero wallet extension needed)
- `scripts/verify-testnet.mjs` — One-command live Testnet deploy, E2E verifier, adversarial runner, and benchmark generator
- `artifacts/` — Optimized `bellvault.wasm` (54 KB) and live `testnet-verification.json` proof ledger

## License

Apache-2.0
