import {
  Address, Keypair, Networks, Operation, TransactionBuilder, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import {
  BellVaultClient, type PqScheme,
  generatePqKeypair, hexToBytes,
} from '@bellvault/sdk';
import { VERIFIED_PROOF } from './verifiedProof';
import { transactionUrl } from './ui';
import { fmtXlm, shortAddr } from './amounts';

export type Session = Awaited<ReturnType<typeof deployVault>>;
export interface LogEntry {
  kind: 'ok' | 'err' | 'info';
  title: string;
  detail: string;
  txUrl?: string;
  time: string;
}

const options = { fee: '100000', networkPassphrase: Networks.TESTNET };
const rpcUrl = 'https://soroban-testnet.stellar.org';

export async function deployVault(
  scheme: PqScheme, cap: bigint,
  report: (title: string, detail: string, url?: string) => void,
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
    if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
      throw new Error('Submission failed (' + sent.status + '). Check Stellar Testnet and retry.');
    }
    const receipt = await server.pollTransaction(sent.hash, {attempts: 40});
    if (receipt.status !== 'SUCCESS') {
      throw new Error('Transaction unconfirmed (' + receipt.status + '): ' + sent.hash);
    }
    return receipt;
  }

  // A single faucet request funds all participants, including distinct split recipients.
  report('Funding test accounts', 'Requesting test XLM from Friendbot.');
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

  report('Deploying contract', 'Creating an isolated BellVault instance.');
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

  const client = new BellVaultClient({rpcUrl, contractId});
  const xlmSac = client.nativeXlmSacId();
  const init = await client.init(admin, {
    admin: admin.publicKey(), pqScheme: scheme, pqPubkeyHash: pqKey.publicKeyHash,
    dailyEd25519Limit: cap, initialAsset: xlmSac, defaultTreasury: treasury,
  });
  report('Vault initialized', shortAddr(contractId) + ' · Daily hot-key limit ' + fmtXlm(cap), transactionUrl(init.hash));
  return {contractId, client, admin, customer, treasury, pqKey, xlmSac, recipients, startLedger: init.ledger};
}
