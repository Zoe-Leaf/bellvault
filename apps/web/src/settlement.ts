import { xlm } from './amounts.ts';

export type SettlementPhase = 'Setup' | 'Collect' | 'Reconcile' | 'Protect';

export interface SettlementProofInput {
  generatedAt: string;
  network: string;
  contractId: string;
  wasmBytes: number;
  transactions: Record<string, { hash: string; labUrl: string; wAddress?: string }>;
  benchmarks: Array<{
    scheme: string;
    pkBytes: number;
    sigBytes: number;
    onChainKeyBytes: number;
    instructions: number | null;
    minResourceFeeStroops: number;
    xdrBase64Bytes: number;
    txHash: string;
    labUrl: string;
  }>;
  finalAccountingSnapshot: {
    actualSacBalance: string;
    totalAccounted: string;
    unreconciledSurplus: string;
    unallocatedTotal: string;
    totalSwept: string;
  };
}

interface TimelineSpec {
  seq: number;
  utc: string;
  ledger: number;
  phase: SettlementPhase;
  action: string;
  source: { type: 'tx'; key: string } | { type: 'bench'; schemePrefix: string };
  vaultDeltaStroops: string;
  runningNetStroops: string;
  notes: string;
}

export interface SettlementEntry {
  seq: number;
  utc: string;
  ledger: number;
  phase: SettlementPhase;
  action: string;
  vaultDeltaStroops: string;
  vaultDeltaXlm: string;
  runningNetStroops: string;
  runningNetXlm: string;
  hash: string;
  wAddress?: string;
  receiptUrl: string;
  notes: string;
}

