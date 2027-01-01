import { useState } from 'react';
import { ChartNoAxesColumn, Check, Copy, Download, History, Terminal } from 'lucide-react';
import { VERIFIED_PROOF as proof } from './verifiedProof';
import { shortAddr, fmtXlm } from './amounts';
import { buildReconciliationCsv, buildSettlementSummary, getSettlementEntries } from './settlement';
import { CopyAddress, LabLink, transactionUrl } from './ui';

const metrics = {
  instructions: 'CPU budget',
  minResourceFeeStroops: 'Resource fee',
  xdrBase64Bytes: 'XDR size',
  pkBytes: 'Key storage',
};
const rows = [...proof.benchmarks].sort((a,b) => a.pkBytes - b.pkBytes);
const storageSavedPct = (pkBytes: number, storedBytes: number) =>
  pkBytes > storedBytes ? (((pkBytes - storedBytes) / pkBytes) * 100).toFixed(1) : null;

const entries = getSettlementEntries(proof);
const snapshot = proof.finalAccountingSnapshot;
const values = [
  ['Vault balance', snapshot.actualSacBalance], ['Accounted', snapshot.totalAccounted],
  ['Unreconciled', snapshot.unreconciledSurplus], ['Quarantined', snapshot.unallocatedTotal],
  ['Swept', snapshot.totalSwept],
];

