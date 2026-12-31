# Counterlock *(BellVault Protocol 30 Contract)*

[![CI](https://github.com/Zoe-Leaf/bellvault/actions/workflows/ci.yml/badge.svg)](https://github.com/Zoe-Leaf/bellvault/actions/workflows/ci.yml)
[![Live Testnet Demo](https://img.shields.io/badge/Live%20Testnet%20Console-GitHub%20Pages-0284c7)](https://zoe-leaf.github.io/bellvault/)
[![Protocol 30 Bell](https://img.shields.io/badge/Stellar-Protocol%2030%20%22Bell%22-34d399)](https://lab.stellar.org/smart-contracts/contract-explorer?$=network$id=testnet&label=Testnet&horizonUrl=https:////horizon-testnet.stellar.org&rpcUrl=https:////soroban-testnet.stellar.org&passphrase=Test%20SDF%20Network%20/;%20September%202015;&smartContracts$explorer$contractId=CAKQXG54MFPK3O7MMXVLO6Z4NSQQS6OSQXRMBX3JQKE4DYRPU5NHA4CN;;)

![Counterlock — Stellar Protocol 30 memo-free invoice splits & post-quantum treasury control](docs/cover.jpg)

**Counterlock gets the money in, accounts for every stroop, and keeps treasury withdrawals under control.**

*Display brand: **Counterlock**. Deployed Soroban contract, `@bellvault/sdk` package, and repository remain **BellVault** to preserve live Testnet addresses and build paths.*

Marketplaces collecting payments into a single Stellar contract solve memo friction — and immediately create custody concentration risk. Counterlock combines **Stellar Protocol 30**'s **CAP-0084** muxed contract addresses (`W...`) with **CAP-0087** native NIST FIPS 204 **ML-DSA** post-quantum authorization in one audited-invariant Soroban contract:

- **Act 1 · Collect (`CAP-0084`):** Give every invoice a deterministic `W...` address without asking customers for a memo. Checkout (`deposit_muxed`) pulls only the exact amount due, splits merchant / platform / affiliate payouts atomically to the stroop, and leaves buyer overpayment untouched. Direct external wallet transfers reconcile via live `to_muxed_id` SAC events, isolating unregistered transfers in quarantine for clean sender refunds.
- **Act 2 · Protect (`CAP-0087`):** Separate fast daily operations from treasury governance. Hot Ed25519 sweeps enforce a PQ-governed allowlist, a rolling 24-hour spending cap, and an asymmetric emergency lockdown switch. During lockdown, hot outflows and refunds stop immediately while native on-chain ML-DSA (`ML-DSA-44` / `ML-DSA-65` / `ML-DSA-87`) still authorizes treasury withdrawals, key rotation, and unlock.

[Explore the live console](https://zoe-leaf.github.io/bellvault/) · [Run a live Testnet checkout](https://zoe-leaf.github.io/bellvault/#sandbox) · [Run 6 simulation-only auth checks](https://zoe-leaf.github.io/bellvault/#sandbox-checks) · [19-TX settlement report & CSV](https://zoe-leaf.github.io/bellvault/#benchmarks)

---

## Concrete Use Cases

1. **Multi-vendor marketplace auto-splits:** Issue one memo-free `W...` checkout address per order from a single deployed contract. On payment, the contract pulls only the exact invoice total and pays merchant, platform, and affiliate shares in one atomic transaction with zero stranded remainder stroops.
2. **Freelance platform commission settlement:** Settle client invoices directly between freelancer and platform on checkout without holding pass-through funds on the platform balance sheet or manually refunding customer overpayments.
3. **High-volume Stellar transfer wrong-deposit handling:** Exchanges and external wallets can transfer XLM directly to `W...` addresses without memos. Operators scan live SAC `to_muxed_id` events to credit registered invoices idempotently while automatically isolating stray transfers to unregistered IDs in an explicit quarantine bucket for sender refunds.

---

## Quick Start & Read-Only Verification

### 1. Independently verify all 19 Testnet receipts (read-only, zero keys)

Requires Node.js `>= 22.12` (tested on `v22.14.0`). Queries Stellar Testnet RPC directly to verify every hash, ledger sequence, `#1001` exact split payouts, `#9999` quarantine refund to original sender, lockdown ordering, and closing net balance (`0.1 XLM`) against `artifacts/testnet-verification.json`:

```bash
npm ci && npm run verify:receipts
```

### 2. Run the web console locally

No environment variables, private keys, wallet extension, or Rust toolchain are required for the web app:

```bash
npm --prefix packages/sdk ci && npm --prefix packages/sdk run build && npm --prefix apps/web ci && npm --prefix apps/web run dev
```

Open [localhost:5173](http://localhost:5173). **Overview** and **Benchmarks & Settlement Report** load from the [recorded 19-TX Testnet proof](artifacts/testnet-verification.json) and work offline (including **Export reconciliation CSV** and **Copy summary**).

### 3. Try the live 3-step Testnet walkthrough & 6 authorization checks

1. Open **Sandbox → Run live #1001 checkout** (or **Deploy empty vault**). Friendbot funds temporary in-tab Testnet accounts, deploys an isolated contract instance, initializes your chosen ML-DSA scheme (`44` / `65` / `87`), and settles **Invoice #1001** (`0.15 XLM` offered → `0.1000003 XLM` split across 3 recipients; `0.0499997 XLM` untouched).
2. **Step 2 — Fund & Reconcile (#1002):** Because `#1001` pays recipients directly, register `#1002`, send `0.5 XLM` without a memo, and click **Scan & reconcile** to fund a sweepable vault balance. Optionally send a stray payment to `#9999`, quarantine it, and refund it to the sender.
3. **Step 3 — Lock & Recover (ML-DSA) & 6 Simulation-Only Checks:**
   - Run the **Authorization checks · Simulation Only** panel (`Unlisted recipient`, `Over 24h hot limit`, `Hot sweep in lockdown`, `1-bit signature tamper`, `Wrong FIPS 204 context`, `Substituted ML-DSA key`). These call `simulateTransaction` only — they never sign, never submit, and never mutate vault state.
   - The UI distinguishes four outcomes explicitly: **Confirmed on-chain** (with StellarExpert receipt), **Rejected by contract · RPC simulation**, **Network error**, and **Unexpected simulation result**.
   - Engage **Emergency lockdown**, verify hot sweeps are blocked, execute a live **ML-DSA sweep during lockdown**, rotate across ML-DSA levels, and sign to lift lockdown.

---

## Verified Stellar Testnet Deployment (19 Confirmed Transactions)

Executed live on Stellar Testnet under Protocol 30 (`stellar-cli 30.0.1`, `soroban-sdk 30.1.0`, `@stellar/stellar-sdk 17.4.0`) across ledgers `6510521`–`6510540` (`2026-12-29T20:31:06Z` → `20:32:41Z`):

- **Contract ID:** `CAKQXG54MFPK3O7MMXVLO6Z4NSQQS6OSQXRMBX3JQKE4DYRPU5NHA4CN` ([Stellar Lab Contract Explorer ↗](https://lab.stellar.org/smart-contracts/contract-explorer?$=network$id=testnet&label=Testnet&horizonUrl=https:////horizon-testnet.stellar.org&rpcUrl=https:////soroban-testnet.stellar.org&passphrase=Test%20SDF%20Network%20/;%20September%202015;&smartContracts$explorer$contractId=CAKQXG54MFPK3O7MMXVLO6Z4NSQQS6OSQXRMBX3JQKE4DYRPU5NHA4CN;;))
- **Optimized WASM (`54,358 B`) SHA-256:** `65aede327d5072fb4e059809529b0530cf0cbb3fde16aecd871e8f4e259305c2`
- **Machine-readable proof ledger:** [`artifacts/testnet-verification.json`](artifacts/testnet-verification.json)
- **Closing Accounting Snapshot:** `actualSacBalance = 0.1 XLM` · `totalAccounted = 0.1 XLM` · `unreconciledSurplus = 0 XLM` · `unallocatedTotal = 0 XLM` · `totalSwept = 0.4 XLM`

| # | Ledger | Action | Vault Delta | Net Held | Receipt |
| ---: | ---: | :--- | ---: | ---: | :--- |
| 1 | `6510521` | Upload WASM (`54,358 B`) | `0` | `0 XLM` | [`b5d44f6a…` ↗](https://stellar.expert/explorer/testnet/tx/b5d44f6a4c0e2c16078f900294064e0fd82d0e2eac739c19323010c9e1cbe4dc) |
| 2 | `6510522` | Deploy contract instance | `0` | `0 XLM` | [`47ef8686…` ↗](https://stellar.expert/explorer/testnet/tx/47ef8686d035b4ce83bfbf95080b92eed87ad40688fa84e1aa21661f400af9b8) |
| 3 | `6510523` | Initialize vault (ML-DSA-65, 32 B key hash) | `0` | `0 XLM` | [`8af7c8f0…` ↗](https://stellar.expert/explorer/testnet/tx/8af7c8f0c033f78c3bfa88846cea13c10aa9df4f1443e71a70e86352b35641c9) |
| 4 | `6510524` | Register split invoice `#1001` | `0` | `0 XLM` | [`d8f81342…` ↗](https://stellar.expert/explorer/testnet/tx/d8f8134224b41e507dc8c5368090425c42e88005471c7a62583898c845679033) |
| 5 | `6510525` | Settle `#1001` 3-way split (`965,003 / 25,000 / 10,000`; `499,997` untouched) | `0` | `0 XLM` | [`aed3db18…` ↗](https://stellar.expert/explorer/testnet/tx/aed3db184f71761c37d5223aadee15f7306ae7cd03d07dcea990725321dfdc07) |
| 6 | `6510526` | Register deposit invoice `#1002` | `0` | `0 XLM` | [`11aa4cb2…` ↗](https://stellar.expert/explorer/testnet/tx/11aa4cb2650a9ddb425df3c87976605690c3b968801c92ce47d1cd68850853c9) |
| 7 | `6510527` | Direct SAC transfer to registered `#1002` (`W...`, zero memo) | `+0.5` | `0.5 XLM` | [`e24939dc…` ↗](https://stellar.expert/explorer/testnet/tx/e24939dca53deaa6ef121a95f2e7467c7ea289c2bb09e891083766daf159993c) |
| 8 | `6510528` | Stray SAC transfer to unknown `#9999` (`W...`) | `+0.1` | `0.6 XLM` | [`d53e4045…` ↗](https://stellar.expert/explorer/testnet/tx/d53e4045910fe5cdcb272115e5b17885b2c1191782776154a895f7cd9dd1c181) |
| 9 | `6510529` | Reconcile registered `#1002` sub-ledger | `0` | `0.6 XLM` | [`5ab83a95…` ↗](https://stellar.expert/explorer/testnet/tx/5ab83a95cc237865021f913ca2088a9440032138b638e7a4b53d114f2ca70318) |
| 10 | `6510530` | Quarantine unknown `#9999` transfer | `0` | `0.6 XLM` | [`2163f96e…` ↗](https://stellar.expert/explorer/testnet/tx/2163f96e465ba89131eafe164410681046389576697a70a5e7cf2b85c0cd3a89) |
| 11 | `6510531` | Refund quarantined `#9999` to original sender | `-0.1` | `0.5 XLM` | [`d9b5772c…` ↗](https://stellar.expert/explorer/testnet/tx/d9b5772c2db734e742c3de77f06e1e9c21be24bc489fca4754b832c46dd5028c) |
| 12 | `6510532` | Tier-1 Ed25519 hot sweep | `-0.1` | `0.4 XLM` | [`881285b2…` ↗](https://stellar.expert/explorer/testnet/tx/881285b28a1fec213dc7aec7ae34302c2bcd336084a5ddfe5c6d3388e876d760) |
| 13 | `6510533` | Engage emergency lockdown | `0` | `0.4 XLM` | [`7cc8b594…` ↗](https://stellar.expert/explorer/testnet/tx/7cc8b5946be47b3baa4f72fbf65d3b1b3cbb8d903f3039072427e3dfb391bea0) |
| 14 | `6510535` | **ML-DSA-65** sweep during lockdown | `-0.1` | `0.3 XLM` | [`e3eb6f70…` ↗](https://stellar.expert/explorer/testnet/tx/e3eb6f70bca8a335bff23c67966908cec0645f39c17ef903c4480a8e43ff4517) |
| 15 | `6510536` | Rotate key `ML-DSA-65` → `ML-DSA-87` | `0` | `0.3 XLM` | [`a01f619c…` ↗](https://stellar.expert/explorer/testnet/tx/a01f619c0e2d15d5d400cb08a4aa588e23e98e368bafae88b19c5b9218c4a030) |
| 16 | `6510537` | **ML-DSA-87** sweep during lockdown | `-0.1` | `0.2 XLM` | [`692d67d8…` ↗](https://stellar.expert/explorer/testnet/tx/692d67d8c773f1c45691b4b5ba5d83e474f6f15233e6dea2c99ad6dd48874cb7) |
| 17 | `6510538` | Rotate key `ML-DSA-87` → `ML-DSA-44` | `0` | `0.2 XLM` | [`40ef2b8b…` ↗](https://stellar.expert/explorer/testnet/tx/40ef2b8b9a67f32e2a88e002e1a9dcbad8adba29f7db97300608f776113d30b4) |
| 18 | `6510539` | **ML-DSA-44** sweep during lockdown | `-0.1` | `0.1 XLM` | [`3502d09c…` ↗](https://stellar.expert/explorer/testnet/tx/3502d09cc9bdc0b7f0ad2984a98e0e1de7dcb1c9a50f20678e63602ae5201564) |
| 19 | `6510540` | Lift lockdown via `ML-DSA-44` | `0` | `0.1 XLM` | [`b743ed19…` ↗](https://stellar.expert/explorer/testnet/tx/b743ed193d408a49658f3fc45efcc9da14acea7a1a3ca0f86879fa570cdc4f46) |

---

## Live Protocol 30 Benchmarks (`Ed25519` vs `ML-DSA-44 / 65 / 87`)

CPU instruction budgets and minimum resource fees come from RPC simulation for each confirmed sweep. The `Pubkey Field Stored` column compares the 32-byte SHA-256 commitment stored in the contract's `VaultConfig` pubkey field against storing raw ML-DSA public keys on-chain (the full public key is still passed in transaction arguments during verification).

| Scheme | Public Key | Signature | Pubkey Field Stored | CPU Instruction Budget | Min Resource Fee | Tx XDR (base64) | Live TX |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **Ed25519 (Tier-1 Hot)** | 32 B | 64 B | 32 B | `1,394,250` | `35,581` stroops* | `1,324 B` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/881285b28a1fec213dc7aec7ae34302c2bcd336084a5ddfe5c6d3388e876d760) |
| **ML-DSA-44 (NIST Cat 2)** | 1,312 B | 2,420 B | **32 B** (-97.6%) | `3,346,019` (2.40×) | `24,683` stroops | `6,204 B` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/3502d09cc9bdc0b7f0ad2984a98e0e1de7dcb1c9a50f20678e63602ae5201564) |
| **ML-DSA-65 (NIST Cat 3)** | 1,952 B | 3,309 B | **32 B** (-98.4%) | `4,441,842` (3.19×) | `28,685` stroops | `8,248 B` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/e3eb6f70bca8a335bff23c67966908cec0645f39c17ef903c4480a8e43ff4517) |
| **ML-DSA-87 (NIST Cat 5)** | 2,592 B | 4,627 B | **32 B** (-98.8%) | `6,204,698` (4.45×) | `33,905` stroops | `10,856 B` | [Receipt ↗](https://stellar.expert/explorer/testnet/tx/692d67d8c773f1c45691b4b5ba5d83e474f6f15233e6dea2c99ad6dd48874cb7) |

*\*Transparent measurement note: Ed25519 Tier-1 ran first and paid one-time `TotalSwept` storage creation and TTL extension overhead. CPU instruction budgets (`1.39M` vs `3.35M`–`6.20M`) show the 2.40×–4.45× cryptographic delta.*

---

## Testing & Reproduction

```bash
# 1. Read-only RPC verification of all 19 Testnet receipts (no wallet, no writes)
npm run verify:receipts

# 2. SDK unit tests (6 tests: CAP-0084 codec, FIPS 204 ML-DSA-44/65/87, digests, error decoder, simulation-only classifier)
npm --prefix packages/sdk ci && npm --prefix packages/sdk run build && node --test packages/sdk/test/sdk.test.mjs

# 3. Web accounting, 19-receipt parity, CSV export & summary tests (5 tests)
npm --prefix apps/web ci && node --experimental-strip-types --test apps/web/test/amounts.test.mjs && npm --prefix apps/web run build

# 4. Rust contract tests (optional; requires Rust + wasm32v1-none):
#    19 tests = 5 lifecycle + 12 explicit adversarial attacks + 2x64 proptest randomized invariant suites
cargo test

# 5. Deploy a brand-new Testnet verification run (writes a new contract into artifacts/testnet-verification.json)
npm run verify:testnet
```

---

## Honest Scope, Assumptions & Limitations

1. **Testnet Only:** Counterlock / BellVault is verified on Stellar Testnet only. It has **not** undergone an independent third-party smart-contract security audit and should not custody mainnet production funds without one.
2. **Outer Transaction vs Contract Authorization:** Stellar transaction envelopes in the sandbox are fee-paid and submitted with an Ed25519 account; the Soroban contract enforces native ML-DSA verification for post-quantum sweeps, key rotation, allowlist updates, and unlocking. Outside lockdown, the hot admin can sweep within the 24-hour cap to allowlisted destinations, refund quarantined funds, and manage routes. Lockdown pauses operational sweeps and quarantine refunds. The browser sandbox keeps temporary keys in one tab for zero-setup testing and does not provide hardware cold-storage isolation.
3. **Storage Savings Scope:** Storing a 32-byte SHA-256 commitment reduces the **on-chain pubkey field** in contract storage by 97.6%–98.8% compared to storing 1,312–2,592-byte raw ML-DSA keys. The full public key and signature are still transmitted in transaction arguments when invoking ML-DSA methods (reflected in the Base64 XDR column above).
4. **Passive Reconciliation Trust Assumption:** Direct SAC transfers to `W...` addresses do not invoke the receiving contract, so `reconcile_passive_deposit` relies on the `admin` operator running the `getEvents` reconciler to match `unreconciled_surplus` to each `muxed_id`. The contract strictly prevents phantom inflation (`amount <= actual_sac_balance - total_accounted`) and duplicate credits (`ReconciledTx(tx_ref)`), and routes unknown IDs into an explicit quarantine bucket.
5. **RPC `queryEvents` & Clawback Assets:** Public Testnet RPC returned `method not found` for `queryEvents` during development, so `@bellvault/sdk` uses `getEvents`. For assets with `AUTH_CLAWBACK_ENABLED`, issuer clawbacks could reduce `actual_sac_balance` below `total_accounted`; Counterlock includes `inspectStellarAssetFlags()` in the **Tools** view to inspect Horizon flags before allowlisting.

---

## Repository Layout

- `contracts/bellvault/` — Soroban Protocol 30 Rust contract (5 lifecycle + 12 adversarial + 2×64 `proptest` suites)
- `packages/sdk/` — `@bellvault/sdk` zero-Node-polyfill TypeScript SDK (CAP-0084 codec, FIPS 204 ML-DSA signer/digests, SAC `getEvents` reconciler, `simulateOnly` path, Horizon flag inspector)
- `apps/web/` — Counterlock pure-frontend React + Vite console (Overview, 3-step Testnet Sandbox + 6 Simulation-Only checks, Benchmarks & 19-TX Settlement Report + CSV export, Developer Tools)
- `scripts/verify-receipts.mjs` — Read-only Testnet RPC auditor checking all 19 confirmed receipts
- `scripts/verify-testnet.mjs` — End-to-end Testnet deploy, adversarial check, and benchmark generator
- `artifacts/` — Optimized `bellvault.wasm` (54 KB) and live 19-TX `testnet-verification.json` proof ledger

## License

Apache-2.0
