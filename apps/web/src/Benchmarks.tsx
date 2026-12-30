import { useState } from 'react';
import { ChartNoAxesColumn, History } from 'lucide-react';
import { VERIFIED_PROOF as proof } from './verifiedProof';
import { shortAddr, fmtXlm } from './amounts';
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
const steps: Record<string, string> = {
  uploadWasm: 'Upload WASM', deployContract: 'Deploy contract', initVault: 'Initialize vault',
  registerSplitRoute: 'Register split invoice', activeMuxedDepositWithSplit: 'Settle three-way split',
  passiveSacTransferRegistered: 'Pay registered address', passiveSacTransferUnknown: 'Pay unknown address',
  reconcileRegistered: 'Credit invoice #1002', quarantineUnknown: 'Quarantine unknown payment',
  refundQuarantined: 'Refund quarantined funds', engageEmergencyLockdown: 'Engage lockdown',
  rotate65To87: 'Rotate ML-DSA-65 to ML-DSA-87', liftLockdownPq: 'Lift lockdown',
};
const snapshot = proof.finalAccountingSnapshot;
const values = [
  ['Vault balance', snapshot.actualSacBalance], ['Accounted', snapshot.totalAccounted],
  ['Unreconciled', snapshot.unreconciledSurplus], ['Quarantined', snapshot.unallocatedTotal],
  ['Swept', snapshot.totalSwept],
];

export function Benchmarks() {
  const [metric, setMetric] = useState<keyof typeof metrics>('instructions');
  const max = Math.max(...rows.map(r => r[metric] ?? 0), 1);
  return <>
    <div className="page-head">
      <div><h1>Benchmarks</h1>
        <p>One confirmed testnet sweep per scheme. Recorded {new Date(proof.generatedAt).toUTCString()}.</p></div>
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
              ? <div title={`${r.onChainKeyBytes} B stored on-chain vs ${r.pkBytes} B raw public key`}>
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
        <thead><tr>{['Scheme', 'Public key', 'Signature', 'Key stored', 'CPU budget', 'Min. fee', 'Base64 XDR', 'Proof']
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
        ? 'Striped bar shows raw public key size (1,312–2,592 B for ML-DSA); solid bar shows the constant 32 B SHA-256 commitment stored on-chain (97.6%–98.8% savings).'
        : 'CPU budgets and minimum resource fees come from RPC simulation. The first sweep (Ed25519) initialized storage, so its fee includes setup costs. Fees vary with ledger state.'}</p>
    </section>
    <section className="panel block">
      <div className="panel-head"><h2><History />Transaction history</h2>
        <LabLink href="https://github.com/Zoe-Leaf/bellvault/blob/main/artifacts/testnet-verification.json">Verification JSON</LabLink>
      </div>
      <p>Final accounting snapshot · {proof.wasmBytes.toLocaleString('en-US')} B WASM</p>
      <div className="stats">{values.map(([k,v]) => <div key={k}>{k}<strong>{fmtXlm(v)}</strong></div>)}</div>
      {Object.entries(proof.transactions).map(([name,t]) => <div className="proof-row" key={name}>
        <strong>{steps[name] ?? name}</strong>
        {t.wAddress && <CopyAddress value={t.wAddress} label="W address" />}
        <CopyAddress value={t.hash} label="transaction hash" />
        <LabLink href={transactionUrl(t.hash)}>Receipt</LabLink>
      </div>)}
    </section>
  </>;
}
