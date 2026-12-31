import { useState } from 'react';
import {
  ArrowRight, ArrowUpRight, Box, CheckCircle2,
  History, Layers3, LockKeyhole, Network, RotateCw, ShieldCheck, Store, Users,
  Wallet, Landmark, ShieldAlert, ListChecks, type LucideIcon,
} from 'lucide-react';
import { VERIFIED_PROOF as proof } from './verifiedProof';
import { fmtXlm, invoice, shortAddr, splitInvoice, xlm } from './amounts';
import { CopyAddress, LabLink, transactionUrl } from './ui';
import { VaultGraphic } from './VaultGraphic';

const tx = proof.transactions;
const shares = splitInvoice(invoice.amount);
const sample = proof.benchmarks.find(row => row.scheme.startsWith('ML-DSA-65'))!;

const flows = [
  {
    label: 'Auto-split', source: 'Customer', amount: invoice.offered, invoice: 'Invoice #1001',
    evidence: tx.activeMuxedDepositWithSplit, icon: ShieldCheck,
    note: `Only ${fmtXlm(invoice.amount)} collected. ${fmtXlm(invoice.offered - invoice.amount)} stayed with the customer.`,
    outputs: [
      { name: 'Merchant', icon: Store, detail: '96.5%', value: shares[0] },
      { name: 'Platform', icon: Layers3, detail: '2.5%', value: shares[1] },
      { name: 'Affiliate', icon: Users, detail: '1%', value: shares[2] },
    ],
  },
  {
    label: 'Direct deposit', source: 'Customer', amount: 5_000_000n, invoice: 'Invoice #1002',
    evidence: tx.passiveSacTransferRegistered, icon: ListChecks,
    note: 'No memo needed. The operator matched the transfer event to invoice #1002 and credited the vault ledger.',
    outputs: [{ name: 'Vault ledger', icon: Landmark, detail: 'Reconciled', value: 5_000_000n }],
  },
  {
    label: 'Quarantine', source: 'Customer', amount: 1_000_000n, invoice: 'Unknown #9999',
    evidence: tx.passiveSacTransferUnknown, icon: ShieldAlert,
    note: 'The operator isolated this unregistered payment during reconciliation, then returned it to the sender.',
    outputs: [{ name: 'Quarantine', icon: ShieldAlert, detail: 'Refunded', value: 1_000_000n }],
  },
];

const threatScenarios = [
  {
    id: 'whitelist',
    label: 'Drain to attacker',
    code: 'RecipientNotWhitelisted',
    title: 'Blocked by PQ-governed allowlist',
    detail: 'A compromised hot admin key tries to sweep vault funds to an unapproved address. Only destinations approved by ML-DSA governance can receive sweeps.',
    receiptLabel: 'Verified Testnet contract',
    receiptUrl: proof.contractLabUrl,
  },
  {
    id: 'cap',
    label: 'Exceed 24h cap',
    code: 'ExceedsDailyLimit',
    title: 'Capped by rolling 24-hour hot limit',
    detail: 'Even to an allowlisted treasury, Tier-1 Ed25519 withdrawals stop once daily spent crosses the configured cap (0.15 XLM in the recorded run).',
    receiptLabel: 'Ed25519 sweep receipt',
    receiptUrl: transactionUrl(proof.benchmarks.find(r => r.scheme.startsWith('Ed25519'))!.txHash),
  },
  {
    id: 'lockdown',
    label: 'Sweep in lockdown',
    code: 'QuantumLockdownActive',
    title: 'Hot key frozen; ML-DSA recovery stays open',
    detail: 'Triggering emergency lockdown immediately blocks all hot sweeps and quarantine refunds. Native Protocol 30 ML-DSA signatures still authorize treasury sweeps.',
    receiptLabel: 'Lockdown receipt',
    receiptUrl: transactionUrl(tx.engageEmergencyLockdown.hash),
    secondaryLabel: 'ML-DSA-65 sweep in lockdown',
    secondaryUrl: transactionUrl(sample.txHash),
  },
  {
    id: 'forge',
    label: 'Forge ML-DSA proof',
    code: 'Error(Crypto, InvalidInput)',
    title: 'Rejected by native FIPS 204 host verification',
    detail: '1-bit signature tampering, cross-action context replay, or key substitution fails on-chain Protocol 30 ML-DSA verification (or PqPublicKeyMismatch) before funds move.',
    receiptLabel: 'ML-DSA-65 → 87 rotation',
    receiptUrl: transactionUrl(tx.rotate65To87.hash),
    secondaryLabel: 'ML-DSA-87 → 44 rotation',
    secondaryUrl: transactionUrl(tx.rotate87To44.hash),
  },
] as const;