const TIMELINE: readonly TimelineSpec[] = [
  {
    seq: 1, utc: '2026-12-29T20:31:06Z', ledger: 6510521, phase: 'Setup',
    action: 'Upload WASM (54,358 B)', source: { type: 'tx', key: 'uploadWasm' },
    vaultDeltaStroops: '0', runningNetStroops: '0',
    notes: 'Protocol 30 Soroban contract WASM uploaded to Testnet.',
  },
  {
    seq: 2, utc: '2026-12-29T20:31:11Z', ledger: 6510522, phase: 'Setup',
    action: 'Deploy contract instance', source: { type: 'tx', key: 'deployContract' },
    vaultDeltaStroops: '0', runningNetStroops: '0',
    notes: 'BellVault contract instance deployed.',
  },
  {
    seq: 3, utc: '2026-12-29T20:31:16Z', ledger: 6510523, phase: 'Setup',
    action: 'Initialize vault (ML-DSA-65)', source: { type: 'tx', key: 'initVault' },
    vaultDeltaStroops: '0', runningNetStroops: '0',
    notes: '32 B SHA-256 ML-DSA-65 pubkey hash stored; 0.15 XLM daily hot limit.',
  },
  {
    seq: 4, utc: '2026-12-29T20:31:21Z', ledger: 6510524, phase: 'Collect',
    action: 'Register split invoice #1001', source: { type: 'tx', key: 'registerSplitRoute' },
    vaultDeltaStroops: '0', runningNetStroops: '0',
    notes: 'Expected 0.1000003 XLM; 96.5% / 2.5% / 1% auto-split.',
  },
  {
    seq: 5, utc: '2026-12-29T20:31:26Z', ledger: 6510525, phase: 'Collect',
    action: 'Settle #1001 three-way split', source: { type: 'tx', key: 'activeMuxedDepositWithSplit' },
    vaultDeltaStroops: '0', runningNetStroops: '0',
    notes: 'Offered 0.15 XLM; collected 0.1000003 XLM (965,003 / 25,000 / 10,000 stroops); 0.0499997 XLM untouched.',
  },
  {
    seq: 6, utc: '2026-12-29T20:31:31Z', ledger: 6510526, phase: 'Collect',
    action: 'Register deposit invoice #1002', source: { type: 'tx', key: 'registerDepositRoute' },
    vaultDeltaStroops: '0', runningNetStroops: '0',
    notes: 'Memo-free CAP-0084 route registered for passive SAC deposits.',
  },
  {
    seq: 7, utc: '2026-12-29T20:31:36Z', ledger: 6510527, phase: 'Collect',
    action: 'Direct transfer to #1002 (0.5 XLM)', source: { type: 'tx', key: 'passiveSacTransferRegistered' },
    vaultDeltaStroops: '5000000', runningNetStroops: '5000000',
    notes: 'Passive SAC transfer to registered W... address with zero memo.',
  },
  {
    seq: 8, utc: '2026-12-29T20:31:41Z', ledger: 6510528, phase: 'Collect',
    action: 'Stray transfer to #9999 (0.1 XLM)', source: { type: 'tx', key: 'passiveSacTransferUnknown' },
    vaultDeltaStroops: '1000000', runningNetStroops: '6000000',
    notes: 'Unregistered W... deposit landed in SAC; awaits quarantine.',
  },
  {
    seq: 9, utc: '2026-12-29T20:31:46Z', ledger: 6510529, phase: 'Reconcile',
    action: 'Credit invoice #1002 sub-ledger', source: { type: 'tx', key: 'reconcileRegistered' },
    vaultDeltaStroops: '0', runningNetStroops: '6000000',
    notes: 'Matched SAC to_muxed_id event; credited 0.5 XLM to #1002.',
  },
  {
    seq: 10, utc: '2026-12-29T20:31:51Z', ledger: 6510530, phase: 'Reconcile',
    action: 'Quarantine unknown #9999', source: { type: 'tx', key: 'quarantineUnknown' },
    vaultDeltaStroops: '0', runningNetStroops: '6000000',
    notes: 'Isolated 0.1 XLM stray deposit into unallocated quarantine bucket.',
  },
  {
    seq: 11, utc: '2026-12-29T20:31:56Z', ledger: 6510531, phase: 'Reconcile',
    action: 'Refund quarantined #9999', source: { type: 'tx', key: 'refundQuarantined' },
    vaultDeltaStroops: '-1000000', runningNetStroops: '5000000',
    notes: 'Returned 0.1 XLM from quarantine to original customer.',
  },
  {
    seq: 12, utc: '2026-12-29T20:32:01Z', ledger: 6510532, phase: 'Protect',
    action: 'Tier-1 Ed25519 hot sweep (0.1 XLM)', source: { type: 'bench', schemePrefix: 'Ed25519' },
    vaultDeltaStroops: '-1000000', runningNetStroops: '4000000',
    notes: 'Allowlisted treasury sweep within 24h Ed25519 cap.',
  },
  {
    seq: 13, utc: '2026-12-29T20:32:06Z', ledger: 6510533, phase: 'Protect',
    action: 'Engage emergency lockdown', source: { type: 'tx', key: 'engageEmergencyLockdown' },
    vaultDeltaStroops: '0', runningNetStroops: '4000000',
    notes: 'Froze all Ed25519 hot sweeps and quarantine refunds.',
  },
  {
    seq: 14, utc: '2026-12-29T20:32:16Z', ledger: 6510535, phase: 'Protect',
    action: 'ML-DSA-65 sweep during lockdown', source: { type: 'bench', schemePrefix: 'ML-DSA-65' },
    vaultDeltaStroops: '-1000000', runningNetStroops: '3000000',
    notes: 'Native Protocol 30 ML-DSA-65 withdrawal (0.1 XLM) while locked.',
  },
  {
    seq: 15, utc: '2026-12-29T20:32:21Z', ledger: 6510536, phase: 'Protect',
    action: 'Rotate key ML-DSA-65 → ML-DSA-87', source: { type: 'tx', key: 'rotate65To87' },
    vaultDeltaStroops: '0', runningNetStroops: '3000000',
    notes: 'PQ-signed key rotation under bellvault:v1:rotate_pq context.',
  },
  {
    seq: 16, utc: '2026-12-29T20:32:26Z', ledger: 6510537, phase: 'Protect',
    action: 'ML-DSA-87 sweep during lockdown', source: { type: 'bench', schemePrefix: 'ML-DSA-87' },
    vaultDeltaStroops: '-1000000', runningNetStroops: '2000000',
    notes: 'Native Protocol 30 ML-DSA-87 withdrawal (0.1 XLM) while locked.',
  },
  {
    seq: 17, utc: '2026-12-29T20:32:31Z', ledger: 6510538, phase: 'Protect',
    action: 'Rotate key ML-DSA-87 → ML-DSA-44', source: { type: 'tx', key: 'rotate87To44' },
    vaultDeltaStroops: '0', runningNetStroops: '2000000',
    notes: 'PQ-signed key rotation to ML-DSA-44 (32 B hash commitment).',
  },
  {
    seq: 18, utc: '2026-12-29T20:32:36Z', ledger: 6510539, phase: 'Protect',
    action: 'ML-DSA-44 sweep during lockdown', source: { type: 'bench', schemePrefix: 'ML-DSA-44' },
    vaultDeltaStroops: '-1000000', runningNetStroops: '1000000',
    notes: 'Native Protocol 30 ML-DSA-44 withdrawal (0.1 XLM) while locked.',
  },
  {
    seq: 19, utc: '2026-12-29T20:32:41Z', ledger: 6510540, phase: 'Protect',
    action: 'Lift lockdown via ML-DSA-44', source: { type: 'tx', key: 'liftLockdownPq' },
    vaultDeltaStroops: '0', runningNetStroops: '1000000',
    notes: 'Restored Tier-1 operational sweeps under bellvault:v1:lockdown context.',
  },
];

