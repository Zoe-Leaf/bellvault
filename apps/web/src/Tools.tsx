import { useState } from 'react';
import { Braces, ShieldCheck } from 'lucide-react';
import {
  decodeMuxedDepositAddress, encodeMuxedDepositAddress, packRouteId,
  inspectStellarAssetFlags, type AssetRiskFlags,
} from '@bellvault/sdk';
import { VERIFIED_PROOF as proof } from './verifiedProof';
import { parseId } from './amounts';
import { CopyAddress, Field } from './ui';

function encode(contract: string, m: string, i: string) {
  const merchant = parseId(m);
  const invoice = parseId(i);
  if (merchant === null || invoice === null) return null;
  try {
    const id = packRouteId(merchant, invoice);
    return { id, address: encodeMuxedDepositAddress(contract.trim(), id) };
  } catch { return null; }
}

function decode(value: string) {
  try { return decodeMuxedDepositAddress(value.trim()); }
  catch { return null; }
}

export default function Tools() {
  const [contract, setContract] = useState(proof.contractId);
  const [merchant, setMerchant] = useState('1');
  const [invoice, setInvoice] = useState('1002');
  const [w, setW] = useState(proof.transactions.passiveSacTransferRegistered.wAddress ?? '');
  const [code, setCode] = useState('USDC');
  const [issuer, setIssuer] = useState('GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
  const [flags, setFlags] = useState<AssetRiskFlags>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const encoded = encode(contract, merchant, invoice);
  const decoded = decode(w);
  function clear() { setFlags(undefined); setError(''); }

  async function inspect() {
    setBusy(true);
    clear();
    try {
      setFlags(await inspectStellarAssetFlags({ assetIssuer: issuer.trim(), assetCode: code.trim() }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }
  return <>
    <div className="page-head"><div><h1>Developer tools</h1>
      <p>Build a payment address offline or check issuer permissions on Horizon.</p></div></div>
    <div className="grid">
      <section className="panel block">
        <h2><Braces />Invoice address</h2>
        <p>CAP-0084 combines two 32-bit IDs into one muxed contract address.</p>
        <Field label="Base contract" value={contract} onChange={setContract} multiline />
        <div className="fields">
          <Field label="Merchant ID" value={merchant} onChange={setMerchant} numeric />
          <Field label="Invoice number" value={invoice} onChange={setInvoice} numeric />
        </div>
        {encoded ? <div className="inset">Muxed ID · {encoded.id.toString()}
          <CopyAddress value={encoded.address} label="encoded address" full />
          <button className="text-link" onClick={() => setW(encoded.address)}>Use in decoder</button>
        </div> : <p role="alert">Use a C address and whole IDs from 0 to 4294967295.</p>}
        <Field label="Decode a W address" value={w} onChange={setW} multiline />
        {decoded ? <div className="inset">Merchant #{decoded.merchantId} · Invoice #{decoded.invoiceSeq}
          <p>Muxed ID · {decoded.muxedId.toString()}</p>
          <CopyAddress value={decoded.contractId} label="decoded contract" full />
        </div> : w && <p role="alert">Enter a valid W address.</p>}
      </section>
      <section className="panel block">
        <h2><ShieldCheck />Asset permissions</h2>
        <p>Check for clawback and authorization requirements before adding an asset to a pooled vault.</p>
        <fieldset disabled={busy}>
          <Field label="Asset code" value={code} onChange={s => {setCode(s); clear();}} />
          <Field label="Issuer public key" value={issuer} onChange={s => {setIssuer(s); clear();}} multiline />
          <button className="btn primary" disabled={!code.trim() || !issuer.trim()} onClick={inspect}>
            {busy ? 'Checking…' : 'Check on Horizon'}</button>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        {flags && <div className="inset" role="status">
          {flags.found && <div className="flag-list">{Object.entries({
            'Authorization required': flags.authRequired, Revocable: flags.authRevocable,
            'Clawback enabled': flags.authClawbackEnabled, Immutable: flags.authImmutable,
          }).map(([k,v]) => <div key={k}>{k} <strong>{v ? 'Yes' : 'No'}</strong></div>)}</div>}
          {flags.warnings.map(warning => <p className="warning" key={warning}>{warning}</p>)}
        </div>}
      </section>
    </div>
  </>;
}
