import { StrKey } from '@stellar/stellar-sdk';

export interface UnpackedRouteId {
  merchantId: number;
  invoiceSeq: number;
}

export interface DecodedMuxedContract {
  contractId: string;
  muxedId: bigint;
  merchantId: number;
  invoiceSeq: number;
}

/**
 * Packs `(merchantId: u32, invoiceSeq: u32)` into a deterministic 64-bit CAP-0084 muxed ID.
 * Mirrors `BellVault::pack_route_id` on-chain.
 */
export function packRouteId(merchantId: number, invoiceSeq: number): bigint {
  if (!Number.isInteger(merchantId) || merchantId < 0 || merchantId > 0xffffffff) {
    throw new RangeError(`merchantId must be u32 (0..4294967295), got ${merchantId}`);
  }
  if (!Number.isInteger(invoiceSeq) || invoiceSeq < 0 || invoiceSeq > 0xffffffff) {
    throw new RangeError(`invoiceSeq must be u32 (0..4294967295), got ${invoiceSeq}`);
  }
  return (BigInt(merchantId) << 32n) | BigInt(invoiceSeq);
}

/**
 * Unpacks a 64-bit CAP-0084 muxed ID into `(merchantId, invoiceSeq)`.
 */
export function unpackRouteId(muxedId: bigint): UnpackedRouteId {
  if (muxedId < 0n || muxedId > 0xffffffffffffffffn) {
    throw new RangeError(`muxedId must be u64, got ${muxedId}`);
  }
  return {
    merchantId: Number(muxedId >> 32n),
    invoiceSeq: Number(muxedId & 0xffffffffn),
  };
}

/**
 * Encodes a base Soroban contract ID (`C...`) and 64-bit ID into a Protocol 30 CAP-0084
 * muxed contract address (`W...` strkey, SEP-23 version byte 0xb0).
 */
export function encodeMuxedDepositAddress(vaultContractId: string, muxedId: bigint): string {
  if (!StrKey.isValidContract(vaultContractId)) {
    throw new Error(`Invalid C... contract ID: ${vaultContractId}`);
  }
  if (muxedId < 0n || muxedId > 0xffffffffffffffffn) {
    throw new RangeError(`muxedId must be unsigned 64-bit integer, got ${muxedId}`);
  }
  const rawContract = StrKey.decodeContract(vaultContractId);
  const payload = new Uint8Array(40);
  payload.set(rawContract, 0);
  new DataView(payload.buffer).setBigUint64(32, muxedId, false); // big-endian
  return StrKey.encodeMuxedContract(payload);
}

/**
 * Decodes a Protocol 30 CAP-0084 `W...` muxed contract address back into its
 * underlying `C...` contract ID and 64-bit `muxedId`.
 */
export function decodeMuxedDepositAddress(wAddress: string): DecodedMuxedContract {
  if (!StrKey.isValidMuxedContract(wAddress)) {
    throw new Error(`Invalid W... muxed contract address: ${wAddress}`);
  }
  const payload = StrKey.decodeMuxedContract(wAddress);
  const contractBytes = payload.slice(0, 32);
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const muxedId = view.getBigUint64(32, false);
  const contractId = StrKey.encodeContract(contractBytes);
  const { merchantId, invoiceSeq } = unpackRouteId(muxedId);
  return { contractId, muxedId, merchantId, invoiceSeq };
}

export function isValidMuxedDepositAddress(wAddress: string): boolean {
  return StrKey.isValidMuxedContract(wAddress);
}
