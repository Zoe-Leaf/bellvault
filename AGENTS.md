# AGENTS.md — Automated Judge & Developer Verification Guide

This file provides deterministic commands for verifying **BellVault** locally and against **Stellar Testnet (Protocol 30 "Bell")**.

## Verified Live Testnet Artifacts
- **Contract ID:** `CAKQXG54MFPK3O7MMXVLO6Z4NSQQS6OSQXRMBX3JQKE4DYRPU5NHA4CN`
- **Network:** `Test SDF Network ; September 2015` (`https://soroban-testnet.stellar.org`)
- **Optimized WASM SHA-256:** `65aede327d5072fb4e059809529b0530cf0cbb3fde16aecd871e8f4e259305c2`
- **Recorded Live TXs & Benchmarks:** `artifacts/testnet-verification.json`

## Quick Verification Commands

### 1. Rust Contract Tests (19 tests: 5 lifecycle + 12 adversarial + 2x64 proptest fuzz invariants)
```bash
cargo test
```
Expected result: `19 passed; 0 failed` (completes in ~2–5 seconds; snapshot writing disabled via `EnvTestConfig`).

### 2. TypeScript SDK Build & Unit Tests (Node >= 22.12)
```bash
npm --prefix packages/sdk install
npm --prefix packages/sdk run build
node --test packages/sdk/test/sdk.test.mjs
```
Expected result: `5 passed; 0 failed` (CAP-0084 `W...` codec, FIPS 204 ML-DSA-44/65/87 offline sign/verify/tamper/context tests, canonical digest binding, error decoder).

### 3. Live Stellar Testnet End-to-End Verification & Benchmark
```bash
npm install
npm run verify:testnet
```
Notes:
- Requires internet access to `https://soroban-testnet.stellar.org` and `https://friendbot.stellar.org`.
- Respects `HTTPS_PROXY` / `HTTP_PROXY` automatically if set.
- Deploys `artifacts/bellvault.wasm`, funds fresh Friendbot accounts, proves TS↔Rust canonical digest byte-for-byte parity, executes active & passive `W...` deposits + `getEvents` reconciliation, validates 5 live adversarial rejections, benchmarks `Ed25519` vs `ML-DSA-44/65/87`, and verifies final accounting snapshot invariants (`actualSacBalance == totalAccounted`, `unreconciledSurplus == 0`).

### 4. Interactive Pure-Frontend Testnet Console
```bash
npm --prefix apps/web install
npm --prefix apps/web run build
npm --prefix apps/web run dev
```
Serves at `http://localhost:5173`. No browser wallet extension or secrets required.
