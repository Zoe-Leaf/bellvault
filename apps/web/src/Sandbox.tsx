import { useState } from 'react';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import {
  PQ_CONTEXT, PQ_SCHEME_META, type PqScheme, type AccountingSnapshotView,
  type ObservedPassiveDeposit, type VaultConfigView,
  buildStellarLabContractUrl, computeLockdownDigest,
  computeRotatePqDigest, computeSweepDigest, decodeContractError, encodeMuxedDepositAddress,
  generatePqKeypair, packRouteId, scanPassiveMuxedDeposits, signPqProof,
} from '@bellvault/sdk';
import { Box, LoaderCircle, Network, RefreshCw, ShieldCheck, History, ArrowRight, Check, KeyRound } from 'lucide-react';
import { type LogEntry, type Session, deployVault } from './session';
import { fmtXlm, parseXlm, parseId, shortAddr, invoice, splitInvoice } from './amounts';
import { CopyAddress, LabLink, Field, transactionUrl } from './ui';

const unknownMuxedId = packRouteId(9, 9999);
const splitId = packRouteId(1, 1001);
const schemes = Object.values(PQ_SCHEME_META);
const schemeLabel = (scheme: PqScheme) => 'ML-DSA-' + PQ_SCHEME_META[scheme].code;
const deadlineInTenMinutes = () => BigInt(Math.floor(Date.now() / 1000) + 600);

