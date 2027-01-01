import { useState } from 'react';
import {
  ArrowRight, ArrowUpRight, Box, CheckCircle2,
  History, Layers3, LockKeyhole, Network, RotateCw, ShieldCheck, Store, Users,
  Wallet, Landmark, ShieldAlert, ListChecks, type LucideIcon,
  ReceiptText, Shield, Lock, KeyRound, UserRoundX, Gauge, Circle, CircleCheck, MousePointerClick,
} from 'lucide-react';
import { VERIFIED_PROOF as proof } from './verifiedProof';
import { fmtXlm, invoice, shortAddr, splitInvoice, xlm } from './amounts';
import { CopyAddress, LabLink, transactionUrl } from './ui';
import { VaultGraphic } from './VaultGraphic';
import { PolicyGraphic } from './PolicyGraphic';

const tx = proof.transactions;
const shares = splitInvoice(invoice.amount);
const sample = proof.benchmarks.find(row => row.scheme.startsWith('ML-DSA-65'))!;

const flows = [
  {
    label: 'Auto-split', source: 'Customer paid', amount: invoice.amount, invoice: 'Invoice #1001',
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
    label: 'Unlisted recipient', icon: UserRoundX,
    code: 'RecipientNotWhitelisted',
    title: 'Recipient blocked',
    detail: 'The hot key can only sweep funds to an approved address. Changing the allowlist requires ML-DSA authorization.',
    receiptLabel: 'Verified Testnet contract',
    receiptUrl: proof.contractLabUrl,
  },
  {
    id: 'cap',
    label: 'Over daily limit', icon: Gauge,
    code: 'ExceedsDailyLimit',
    title: 'Withdrawal exceeds the daily limit',
    detail: 'The recorded hot key had a 0.15 XLM limit. After a 0.1 XLM withdrawal, another 0.1 XLM would exceed it.',
    receiptLabel: 'Ed25519 sweep receipt',
    receiptUrl: transactionUrl(proof.benchmarks.find(r => r.scheme.startsWith('Ed25519'))!.txHash),
  },
  {
    id: 'lockdown',
    label: 'Hot key in lockdown', icon: Lock,
    code: 'QuantumLockdownActive',
    title: 'Hot withdrawals paused',
    detail: 'Lockdown pauses hot-key withdrawals and refunds. A valid ML-DSA signature can still authorize a treasury withdrawal.',
    receiptLabel: 'Lockdown receipt',
    receiptUrl: transactionUrl(tx.engageEmergencyLockdown.hash),
    secondaryLabel: 'ML-DSA recovery',
    secondaryUrl: transactionUrl(sample.txHash),
  },
  {
    id: 'forge',
    label: 'Altered signature', icon: KeyRound,
    code: 'Error(Crypto, InvalidInput)',
    title: 'Signature rejected',
    detail: 'Changing even one bit of the signature invalidates the proof. The sandbox also checks for the wrong signing context and key.',
    receiptLabel: 'Valid ML-DSA sweep',
    receiptUrl: transactionUrl(sample.txHash),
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
  const [refundPick, setRefundPick] = useState<'none' | 'excess' | 'stray'>('none');
  const [threatIdx, setThreatIdx] = useState(2);
  const threat = threatScenarios[threatIdx];
  const savings = ((1 - sample.onChainKeyBytes / sample.pkBytes) * 100).toFixed(1);

  return <>
    <div className="hero-head">
      <div className="hero-copy">
        <span className="eyebrow">Stellar Protocol 30 <span>/</span> Marketplace payments</span>
        <h1>What if your payment server is <em>compromised?</em></h1>
        <p>Collect payments without memos and split payouts at checkout. If a hot key leaks, pause withdrawals and recover funds with ML-DSA.</p>
        <div className="hero-actions">
          <button className="btn primary" onClick={openSandbox}><Box />Launch sandbox<ArrowRight /></button>
          <button className="btn" onClick={openChecks}><ShieldCheck />Authorization checks</button>
        </div>
      </div>
      <div className="policy-art"><PolicyGraphic /></div>
    </div>

    <div className="record-bar">
      <span><History size={15}/>Recorded testnet run <span className="dot-sep">·</span> 19 confirmed TXs <span className="dot-sep">·</span> {new Date(proof.generatedAt).toLocaleDateString('en-US', { timeZone:'UTC', day:'numeric', month:'short', year:'numeric' })}</span>
      <LabLink href={proof.contractLabUrl}>BellVault contract <code>{shortAddr(proof.contractId)}</code></LabLink>
    </div>

    <div className="acts-grid">
      <section className="panel act-card" aria-labelledby="collect-heading">
        <div className="panel-head">
          <span className="act-pill"><ReceiptText size={16} />01 / Collect</span>
          <span className="tag">CAP-0084</span>
        </div>
        <h2 id="collect-heading">Which payment needs a refund?</h2>
        <p className="act-lead">Choose a payment to see what left the buyer’s wallet.</p>
        <div className="act-compare" role="group" aria-label="Select the payment that needed a refund">
          <button className="mini-case" aria-pressed={refundPick === 'excess'} onClick={() => setRefundPick('excess')}>
            <span className="mini-head">Invoice #1001 {refundPick === 'excess' ? <CircleCheck /> : <Circle />}</span>
            <strong>{xlm(invoice.offered)} <small>XLM offered</small></strong>
            <span>{fmtXlm(invoice.amount)} due at checkout</span>
          </button>
          <button className="mini-case" aria-pressed={refundPick === 'stray'} onClick={() => setRefundPick('stray')}>
            <span className="mini-head">Unknown #9999 {refundPick === 'stray' ? <CircleCheck /> : <Circle />}</span>
            <strong>0.1 <small>XLM sent</small></strong>
            <span>Direct transfer to an unknown W address</span>
          </button>
        </div>
        <div className="act-answer" aria-live="polite">
          {refundPick === 'none' ? <>
            <strong className="prompt"><MousePointerClick size={17} /> Check the payment receipts</strong>
            <p>One buyer offered more than the invoice total. The other sent funds without a matching invoice.</p>
          </> : refundPick === 'excess' ? <>
            <strong className="warning">#1001 needed no refund.</strong>
            <p>Checkout split {fmtXlm(invoice.amount)} across three recipients. The extra {fmtXlm(invoice.offered - invoice.amount)} stayed with the buyer.</p>
            <LabLink href={transactionUrl(tx.activeMuxedDepositWithSplit.hash)}>View split receipt</LabLink>
          </> : <>
            <strong className="ok">Correct. Only #9999 needed a refund.</strong>
            <p>The operator quarantined the unmatched 0.1 XLM and returned it to the original sender.</p>
            <div className="row">
              <LabLink href={transactionUrl(tx.passiveSacTransferUnknown.hash)}>Transfer</LabLink>
              <LabLink href={transactionUrl(tx.quarantineUnknown.hash)}>Quarantine</LabLink>
              <LabLink href={transactionUrl(tx.refundQuarantined.hash)}>Refund</LabLink>
            </div>
          </>}
        </div>
        <a className="text-link act-cta" href="#receipts">Explore all 19 receipts <ArrowRight /></a>
      </section>

      <section className="panel act-card guard" aria-labelledby="protect-heading">
        <div className="panel-head">
          <span className="act-pill"><Shield size={16} />02 / Protect</span>
          <span className="tag">CAP-0087</span>
        </div>
        <h2 id="protect-heading">What can a stolen hot key do?</h2>
        <p className="act-lead">Pick a scenario to preview the expected contract response.</p>
        <div className="scenario-grid" role="group" aria-label="Choose an authorization scenario">
          {threatScenarios.map(({ id, label, icon: Icon }, idx) => (
            <button key={id} className="scenario-btn" aria-pressed={idx === threatIdx}
              onClick={() => setThreatIdx(idx)}><Icon size={17} />{label}</button>
          ))}
        </div>
        <div className="act-answer" aria-live="polite">
          <strong className="sim-accent">{threat.title}</strong>
          <code>{threat.code}</code>
          <p>{threat.detail}</p>
          <div className="row">
            <LabLink href={threat.receiptUrl}>{threat.receiptLabel}</LabLink>
            {'secondaryUrl' in threat && (
              <LabLink href={threat.secondaryUrl}>{threat.secondaryLabel}</LabLink>
            )}
          </div>
        </div>
        <button className="text-link act-cta" onClick={openChecks}>Open 6 sandbox checks <ArrowRight /></button>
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
          <a className="text-link" href="#receipts">All 19 receipts <ArrowRight /></a>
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
