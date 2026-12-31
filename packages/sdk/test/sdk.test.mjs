import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Networks, StrKey } from '@stellar/stellar-sdk';
import {
  PQ_CONTEXT,
  PQ_SCHEME_META,
  bytesToHex,
  classifySimulationOutcome,
  computeSweepDigest,
  decodeContractError,
  decodeMuxedDepositAddress,
  encodeMuxedDepositAddress,
  generatePqKeypair,
  isValidMuxedDepositAddress,
  packRouteId,
  signPqProof,
  unpackRouteId,
  verifyPqProofOffline,
} from '../dist/index.js';

const SAMPLE_CONTRACT = StrKey.encodeContract(new Uint8Array(32).fill(7));

test('CAP-0084 packRouteId / unpackRouteId round-trip and bounds', () => {
  const cases = [
    [0, 0],
    [1, 1001],
    [42, 0xffffffff],
    [0xffffffff, 0],
    [0xffffffff, 0xffffffff],
  ];
  for (const [m, s] of cases) {
    const id = packRouteId(m, s);
    assert.deepEqual(unpackRouteId(id), { merchantId: m, invoiceSeq: s });
  }
  assert.throws(() => packRouteId(-1, 0), RangeError);
  assert.throws(() => packRouteId(0, 0x1_0000_0000), RangeError);
});

test('CAP-0084 W... muxed contract address encode/decode round-trip', () => {
  const muxedId = packRouteId(1234, 56789);
  const w = encodeMuxedDepositAddress(SAMPLE_CONTRACT, muxedId);
  assert.ok(w.startsWith('W'), `Expected W... prefix, got ${w}`);
  assert.equal(isValidMuxedDepositAddress(w), true);
  assert.equal(isValidMuxedDepositAddress(SAMPLE_CONTRACT), false);

  const decoded = decodeMuxedDepositAddress(w);
  assert.equal(decoded.contractId, SAMPLE_CONTRACT);
  assert.equal(decoded.muxedId, muxedId);
  assert.equal(decoded.merchantId, 1234);
  assert.equal(decoded.invoiceSeq, 56789);

  // Max u64 boundary
  const wMax = encodeMuxedDepositAddress(SAMPLE_CONTRACT, 0xffffffffffffffffn);
  assert.equal(decodeMuxedDepositAddress(wMax).muxedId, 0xffffffffffffffffn);
});

test('CAP-0087 FIPS 204 ML-DSA-44 / 65 / 87 offline sign, verify, tamper & wrong-context checks', () => {
  const digest = new Uint8Array(32).fill(0xab);
  for (const scheme of ['MlDsa44', 'MlDsa65', 'MlDsa87']) {
    const meta = PQ_SCHEME_META[scheme];
    const kp = generatePqKeypair(scheme);
    assert.equal(kp.publicKey.length, meta.pkBytes);
    assert.equal(kp.publicKeyHash.length, 32);

    const proof = signPqProof({
      keypair: kp,
      digest,
      context: PQ_CONTEXT.SWEEP,
      deadline: 2_000_000_000n,
    });
    assert.equal(proof.signature.length, meta.sigBytes);
    assert.equal(verifyPqProofOffline(proof, digest, PQ_CONTEXT.SWEEP), true);

    // Wrong FIPS 204 context must fail
    assert.equal(verifyPqProofOffline(proof, digest, PQ_CONTEXT.POLICY), false);

    // 1-bit flip must fail
    const badSig = new Uint8Array(proof.signature);
    badSig[0] ^= 0x01;
    assert.equal(verifyPqProofOffline({ ...proof, signature: badSig }, digest, PQ_CONTEXT.SWEEP), false);
  }
});

test('Canonical sweep digest binds every domain parameter uniquely', () => {
  const recipient = Keypair.random().publicKey();
  const base = {
    networkPassphrase: Networks.TESTNET,
    vaultContractId: SAMPLE_CONTRACT,
    nonce: 0n,
    deadline: 1_800_000_000n,
    asset: SAMPLE_CONTRACT,
    recipient,
    muxedId: 42n,
    amount: 1_000_000n,
  };
  const h0 = bytesToHex(computeSweepDigest(base));
  assert.equal(h0, bytesToHex(computeSweepDigest(base)));
  assert.notEqual(h0, bytesToHex(computeSweepDigest({ ...base, networkPassphrase: Networks.PUBLIC })));
  assert.notEqual(h0, bytesToHex(computeSweepDigest({ ...base, nonce: 1n })));
  assert.notEqual(h0, bytesToHex(computeSweepDigest({ ...base, deadline: 1_800_000_001n })));
  assert.notEqual(h0, bytesToHex(computeSweepDigest({ ...base, muxedId: 43n })));
  assert.notEqual(h0, bytesToHex(computeSweepDigest({ ...base, amount: 1_000_001n })));
});

test('Error decoder maps VaultError codes and Protocol 30 crypto traps', () => {
  assert.equal(decodeContractError('HostError: Error(Contract, #18)'), 'VaultError::QuantumLockdownActive (#18)');
  assert.equal(decodeContractError('HostError: Error(Contract, #22)'), 'VaultError::PqPublicKeyMismatch (#22)');
  assert.match(decodeContractError('HostError: Error(Crypto, InvalidInput)'), /ML-DSA signature/);
});

test('Simulation-only classifier separates contract rejections from unexpected passes', () => {
  const rejected = classifySimulationOutcome(
    { id: '1', latestLedger: 1, error: 'HostError: Error(Contract, #17)' },
    'ExceedsDailyLimit',
  );
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.matchedExpected, true);
  assert.equal(rejected.decodedError, 'VaultError::ExceedsDailyLimit (#17)');

  const wrongCode = classifySimulationOutcome(
    { id: '2', latestLedger: 1, error: 'HostError: Error(Contract, #5)' },
    'ExceedsDailyLimit',
  );
  assert.equal(wrongCode.status, 'rejected');
  assert.equal(wrongCode.matchedExpected, false);

  const unexpectedPass = classifySimulationOutcome(
    { id: '3', latestLedger: 1, minResourceFee: '25000', results: [], events: [], transactionData: undefined },
    'ExceedsDailyLimit',
  );
  assert.equal(unexpectedPass.status, 'unexpected_pass');
  assert.match(unexpectedPass.note, /NOT signed or submitted/);
});