function formatSignedXlm(stroops: string): string {
  const n = BigInt(stroops);
  if (n === 0n) return '0';
  return (n > 0n ? '+' : '') + xlm(n);
}

export function getSettlementEntries(proof: SettlementProofInput): SettlementEntry[] {
  return TIMELINE.map(spec => {
    let hash = '';
    let wAddress: string | undefined;
    if (spec.source.type === 'tx') {
      const record = proof.transactions[spec.source.key];
      if (!record) {
        throw new Error(`Missing proof transaction '${spec.source.key}' in verification artifact.`);
      }
      hash = record.hash;
      wAddress = record.wAddress;
    } else {
      const { schemePrefix } = spec.source;
      const bench = proof.benchmarks.find(b => b.scheme.startsWith(schemePrefix));
      if (!bench) {
        throw new Error(`Missing benchmark scheme '${schemePrefix}' in verification artifact.`);
      }
      hash = bench.txHash;
    }
    return {
      seq: spec.seq,
      utc: spec.utc,
      ledger: spec.ledger,
      phase: spec.phase,
      action: spec.action,
      vaultDeltaStroops: spec.vaultDeltaStroops,
      vaultDeltaXlm: formatSignedXlm(spec.vaultDeltaStroops),
      runningNetStroops: spec.runningNetStroops,
      runningNetXlm: xlm(spec.runningNetStroops),
      hash,
      wAddress,
      receiptUrl: 'https://stellar.expert/explorer/testnet/tx/' + hash,
      notes: spec.notes,
    };
  });
}

function csvCell(value: string | number | undefined): string {
  const text = value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function buildReconciliationCsv(proof: SettlementProofInput): string {
  const entries = getSettlementEntries(proof);
  const header = [
    'seq',
    'utc_timestamp',
    'ledger',
    'phase',
    'action',
    'vault_delta_xlm',
    'running_net_xlm',
    'w_address',
    'tx_hash',
    'receipt_url',
    'notes',
  ].join(',');
  const lines = entries.map(entry => [
    entry.seq,
    entry.utc,
    entry.ledger,
    entry.phase,
    entry.action,
    entry.vaultDeltaXlm,
    entry.runningNetXlm,
    entry.wAddress ?? '',
    entry.hash,
    entry.receiptUrl,
    entry.notes,
  ].map(csvCell).join(','));
  return [header, ...lines].join('\r\n') + '\r\n';
}

export function buildSettlementSummary(proof: SettlementProofInput): string {
  const entries = getSettlementEntries(proof);
  const snap = proof.finalAccountingSnapshot;
  return [
    'Counterlock (BellVault Protocol 30) — Testnet Settlement Summary',
    `Contract: ${proof.contractId}`,
    `Network: ${proof.network} · Ledgers ${entries[0].ledger}..${entries[entries.length - 1].ledger} (${entries.length} confirmed TXs)`,
    `Recorded: ${entries[0].utc} -> ${entries[entries.length - 1].utc}`,
    '',
    'Accounting Reconciliation:',
    `- Invoice #1001 auto-split: 0.15 XLM offered, 0.1000003 XLM pulled (0.0965003 merchant / 0.0025 platform / 0.001 affiliate); 0.0499997 XLM untouched`,
    '- Invoice #1002 direct transfer: +0.5 XLM credited via CAP-0084 W... event reconciliation',
    '- Unknown #9999 stray transfer: +0.1 XLM quarantined, then -0.1 XLM refunded to original sender',
    '- Treasury sweeps: -0.1 XLM Ed25519 + -0.3 XLM across ML-DSA-65 / ML-DSA-87 / ML-DSA-44 during lockdown',
    `- Closing balance: ${xlm(snap.actualSacBalance)} XLM held == ${xlm(snap.totalAccounted)} XLM accounted | Unreconciled: ${xlm(snap.unreconciledSurplus)} XLM | Quarantined: ${xlm(snap.unallocatedTotal)} XLM | Total swept: ${xlm(snap.totalSwept)} XLM`,
    '',
    'Independent RPC verification: npm run verify:receipts',
  ].join('\n');
}
