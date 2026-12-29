import verificationData from '../../../artifacts/testnet-verification.json';

export interface BenchmarkRow {
  scheme: string;
  pkBytes: number;
  sigBytes: number;
  onChainKeyBytes: number;
  instructions: number | null;
  minResourceFeeStroops: number;
  xdrBase64Bytes: number;
  txHash: string;
  labUrl: string;
}

export interface VerificationArtifact {
  generatedAt: string;
  network: string;
  rpcUrl: string;
  contractId: string;
  contractLabUrl: string;
  wasmHash: string;
  wasmBytes: number;
  xlmSacId: string;
  transactions: Record<string, { hash: string; labUrl: string; wAddress?: string }>;
  benchmarks: BenchmarkRow[];
  finalAccountingSnapshot: {
    actualSacBalance: string;
    totalAccounted: string;
    unreconciledSurplus: string;
    unallocatedTotal: string;
    totalSwept: string;
  };
}

export const VERIFIED_PROOF = verificationData as VerificationArtifact;
