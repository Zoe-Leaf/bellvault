import {
  Address, Keypair, Networks, Operation, TransactionBuilder, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import {
  BellVaultClient, type PqScheme,
  encodeMuxedDepositAddress, generatePqKeypair, hexToBytes, packRouteId,
} from '@bellvault/sdk';
import { VERIFIED_PROOF } from './verifiedProof';
import { transactionUrl } from './ui';
import { fmtXlm, invoice, shortAddr } from './amounts';

export type Session = Awaited<ReturnType<typeof deployVault>>;
export type ActivityStatus = 'confirmed' | 'sim_rejected' | 'network_error' | 'sim_unexpected' | 'info';

export interface LogEntry {
  status: ActivityStatus;
  title: string;
  detail: string;
  txUrl?: string;
  time: string;
}

const options = { fee: '100000', networkPassphrase: Networks.TESTNET };
const rpcUrl = 'https://soroban-testnet.stellar.org';
export const SPLIT_INVOICE_ID = packRouteId(1, 1001);

export async function deployVault(
  scheme: PqScheme,
  cap: bigint,
  report: (title: string, detail: string, url?: string) => void,
  stageTotal = 3,
) {
  const server = new rpc.Server(rpcUrl, {timeout: 30_000});
  const admin = Keypair.random();
  const customer = Keypair.random();
  const treasury = Keypair.random().publicKey();
  const recipients = Array.from({length: 3}, () => Keypair.random().publicKey());
  const pqKey = generatePqKeypair(scheme);

  async function submit(tx: ReturnType<TransactionBuilder['build']>) {
    tx.sign(admin);
    const sent = await server.sendTransaction(tx);
    if (sent.status === 'ERROR') {
      throw new Error('Submission rejected by RPC. Check Stellar Testnet and retry.');
    }
    if (sent.status === 'TRY_AGAIN_LATER') {
      throw new Error('RPC is busy. Check the transaction before retrying: ' + sent.hash);
    }
    const receipt = await server.pollTransaction(sent.hash, {attempts: 40});
    if (receipt.status === 'NOT_FOUND') {
      throw new Error('Confirmation timed out. Check the transaction before retrying: ' + sent.hash);
    }
    if (receipt.status !== 'SUCCESS') {
      throw new Error('Transaction unconfirmed (' + receipt.status + '): ' + sent.hash);
    }
    return receipt;
  }

  // A single faucet request funds all participants, including distinct split recipients.
  report(`Step 1/${stageTotal} · Funding test accounts`, 'Requesting test XLM from Friendbot.');
  const account = await server.requestAirdrop(admin.publicKey());
  const funding = new TransactionBuilder(account, options);
  for (const destination of [customer.publicKey(), treasury, ...recipients]) {
    funding.addOperation(Operation.createAccount({destination, startingBalance: '100'}));
  }
  const funded = await submit(funding.setTimeout(60).build());
  report('Accounts funded', 'Customer, treasury and three split recipients.', transactionUrl(funded.txHash));

  async function deployOp(op: ReturnType<typeof Operation.createCustomContract>) {
    const source = await server.getAccount(admin.publicKey());
    const tx = new TransactionBuilder(source, options).addOperation(op).setTimeout(60).build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    return submit(rpc.assembleTransaction(tx, sim).build());
  }

  report(`Step 2/${stageTotal} · Deploying contract`, 'Creating an isolated BellVault instance on Testnet.');
  const wasmHash = hexToBytes(VERIFIED_PROOF.wasmHash);
  const code = await server.getLedgerEntries(
    // Restore the demo after a testnet reset by uploading the matching bundled artifact.
    xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({hash: wasmHash}),
    ),
  );
  if (!code.entries.length) {
    const response = await fetch(new URL('../../../artifacts/bellvault.wasm', import.meta.url));
    if (!response.ok) throw new Error('Unable to load the bundled contract.');
    const wasm = new Uint8Array(await response.arrayBuffer());
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', wasm));
    if (!digest.every((b,i) => b === wasmHash[i])) throw new Error('Bundled WASM hash mismatch.');
    const upload = await deployOp(Operation.uploadContractWasm({wasm}));
    report('WASM uploaded', VERIFIED_PROOF.wasmHash, transactionUrl(upload.txHash));
  }
  const deployed = await deployOp(Operation.createCustomContract({
    address: Address.fromString(admin.publicKey()), wasmHash,
    salt: crypto.getRandomValues(new Uint8Array(32)),
  }));
  if (!deployed.returnValue) throw new Error('Missing contract address.');
  const contractId = String(scValToNative(deployed.returnValue));
  report('Contract deployed', contractId, transactionUrl(deployed.txHash));

  report(`Step 3/${stageTotal} · Initializing vault`, 'Storing 32 B ML-DSA pubkey hash and hot-key cap.');
  const client = new BellVaultClient({rpcUrl, contractId});
  const xlmSac = client.nativeXlmSacId();
  const init = await client.init(admin, {
    admin: admin.publicKey(), pqScheme: scheme, pqPubkeyHash: pqKey.publicKeyHash,
    dailyEd25519Limit: cap, initialAsset: xlmSac, defaultTreasury: treasury,
  });
  report('Vault initialized', shortAddr(contractId) + ' · Daily hot-key limit ' + fmtXlm(cap), transactionUrl(init.hash));
  return {contractId, client, admin, customer, treasury, pqKey, xlmSac, recipients, startLedger: init.ledger};
}

export async function deployAndRunCheckout1001(
  scheme: PqScheme,
  cap: bigint,
  report: (title: string, detail: string, url?: string) => void,
) {
  const session = await deployVault(scheme, cap, report, 5);

  report('Step 4/5 · Registering invoice #1001', 'Configuring 96.5% / 2.5% / 1% exact auto-split route.');
  const reg = await session.client.registerRoute(session.admin, {
    muxedId: SPLIT_INVOICE_ID,
    asset: session.xlmSac,
    expectedAmount: invoice.amount,
    expiresAt: 0n,
    autoSplit: true,
    splits: session.recipients.map((recipient, index) => ({ recipient, bps: invoice.bps[index] })),
  });
  report('Split invoice #1001 registered', 'Merchant 1 · Invoice #1001 (0.1000003 XLM due)', transactionUrl(reg.hash));

  report('Step 5/5 · Executing #1001 three-way split', 'Customer offers 0.15 XLM; contract collects only 0.1000003 XLM.');
  const settled = await session.client.depositMuxed(session.customer, {
    toMuxedWAddress: encodeMuxedDepositAddress(session.contractId, SPLIT_INVOICE_ID),
    asset: session.xlmSac,
    amount: invoice.offered,
  });
  const [accepted, unpulled] = settled.retval;
  const splitUrl = transactionUrl(settled.hash);
  report(
    'Invoice #1001 settled on-chain',
    `${fmtXlm(accepted)} split across 3 recipients · ${fmtXlm(unpulled)} left untouched`,
    splitUrl,
  );

  return { session, splitUrl };
}
