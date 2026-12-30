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
        <strong>BellVault</strong>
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

const sample = proof.benchmarks.find(row => row.scheme.startsWith('ML-DSA-65'))!;
const history: [LucideIcon, string, {hash:string}][] = [
  [LockKeyhole, 'Lockdown lifted', tx.liftLockdownPq],
  [RotateCw, 'Key rotated to ML-DSA-87', tx.rotate65To87],
  [ArrowUpRight, 'ML-DSA-65 sweep', {hash: sample.txHash}],
  [ShieldCheck, 'Lockdown engaged', tx.engageEmergencyLockdown],
];
export function Overview({ openSandbox, openProofs }: {
  openSandbox: () => void; openProofs: () => void;
}) {
  const savings = ((1 - sample.onChainKeyBytes / sample.pkBytes) * 100).toFixed(1);
  return <>
    <div className="page-head">
      <div><h1>Vault overview</h1>
        <p>Collect payments without memos and split payouts across your marketplace.</p>
      </div>
      <button className="btn primary" onClick={openSandbox}><Box />Launch sandbox<ArrowRight /></button>
    </div>
    <div className="record-bar">
      <span><History size={15}/>Recorded testnet run <span className="dot-sep">·</span> {new Date(proof.generatedAt).toLocaleDateString('en-US', { timeZone:'UTC', day:'numeric', month:'short', year:'numeric' })}</span>
      <LabLink href={proof.contractLabUrl}>Contract <code>{shortAddr(proof.contractId)}</code></LabLink>
    </div>
    <PaymentFlow />
    <div className="overview-grid">
      <section className="panel protection">
        <div className="panel-head"><h2><ShieldCheck />Treasury security</h2>
          <span className="tag">CAP-0087</span>
        </div>
        <div className="scheme-row">
          <div className="icon"><LockKeyhole /></div>
          <div><h3>ML-DSA-65</h3><p>Post-quantum authorization</p></div>
        </div>
        <div className="bar-caption"><span>On-chain key storage</span><strong>{savings}% less</strong></div>
        <div className="storage"><span style={{width: (sample.onChainKeyBytes / sample.pkBytes * 100) + '%'}} /></div>
        <div className="bar-caption"><span>{sample.onChainKeyBytes} B hash</span><span>{sample.pkBytes.toLocaleString('en-US')} B public key</span></div>
        <button className="text-link" onClick={openProofs}>Compare benchmarks <ArrowRight /></button>
      </section>
      <section className="panel history">
        <div className="panel-head"><h2><History />Transaction history</h2>
          <button className="text-link" onClick={openProofs}>View all <ArrowRight /></button>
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