export function Benchmarks() {
  const [metric, setMetric] = useState<keyof typeof metrics>('instructions');
  const [summaryStatus, setSummaryStatus] = useState<'idle' | 'copied'>('idle');
  const [cmdCopied, setCmdCopied] = useState(false);
  const max = Math.max(...rows.map(r => r[metric] ?? 0), 1);

  function downloadCsv() {
    const csv = buildReconciliationCsv(proof);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'counterlock-settlement-reconciliation.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copySummary() {
    const summary = buildSettlementSummary(proof);
    try {
      await navigator.clipboard.writeText(summary);
      setSummaryStatus('copied');
      window.setTimeout(() => setSummaryStatus('idle'), 2000);
    } catch {
      window.prompt('Copy settlement summary:', summary);
    }
  }

  async function copyVerifyCmd() {
    try {
      await navigator.clipboard.writeText('npm run verify:receipts');
      setCmdCopied(true);
      window.setTimeout(() => setCmdCopied(false), 1800);
    } catch {
      // Fallback: command stays selectable inline
    }
  }

  return <>
    <div className="page-head">
      <div><h1>Benchmarks &amp; Settlement Report</h1>
        <p>19 confirmed Testnet transactions across ledgers {entries[0].ledger}–{entries[entries.length - 1].ledger}, including 4 live sweep schemes.</p>
      </div>
      <LabLink href={proof.contractLabUrl}>Contract <code>{shortAddr(proof.contractId)}</code></LabLink>
    </div>

    <section className="panel block">
      <div className="panel-head"><h2><ChartNoAxesColumn />Sweep comparison</h2>
        <div className="switch" role="group" aria-label="Benchmark metric">
          {(Object.keys(metrics) as (keyof typeof metrics)[]).map(m =>
            <button key={m} aria-pressed={m === metric} onClick={() => setMetric(m)}>{metrics[m]}</button>)}
        </div>
      </div>
      <div className="chart">
        {rows.map(r => {
          const saved = storageSavedPct(r.pkBytes, r.onChainKeyBytes);
          return <div className="bar-row" key={r.scheme}>
            <strong>{r.scheme.split(' ')[0]}</strong>
            {metric === 'pkBytes'
              ? <div title={`${r.onChainKeyBytes} B pubkey hash stored on-chain vs ${r.pkBytes} B raw public key`}>
                  <span className="raw-bar" style={{width: (r.pkBytes / max * 100) + '%'}} />
                  <span style={{width: Math.max((r.onChainKeyBytes / max * 100), 1.8) + '%'}} />
                </div>
              : <div><span style={{width: ((r[metric] ?? 0) / max * 100) + '%'}} /></div>}
            <code>{metric === 'pkBytes'
              ? (saved ? `${r.onChainKeyBytes} B (-${saved}%)` : `${r.onChainKeyBytes} B raw`)
              : `${r[metric]?.toLocaleString('en-US') ?? 'N/A'}${metric === 'minResourceFeeStroops' ? ' stroops' : metric === 'xdrBase64Bytes' ? ' B' : ' insn'}`}</code>
          </div>;
        })}
      </div>
      <div className="table-wrap"><table>
        <thead><tr>{['Scheme', 'Public key', 'Signature', 'Pubkey field stored', 'CPU budget', 'Min. fee', 'Base64 XDR', 'Proof']
          .map(s => <th key={s}>{s}</th>)}</tr></thead>
        <tbody>{rows.map(r => {
          const saved = storageSavedPct(r.pkBytes, r.onChainKeyBytes);
          return <tr key={r.scheme}>
            <td>{r.scheme}</td><td>{r.pkBytes} B</td><td>{r.sigBytes} B</td>
            <td>{r.onChainKeyBytes} B{saved && <span className="savings-tag">-{saved}%</span>}</td>
            <td>{r.instructions?.toLocaleString('en-US') ?? 'N/A'}</td>
            <td>{r.minResourceFeeStroops.toLocaleString('en-US')} stroops</td><td>{r.xdrBase64Bytes} B</td>
            <td><LabLink href={transactionUrl(r.txHash)}>Receipt</LabLink></td>
          </tr>;
        })}</tbody>
      </table></div>
      <p>{metric === 'pkBytes'
        ? 'Striped bar shows raw ML-DSA public key size (1,312–2,592 B); solid bar shows the 32 B SHA-256 commitment stored in the contract config pubkey field (97.6%–98.8% smaller pubkey field; full public key is still supplied in transaction arguments when verifying).'
        : 'CPU budgets and minimum resource fees come from RPC simulation. The first sweep (Ed25519) initialized TotalSwept storage, adding one-time fee overhead. Outer Stellar transactions use Ed25519 while the Soroban contract verifies ML-DSA proofs on-chain.'}</p>
    </section>

    <section className="panel block" id="receipts" aria-labelledby="settlement-heading">
      <div className="panel-head">
        <h2 id="settlement-heading" tabIndex={-1}><History />Settlement report · 19 transactions</h2>
        <div className="row">
          <button className="btn" onClick={downloadCsv}><Download />Export reconciliation CSV</button>
          <button className="btn" onClick={copySummary}>
            {summaryStatus === 'copied' ? <><Check />Copied summary</> : <><Copy />Copy summary</>}
          </button>
          <LabLink href="https://github.com/Zoe-Leaf/bellvault/blob/main/artifacts/testnet-verification.json">Proof JSON</LabLink>
        </div>
      </div>
      <p>Final accounting snapshot · {proof.wasmBytes.toLocaleString('en-US')} B WASM · Running balance reconciles to {fmtXlm(snapshot.actualSacBalance)} with zero unreconciled or quarantined stroops.</p>
      <div className="stats">{values.map(([k,v]) => <div key={k}>{k}<strong>{fmtXlm(v)}</strong></div>)}</div>

      <div className="verify-strip">
        <span><Terminal size={15} />Verify all 19 receipts read-only against Stellar Testnet RPC:</span>
        <button className="cmd-chip" onClick={copyVerifyCmd} title="Copy verification command">
          <code>npm run verify:receipts</code>
          {cmdCopied ? <Check size={14} /> : <Copy size={13} />}
        </button>
      </div>

      <div className="table-wrap"><table className="settlement-table">
        <thead><tr>
          <th>#</th>
          <th>UTC</th>
          <th>Ledger</th>
          <th>Phase</th>
          <th>Action</th>
          <th>Vault delta</th>
          <th>Net held</th>
          <th>Hash / W address</th>
          <th>Proof</th>
        </tr></thead>
        <tbody>{entries.map(entry => (
          <tr key={entry.hash}>
            <td><code>{entry.seq}</code></td>
            <td><code>{entry.utc.slice(11, 19)}</code></td>
            <td><code>{entry.ledger}</code></td>
            <td><span className={'phase-tag phase-' + entry.phase.toLowerCase()}>{entry.phase}</span></td>
            <td>
              <div className="tx-action">
                <strong>{entry.action}</strong>
                <span>{entry.notes}</span>
              </div>
            </td>
            <td><code>{entry.vaultDeltaXlm === '0' ? '0' : entry.vaultDeltaXlm + ' XLM'}</code></td>
            <td><code>{entry.runningNetXlm} XLM</code></td>
            <td>
              <div className="tx-refs">
                <CopyAddress value={entry.hash} label={`TX #${entry.seq} hash`} />
                {entry.wAddress && <CopyAddress value={entry.wAddress} label={`TX #${entry.seq} W address`} />}
              </div>
            </td>
            <td><LabLink href={entry.receiptUrl}>Receipt</LabLink></td>
          </tr>
        ))}</tbody>
      </table></div>
    </section>
  </>;
}
