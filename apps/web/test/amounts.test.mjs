import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildStellarLabContractUrl, buildStellarLabTxUrl, decodeMuxedDepositAddress} from '@bellvault/sdk';
import {invoice, parseId, parseXlm, splitInvoice, xlm} from '../src/amounts.ts';
import {buildReconciliationCsv, buildSettlementSummary, getSettlementEntries} from '../src/settlement.ts';

const report = JSON.parse(readFileSync(new URL('../../../artifacts/testnet-verification.json', import.meta.url)));

test('all 19 recorded receipts have unique hashes and matching Lab links', () => {
  assert.equal(report.contractLabUrl, buildStellarLabContractUrl(report.contractId));
  assert.match(report.contractLabUrl, /smart-contracts\/contract-explorer\?/);
  const hashes = new Set();
  for (const row of [...Object.values(report.transactions), ...report.benchmarks]) {
    const hash = row.hash ?? row.txHash;
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.ok(!hashes.has(hash));
    hashes.add(hash);
    assert.equal(row.labUrl, buildStellarLabTxUrl(hash));
    assert.match(row.labUrl, /endpoints\/horizon\/transactions\/single\?/);
    if (row.wAddress) assert.equal(decodeMuxedDepositAddress(row.wAddress).contractId, report.contractId);
  }
  assert.equal(hashes.size, 19);
  assert.ok(report.transactions.registerDepositRoute && report.transactions.rotate87To44);
  assert.ok(report.transactions.reconcileRegistered && report.transactions.quarantineUnknown);
});

test('chronological settlement ledger, CSV export, and summary reconcile all 19 TXs', () => {
  const entries = getSettlementEntries(report);
  assert.equal(entries.length, 19);
  assert.equal(entries[0].ledger, 6510521);
  assert.equal(entries[entries.length - 1].ledger, 6510540);
  assert.equal(entries[entries.length - 1].runningNetStroops, report.finalAccountingSnapshot.actualSacBalance);

  const uniqueHashes = new Set(entries.map(e => e.hash));
  assert.equal(uniqueHashes.size, 19);

  const csv = buildReconciliationCsv(report);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 20, 'CSV should have 1 header + 19 transaction rows');
  assert.match(lines[0], /^seq,utc_timestamp,ledger,phase,action,vault_delta_xlm,running_net_xlm/);
  assert.ok(csv.includes(report.transactions.registerDepositRoute.hash));
  assert.ok(csv.includes(report.transactions.rotate87To44.hash));

  const summary = buildSettlementSummary(report);
  assert.ok(summary.includes(report.contractId));
  assert.ok(summary.includes('19 confirmed TXs'));
  assert.ok(summary.includes('0.1 XLM held'));
  assert.ok(summary.includes('npm run verify:receipts'));
});

test('XLM inputs are exact and never silently fall back to a default', () => {
  for (const raw of ['', ' ', '0', '0.00000001', '-1', '1e-7', '1.5foo', '1.00000001', 'NaN', '9'.repeat(32)]) {
    assert.equal(parseXlm(raw), null, raw);
  }
  assert.equal(parseXlm('0', true), 0n);
  assert.equal(parseXlm('0.0000001'), 1n);
  assert.equal(parseXlm('0.15'), invoice.offered);
  for (const amount of [1n, 10_000_000n, 1_000_003n, 9007199254740993n, (2n ** 127n) - 1n]) {
    assert.equal(parseXlm(xlm(amount)), amount);
  }
});

test('route fields reject malformed or overflowing u32 IDs before packing', () => {
  assert.equal(parseId('0'), 0);
  assert.equal(parseId('4294967295'), 4294967295);
  for (const raw of ['-1', '4294967296', '1.2', '', '1x']) assert.equal(parseId(raw), null);
});

test('the split matches the testnet invoice and assigns residual stroops to the merchant', () => {
  assert.equal(invoice.offered - invoice.amount, 499_997n);
  assert.deepEqual(splitInvoice(invoice.amount), [965003n, 25000n, 10000n]);
  assert.equal(invoice.bps.reduce((sum, n) => sum + n), 10000);
  for (let paid = 1n; paid <= 10000n; paid++) {
    const [merchant, platform, affiliate] = splitInvoice(paid);
    assert.equal(merchant + platform + affiliate, paid);
    assert.ok(merchant >= paid * 9650n / 10000n);
  }
});