function Traces({ split }: {split: boolean}) {
  return <svg className="traces" viewBox="0 0 1000 282" preserveAspectRatio="none" aria-hidden="true">
    {['M0 141H415', 'M415 141H1000', ...(split ? [
      'M415 141H652C776 141 710 55 834 55H1000',
      'M415 141H652C776 141 710 227 834 227H1000',
    ] : [])].map((d, i) => <g key={d} className={'trace trace-' + i}>
      <path d={d} vectorEffect="non-scaling-stroke" />
      <path d={d} vectorEffect="non-scaling-stroke" className="pulse" pathLength="100" />
    </g>)}
  </svg>;
}

function PaymentFlow() {
  const [mode, setMode] = useState(0);
  const flow = flows[mode];
  const Icon = flow.icon;
  return <section className="panel payment" aria-label="Recorded payment flows">
    <div className="panel-head">
      <h2><Network />Payment flow</h2>
      <div className="switch" role="group" aria-label="Choose a recorded payment">
        {flows.map((f, i) => <button key={f.label} aria-pressed={i === mode}
          onClick={() => setMode(i)}>{f.label}</button>)}
      </div>
    </div>
    <div className="graph" key={mode}>
      <Traces split={mode === 0} />
      <div className="payer node">
        <div className="node-label"><span className="icon"><Wallet /></span>{flow.source}</div>
        <div className="payment-amount">{xlm(flow.amount)} <span>XLM</span></div>
        <div className="invoice">{flow.invoice}</div>
      </div>
      <div className="vault-node">
        <VaultGraphic />
        <strong>Counterlock</strong>
        <CopyAddress value={flow.evidence.wAddress!} label="invoice W address" />
      </div>
      <div className="payees">
        {flow.outputs.map(({ name, icon: Symbol, detail, value }) =>
          <div className="node payee" key={name}>
            <span className="icon"><Symbol /></span>
            <div className="party"><strong>{name}</strong><span>{detail}</span></div>
            <div className="payout">{xlm(value)} <span>XLM</span></div>
          </div>)}
      </div>
    </div>
    <div className="flow-note" aria-live="polite">
      <span><Icon size={17} />{flow.note}</span>
      <div className="row">
        <LabLink href={transactionUrl(flow.evidence.hash)}>{mode === 0 ? 'View transaction' : 'Transfer'}</LabLink>
        {mode === 1 && <LabLink href={transactionUrl(tx.reconcileRegistered.hash)}>Reconciliation</LabLink>}
        {mode === 2 && <LabLink href={transactionUrl(tx.quarantineUnknown.hash)}>Quarantine</LabLink>}
        {mode === 2 && <LabLink href={transactionUrl(tx.refundQuarantined.hash)}>Refund</LabLink>}
      </div>
    </div>
  </section>;
}

const history: [LucideIcon, string, {hash:string}][] = [
  [LockKeyhole, 'Lockdown lifted (ML-DSA-44)', tx.liftLockdownPq],
  [RotateCw, 'Key rotated ML-DSA-87 → 44', tx.rotate87To44],
  [ArrowUpRight, 'ML-DSA-65 sweep in lockdown', {hash: sample.txHash}],
  [ShieldCheck, 'Emergency lockdown engaged', tx.engageEmergencyLockdown],
];

