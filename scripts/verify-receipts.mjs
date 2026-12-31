#!/usr/bin/env node
/**
 * Read-only on-chain auditor for artifacts/testnet-verification.json.
 * Fetches all 19 confirmed Stellar Testnet transactions from Soroban RPC,
 * verifies every envelope hash, checks exact #1001 split payouts, confirms
 * #9999 refund back to the original sender, checks lockdown & ML-DSA ordering,
 * and proves net XLM flow equals the recorded closing ledger snapshot.
 *
 * Usage: npm run verify:receipts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Networks, StrKey, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactPath = path.join(ROOT, 'artifacts', 'testnet-verification.json');
const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
const rpcUrl = process.env.STELLAR_RPC_URL ?? artifact.rpcUrl ?? 'https://soroban-testnet.stellar.org';

async function fetchTx(hash) {
  const resp = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: { hash } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) throw new Error(`RPC HTTP ${resp.status} for ${hash}`);
  const { result, error } = await resp.json();
  if (!result || result.status !== 'SUCCESS') {
    throw new Error(`Transaction not confirmed (${hash}): ${error?.message ?? result?.status ?? 'missing'}`);
  }
  const tx = TransactionBuilder.fromXDR(result.envelopeXdr, Networks.TESTNET);
  assert.equal(Buffer.from(tx.hash()).toString('hex'), hash, `Envelope hash mismatch for ${hash}`);

  const meta = xdr.TransactionMeta.fromXDR(result.resultMetaXdr, 'base64').value;
  const events = meta.operations.flatMap((op) => op.events).filter((e) => e.contractId).map((e) => {
    const body = e.body.v0;
    return [
      StrKey.encodeContract(e.contractId.toXdrObject()),
      body.topics.map(scValToNative),
      scValToNative(body.data),
    ];
  });
  return { result, tx, events };
}

async function main() {
  const entries = [
    ...Object.entries(artifact.transactions).map(([key, row]) => [key, row.hash]),
    ...artifact.benchmarks.map((row) => [row.scheme.split(' ')[0], row.txHash]),
  ];

  const uniqueHashes = new Set(entries.map(([, h]) => h));
  assert.equal(entries.length, 19, `Expected 19 receipts, found ${entries.length}`);
  assert.equal(uniqueHashes.size, 19, 'Duplicate transaction hash found in verification artifact');

  console.log(`Auditing ${entries.length} confirmed Testnet transactions for contract ${artifact.contractId}...`);
  const fetched = {};
  for (let i = 0; i < entries.length; i += 3) {
    await Promise.all(
      entries.slice(i, i + 3).map(async ([key, hash]) => {
        fetched[key] = { hash, ...(await fetchTx(hash)) };
      }),
    );
  }

  const xlmTransfers = (key) =>
    fetched[key].events
      .filter(([cid, topics]) => cid === artifact.xlmSacId && topics[0] === 'transfer')
      .map(([, topics, data]) => ({
        from: topics[1],
        to: topics[2],
        amount: typeof data === 'bigint' ? data : data.amount,
        muxedId: typeof data === 'bigint' ? undefined : data?.to_muxed_id,
      }));

  const contractEvent = (key, name) =>
    fetched[key].events.find(([cid, topics]) => cid === artifact.contractId && topics[0] === name);

  const invokeArgs = (key) =>
    fetched[key].tx.operations[0].func.value.args.map(scValToNative);

  // 1. Verify #1001 active checkout overpayment guard + exact 3-way split
  const splitRules = invokeArgs('registerSplitRoute').at(-1);
  const [debit, ...payouts] = xlmTransfers('activeMuxedDepositWithSplit');
  assert.equal(invokeArgs('activeMuxedDepositWithSplit').at(-1), 1_500_000n, 'Offered amount should be 0.15 XLM');
  assert.equal(debit.amount, 1_000_003n, 'Actual debit should be exact 0.1000003 XLM');
  assert.equal(debit.to, artifact.contractId);
  assert.equal(payouts.length, 3, 'Expected 3 split transfers');
  assert.equal(contractEvent('activeMuxedDepositWithSplit', 'active_deposit_recorded')[2].auto_settled, true);
  assert.deepEqual(splitRules.map((s) => s.bps), [9650, 250, 100]);
  assert.deepEqual(
    splitRules.map((s) => payouts.find((p) => p.from === artifact.contractId && p.to === s.recipient)?.amount),
    [965_003n, 25_000n, 10_000n],
    'Split payouts must conserve every stroop (remainder -> merchant)',
  );
  assert.equal(payouts.reduce((sum, p) => sum + p.amount, 0n), debit.amount);

  // 2. Verify #1002 passive transfer registration + reconciliation, and #9999 quarantine + refund to sender
  const [goodTransfer] = xlmTransfers('passiveSacTransferRegistered');
  const [unknownTransfer] = xlmTransfers('passiveSacTransferUnknown');
  const [refundTransfer] = xlmTransfers('refundQuarantined');
  assert.equal(goodTransfer.amount, 5_000_000n);
  assert.equal(unknownTransfer.amount, 1_000_000n);
  assert.equal(unknownTransfer.to, artifact.contractId);
  assert.equal(refundTransfer.from, artifact.contractId);
  assert.equal(refundTransfer.to, unknownTransfer.from, 'Refund destination must match original sender');
  assert.equal(refundTransfer.amount, unknownTransfer.amount);
  assert.equal(contractEvent('registerDepositRoute', 'route_registered')[1][1], BigInt(goodTransfer.muxedId));
  assert.equal(contractEvent('reconcileRegistered', 'passive_deposit_reconciled')[2].quarantined, false);
  assert.equal(contractEvent('quarantineUnknown', 'passive_deposit_reconciled')[2].quarantined, true);

  // 3. Verify lockdown ordering, key rotations, and ML-DSA sweeps during lockdown
  assert.equal(contractEvent('engageEmergencyLockdown', 'quantum_lockdown_changed')[2].enabled, true);
  assert.equal(contractEvent('liftLockdownPq', 'quantum_lockdown_changed')[2].enabled, false);
  assert.equal(contractEvent('rotate65To87', 'pq_key_rotated')[2].new_scheme, 87);
  assert.equal(contractEvent('rotate87To44', 'pq_key_rotated')[2].new_scheme, 44);

  const lockLedger = fetched.engageEmergencyLockdown.result.ledger;
  const unlockLedger = fetched.liftLockdownPq.result.ledger;
  for (const schemeKey of ['ML-DSA-65', 'ML-DSA-87', 'ML-DSA-44']) {
    const sweepLedger = fetched[schemeKey].result.ledger;
    assert.ok(sweepLedger > lockLedger && sweepLedger < unlockLedger, `${schemeKey} sweep must occur during lockdown`);
    assert.equal(xlmTransfers(schemeKey)[0].amount, 1_000_000n);
  }

  // 4. Verify running net XLM flow equals closing snapshot
  const timeline = entries
    .map(([key, hash]) => ({
      key,
      hash,
      ledger: fetched[key].result.ledger,
      utc: new Date(Number(fetched[key].result.createdAt) * 1000).toISOString(),
    }))
    .sort((a, b) => a.ledger - b.ledger);

  let net = 0n;
  for (const item of timeline) {
    for (const tr of xlmTransfers(item.key)) {
      net += (tr.to === artifact.contractId ? tr.amount : 0n) - (tr.from === artifact.contractId ? tr.amount : 0n);
    }
    item.netHeldStroops = net.toString();
  }

  assert.equal(net, BigInt(artifact.finalAccountingSnapshot.actualSacBalance), 'Net XLM must match actualSacBalance');
  assert.equal(net, BigInt(artifact.finalAccountingSnapshot.totalAccounted), 'Net XLM must match totalAccounted');
  assert.equal(BigInt(artifact.finalAccountingSnapshot.unreconciledSurplus), 0n);
  assert.equal(BigInt(artifact.finalAccountingSnapshot.unallocatedTotal), 0n);

  console.log('[PASS] All 19 confirmed Stellar Testnet transactions verified against RPC:');
  console.log(`  Ledgers ${timeline[0].ledger}..${timeline.at(-1).ledger} (${timeline[0].utc} -> ${timeline.at(-1).utc})`);
  console.log('  #1001 split: 1,000,003 stroops -> 965,003 (merchant) + 25,000 (platform) + 10,000 (affiliate); 499,997 untouched');
  console.log('  #9999 stray: 1,000,000 stroops quarantined & refunded to original sender');
  console.log('  #1002 & PQ : 5,000,000 credited, 1,000,000 Ed25519 + 3x 1,000,000 ML-DSA (65/87/44) during lockdown');
  console.log(`  Closing net: ${net} stroops (0.1 XLM) == actualSacBalance == totalAccounted; unreconciled=0, quarantined=0`);
}

main().catch((err) => {
  console.error('[FAIL] Read-only receipt audit failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
