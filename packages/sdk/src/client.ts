import {
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { decodeContractError } from './errors.js';
import {
  PQ_SCHEME_META,
  type PqProof,
  type PqScheme,
  pqProofToScVal,
  pqSchemeFromCode,
} from './pq.js';

export interface SplitRuleInput {
  recipient: string;
  bps: number;
}

export interface VaultConfigView {
  admin: string;
  pqScheme: PqScheme;
  pqPubkeyHash: Uint8Array;
  dailyEd25519Limit: bigint;
  quantumLockdown: boolean;
  pqNonce: bigint;
  dailyWindowStart: bigint;
  dailySpent: bigint;
}

export interface AccountingSnapshotView {
  actualSacBalance: bigint;
  totalAccounted: bigint;
  unreconciledSurplus: bigint;
  unallocatedTotal: bigint;
  totalSwept: bigint;
}

export interface TxExecutionReceipt<T = unknown> {
  hash: string;
  ledger: number;
  retval: T;
  minResourceFee: string;
  instructions: number | null;
  readBytes: number | null;
  writeBytes: number | null;
  xdrBase64Bytes: number;
  labUrl: string;
}

export type SimulationOnlyResult =
  | {
      status: 'rejected';
      decodedError: string;
      rawError: string;
      matchedExpected: boolean;
      expectedPattern?: string;
    }
  | {
      status: 'unexpected_pass';
      instructions: number | null;
      minResourceFee: string;
      note: string;
    }
  | {
      status: 'network_error';
      message: string;
    };

export function classifySimulationOutcome(
  sim: rpc.Api.SimulateTransactionResponse,
  expectedErrorSubstring?: string,
): SimulationOnlyResult {
  if (rpc.Api.isSimulationError(sim)) {
    const decodedError = decodeContractError(sim.error);
    const matchedExpected = expectedErrorSubstring
      ? decodedError.includes(expectedErrorSubstring) || sim.error.includes(expectedErrorSubstring)
      : true;
    return {
      status: 'rejected',
      decodedError,
      rawError: sim.error,
      matchedExpected,
      expectedPattern: expectedErrorSubstring,
    };
  }
  const resources = extractSimResources(sim);
  return {
    status: 'unexpected_pass',
    instructions: resources.instructions,
    minResourceFee: sim.minResourceFee,
    note: 'RPC simulation succeeded — transaction was NOT signed or submitted.',
  };
}

// Stellar Lab encodes its network selection and form fields using JSURL-style escapes.
function labNetwork(network: 'testnet' | 'mainnet') {
  const test = network === 'testnet';
  const suffix = test ? '-testnet' : '';
  const passphrase = encodeURIComponent(test ? Networks.TESTNET : Networks.PUBLIC).replace('%3B', '/;');
  return `network$id=${network}&label=${test ? 'Testnet' : 'Mainnet'}` +
    `&horizonUrl=https:////horizon${suffix}.stellar.org&rpcUrl=https:////soroban${suffix}.stellar.org` +
    `&passphrase=${passphrase};`;
}

export function buildStellarLabTxUrl(txHash: string, network: 'testnet' | 'mainnet' = 'testnet'): string {
  return `https://lab.stellar.org/endpoints/horizon/transactions/single?$=${labNetwork(network)}&endpoints$params$transaction=${encodeURIComponent(txHash)};;`;
}

export function buildStellarLabContractUrl(contractId: string, network: 'testnet' | 'mainnet' = 'testnet'): string {
  return `https://lab.stellar.org/smart-contracts/contract-explorer?$=${labNetwork(network)}&smartContracts$explorer$contractId=${encodeURIComponent(contractId)};;`;
}

function extractSimResources(sim: rpc.Api.SimulateTransactionSuccessResponse): {
  instructions: number | null;
  readBytes: number | null;
  writeBytes: number | null;
} {
  try {
    const td = sim.transactionData;
    const built =
      typeof td?.build === 'function'
        ? (td.build() as unknown as { resources?: Record<string, unknown> | (() => Record<string, unknown>) })
        : (td as unknown as { resources?: Record<string, unknown> | (() => Record<string, unknown>) });
    const res =
      typeof built?.resources === 'function' ? built.resources() : built?.resources;
    if (!res) return { instructions: null, readBytes: null, writeBytes: null };
    const readNum = (field: unknown): number | null => {
      if (typeof field === 'function') return Number((field as () => unknown)());
      if (typeof field === 'number' || typeof field === 'bigint') return Number(field);
      return null;
    };
    return {
      instructions: readNum(res.instructions),
      readBytes: readNum(res.diskReadBytes ?? res.readBytes),
      writeBytes: readNum(res.writeBytes),
    };
  } catch {
    return { instructions: null, readBytes: null, writeBytes: null };
  }
}

function splitRuleToScVal(rule: SplitRuleInput): xdr.ScVal {
  // Alphabetical order: bps, recipient
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('bps'),
      val: xdr.ScVal.scvU32(rule.bps),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('recipient'),
      val: Address.fromString(rule.recipient).toScVal(),
    }),
  ]);
}