export function Overview({ openSandbox, openChecks, openProofs }: {
  openSandbox: () => void; openChecks: () => void; openProofs: () => void;
}) {
  const [refundPick, setRefundPick] = useState<'none' | 'excess' | 'stray'>('stray');
  const [threatIdx, setThreatIdx] = useState(2);
  const threat = threatScenarios[threatIdx];
  const savings = ((1 - sample.onChainKeyBytes / sample.pkBytes) * 100).toFixed(1);

  return <>
    <div className="page-head hero-head">
      <div>
        <span className="eyebrow">Stellar Protocol 30 · CAP-0084 + CAP-0087</span>
        <h1>What happens when your payment server gets compromised?</h1>
        <p>Counterlock gets the money in without memos, accounts for every stroop, and keeps treasury withdrawals under post-quantum control.</p>
      </div>
      <div className="hero-actions">
        <button className="btn primary" onClick={openSandbox}><Box />Launch sandbox<ArrowRight /></button>
        <button className="btn" onClick={openChecks}><ShieldCheck />Authorization checks</button>
      </div>
    </div>

    <div className="record-bar">
      <span><History size={15}/>Recorded testnet run <span className="dot-sep">·</span> 19 confirmed TXs <span className="dot-sep">·</span> {new Date(proof.generatedAt).toLocaleDateString('en-US', { timeZone:'UTC', day:'numeric', month:'short', year:'numeric' })}</span>
      <LabLink href={proof.contractLabUrl}>BellVault contract <code>{shortAddr(proof.contractId)}</code></LabLink>
    </div>

    <div className="acts-grid" aria-label="Two-act product walkthrough">
      <section className="panel block act-card">
        <div className="panel-head">
          <span className="act-pill">Act 1 · Collect</span>
          <span className="tag">CAP-0084</span>
        </div>
        <h3>Which payment needs a refund?</h3>
        <p className="act-lead">Compare two recorded Testnet invoices — one settled through checkout, one sent directly to an unregistered address.</p>
        <div className="act-compare">
          <div className={'mini-case' + (refundPick === 'excess' ? ' selected' : '')}>
            <div className="mini-head"><strong>Invoice #1001</strong><span>Auto-split</span></div>
            <p>Buyer offered <code>0.15 XLM</code> on a <code>0.1000003 XLM</code> invoice. Split <code>965,003 / 25,000 / 10,000</code> stroops.</p>
          </div>
          <div className={'mini-case' + (refundPick === 'stray' ? ' selected' : '')}>
            <div className="mini-head"><strong>Unknown #9999</strong><span>Direct SAC transfer</span></div>
            <p>External wallet sent <code>0.1 XLM</code> to an unregistered <code>W...</code> address with no memo.</p>
          </div>
        </div>
        <div className="switch act-switch" role="group" aria-label="Select which payment needed a refund">
          <button aria-pressed={refundPick === 'excess'} onClick={() => setRefundPick('excess')}>
            0.0499997 XLM (#1001)
          </button>
          <button aria-pressed={refundPick === 'stray'} onClick={() => setRefundPick('stray')}>
            0.1 XLM (#9999)
          </button>
        </div>
        <div className="act-answer" aria-live="polite">
          {refundPick === 'excess' ? <>
            <strong className="warning">No refund needed on #1001.</strong>
            <p><code>deposit_muxed</code> pulled only the exact <code>1,000,003</code> stroops due and split them atomically. The remaining <code>499,997</code> stroops never left the customer’s wallet.</p>
            <div className="row">
              <LabLink href={transactionUrl(tx.activeMuxedDepositWithSplit.hash)}>#1001 split receipt</LabLink>
            </div>
          </> : <>
            <strong className="ok">Only #9999 required a refund.</strong>
            <p>Direct SAC transfers cannot be blocked on receipt, so Counterlock isolated the stray <code>0.1 XLM</code> in quarantine and returned it to the original sender — leaving 0 quarantined stroops.</p>
            <div className="row">
              <LabLink href={transactionUrl(tx.passiveSacTransferUnknown.hash)}>Transfer</LabLink>
              <LabLink href={transactionUrl(tx.quarantineUnknown.hash)}>Quarantine</LabLink>
              <LabLink href={transactionUrl(tx.refundQuarantined.hash)}>Refund</LabLink>
            </div>
          </>}
        </div>
        <button className="text-link act-cta" onClick={openProofs}>Explore all 19 receipts <ArrowRight /></button>
      </section>

      <section className="panel block act-card">
        <div className="panel-head">
          <span className="act-pill">Act 2 · Protect</span>
          <span className="tag">CAP-0087</span>
        </div>
        <h3>What if the hot key is compromised?</h3>
        <p className="act-lead">Collecting customer funds into one contract concentrates treasury risk. Pick an attack to inspect the on-chain guard.</p>
        <div className="scenario-grid" role="group" aria-label="Choose a hot-key threat scenario">
          {threatScenarios.map((item, idx) => (
            <button
              key={item.id}
              className={'scenario-btn' + (idx === threatIdx ? ' active' : '')}
              aria-pressed={idx === threatIdx}
              onClick={() => setThreatIdx(idx)}
            >
              <span>{item.label}</span>
              <code>{item.code}</code>
            </button>
          ))}
        </div>
        <div className="act-answer" aria-live="polite">
          <strong className="sim-accent">{threat.title}</strong>
          <p>{threat.detail}</p>
          <div className="row">
            <LabLink href={threat.receiptUrl}>{threat.receiptLabel}</LabLink>
            {'secondaryUrl' in threat && threat.secondaryUrl && (
              <LabLink href={threat.secondaryUrl}>{threat.secondaryLabel}</LabLink>
            )}
          </div>
        </div>
        <button className="text-link act-cta" onClick={openChecks}>Run 6 live authorization checks <ArrowRight /></button>
      </section>
    </div>

    <PaymentFlow />

    <div className="overview-grid">
      <section className="panel protection">
        <div className="panel-head"><h2><ShieldCheck />Treasury security</h2>
          <span className="tag">CAP-0087</span>
        </div>
        <div className="scheme-row">
          <div className="icon"><LockKeyhole /></div>
          <div><h3>ML-DSA-44 / 65 / 87</h3><p>Native Protocol 30 post-quantum authorization</p></div>
        </div>
        <div className="bar-caption"><span>On-chain pubkey field storage</span><strong>{savings}% less</strong></div>
        <div className="storage"><span style={{width: (sample.onChainKeyBytes / sample.pkBytes * 100) + '%'}} /></div>
        <div className="bar-caption"><span>{sample.onChainKeyBytes} B SHA-256 hash</span><span>{sample.pkBytes.toLocaleString('en-US')} B raw ML-DSA-65 key</span></div>
        <button className="text-link" onClick={openProofs}>Compare 4 signing schemes <ArrowRight /></button>
      </section>
      <section className="panel history">
        <div className="panel-head"><h2><History />Recent confirmed receipts</h2>
          <button className="text-link" onClick={openProofs}>All 19 receipts <ArrowRight /></button>
        </div>
        {history.map(([Icon, name, receipt]) =>
          <a key={name} className="history-row" href={transactionUrl(receipt.hash)} target="_blank" rel="noreferrer">
            <span className="icon"><Icon /></span><strong>{name}</strong>
            <span className="success"><CheckCircle2 size={13}/>Confirmed</span>
            <code>{shortAddr(receipt.hash)}</code><ArrowUpRight size={16} />
          </a>)}
      </section>
    </div>
  </>;
}
