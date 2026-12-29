import { sha256 } from '@noble/hashes/sha2.js';
import { ml_dsa44, ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { Address, xdr } from '@stellar/stellar-sdk';

export type PqScheme = 'MlDsa44' | 'MlDsa65' | 'MlDsa87';

export interface PqSchemeMeta {
  scheme: PqScheme;
  code: number;
  nistLevel: number;
  pkBytes: number;
  sigBytes: number;
  onChainHashBytes: number;
  storageSavingsPct: number;
}

export const PQ_SCHEME_META: Record<PqScheme, PqSchemeMeta> = {
  MlDsa44: {
    scheme: 'MlDsa44',
    code: 44,
    nistLevel: 2,
    pkBytes: 1312,
    sigBytes: 2420,
    onChainHashBytes: 32,
    storageSavingsPct: Number((((1312 - 32) / 1312) * 100).toFixed(1)),
  },
  MlDsa65: {
    scheme: 'MlDsa65',
    code: 65,
    nistLevel: 3,
    pkBytes: 1952,
    sigBytes: 3309,
    onChainHashBytes: 32,
    storageSavingsPct: Number((((1952 - 32) / 1952) * 100).toFixed(1)),
  },
  MlDsa87: {
    scheme: 'MlDsa87',
    code: 87,
    nistLevel: 5,
    pkBytes: 2592,
    sigBytes: 4627,
    onChainHashBytes: 32,
    storageSavingsPct: Number((((2592 - 32) / 2592) * 100).toFixed(1)),
  },
};

export function pqSchemeFromCode(code: number): PqScheme {
  if (code === 44) return 'MlDsa44';
  if (code === 65) return 'MlDsa65';
  if (code === 87) return 'MlDsa87';
  throw new Error(`Unknown PqScheme code: ${code}`);
}

/** Distinct NIST FIPS 204 domain-separation contexts matching `contracts/bellvault/src/crypto.rs`. */
export const PQ_CONTEXT = {
  SWEEP: 'bellvault:v1:sweep',
  SWEEP_SURPLUS: 'bellvault:v1:sweep_surplus',
  WHITELIST: 'bellvault:v1:whitelist',
  ASSET: 'bellvault:v1:asset',
  POLICY: 'bellvault:v1:policy',
  LOCKDOWN: 'bellvault:v1:lockdown',
  ROTATE_PQ: 'bellvault:v1:rotate_pq',
} as const;

export interface PqKeypair {
  scheme: PqScheme;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  publicKeyHash: Uint8Array;
}

export interface PqProof {
  scheme: PqScheme;
  publicKey: Uint8Array;
  signature: Uint8Array;
  deadline: bigint;
}

const utf8 = new TextEncoder();

function getSignerImpl(scheme: PqScheme) {
  switch (scheme) {
    case 'MlDsa44':
      return ml_dsa44;
    case 'MlDsa65':
      return ml_dsa65;
    case 'MlDsa87':
      return ml_dsa87;
  }
}

export function hashPqPublicKey(publicKey: Uint8Array): Uint8Array {
  return sha256(publicKey);
}

export function generatePqKeypair(scheme: PqScheme, seed?: Uint8Array): PqKeypair {
  const impl = getSignerImpl(scheme);
  const { publicKey, secretKey } = seed ? impl.keygen(seed) : impl.keygen();
  return {
    scheme,
    publicKey,
    secretKey,
    publicKeyHash: hashPqPublicKey(publicKey),
  };
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) {
    throw new Error('Invalid hex string length');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function encodeU32BE(val: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, val, false);
  return buf;
}

function encodeU64BE(val: bigint): Uint8Array {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setBigUint64(0, val, false);
  return buf;
}

function encodeI128BE(val: bigint): Uint8Array {
  // Two's complement 128-bit big-endian encoding matching Rust `i128::to_be_bytes()`
  const mask128 = (1n << 128n) - 1n;
  const unsigned = val < 0n ? (val & mask128) : val;
  const hi = (unsigned >> 64n) & 0xffffffffffffffffn;
  const lo = unsigned & 0xffffffffffffffffn;
  const buf = new Uint8Array(16);
  const view = new DataView(buf.buffer);
  view.setBigUint64(0, hi, false);
  view.setBigUint64(8, lo, false);
  return buf;
}

function encodeAddressXdr(addressStr: string): Uint8Array {
  return new Uint8Array(Address.fromString(addressStr).toScVal().toXDR());
}

export function computeNetworkId(networkPassphrase: string): Uint8Array {
  return sha256(utf8.encode(networkPassphrase));
}

function buildEnvelope(
  networkPassphrase: string,
  vaultContractId: string,
  nonce: bigint,
  deadline: bigint,
): Uint8Array[] {
  return [
    computeNetworkId(networkPassphrase),
    encodeAddressXdr(vaultContractId),
    encodeU64BE(nonce),
    encodeU64BE(deadline),
  ];
}

export function computeSweepDigest(params: {
  networkPassphrase: string;
  vaultContractId: string;
  nonce: bigint;
  deadline: bigint;
  asset: string;
  recipient: string;
  muxedId: bigint;
  amount: bigint;
}): Uint8Array {
  return sha256(
    concatBytes([
      ...buildEnvelope(
        params.networkPassphrase,
        params.vaultContractId,
        params.nonce,
        params.deadline,
      ),
      encodeAddressXdr(params.asset),
      encodeAddressXdr(params.recipient),
      encodeU64BE(params.muxedId),
      encodeI128BE(params.amount),
    ]),
  );
}

export function computeSweepSurplusDigest(params: {
  networkPassphrase: string;
  vaultContractId: string;
  nonce: bigint;
  deadline: bigint;
  asset: string;
  recipient: string;
  amount: bigint;
}): Uint8Array {
  return sha256(
    concatBytes([
      ...buildEnvelope(
        params.networkPassphrase,
        params.vaultContractId,
        params.nonce,
        params.deadline,
      ),
      encodeAddressXdr(params.asset),
      encodeAddressXdr(params.recipient),
      encodeI128BE(params.amount),
    ]),
  );
}

export function computeWhitelistDigest(params: {
  networkPassphrase: string;
  vaultContractId: string;
  nonce: bigint;
  deadline: bigint;
  recipient: string;
  allowed: boolean;
}): Uint8Array {
  return sha256(
    concatBytes([
      ...buildEnvelope(
        params.networkPassphrase,
        params.vaultContractId,
        params.nonce,
        params.deadline,
      ),
      encodeAddressXdr(params.recipient),
      new Uint8Array([params.allowed ? 1 : 0]),
    ]),
  );
}

export function computeAssetDigest(params: {
  networkPassphrase: string;
  vaultContractId: string;
  nonce: bigint;
  deadline: bigint;
  asset: string;
  allowed: boolean;
}): Uint8Array {
  return sha256(
    concatBytes([
      ...buildEnvelope(
        params.networkPassphrase,
        params.vaultContractId,
        params.nonce,
        params.deadline,
      ),
      encodeAddressXdr(params.asset),
      new Uint8Array([params.allowed ? 1 : 0]),
    ]),
  );
}

export function computePolicyDigest(params: {
  networkPassphrase: string;
  vaultContractId: string;
  nonce: bigint;
  deadline: bigint;
  newAdmin: string;
  newDailyLimit: bigint;
}): Uint8Array {
  return sha256(
    concatBytes([
      ...buildEnvelope(
        params.networkPassphrase,
        params.vaultContractId,
        params.nonce,
        params.deadline,
      ),
      encodeAddressXdr(params.newAdmin),
      encodeI128BE(params.newDailyLimit),
    ]),
  );
}

export function computeLockdownDigest(params: {
  networkPassphrase: string;
  vaultContractId: string;
  nonce: bigint;
  deadline: bigint;
  enabled: boolean;
}): Uint8Array {
  return sha256(
    concatBytes([
      ...buildEnvelope(
        params.networkPassphrase,
        params.vaultContractId,
        params.nonce,
        params.deadline,
      ),
      new Uint8Array([params.enabled ? 1 : 0]),
    ]),
  );
}

export function computeRotatePqDigest(params: {
  networkPassphrase: string;
  vaultContractId: string;
  nonce: bigint;
  deadline: bigint;
  newScheme: PqScheme;
  newPubkeyHash: Uint8Array;
}): Uint8Array {
  return sha256(
    concatBytes([
      ...buildEnvelope(
        params.networkPassphrase,
        params.vaultContractId,
        params.nonce,
        params.deadline,
      ),
      encodeU32BE(PQ_SCHEME_META[params.newScheme].code),
      params.newPubkeyHash,
    ]),
  );
}

/**
 * Signs a 32-byte canonical digest offline using standard NIST FIPS 204 ML-DSA with
 * explicit domain-separation `context`. Works identically in Node.js and browser.
 */
export function signPqProof(params: {
  keypair: PqKeypair;
  digest: Uint8Array;
  context: string;
  deadline: bigint;
}): PqProof {
  const impl = getSignerImpl(params.keypair.scheme);
  const ctxBytes = utf8.encode(params.context);
  const signature = impl.sign(params.digest, params.keypair.secretKey, {
    context: ctxBytes,
  });
  return {
    scheme: params.keypair.scheme,
    publicKey: params.keypair.publicKey,
    signature,
    deadline: params.deadline,
  };
}

/**
 * Local offline verification helper (useful for client-side pre-flight sanity checks).
 */
export function verifyPqProofOffline(
  proof: PqProof,
  digest: Uint8Array,
  context: string,
): boolean {
  const impl = getSignerImpl(proof.scheme);
  return impl.verify(proof.signature, digest, proof.publicKey, {
    context: utf8.encode(context),
  });
}

/**
 * Serializes a `PqProof` into the exact Soroban `ScVal::Map` expected by `BellVault`
 * (keys sorted alphabetically: deadline, public_key, scheme, signature).
 */
export function pqProofToScVal(proof: PqProof): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('deadline'),
      val: xdr.ScVal.scvU64(xdr.Uint64.fromString(proof.deadline.toString())),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('public_key'),
      val: xdr.ScVal.scvBytes(proof.publicKey),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('scheme'),
      val: xdr.ScVal.scvU32(PQ_SCHEME_META[proof.scheme].code),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('signature'),
      val: xdr.ScVal.scvBytes(proof.signature),
    }),
  ]);
}