export class BellVaultClient {
  public readonly server: rpc.Server;
  public readonly contractId: string;
  public readonly networkPassphrase: string;
  public readonly networkName: 'testnet' | 'mainnet';
  private readonly contract: Contract;

  constructor(params: {
    rpcUrl?: string;
    contractId: string;
    networkPassphrase?: string;
  }) {
    this.server = new rpc.Server(params.rpcUrl ?? 'https://soroban-testnet.stellar.org', {timeout: 30_000});
    this.contractId = params.contractId;
    this.networkPassphrase = params.networkPassphrase ?? Networks.TESTNET;
    this.networkName = this.networkPassphrase === Networks.PUBLIC ? 'mainnet' : 'testnet';
    this.contract = new Contract(params.contractId);
  }

  public nativeXlmSacId(): string {
    return Asset.native().contractId(this.networkPassphrase);
  }

  private async simulateRead<T>(
    sourcePublicKey: string,
    method: string,
    args: xdr.ScVal[],
  ): Promise<T> {
    const account = await this.server.getAccount(sourcePublicKey);
    const tx = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(decodeContractError(sim.error));
    }
    if (!sim.result?.retval) {
      return undefined as T;
    }
    return scValToNative(sim.result.retval) as T;
  }

  /**
   * Pure simulation-only path for authorization and negative-path checks.
   * Never signs, never submits, and never mutates on-chain vault state even if
   * a check unexpectedly passes RPC simulation.
   */
  public async simulateOnly(
    sourcePublicKey: string,
    method: string,
    args: xdr.ScVal[],
    expectedErrorSubstring?: string,
  ): Promise<SimulationOnlyResult> {
    try {
      const account = await this.server.getAccount(sourcePublicKey);
      const tx = new TransactionBuilder(account, {
        fee: '100000',
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(this.contract.call(method, ...args))
        .setTimeout(30)
        .build();
      const sim = await this.server.simulateTransaction(tx);
      return classifySimulationOutcome(sim, expectedErrorSubstring);
    } catch (err) {
      return {
        status: 'network_error',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public simulateOperationalSweep(
    sourcePublicKey: string,
    params: {
      asset: string;
      recipient: string;
      muxedId: bigint;
      amount: bigint;
    },
    expectedErrorSubstring?: string,
  ): Promise<SimulationOnlyResult> {
    return this.simulateOnly(
      sourcePublicKey,
      'sweep_operational',
      [
        Address.fromString(params.asset).toScVal(),
        Address.fromString(params.recipient).toScVal(),
        xdr.ScVal.scvU64(xdr.Uint64.fromString(params.muxedId.toString())),
        nativeToScVal(params.amount, { type: 'i128' }),
      ],
      expectedErrorSubstring,
    );
  }

  public simulatePostQuantumSweep(
    sourcePublicKey: string,
    params: {
      asset: string;
      recipient: string;
      muxedId: bigint;
      amount: bigint;
      proof: PqProof;
    },
    expectedErrorSubstring?: string,
  ): Promise<SimulationOnlyResult> {
    return this.simulateOnly(
      sourcePublicKey,
      'sweep_post_quantum',
      [
        Address.fromString(params.asset).toScVal(),
        Address.fromString(params.recipient).toScVal(),
        xdr.ScVal.scvU64(xdr.Uint64.fromString(params.muxedId.toString())),
        nativeToScVal(params.amount, { type: 'i128' }),
        pqProofToScVal(params.proof),
      ],
      expectedErrorSubstring,
    );
  }

  public async invokeWrite<T = unknown>(
    signer: Keypair,
    targetContractId: string,
    method: string,
    args: xdr.ScVal[],
  ): Promise<TxExecutionReceipt<T>> {
    const account = await this.server.getAccount(signer.publicKey());
    const target = targetContractId === this.contractId ? this.contract : new Contract(targetContractId);
    const tx = new TransactionBuilder(account, {
      fee: '100000',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(target.call(method, ...args))
      .setTimeout(60)
      .build();

    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(decodeContractError(sim.error));
    }

    const resources = extractSimResources(sim);
    const prepared = rpc.assembleTransaction(tx, sim).build();
    prepared.sign(signer);
    const xdrBase64Bytes = prepared.toXDR().length;

    const sent = await this.server.sendTransaction(prepared);
    if (sent.status === 'ERROR') {
      throw new Error(`sendTransaction rejected (${method}): ${JSON.stringify(sent.errorResult)}`);
    }

    if (sent.status === 'TRY_AGAIN_LATER') {
      throw new Error('RPC is busy. Check the transaction before retrying: ' + sent.hash);
    }
    const polled = await this.server.pollTransaction(sent.hash, { attempts: 40 });
    if (polled.status === 'NOT_FOUND') {
      throw new Error('Confirmation timed out. Check the transaction before retrying: ' + sent.hash);
    }
    if (polled.status !== 'SUCCESS') {
      throw new Error(`Transaction failed (${polled.status}) for ${method}: ${sent.hash}`);
    }

    const retval = polled.returnValue ? (scValToNative(polled.returnValue) as T) : (undefined as T);
    return {
      hash: sent.hash,
      ledger: polled.ledger,
      retval,
      minResourceFee: sim.minResourceFee,
      instructions: resources.instructions,
      readBytes: resources.readBytes,
      writeBytes: resources.writeBytes,
      xdrBase64Bytes,
      labUrl: buildStellarLabTxUrl(sent.hash, this.networkName),
    };
  }

  // ---------------------------------------------------------------------------
  // Write Methods
  // ---------------------------------------------------------------------------

  public init(
    signer: Keypair,
    params: {
      admin: string;
      pqScheme: PqScheme;
      pqPubkeyHash: Uint8Array;
      dailyEd25519Limit: bigint;
      initialAsset: string;
      defaultTreasury: string;
    },
  ): Promise<TxExecutionReceipt<void>> {
    return this.invokeWrite<void>(signer, this.contractId, 'init', [
      Address.fromString(params.admin).toScVal(),
      xdr.ScVal.scvU32(PQ_SCHEME_META[params.pqScheme].code),
      xdr.ScVal.scvBytes(params.pqPubkeyHash),
      nativeToScVal(params.dailyEd25519Limit, { type: 'i128' }),
      Address.fromString(params.initialAsset).toScVal(),
      Address.fromString(params.defaultTreasury).toScVal(),
    ]);
  }

  public registerRoute(
    adminSigner: Keypair,
    params: {
      muxedId: bigint;
      asset: string;
      expectedAmount: bigint;
      expiresAt: bigint;
      autoSplit: boolean;
      splits: SplitRuleInput[];
    },
  ): Promise<TxExecutionReceipt<void>> {
    return this.invokeWrite<void>(adminSigner, this.contractId, 'register_route', [
      xdr.ScVal.scvU64(xdr.Uint64.fromString(params.muxedId.toString())),
      Address.fromString(params.asset).toScVal(),
      nativeToScVal(params.expectedAmount, { type: 'i128' }),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(params.expiresAt.toString())),
      xdr.ScVal.scvBool(params.autoSplit),
      xdr.ScVal.scvVec(params.splits.map(splitRuleToScVal)),
    ]);
  }

  public depositMuxed(
    customerSigner: Keypair,
    params: {
      toMuxedWAddress: string;
      asset: string;
      amount: bigint;
    },
  ): Promise<TxExecutionReceipt<[bigint, bigint]>> {
    return this.invokeWrite<[bigint, bigint]>(customerSigner, this.contractId, 'deposit_muxed', [
      Address.fromString(customerSigner.publicKey()).toScVal(),
      Address.fromString(params.toMuxedWAddress).toScVal(),
      Address.fromString(params.asset).toScVal(),
      nativeToScVal(params.amount, { type: 'i128' }),
    ]);
  }

  /**
   * Sends a standard passive SAC `transfer(from, W..., amount)` directly to a Protocol 30
   * `W...` muxed contract address — identical to what external wallets & exchanges perform.
   */
  public sendPassiveSacTransfer(
    customerSigner: Keypair,
    params: {
      assetContractId: string;
      toMuxedWAddress: string;
      amount: bigint;
    },
  ): Promise<TxExecutionReceipt<void>> {
    return this.invokeWrite<void>(customerSigner, params.assetContractId, 'transfer', [
      Address.fromString(customerSigner.publicKey()).toScVal(),
      Address.fromString(params.toMuxedWAddress).toScVal(),
      nativeToScVal(params.amount, { type: 'i128' }),
    ]);
  }

  public reconcilePassiveDeposit(
    adminSigner: Keypair,
    params: {
      asset: string;
      muxedId: bigint;
      amount: bigint;
      txRef: Uint8Array;
    },
  ): Promise<TxExecutionReceipt<boolean>> {
    return this.invokeWrite<boolean>(adminSigner, this.contractId, 'reconcile_passive_deposit', [
      Address.fromString(params.asset).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(params.muxedId.toString())),
      nativeToScVal(params.amount, { type: 'i128' }),
      xdr.ScVal.scvBytes(params.txRef),
    ]);
  }

  public refundUnallocated(
    adminSigner: Keypair,
    params: {
      asset: string;
      muxedId: bigint;
      refundTo: string;
      amount: bigint;
    },
  ): Promise<TxExecutionReceipt<void>> {
    return this.invokeWrite<void>(adminSigner, this.contractId, 'refund_unallocated', [
      Address.fromString(params.asset).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(params.muxedId.toString())),
      Address.fromString(params.refundTo).toScVal(),
      nativeToScVal(params.amount, { type: 'i128' }),
    ]);
  }

  public sweepOperational(
    adminSigner: Keypair,
    params: {
      asset: string;
      recipient: string;
      muxedId: bigint;
      amount: bigint;
    },
  ): Promise<TxExecutionReceipt<void>> {
    return this.invokeWrite<void>(adminSigner, this.contractId, 'sweep_operational', [
      Address.fromString(params.asset).toScVal(),
      Address.fromString(params.recipient).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(params.muxedId.toString())),
      nativeToScVal(params.amount, { type: 'i128' }),
    ]);
  }

  public engageEmergencyLockdown(adminSigner: Keypair): Promise<TxExecutionReceipt<void>> {
    return this.invokeWrite<void>(adminSigner, this.contractId, 'engage_emergency_lockdown', []);
  }

  public sweepPostQuantum(
    txFeePayer: Keypair,
    params: {
      asset: string;
      recipient: string;
      muxedId: bigint;
      amount: bigint;
      proof: PqProof;
    },
  ): Promise<TxExecutionReceipt<void>> {
    return this.invokeWrite<void>(txFeePayer, this.contractId, 'sweep_post_quantum', [
      Address.fromString(params.asset).toScVal(),
      Address.fromString(params.recipient).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(params.muxedId.toString())),
      nativeToScVal(params.amount, { type: 'i128' }),
      pqProofToScVal(params.proof),
    ]);
  }

  public setQuantumLockdownPq(
    txFeePayer: Keypair,
    params: {
      enabled: boolean;
      proof: PqProof;
    },
  ): Promise<TxExecutionReceipt<void>> {
    return this.invokeWrite<void>(txFeePayer, this.contractId, 'set_quantum_lockdown_pq', [
      xdr.ScVal.scvBool(params.enabled),
      pqProofToScVal(params.proof),
    ]);
  }

  public setRecipientWhitelistPq(
    txFeePayer: Keypair,
    params: {
      recipient: string;
      allowed: boolean;
      proof: PqProof;
    },
  ): Promise<TxExecutionReceipt<void>> {
    return this.invokeWrite<void>(txFeePayer, this.contractId, 'set_recipient_whitelist_pq', [
      Address.fromString(params.recipient).toScVal(),
      xdr.ScVal.scvBool(params.allowed),
      pqProofToScVal(params.proof),
    ]);
  }

  public rotatePqKeyPq(
    txFeePayer: Keypair,
    params: {
      newScheme: PqScheme;
      newPubkeyHash: Uint8Array;
      proof: PqProof;
    },
  ): Promise<TxExecutionReceipt<void>> {
    return this.invokeWrite<void>(txFeePayer, this.contractId, 'rotate_pq_key_pq', [
      xdr.ScVal.scvU32(PQ_SCHEME_META[params.newScheme].code),
      xdr.ScVal.scvBytes(params.newPubkeyHash),
      pqProofToScVal(params.proof),
    ]);
  }

  // ---------------------------------------------------------------------------
  // Read-Only Queries
  // ---------------------------------------------------------------------------

  public async getConfig(sourcePublicKey: string): Promise<VaultConfigView> {
    const raw = await this.simulateRead<Record<string, unknown>>(sourcePublicKey, 'get_config', []);
    return {
      admin: String(raw.admin),
      pqScheme: pqSchemeFromCode(Number(raw.pq_scheme)),
      pqPubkeyHash: new Uint8Array(raw.pq_pubkey_hash as Uint8Array),
      dailyEd25519Limit: BigInt(raw.daily_ed25519_limit as string | number | bigint),
      quantumLockdown: Boolean(raw.quantum_lockdown),
      pqNonce: BigInt(raw.pq_nonce as string | number | bigint),
      dailyWindowStart: BigInt(raw.daily_window_start as string | number | bigint),
      dailySpent: BigInt(raw.daily_spent as string | number | bigint),
    };
  }

  public async getAccountingSnapshot(
    sourcePublicKey: string,
    asset: string,
  ): Promise<AccountingSnapshotView> {
    const raw = await this.simulateRead<Record<string, unknown>>(
      sourcePublicKey,
      'get_accounting_snapshot',
      [Address.fromString(asset).toScVal()],
    );
    return {
      actualSacBalance: BigInt(raw.actual_sac_balance as string | number | bigint),
      totalAccounted: BigInt(raw.total_accounted as string | number | bigint),
      unreconciledSurplus: BigInt(raw.unreconciled_surplus as string | number | bigint),
      unallocatedTotal: BigInt(raw.unallocated_total as string | number | bigint),
      totalSwept: BigInt(raw.total_swept as string | number | bigint),
    };
  }

  public getSubBalance(sourcePublicKey: string, muxedId: bigint, asset: string): Promise<bigint> {
    return this.simulateRead<bigint>(sourcePublicKey, 'get_sub_balance', [
      xdr.ScVal.scvU64(xdr.Uint64.fromString(muxedId.toString())),
      Address.fromString(asset).toScVal(),
    ]);
  }

  public getUnallocatedBalance(
    sourcePublicKey: string,
    muxedId: bigint,
    asset: string,
  ): Promise<bigint> {
    return this.simulateRead<bigint>(sourcePublicKey, 'get_unallocated_balance', [
      xdr.ScVal.scvU64(xdr.Uint64.fromString(muxedId.toString())),
      Address.fromString(asset).toScVal(),
    ]);
  }

  public isTxReconciled(sourcePublicKey: string, txRef: Uint8Array): Promise<boolean> {
    return this.simulateRead<boolean>(sourcePublicKey, 'is_tx_reconciled', [
      xdr.ScVal.scvBytes(txRef),
    ]);
  }

  public digestSweepOnChain(
    sourcePublicKey: string,
    params: {
      nonce: bigint;
      deadline: bigint;
      asset: string;
      recipient: string;
      muxedId: bigint;
      amount: bigint;
    },
  ): Promise<Uint8Array> {
    return this.simulateRead<Uint8Array>(sourcePublicKey, 'digest_sweep', [
      xdr.ScVal.scvU64(xdr.Uint64.fromString(params.nonce.toString())),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(params.deadline.toString())),
      Address.fromString(params.asset).toScVal(),
      Address.fromString(params.recipient).toScVal(),
      xdr.ScVal.scvU64(xdr.Uint64.fromString(params.muxedId.toString())),
      nativeToScVal(params.amount, { type: 'i128' }),
    ]);
  }
}