export default function Sandbox() {
  const [busy, setBusy] = useState('');
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [selectedScheme, setSelectedScheme] = useState<PqScheme>('MlDsa65');
  const [dailyCapXlm, setDailyCapXlm] = useState('0.15');
  const [session, setSession] = useState<Session | null>(null);
  const [config, setConfig] = useState<VaultConfigView | null>(null);
  const [snapshot, setSnapshot] = useState<AccountingSnapshotView | null>(null);
  const [route, setRoute] = useState<{id: bigint; balance: bigint}>();
  const [quarantineBal, setQuarantineBal] = useState(0n);
  const [observedEvents, setObservedEvents] = useState<ObservedPassiveDeposit[]>([]);
  const [merchantId, setMerchantId] = useState('1');
  const [invoiceSeq, setInvoiceSeq] = useState('1002');
  const [depositXlm, setDepositXlm] = useState('0.5');
  const [sweepXlm, setSweepXlm] = useState('0.1');
  const [routes, setRoutes] = useState<bigint[]>([]);
  const [splitUrl, setSplitUrl] = useState('');
  const [nextScheme, setNextScheme] = useState<PqScheme>('MlDsa87');
  const [action, setAction] = useState<'deposit' | 'split' | 'treasury'>('deposit');

  const cap = parseXlm(dailyCapXlm, true);
  const deposit = parseXlm(depositXlm);
  const sweep = parseXlm(sweepXlm);
  const m = parseId(merchantId);
  const i = parseId(invoiceSeq);
  const id = m === null || i === null ? null : packRouteId(m, i);
  const currentMuxedId = id === splitId || id === unknownMuxedId ? null : id;
  const registered = currentMuxedId !== null && routes.includes(currentMuxedId);
  const balance = route && route.id === currentMuxedId ? route.balance : null;
  const ready = registered && sweep !== null && balance !== null && balance >= sweep;
  const currentWAddress = session && currentMuxedId !== null
    ? encodeMuxedDepositAddress(session.contractId, currentMuxedId) : '';
  const unknownWAddress = session ? encodeMuxedDepositAddress(session.contractId, unknownMuxedId) : '';

  function pushLog(kind: LogEntry['kind'], title: string, detail: string, txUrl?: string) {
    setLogs(prev => [{kind, title, detail, txUrl, time: new Date().toLocaleTimeString()}, ...prev]);
  }

  async function refreshState(s: Session) {
    const admin = s.admin.publicKey();
    const [cfg, snap, sub, unalloc] = await Promise.all([
      s.client.getConfig(admin),
      s.client.getAccountingSnapshot(admin, s.xlmSac),
      currentMuxedId === null ? null : s.client.getSubBalance(admin, currentMuxedId, s.xlmSac),
      s.client.getUnallocatedBalance(admin, unknownMuxedId, s.xlmSac),
    ]);
    setConfig(cfg);
    setSnapshot(snap);
    if (currentMuxedId !== null && sub !== null) setRoute({id: currentMuxedId, balance: sub});
    setQuarantineBal(unalloc);
  }

  async function runAction(label: string, fn: () => Promise<void>, expected?: string) {
    setBusy(label);
    try {
      await fn();
      if (expected) pushLog('err', 'Unexpected success', 'Expected a rejection for ' + label);
    } catch (err) {
      const message = decodeContractError(err instanceof Error ? err.message : String(err));
      if (expected && message.includes(expected)) {
        pushLog('ok', 'Rejected as expected · ' + label, 'RPC simulation · ' + message);
      } else {
        pushLog('err', label, message);
      }
    } finally {
      setBusy('');
    }
  }

  function launchSandbox() {
    if (cap === null) return;
    return runAction('Starting sandbox', async () => {
      const fresh = await deployVault(selectedScheme, cap, (title, detail, url) => {
        setBusy(title);
        pushLog(url ? 'ok' : 'info', title, detail, url);
      });
      setSession(fresh);
      setNextScheme(selectedScheme === 'MlDsa87' ? 'MlDsa65' : 'MlDsa87');
      await refreshState(fresh);
    });
  }

  function settleInvoice() {
    if (!session || splitUrl) return;
    return runAction('Settling invoice #1001', async () => {
      if (!routes.includes(splitId)) {
        const reg = await session.client.registerRoute(session.admin, {
          muxedId: splitId, asset: session.xlmSac, expectedAmount: invoice.amount,
          expiresAt: 0n, autoSplit: true,
          splits: session.recipients.map((recipient, index) => ({recipient, bps: invoice.bps[index]})),
        });
        setRoutes(prev => [...prev, splitId]);
        pushLog('ok', 'Split invoice registered', 'Merchant 1 · Invoice #1001', transactionUrl(reg.hash));
      }
      setBusy('Paying three recipients');
      const result = await session.client.depositMuxed(session.customer, {
        toMuxedWAddress: encodeMuxedDepositAddress(session.contractId, splitId),
        asset: session.xlmSac, amount: invoice.offered,
      });
      const [accepted, unpulled] = result.retval;
      setSplitUrl(transactionUrl(result.hash));
      pushLog('ok', 'Invoice #1001 settled', fmtXlm(accepted) + ' collected · ' +
        fmtXlm(unpulled) + ' stayed with the customer', transactionUrl(result.hash));
      await refreshState(session);
    });
  }

  function rotateKey() {
    if (!session || !config || session.pqKey.scheme === nextScheme) return;
    return runAction('Rotating treasury key', async () => {
      const pqKey = generatePqKeypair(nextScheme);
      const deadline = deadlineInTenMinutes();
      const change = {newScheme: nextScheme, newPubkeyHash: pqKey.publicKeyHash};
      const digest = computeRotatePqDigest({
        networkPassphrase: Networks.TESTNET, vaultContractId: session.contractId,
        nonce: config.pqNonce, deadline, ...change,
      });
      const proof = signPqProof({keypair: session.pqKey, digest, context: PQ_CONTEXT.ROTATE_PQ, deadline});
      const res = await session.client.rotatePqKeyPq(session.admin, {...change, proof});
      const rotated = {...session, pqKey};
      setSession(rotated);
      setNextScheme(session.pqKey.scheme);
      pushLog('ok', 'Treasury key rotated', schemeLabel(session.pqKey.scheme) + ' → ' + schemeLabel(nextScheme), transactionUrl(res.hash));
      await refreshState(rotated);
    });
  }

  async function handleRegisterRoute() {
    if (!session || currentMuxedId === null) return;
    await runAction('Registering CAP-0084 route', async () => {
      const res = await session.client.registerRoute(session.admin, {
        muxedId: currentMuxedId,
        asset: session.xlmSac,
        expectedAmount: 0n,
        expiresAt: 0n,
        autoSplit: false,
        splits: [],
      });
      setRoutes(prev => [...prev, currentMuxedId]);
      pushLog(
        'ok',
        `Registered Route (Merchant #${merchantId}, Invoice #${invoiceSeq})`,
        `W... deposit address ready: ${currentWAddress}`,
        transactionUrl(res.hash),
      );
      await refreshState(session);
    });
  }

  async function handlePassiveDeposit(useUnknown: boolean) {
    if (!session || deposit === null || (!useUnknown && !registered)) return;
    const targetW = useUnknown ? unknownWAddress : currentWAddress;
    const label = useUnknown ? 'Sending to unknown address' : 'Sending to invoice';
    await runAction(label, async () => {
      const amount = deposit;
      const res = await session.client.sendPassiveSacTransfer(session.customer, {
        assetContractId: session.xlmSac,
        toMuxedWAddress: targetW,
        amount,
      });
      pushLog(
        'ok',
        `Passive SAC XLM transfer landed on W... (${fmtXlm(amount)})`,
        `Zero memo used! Ledger ${res.ledger} -> ${targetW}`,
        transactionUrl(res.hash),
      );
      await refreshState(session);
    });
  }

  async function handleScanAndReconcile() {
    if (!session) return;
    await runAction('Scanning Testnet RPC getEvents & reconciling', async () => {
      const found = await scanPassiveMuxedDeposits({
        server: session.client.server,
        sacContractId: session.xlmSac,
        vaultContractId: session.contractId,
        startLedger: session.startLedger,
      });
      setObservedEvents(found.filter(dep => dep.muxedId !== null));
      if (!found.some(dep => dep.muxedId !== null)) {
        pushLog('info', 'No passive SAC transfer events yet', 'If a transfer just landed, wait a ledger and scan again.');
        return;
      }
      let newlyReconciled = 0;
      for (const dep of found) {
        if (dep.muxedId === null) continue;
        const already = await session.client.isTxReconciled(session.admin.publicKey(), dep.txRef);
        if (already) continue;
        const rec = await session.client.reconcilePassiveDeposit(session.admin, {
          asset: session.xlmSac,
          muxedId: dep.muxedId,
          amount: dep.amount,
          txRef: dep.txRef,
        });
        newlyReconciled++;
        pushLog(
          'ok',
          rec.retval
            ? `Quarantined unknown W... deposit (ID ${dep.muxedId})`
            : `Reconciled W... deposit into sub-ledger (Merchant #${dep.merchantId}, #${dep.invoiceSeq})`,
          `Amount: ${fmtXlm(dep.amount)} | to_muxed_id=${dep.muxedId} | Quarantined=${String(rec.retval)}`,
          transactionUrl(rec.hash),
        );
      }
      if (newlyReconciled === 0) {
        pushLog('info', `Scanned ${found.length} event(s)`, 'All observed W... deposits are already reconciled (idempotent).');
      }
      await refreshState(session);
    });
  }

  async function handleRefundQuarantine() {
    if (!session || quarantineBal <= 0n) return;
    await runAction('Refunding quarantined unknown-W deposit', async () => {
      const res = await session.client.refundUnallocated(session.admin, {
        asset: session.xlmSac,
        muxedId: unknownMuxedId,
        refundTo: session.customer.publicKey(),
        amount: quarantineBal,
      });
      pushLog(
        'ok',
        `Refunded quarantined deposit (${fmtXlm(quarantineBal)})`,
        `Returned safely to customer ${shortAddr(session.customer.publicKey())}`,
        transactionUrl(res.hash),
      );
      await refreshState(session);
    });
  }

  async function handleOperationalSweep() {
    if (!session || currentMuxedId === null || sweep === null) return;
    await runAction('Executing Tier-1 Ed25519 Operational Sweep', async () => {
      const amount = sweep;
      const res = await session.client.sweepOperational(session.admin, {
        asset: session.xlmSac,
        recipient: session.treasury,
        muxedId: currentMuxedId,
        amount,
      });
      pushLog(
        'ok',
        `Tier-1 Ed25519 Sweep succeeded (${fmtXlm(amount)})`,
        `CPU: ${res.instructions?.toLocaleString() ?? 'n/a'} insn | Fee: ${res.minResourceFee} stroops | XDR: ${res.xdrBase64Bytes}B`,
        transactionUrl(res.hash),
      );
      await refreshState(session);
    });
  }

  async function handleEmergencyLockdown() {
    if (!session) return;
    await runAction('Engaging Quantum Emergency Lockdown', async () => {
      const res = await session.client.engageEmergencyLockdown(session.admin);
      pushLog(
        'ok',
        'Lockdown engaged',
        'Hot sweeps and refunds paused. ML-DSA can still authorize treasury sweeps.',
        transactionUrl(res.hash),
      );
      await refreshState(session);
    });
  }

  async function handlePostQuantumSweep(tamperMode: 'none' | 'flipBit' | 'wrongCtx' | 'wrongKey') {
    if (!session || !config || currentMuxedId === null || sweep === null) return;
    const labelMap = {
      none: `Signing ${schemeLabel(session.pqKey.scheme)} in browser & executing PQ Sweep`,
      flipBit: '1-Bit ML-DSA Signature Tamper',
      wrongCtx: 'Cross-Action FIPS 204 Context Replay',
      wrongKey: 'Substituted Attacker ML-DSA Key',
    };
    await runAction(labelMap[tamperMode], async () => {
      const amount = sweep;
      const deadline = deadlineInTenMinutes();
      const digest = computeSweepDigest({
        networkPassphrase: Networks.TESTNET,
        vaultContractId: session.contractId,
        nonce: config.pqNonce,
        deadline,
        asset: session.xlmSac,
        recipient: session.treasury,
        muxedId: currentMuxedId,
        amount,
      });

      const signingKey =
        tamperMode === 'wrongKey' ? generatePqKeypair(session.pqKey.scheme) : session.pqKey;
      const context = tamperMode === 'wrongCtx' ? PQ_CONTEXT.POLICY : PQ_CONTEXT.SWEEP;

      const t0 = performance.now();
      const proof = signPqProof({ keypair: signingKey, digest, context, deadline });
      const signMs = (performance.now() - t0).toFixed(1);

      if (tamperMode === 'flipBit') {
        const flipped = new Uint8Array(proof.signature);
        flipped[0] ^= 0x01;
        proof.signature = flipped;
      }

      const res = await session.client.sweepPostQuantum(session.admin, {
        asset: session.xlmSac,
        recipient: session.treasury,
        muxedId: currentMuxedId,
        amount,
        proof,
      });
      pushLog(
        'ok',
        `${schemeLabel(session.pqKey.scheme)} sweep confirmed (${fmtXlm(amount)})`,
        `Browser sign: ${signMs}ms | Nonce #${config.pqNonce} | CPU: ${res.instructions?.toLocaleString() ?? 'n/a'} insn | Fee: ${res.minResourceFee} stroops | XDR: ${res.xdrBase64Bytes}B`,
        transactionUrl(res.hash),
      );
      await refreshState(session);
    }, tamperMode === 'none' ? undefined :
      tamperMode === 'wrongKey' ? 'PqPublicKeyMismatch' : 'Error(Crypto, InvalidInput)');
  }

  async function handleLiftLockdownPq() {
    if (!session || !config) return;
    await runAction('Lifting Quantum Lockdown via ML-DSA signature', async () => {
      const deadline = deadlineInTenMinutes();
      const digest = computeLockdownDigest({
        networkPassphrase: Networks.TESTNET,
        vaultContractId: session.contractId,
        nonce: config.pqNonce,
        deadline,
        enabled: false,
      });
      const proof = signPqProof({
        keypair: session.pqKey,
        digest,
        context: PQ_CONTEXT.LOCKDOWN,
        deadline,
      });
      const res = await session.client.setQuantumLockdownPq(session.admin, {
        enabled: false,
        proof,
      });
      pushLog(
        'ok',
        `Lockdown lifted via ${schemeLabel(session.pqKey.scheme)}`,
        `Ed25519 Tier-1 operational sweeps restored (nonce #${config.pqNonce}).`,
        transactionUrl(res.hash),
      );
      await refreshState(session);
    });
  }

  async function handleAttackNonWhitelisted() {
    if (!session || currentMuxedId === null) return;
    await runAction('Recipient outside allowlist', async () => {
      await session.client.sweepOperational(session.admin, {
        asset: session.xlmSac,
        recipient: Keypair.random().publicKey(),
        muxedId: currentMuxedId,
        amount: 100n,
      });
    }, 'RecipientNotWhitelisted');
  }

  const latest = logs[0];
  const locked = config?.quantumLockdown;
  return <>
    <div className="page-head">
      <div><h1>Testnet sandbox</h1>
        <p>{session ? 'Your session uses temporary keys. Reloading ends access to this vault.'
          : 'Deploy an isolated Stellar vault with test XLM. No wallet or setup required.'}</p>
      </div>
      {session && <button className="btn" disabled={!!busy}
        onClick={() => runAction('Refreshing balances', () => refreshState(session))}>
        <RefreshCw />Refresh balances</button>}
    </div>
    {!session && <div className="grid setup">
      <section className="panel block">
        <h2><Box />New vault</h2>
        <p>Friendbot funds temporary accounts. All keys stay in this tab and disappear on reload.</p>
        <fieldset disabled={!!busy}>
          <div className="field-block">
            <span className="field-label">Treasury signature</span>
            <div className="switch scheme-switch" role="group" aria-label="Treasury signature">
              {schemes.map(s => <button key={s.code} type="button" aria-pressed={selectedScheme === s.scheme}
                onClick={() => setSelectedScheme(s.scheme)}>ML-DSA-{s.code}</button>)}
            </div>
            <p className="field-hint">NIST category {PQ_SCHEME_META[selectedScheme].nistLevel} · {PQ_SCHEME_META[selectedScheme].pkBytes.toLocaleString('en-US')} B public key → 32 B on-chain hash</p>
          </div>
          <Field label="Ed25519 daily limit (XLM)" value={dailyCapXlm} onChange={setDailyCapXlm} numeric invalid={cap === null} />
          {cap === null && <p role="alert">Use a non-negative amount with up to 7 decimal places.</p>}
          <button className="btn primary" onClick={launchSandbox} disabled={cap === null || !!busy}>
            {busy ? <><LoaderCircle className="spin" />{busy}…</> : <>Deploy testnet vault <ArrowRight /></>}
          </button>
        </fieldset>
      </section>
      <section className="panel block tour">
        <h2><Network />What to try</h2>
        <ol>
          <li><strong>Match a deposit</strong><p>Register invoice #1002, send 0.5 XLM without a memo and reconcile the transfer.</p></li>
          <li><strong>Protect the treasury</strong><p>Freeze hot withdrawals, then sign a sweep with ML-DSA during lockdown.</p></li>
          <li><strong>Split an invoice</strong><p>Pay three recipients in one transaction and leave the excess with the customer.</p></li>
        </ol>
      </section>
    </div>}
    <div aria-live="polite">
      {(busy || latest) && <div className={'notice ' + (busy ? 'info' : latest.kind)}>
        {busy ? <><LoaderCircle className="spin" size={17} /> {busy}…</> : <>
          <span>{latest.kind === 'err' ? latest.title + ' · ' + latest.detail : latest.title}</span>
          {latest.txUrl && <LabLink href={latest.txUrl}>View receipt</LabLink>}
          {!session && latest.kind === 'err' && <a href="#overview">View recorded run →</a>}
        </>}
      </div>}
    </div>
    {session && config && snapshot && <>
      <section className="panel block">
        <div className="panel-head">
          <h2><Box />Session balances</h2>
          <LabLink href={buildStellarLabContractUrl(session.contractId)}>{shortAddr(session.contractId)}</LabLink>
        </div>
        <div className="stats">
          <div>Vault balance<strong>{fmtXlm(snapshot.actualSacBalance)}</strong></div>
          <div>Deposit #{invoiceSeq}<strong>{balance === null ? '—' : fmtXlm(balance)}</strong></div>
          <div>Unreconciled<strong>{fmtXlm(snapshot.unreconciledSurplus)}</strong></div>
          <div>Quarantined<strong>{fmtXlm(snapshot.unallocatedTotal)}</strong></div>
          <div>Swept<strong>{fmtXlm(snapshot.totalSwept)}</strong></div>
        </div>
        <div className="row">
          <span className={locked ? 'warning' : 'success'}>{locked ? 'Lockdown active' : 'Lockdown off'}</span>
          <span className="tag">{schemeLabel(config.pqScheme)} · Nonce {String(config.pqNonce)}</span>
          <span className="tag">Hot key · {fmtXlm(config.dailySpent)} / {fmtXlm(config.dailyEd25519Limit)}</span>
        </div>
      </section>
      <section className="panel block workspace">
        <div className="panel-head">
          <h2>{action === 'treasury' ? <ShieldCheck /> : <Network />}
            {action === 'treasury' ? 'Treasury controls' : action === 'split' ? 'Split invoice #1001' : 'Invoice deposits'}
          </h2>
          <div className="switch" role="group" aria-label="Sandbox workflow">
            <button aria-pressed={action === 'deposit'} onClick={() => setAction('deposit')}>Deposit</button>
            <button aria-pressed={action === 'treasury'} onClick={() => setAction('treasury')}>Treasury</button>
            <button aria-pressed={action === 'split'} onClick={() => setAction('split')}>Auto-split</button>
          </div>
        </div>
        <fieldset disabled={!!busy}>
          {action === 'deposit' && <div className="grid">
            <div>
              <div className="fields">
                <Field label="Merchant ID" value={merchantId} onChange={setMerchantId} numeric invalid={m === null} />
                <Field label="Invoice number" value={invoiceSeq} onChange={setInvoiceSeq} numeric invalid={i === null} />
              </div>
              {currentMuxedId === null ? <p role="alert">{id === null
                ? 'Use whole numbers from 0 to 4294967295.'
                : 'This pair is reserved for the split or quarantine demo.'}</p> :
                <div className="inset">Invoice address · No memo
                  <CopyAddress value={currentWAddress} label="invoice address" full />
                </div>}
              <Field label="Customer payment (XLM)" value={depositXlm} onChange={setDepositXlm} numeric invalid={deposit === null} />
              {deposit === null && <p role="alert">Enter a positive amount with up to 7 decimal places.</p>}
              <div className="row">
                <button className={'btn' + (registered ? '' : ' primary')} disabled={registered || currentMuxedId === null} onClick={handleRegisterRoute}>
                  {registered ? <><Check />Registered</> : '1. Register invoice'}</button>
                <button className={'btn' + (registered && !snapshot.unreconciledSurplus ? ' primary' : '')}
                  disabled={!registered || !deposit} onClick={() => handlePassiveDeposit(false)}>2. Send XLM</button>
              </div>
            </div>
            <div>
              <h3>Reconcile deposits</h3>
              <p>Read transfer events from Stellar RPC and credit registered invoices. Unknown IDs go to quarantine.</p>
              <div className="row">
                <button className={'btn' + (snapshot.unreconciledSurplus > 0n ? ' primary' : '')}
                  onClick={handleScanAndReconcile}>3. Scan &amp; reconcile</button>
                {!!balance && <button className="text-link" onClick={() => setAction('treasury')}>Open treasury <ArrowRight /></button>}
              </div>
              {registered && balance === null && <p>Refresh balances to load this invoice.</p>}
              <details>
                <summary>Try an unknown address</summary>
                <p>Send the same payment amount to #9999, then scan above to isolate the funds.</p>
                <div className="row">
                  <button className="btn" disabled={!deposit} onClick={() => handlePassiveDeposit(true)}>Send to #9999</button>
                  <button className="btn" disabled={quarantineBal <= 0n || locked} onClick={handleRefundQuarantine}>
                    Refund {fmtXlm(quarantineBal)}</button>
                </div>
                {locked && <p className="warning">Unlock the treasury to enable refunds.</p>}
              </details>
              {observedEvents.map(ev => <div className="proof-row" key={ev.eventId}>
                <span>#{ev.invoiceSeq} · {fmtXlm(ev.amount)} · Ledger {ev.ledger}</span>
                <LabLink href={transactionUrl(ev.txHash)}>Transfer</LabLink>
              </div>)}
            </div>
          </div>}
          {action === 'split' && <div className="grid">
            <div>
              <h3>Collect only the amount due</h3>
              <p>The customer offers {fmtXlm(invoice.offered)}. BellVault collects {fmtXlm(invoice.amount)} and
                leaves {fmtXlm(invoice.offered - invoice.amount)} untouched.</p>
              <CopyAddress value={encodeMuxedDepositAddress(session.contractId, splitId)} label="split invoice address" />
              {splitUrl ? <LabLink href={splitUrl}>View confirmed split</LabLink> :
                <button className="btn primary" onClick={settleInvoice}>Pay &amp; split invoice <ArrowRight /></button>}
            </div>
            <div>
              <h3>{splitUrl ? 'Settled' : 'Expected'} payouts</h3>
              {splitInvoice(invoice.amount).map((amount, index) =>
                <div className="proof-row" key={index}>
                  <strong>{['Merchant','Platform','Affiliate'][index]} · {invoice.bps[index]/100}%</strong>
                  <CopyAddress value={session.recipients[index]} label="recipient" />
                  <code>{fmtXlm(amount)}</code>
                </div>)}
              <p>Rounding goes to the merchant. Split payouts bypass the vault ledger.</p>
            </div>
          </div>}
          {action === 'treasury' && <div className="grid">
            <div>
              <h3>Sweep to treasury</h3>
              <p>Invoice #{invoiceSeq} → {shortAddr(session.treasury)}</p>
              <Field label="Withdrawal (XLM)" value={sweepXlm} onChange={setSweepXlm} numeric invalid={!sweep} />
              {!ready && <p className="warning">{!sweep ? 'Enter a positive amount with up to 7 decimal places.' :
                'Reconcile a deposit or select a funded invoice and refresh balances.'}</p>}
              <div className="row">
                <button className="btn" disabled={!ready || locked} onClick={handleOperationalSweep}>Ed25519 sweep</button>
                <button className="btn primary" disabled={!ready} onClick={() => handlePostQuantumSweep('none')}>
                  Sign with {schemeLabel(config.pqScheme)}</button>
              </div>
              <details>
                <summary>Test authorization checks</summary>
                <p>Use a funded invoice. Expected simulation rejections are recorded separately from network errors.</p>
                <div className="row">
                  <button className="btn" disabled={!ready} onClick={() => handlePostQuantumSweep('flipBit')}>Changed signature</button>
                  <button className="btn" disabled={!ready} onClick={() => handlePostQuantumSweep('wrongCtx')}>Wrong context</button>
                  <button className="btn" disabled={!ready} onClick={() => handlePostQuantumSweep('wrongKey')}>Wrong key</button>
                  <button className="btn" disabled={!ready || locked} onClick={handleAttackNonWhitelisted}>Unlisted recipient</button>
                </div>
              </details>
            </div>
            <div>
              <h3>Emergency lockdown</h3>
              <p>Lockdown pauses hot-key sweeps and refunds. A valid ML-DSA signature can still authorize withdrawals or lift the restriction.</p>
              <button className={'btn ' + (locked ? 'primary' : 'warning')}
                onClick={locked ? handleLiftLockdownPq : handleEmergencyLockdown}>
                <ShieldCheck />{locked ? 'Sign to lift lockdown' : 'Engage lockdown'}</button>
              <details>
                <summary>Rotate treasury key</summary>
                <div className="field-block">
                  <span className="field-label">New signing scheme</span>
                  <div className="switch scheme-switch" role="group" aria-label="New signing scheme">
                    {schemes.filter(s => s.scheme !== session.pqKey.scheme).map(s =>
                      <button key={s.code} type="button" aria-pressed={nextScheme === s.scheme}
                        onClick={() => setNextScheme(s.scheme)}>{schemeLabel(s.scheme)}</button>)}
                  </div>
                </div>
                <button className="btn" onClick={rotateKey}><KeyRound />Sign &amp; rotate</button>
              </details>
            </div>
          </div>}
        </fieldset>
      </section>
    </>}
    {!!logs.length && <section className="panel block log">
      <h2><History />Session activity</h2>
      {logs.map((entry,index) => <div key={logs.length - index} className={'entry ' + entry.kind}>
        <div>
          <strong>{entry.title}</strong><p>{entry.detail}</p>
        </div>
        <time>{entry.time}</time>
        {entry.txUrl && <LabLink href={entry.txUrl}>View receipt</LabLink>}
      </div>)}
    </section>}
  </>;
}
