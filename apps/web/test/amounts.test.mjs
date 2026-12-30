import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildStellarLabContractUrl, buildStellarLabTxUrl, decodeMuxedDepositAddress} from '@bellvault/sdk';
import {invoice, parseId, parseXlm, splitInvoice, xlm} from '../src/amounts.ts';

test('every recorded receipt has a unique hash and a matching Lab link', () => {
  const report = JSON.parse(readFileSync(new URL('../../../artifacts/testnet-verification.json', import.meta.url)));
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
  assert.ok(report.transactions.reconcileRegistered && report.transactions.quarantineUnknown);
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
