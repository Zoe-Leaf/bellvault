import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ProxyAgent, setGlobalDispatcher } from 'undici';
import {
  Address,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  hash,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import {
  BellVaultClient,
  PQ_CONTEXT,
  PQ_SCHEME_META,
  buildStellarLabContractUrl,
  buildStellarLabTxUrl,
  bytesToHex,
  computeLockdownDigest,
  computeRotatePqDigest,
  computeSweepDigest,
  decodeMuxedDepositAddress,
  encodeMuxedDepositAddress,
  generatePqKeypair,
  packRouteId,
  scanPassiveMuxedDeposits,
  signPqProof,
} from '@bellvault/sdk';

const proxyUrl = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
if (proxyUrl) {
  setGlobalDispatcher(new ProxyAgent(proxyUrl));
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RPC_URL = process.env.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
const NETWORK_PASSPHRASE = Networks.TESTNET;
const WASM_PATH = path.join(ROOT, 'artifacts', 'bellvault.wasm');

const server = new rpc.Server(RPC_URL);

async function deployContract(deployer) {
  const wasmBuf = fs.readFileSync(WASM_PATH);
  const wasmHash = Buffer.from(hash(wasmBuf));
  console.log(`Uploading BellVault WASM (${wasmBuf.length} bytes, sha256=${wasmHash.toString('hex')})...`);

  async function submitOp(op, label) {
    const account = await server.getAccount(deployer.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: '100000',
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(op)
      .setTimeout(60)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(`Simulation failed (${label}): ${sim.error}`);
    }
    const prepared = rpc.assembleTransaction(tx, sim).build();
    prepared.sign(deployer);
    const sent = await server.sendTransaction(prepared);
    if (sent.status === 'ERROR') {
      throw new Error(`sendTransaction error (${label}): ${JSON.stringify(sent.errorResult)}`);
    }
    const polled = await server.pollTransaction(sent.hash, { attempts: 40 });
    if (polled.status !== 'SUCCESS') {
      throw new Error(`Tx failed (${polled.status}) (${label}): ${sent.hash}`);
    }
    return {
      hash: sent.hash,
      ledger: polled.ledger,
      retval: polled.returnValue ? scValToNative(polled.returnValue) : null,
    };
  }

  const uploadRes = await submitOp(Operation.uploadContractWasm({ wasm: wasmBuf }), 'uploadWasm');
  const salt = crypto.randomBytes(32);
  const deployRes = await submitOp(
    Operation.createCustomContract({
      address: Address.fromString(deployer.publicKey()),
      wasmHash,
      salt,
    }),
    'createContract',
  );
  return {
    wasmHash: wasmHash.toString('hex'),
    wasmBytes: wasmBuf.length,
    uploadTx: uploadRes.hash,
    deployTx: deployRes.hash,
    contractId: String(deployRes.retval),
  };
}

async function expectRejection(label, fn, expectedSubstr) {
  try {
    await fn();
    throw new Error(`UNEXPECTED SUCCESS for adversarial test: ${label}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (expectedSubstr && !msg.includes(expectedSubstr)) {
      throw new Error(`Adversarial test "${label}" rejected with unexpected error: ${msg}`);
    }
    console.log(`  [PASS] ${label} -> ${msg.slice(0, 140)}`);
    return msg;
  }
}

async function main() {
  console.log('===================================================================');
  console.log('  BELLVAULT — PROTOCOL 30 LIVE TESTNET E2E VERIFIER & BENCHMARK');
  console.log('===================================================================\n');

  const health = await server.getHealth();
  console.log(`RPC healthy: ${RPC_URL} (latestLedger=${health.latestLedger})`);

  // 1. Fund ephemeral Testnet actors via Friendbot
  const admin = Keypair.random();
  const treasury = Keypair.random();
  const customer = Keypair.random();
  const merchant = Keypair.random();
  const platform = Keypair.random();
  const affiliate = Keypair.random();
  const attacker = Keypair.random();

  console.log('Funding Testnet accounts via Friendbot...');
  await Promise.all([
    server.requestAirdrop(admin.publicKey()),
    server.requestAirdrop(treasury.publicKey()),
    server.requestAirdrop(customer.publicKey()),
    server.requestAirdrop(merchant.publicKey()),
    server.requestAirdrop(platform.publicKey()),
    server.requestAirdrop(affiliate.publicKey()),
  ]);
  console.log('  admin   :', admin.publicKey());
  console.log('  treasury:', treasury.publicKey());
  console.log('  customer:', customer.publicKey());

  // 2. Deploy BellVault WASM
  const deployed = await deployContract(admin);
  const contractId = deployed.contractId;
  console.log(`\nContract deployed LIVE: ${contractId}`);
  console.log(`  Stellar Lab: ${buildStellarLabContractUrl(contractId, 'testnet')}`);

  const client = new BellVaultClient({ rpcUrl: RPC_URL, contractId, networkPassphrase: NETWORK_PASSPHRASE });
  const xlmSac = client.nativeXlmSacId();

  // 3. Generate FIPS 204 ML-DSA-65 (NIST Cat 3) initial cold key & initialize vault
  const pq65 = generatePqKeypair('MlDsa65');
  const dailyLimit = 1_500_000n; // 0.15 XLM Tier-1 hot cap
  const initReceipt = await client.init(admin, {
    admin: admin.publicKey(),
    pqScheme: 'MlDsa65',
    pqPubkeyHash: pq65.publicKeyHash,
    dailyEd25519Limit: dailyLimit,
    initialAsset: xlmSac,
    defaultTreasury: treasury.publicKey(),
  });
  console.log(`\nVault initialized (tx=${initReceipt.hash})`);
  console.log(`  PQ Scheme: ML-DSA-65 | On-chain storage: 32B SHA-256 hash (98.4% savings vs 1,952B raw key)`);
  console.log(`  PQ Pubkey Hash: 0x${bytesToHex(pq65.publicKeyHash)}`);

  // 4. Verify offline TS canonical digest matches on-chain Rust digest byte-for-byte
  const testDeadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const testMuxId = packRouteId(1, 1002);
  const tsDigest = computeSweepDigest({
    networkPassphrase: NETWORK_PASSPHRASE,
    vaultContractId: contractId,
    nonce: 0n,
    deadline: testDeadline,
    asset: xlmSac,
    recipient: treasury.publicKey(),
    muxedId: testMuxId,
    amount: 1_000_000n,
  });
  const rustDigest = await client.digestSweepOnChain(admin.publicKey(), {
    nonce: 0n,
    deadline: testDeadline,
    asset: xlmSac,
    recipient: treasury.publicKey(),
    muxedId: testMuxId,
    amount: 1_000_000n,
  });
  if (bytesToHex(tsDigest) !== bytesToHex(new Uint8Array(rustDigest))) {
    throw new Error(`Digest mismatch! TS=${bytesToHex(tsDigest)} vs Rust=${bytesToHex(new Uint8Array(rustDigest))}`);
  }
  console.log(`\n[PASS] Cross-language canonical digest parity verified: 0x${bytesToHex(tsDigest)}`);

  // 5. CAP-0084 Active Path: Invoice Route #1001 with overpayment protection & exact 3-way split
  const route1Id = packRouteId(1, 1001);
  const wRoute1 = encodeMuxedDepositAddress(contractId, route1Id);
  const decoded1 = decodeMuxedDepositAddress(wRoute1);
  if (decoded1.contractId !== contractId || decoded1.muxedId !== route1Id) {
    throw new Error('W... roundtrip decode failed');
  }
  console.log(`\n--- CAP-0084 Active Path (Atomic 3-Way Split + Overpayment Guard) ---`);
  console.log(`  Route #1001 W... Address: ${wRoute1}`);
  const reg1 = await client.registerRoute(admin, {
    muxedId: route1Id,
    asset: xlmSac,
    expectedAmount: 1_000_003n, // prime stroop count to prove exact remainder conservation
    expiresAt: 0n,
    autoSplit: true,
    splits: [
      { recipient: merchant.publicKey(), bps: 9650 },
      { recipient: platform.publicKey(), bps: 250 },
      { recipient: affiliate.publicKey(), bps: 100 },
    ],
  });
  const activeDep = await client.depositMuxed(customer, {
    toMuxedWAddress: wRoute1,
    asset: xlmSac,
    amount: 1_500_000n, // intentional overpayment of 499,997 stroops
  });
  console.log(`  Active deposit tx: ${activeDep.hash} | retval=${JSON.stringify(activeDep.retval?.map?.(String) ?? activeDep.retval)}`);
  console.log(`  Stellar Lab: ${activeDep.labUrl}`);

  // 6. CAP-0084 Passive Path: External SAC transfers to W... + live getEvents Reconciler + Quarantine Refund
  const route2Id = packRouteId(1, 1002);
  const unknownId = packRouteId(9, 9999);
  const wRoute2 = encodeMuxedDepositAddress(contractId, route2Id);
  const wUnknown = encodeMuxedDepositAddress(contractId, unknownId);
  console.log(`\n--- CAP-0084 Passive Path (Direct SAC transfer -> W... -> getEvents Reconciler) ---`);
  console.log(`  Route #1002 W... Address: ${wRoute2}`);
  console.log(`  Unknown #9999 W... Addr : ${wUnknown}`);
  const reg2 = await client.registerRoute(admin, {
    muxedId: route2Id,
    asset: xlmSac,
    expectedAmount: 0n,
    expiresAt: 0n,
    autoSplit: false,
    splits: [],
  });

  const passiveOk = await client.sendPassiveSacTransfer(customer, {
    assetContractId: xlmSac,
    toMuxedWAddress: wRoute2,
    amount: 5_000_000n, // 0.5 XLM
  });
  const passiveUnknown = await client.sendPassiveSacTransfer(customer, {
    assetContractId: xlmSac,
    toMuxedWAddress: wUnknown,
    amount: 1_000_000n, // 0.1 XLM to unregistered W...
  });
  console.log(`  Passive SAC transfer (registered) tx: ${passiveOk.hash} (ledger ${passiveOk.ledger})`);
  console.log(`  Passive SAC transfer (unknown W)  tx: ${passiveUnknown.hash} (ledger ${passiveUnknown.ledger})`);

  const observed = await scanPassiveMuxedDeposits({
    server,
    sacContractId: xlmSac,
    vaultContractId: contractId,
    startLedger: Math.min(passiveOk.ledger, passiveUnknown.ledger),
  });
  console.log(`  Reconciler scanned ${observed.length} live SAC transfer event(s) targeting vault:`);
  const reconciliations = {};
  for (const dep of observed) {
    if (![passiveOk.hash, passiveUnknown.hash].includes(dep.txHash)) continue;
    const rec = await client.reconcilePassiveDeposit(admin, {
      asset: xlmSac,
      muxedId: dep.muxedId,
      amount: dep.amount,
      txRef: dep.txRef,
    });
    const name = dep.txHash === passiveOk.hash ? 'reconcileRegistered' : 'quarantineUnknown';
    if (rec.retval !== (name === 'quarantineUnknown')) {
      throw new Error('Unexpected reconciliation outcome for ' + name);
    }
    reconciliations[name] = {hash: rec.hash, labUrl: rec.labUrl};
    console.log(
      `    Reconciled muxed_id=${dep.muxedId} (merchant=${dep.merchantId}, seq=${dep.invoiceSeq}) amount=${dep.amount} quarantined=${rec.retval} tx=${rec.hash}`,
    );
  }

  if (!reconciliations.reconcileRegistered || !reconciliations.quarantineUnknown) {
    throw new Error('Missing one or both transfer events. Check testnet RPC indexing.');
  }

  // Refund quarantined deposit from unknown W... back to customer
  const refundRes = await client.refundUnallocated(admin, {
    asset: xlmSac,
    muxedId: unknownId,
    refundTo: customer.publicKey(),
    amount: 1_000_000n,
  });
  console.log(`  Quarantined unknown-W deposit refunded to customer tx=${refundRes.hash}`);

  // 7. CAP-0087 Tiered Treasury + Live Adversarial Checks + Full 44/65/87 Benchmark
  console.log(`\n--- CAP-0087 Tier-1 Ed25519 vs Tier-2 ML-DSA-44/65/87 Live Benchmark & Adversarial Suite ---`);
  const benchmarks = [];

  // 7a. Tier-1 Ed25519 Operational Sweep (within daily limit)
  const opSweep = await client.sweepOperational(admin, {
    asset: xlmSac,
    recipient: treasury.publicKey(),
    muxedId: route2Id,
    amount: 1_000_000n,
  });
  benchmarks.push({
    scheme: 'Ed25519 (Tier-1 Hot)',
    pkBytes: 32,
    sigBytes: 64,
    onChainKeyBytes: 32,
    instructions: opSweep.instructions,
    minResourceFeeStroops: Number(opSweep.minResourceFee),
    xdrBase64Bytes: opSweep.xdrBase64Bytes,
    txHash: opSweep.hash,
    labUrl: opSweep.labUrl,
  });
  console.log(`  [LIVE] Ed25519 Operational Sweep: tx=${opSweep.hash} | cpu=${opSweep.instructions} | fee=${opSweep.minResourceFee} stroops | xdr=${opSweep.xdrBase64Bytes}B`);

  // 7b. Live Adversarial Checks on Testnet
  await expectRejection(
    'Hot-key daily limit bypass (1_000_000 + 1_000_000 > 1_500_000)',
    () => client.sweepOperational(admin, { asset: xlmSac, recipient: treasury.publicKey(), muxedId: route2Id, amount: 1_000_000n }),
    'ExceedsDailyLimit',
  );
  await expectRejection(
    'Compromised admin drain to non-whitelisted attacker',
    () => client.sweepOperational(admin, { asset: xlmSac, recipient: attacker.publicKey(), muxedId: route2Id, amount: 100n }),
    'RecipientNotWhitelisted',
  );

  // Engage asymmetric emergency quantum lockdown
  const lockdownTx = await client.engageEmergencyLockdown(admin);
  console.log(`  [LIVE] Emergency Quantum Lockdown engaged by admin: tx=${lockdownTx.hash}`);
  await expectRejection(
    'Ed25519 sweep blocked during Quantum Lockdown',
    () => client.sweepOperational(admin, { asset: xlmSac, recipient: treasury.publicKey(), muxedId: route2Id, amount: 100n }),
    'QuantumLockdownActive',
  );

  // 7c. Adversarial 1-bit flip & wrong FIPS 204 context on live Protocol 30 host
  const dl = BigInt(Math.floor(Date.now() / 1000) + 900);
  const dSweep0 = computeSweepDigest({
    networkPassphrase: NETWORK_PASSPHRASE,
    vaultContractId: contractId,
    nonce: 0n,
    deadline: dl,
    asset: xlmSac,
    recipient: treasury.publicKey(),
    muxedId: route2Id,
    amount: 1_000_000n,
  });
  const goodProof65 = signPqProof({ keypair: pq65, digest: dSweep0, context: PQ_CONTEXT.SWEEP, deadline: dl });
  const badSigBytes = new Uint8Array(goodProof65.signature);
  badSigBytes[0] ^= 0x01;
  await expectRejection(
    'ML-DSA-65 1-bit signature flip',
    () => client.sweepPostQuantum(admin, { asset: xlmSac, recipient: treasury.publicKey(), muxedId: route2Id, amount: 1_000_000n, proof: { ...goodProof65, signature: badSigBytes } }),
    'InvalidInput',
  );
  const wrongCtxProof = signPqProof({ keypair: pq65, digest: dSweep0, context: PQ_CONTEXT.POLICY, deadline: dl });
  await expectRejection(
    'ML-DSA-65 cross-action FIPS 204 context replay (policy -> sweep)',
    () => client.sweepPostQuantum(admin, { asset: xlmSac, recipient: treasury.publicKey(), muxedId: route2Id, amount: 1_000_000n, proof: wrongCtxProof }),
    'InvalidInput',
  );

  // 7d. LIVE ML-DSA-65 Sweep DURING Quantum Lockdown!
  const pq65Sweep = await client.sweepPostQuantum(admin, {
    asset: xlmSac,
    recipient: treasury.publicKey(),
    muxedId: route2Id,
    amount: 1_000_000n,
    proof: goodProof65,
  });
  benchmarks.push({
    scheme: 'ML-DSA-65 (NIST Cat 3)',
    pkBytes: PQ_SCHEME_META.MlDsa65.pkBytes,
    sigBytes: PQ_SCHEME_META.MlDsa65.sigBytes,
    onChainKeyBytes: 32,
    instructions: pq65Sweep.instructions,
    minResourceFeeStroops: Number(pq65Sweep.minResourceFee),
    xdrBase64Bytes: pq65Sweep.xdrBase64Bytes,
    txHash: pq65Sweep.hash,
    labUrl: pq65Sweep.labUrl,
  });
  console.log(`  [LIVE] ML-DSA-65 Sweep DURING LOCKDOWN: tx=${pq65Sweep.hash} | cpu=${pq65Sweep.instructions} | fee=${pq65Sweep.minResourceFee} stroops | xdr=${pq65Sweep.xdrBase64Bytes}B`);

  // 7e. Rotate ML-DSA-65 -> ML-DSA-87 (NIST Cat 5) & benchmark live sweep
  const pq87 = generatePqKeypair('MlDsa87');
  const dRot87 = computeRotatePqDigest({
    networkPassphrase: NETWORK_PASSPHRASE,
    vaultContractId: contractId,
    nonce: 1n,
    deadline: dl,
    newScheme: 'MlDsa87',
    newPubkeyHash: pq87.publicKeyHash,
  });
  const rot87Tx = await client.rotatePqKeyPq(admin, {
    newScheme: 'MlDsa87',
    newPubkeyHash: pq87.publicKeyHash,
    proof: signPqProof({ keypair: pq65, digest: dRot87, context: PQ_CONTEXT.ROTATE_PQ, deadline: dl }),
  });
  console.log(`  [LIVE] Key rotated ML-DSA-65 -> ML-DSA-87: tx=${rot87Tx.hash}`);

  const dSweep2 = computeSweepDigest({
    networkPassphrase: NETWORK_PASSPHRASE,
    vaultContractId: contractId,
    nonce: 2n,
    deadline: dl,
    asset: xlmSac,
    recipient: treasury.publicKey(),
    muxedId: route2Id,
    amount: 1_000_000n,
  });
  const pq87Sweep = await client.sweepPostQuantum(admin, {
    asset: xlmSac,
    recipient: treasury.publicKey(),
    muxedId: route2Id,
    amount: 1_000_000n,
    proof: signPqProof({ keypair: pq87, digest: dSweep2, context: PQ_CONTEXT.SWEEP, deadline: dl }),
  });
  benchmarks.push({
    scheme: 'ML-DSA-87 (NIST Cat 5)',
    pkBytes: PQ_SCHEME_META.MlDsa87.pkBytes,
    sigBytes: PQ_SCHEME_META.MlDsa87.sigBytes,
    onChainKeyBytes: 32,
    instructions: pq87Sweep.instructions,
    minResourceFeeStroops: Number(pq87Sweep.minResourceFee),
    xdrBase64Bytes: pq87Sweep.xdrBase64Bytes,
    txHash: pq87Sweep.hash,
    labUrl: pq87Sweep.labUrl,
  });
  console.log(`  [LIVE] ML-DSA-87 Sweep: tx=${pq87Sweep.hash} | cpu=${pq87Sweep.instructions} | fee=${pq87Sweep.minResourceFee} stroops | xdr=${pq87Sweep.xdrBase64Bytes}B`);

  // 7f. Rotate ML-DSA-87 -> ML-DSA-44 (NIST Cat 2), sweep, lift lockdown, rotate back to ML-DSA-65
  const pq44 = generatePqKeypair('MlDsa44');
  const dRot44 = computeRotatePqDigest({
    networkPassphrase: NETWORK_PASSPHRASE,
    vaultContractId: contractId,
    nonce: 3n,
    deadline: dl,
    newScheme: 'MlDsa44',
    newPubkeyHash: pq44.publicKeyHash,
  });
  const rot44Tx = await client.rotatePqKeyPq(admin, {
    newScheme: 'MlDsa44',
    newPubkeyHash: pq44.publicKeyHash,
    proof: signPqProof({ keypair: pq87, digest: dRot44, context: PQ_CONTEXT.ROTATE_PQ, deadline: dl }),
  });

  const dSweep4 = computeSweepDigest({
    networkPassphrase: NETWORK_PASSPHRASE,
    vaultContractId: contractId,
    nonce: 4n,
    deadline: dl,
    asset: xlmSac,
    recipient: treasury.publicKey(),
    muxedId: route2Id,
    amount: 1_000_000n,
  });
  const pq44Sweep = await client.sweepPostQuantum(admin, {
    asset: xlmSac,
    recipient: treasury.publicKey(),
    muxedId: route2Id,
    amount: 1_000_000n,
    proof: signPqProof({ keypair: pq44, digest: dSweep4, context: PQ_CONTEXT.SWEEP, deadline: dl }),
  });
  benchmarks.push({
    scheme: 'ML-DSA-44 (NIST Cat 2)',
    pkBytes: PQ_SCHEME_META.MlDsa44.pkBytes,
    sigBytes: PQ_SCHEME_META.MlDsa44.sigBytes,
    onChainKeyBytes: 32,
    instructions: pq44Sweep.instructions,
    minResourceFeeStroops: Number(pq44Sweep.minResourceFee),
    xdrBase64Bytes: pq44Sweep.xdrBase64Bytes,
    txHash: pq44Sweep.hash,
    labUrl: pq44Sweep.labUrl,
  });
  console.log(`  [LIVE] ML-DSA-44 Sweep: tx=${pq44Sweep.hash} | cpu=${pq44Sweep.instructions} | fee=${pq44Sweep.minResourceFee} stroops | xdr=${pq44Sweep.xdrBase64Bytes}B`);

  // Lift lockdown with ML-DSA-44
  const dUnlock = computeLockdownDigest({
    networkPassphrase: NETWORK_PASSPHRASE,
    vaultContractId: contractId,
    nonce: 5n,
    deadline: dl,
    enabled: false,
  });
  const unlockTx = await client.setQuantumLockdownPq(admin, {
    enabled: false,
    proof: signPqProof({ keypair: pq44, digest: dUnlock, context: PQ_CONTEXT.LOCKDOWN, deadline: dl }),
  });
  console.log(`  [LIVE] Quantum Lockdown lifted via ML-DSA-44: tx=${unlockTx.hash}`);

  // Final accounting invariant check on live Testnet!
  const finalSnap = await client.getAccountingSnapshot(admin.publicKey(), xlmSac);
  console.log('\n--- Final Live Testnet Accounting Snapshot ---');
  console.log({
    actualSacBalance: finalSnap.actualSacBalance.toString(),
    totalAccounted: finalSnap.totalAccounted.toString(),
    unreconciledSurplus: finalSnap.unreconciledSurplus.toString(),
    unallocatedTotal: finalSnap.unallocatedTotal.toString(),
    totalSwept: finalSnap.totalSwept.toString(),
  });
  if (
    finalSnap.actualSacBalance !== 1_000_000n ||
    finalSnap.totalAccounted !== 1_000_000n ||
    finalSnap.unreconciledSurplus !== 0n ||
    finalSnap.unallocatedTotal !== 0n ||
    finalSnap.totalSwept !== 4_000_000n
  ) {
    throw new Error('Final accounting snapshot invariant mismatch!');
  }

  // Write machine-readable proof artifact
  const report = {
    generatedAt: new Date().toISOString(),
    network: 'Stellar Testnet (Protocol 30 "Bell")',
    rpcUrl: RPC_URL,
    contractId,
    contractLabUrl: buildStellarLabContractUrl(contractId, 'testnet'),
    wasmHash: deployed.wasmHash,
    wasmBytes: deployed.wasmBytes,
    xlmSacId: xlmSac,
    transactions: {
      uploadWasm: { hash: deployed.uploadTx, labUrl: buildStellarLabTxUrl(deployed.uploadTx) },
      deployContract: { hash: deployed.deployTx, labUrl: buildStellarLabTxUrl(deployed.deployTx) },
      initVault: { hash: initReceipt.hash, labUrl: initReceipt.labUrl },
      registerSplitRoute: { hash: reg1.hash, labUrl: reg1.labUrl },
      activeMuxedDepositWithSplit: { hash: activeDep.hash, labUrl: activeDep.labUrl, wAddress: wRoute1 },
      registerDepositRoute: { hash: reg2.hash, labUrl: reg2.labUrl },
      passiveSacTransferRegistered: { hash: passiveOk.hash, labUrl: passiveOk.labUrl, wAddress: wRoute2 },
      passiveSacTransferUnknown: { hash: passiveUnknown.hash, labUrl: passiveUnknown.labUrl, wAddress: wUnknown },
      ...reconciliations,
      refundQuarantined: { hash: refundRes.hash, labUrl: refundRes.labUrl },
      engageEmergencyLockdown: { hash: lockdownTx.hash, labUrl: lockdownTx.labUrl },
      rotate65To87: { hash: rot87Tx.hash, labUrl: rot87Tx.labUrl },
      rotate87To44: { hash: rot44Tx.hash, labUrl: rot44Tx.labUrl },
      liftLockdownPq: { hash: unlockTx.hash, labUrl: unlockTx.labUrl },
    },
    benchmarks,
    finalAccountingSnapshot: {
      actualSacBalance: finalSnap.actualSacBalance.toString(),
      totalAccounted: finalSnap.totalAccounted.toString(),
      unreconciledSurplus: finalSnap.unreconciledSurplus.toString(),
      unallocatedTotal: finalSnap.unallocatedTotal.toString(),
      totalSwept: finalSnap.totalSwept.toString(),
    },
  };
  const outPath = path.join(ROOT, 'artifacts', 'testnet-verification.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

  console.log('\n=== BENCHMARK SUMMARY (LIVE STELLAR TESTNET PROTOCOL 30) ===');
  console.table(
    benchmarks.map((b) => ({
      Scheme: b.scheme,
      'PK (B)': b.pkBytes,
      'Sig (B)': b.sigBytes,
      'On-Chain Key (B)': b.onChainKeyBytes,
      'CPU Insn': b.instructions,
      'Min Fee (stroops)': b.minResourceFeeStroops,
      'XDR (B)': b.xdrBase64Bytes,
    })),
  );
  console.log(`\nSaved live Testnet proof artifact -> ${outPath}`);
  console.log('ALL LIVE TESTNET VERIFICATION CHECKS PASSED!');
}

main().catch((err) => {
  console.error('\nVERIFICATION FAILED:', err);
  process.exit(1);
});
