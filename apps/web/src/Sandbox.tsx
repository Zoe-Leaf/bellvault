import { useEffect, useState } from 'react';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import {
  PQ_CONTEXT, PQ_SCHEME_META, type PqScheme, type AccountingSnapshotView,
  type ObservedPassiveDeposit, type SimulationOnlyResult, type VaultConfigView,
  buildStellarLabContractUrl, computeLockdownDigest,
  computeRotatePqDigest, computeSweepDigest, decodeContractError, encodeMuxedDepositAddress,
  generatePqKeypair, packRouteId, scanPassiveMuxedDeposits, signPqProof,
} from '@bellvault/sdk';
import {
  AlertTriangle, ArrowRight, Box, Check, CheckCircle2, History, KeyRound,
  LoaderCircle, Network, Play, RefreshCw, ShieldAlert, ShieldCheck, WifiOff,
} from 'lucide-react';
import {
  type ActivityStatus, type LogEntry, type Session,
  SPLIT_INVOICE_ID, deployAndRunCheckout1001, deployVault,
} from './session';
import { fmtXlm, parseXlm, parseId, shortAddr, invoice, splitInvoice } from './amounts';
import { CopyAddress, LabLink, Field, transactionUrl } from './ui';

const unknownMuxedId = packRouteId(9, 9999);
const defaultDepositId = packRouteId(1, 1002);
const schemes = Object.values(PQ_SCHEME_META);
const schemeLabel = (scheme: PqScheme) => 'ML-DSA-' + PQ_SCHEME_META[scheme].code;
const deadlineInTenMinutes = () => BigInt(Math.floor(Date.now() / 1000) + 600);

type AuthCheckId = 'whitelist' | 'dailyCap' | 'lockdown' | 'flipBit' | 'wrongCtx' | 'wrongKey';

interface AuthCheckSpec {
  id: AuthCheckId;
  title: string;
  target: string;
  expectedError: string;
  mode: 'unlocked' | 'locked' | 'always';
  summary: string;
}

const AUTH_CHECKS: readonly AuthCheckSpec[] = [
  {
    id: 'whitelist',
    title: 'Unlisted recipient',
    target: 'sweep_operational',
    expectedError: 'RecipientNotWhitelisted',
    mode: 'unlocked',
    summary: 'Hot admin tries to sweep to a random non-allowlisted address.',
  },
  {
    id: 'dailyCap',
    title: 'Over 24h hot limit',
    target: 'sweep_operational',
    expectedError: 'ExceedsDailyLimit',
    mode: 'unlocked',
    summary: 'Hot admin requests 1 stroop above the rolling 24-hour Ed25519 limit.',
  },
  {
    id: 'lockdown',
    title: 'Hot sweep in lockdown',
    target: 'sweep_operational',
    expectedError: 'QuantumLockdownActive',
    mode: 'locked',
    summary: 'Hot admin tries to sweep to the allowlisted treasury while lockdown is active.',
  },
  {
    id: 'flipBit',
    title: '1-bit signature tamper',
    target: 'sweep_post_quantum',
    expectedError: 'InvalidInput',
    mode: 'always',
    summary: 'Flips 1 bit in a valid ML-DSA signature before Protocol 30 verification.',
  },
  {
    id: 'wrongCtx',
    title: 'Wrong FIPS 204 context',
    target: 'sweep_post_quantum',
    expectedError: 'InvalidInput',
    mode: 'always',
    summary: 'Replays a proof signed under bellvault:v1:policy against sweep_post_quantum.',
  },
  {
    id: 'wrongKey',
    title: 'Substituted ML-DSA key',
    target: 'sweep_post_quantum',
    expectedError: 'PqPublicKeyMismatch',
    mode: 'always',
    summary: 'Signs with a newly generated attacker ML-DSA keypair whose hash does not match config.',
  },
];

interface CheckOutcomeView {
  status: Exclude<ActivityStatus, 'confirmed' | 'info'>;
  headline: string;
  detail: string;
}

function StatusBadge({ status }: { status: ActivityStatus }) {
  if (status === 'confirmed') {
    return <span className="status-badge badge-confirmed"><CheckCircle2 size={13} />Confirmed on-chain</span>;
  }
  if (status === 'sim_rejected') {
    return <span className="status-badge badge-sim-rejected"><ShieldAlert size={13} />Rejected by contract · RPC simulation</span>;
  }
  if (status === 'network_error') {
    return <span className="status-badge badge-network-err"><WifiOff size={13} />Network error</span>;
  }
  if (status === 'sim_unexpected') {
    return <span className="status-badge badge-sim-unexpected"><AlertTriangle size={13} />Unexpected simulation result</span>;
  }
  return <span className="status-badge badge-info">Session update</span>;
}

function extractTxHash(message: string): string | undefined {
  const match = message.match(/\b([0-9a-f]{64})\b/i);
  return match ? match[1] : undefined;
}

export default function Sandbox({ focusChecks = false }: { focusChecks?: boolean }) {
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
  // Track confirmed operations in this session. Quarantine also changes the
  // vault total, and rotation or unlocking also advances the PQ nonce.
  const [invoiceCredited, setInvoiceCredited] = useState(false);
  const [lockdownSweep, setLockdownSweep] = useState(false);
  const [nextScheme, setNextScheme] = useState<PqScheme>('MlDsa87');
  const [action, setAction] = useState<'split' | 'deposit' | 'treasury'>(() =>
    focusChecks ? 'treasury' : 'split',
  );
  const [checkResults, setCheckResults] = useState<Partial<Record<AuthCheckId, CheckOutcomeView>>>({});

  useEffect(() => {
    if (!focusChecks) return;
    setAction('treasury');
    if (!session) {
      window.scrollTo(0, 0);
      return;
    }
    const frame = requestAnimationFrame(() => {
      document.getElementById('auth-checks')?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusChecks, session]);

  const cap = parseXlm(dailyCapXlm, true);
  const deposit = parseXlm(depositXlm);
  const sweep = parseXlm(sweepXlm);
  const m = parseId(merchantId);
  const i = parseId(invoiceSeq);
  const id = m === null || i === null ? null : packRouteId(m, i);
  const currentMuxedId = id === SPLIT_INVOICE_ID || id === unknownMuxedId ? null : id;
  const registered = currentMuxedId !== null && routes.includes(currentMuxedId);
  const balance = route && route.id === currentMuxedId ? route.balance : null;
  const ready = registered && sweep !== null && balance !== null && balance >= sweep;
  const currentWAddress = session && currentMuxedId !== null
    ? encodeMuxedDepositAddress(session.contractId, currentMuxedId) : '';
  const unknownWAddress = session ? encodeMuxedDepositAddress(session.contractId, unknownMuxedId) : '';

  function pushLog(status: ActivityStatus, title: string, detail: string, txUrl?: string) {
    setLogs(prev => [{status, title, detail, txUrl, time: new Date().toLocaleTimeString()}, ...prev]);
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

  async function runAction(label: string, fn: () => Promise<void>) {
    setBusy(label);
    try {
      await fn();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const message = decodeContractError(raw);
      const txHash = extractTxHash(raw);
      pushLog('network_error', label, message, txHash ? transactionUrl(txHash) : undefined);
    } finally {
      setBusy('');
    }
  }

  function launchWithCheckout() {
    if (cap === null) return;
    return runAction('Running live #1001 checkout', async () => {
      const { session: fresh, splitUrl: url } = await deployAndRunCheckout1001(
        selectedScheme,
        cap,
        (title, detail, txUrl) => {
          setBusy(title);
          pushLog(txUrl ? 'confirmed' : 'info', title, detail, txUrl);
        },
      );
      setSession(fresh);
      setRoutes([SPLIT_INVOICE_ID]);
      setSplitUrl(url);
      setCheckResults({});
      setNextScheme(selectedScheme === 'MlDsa87' ? 'MlDsa65' : 'MlDsa87');
      setAction(focusChecks ? 'treasury' : 'split');
      await refreshState(fresh);
    });
  }

  function launchEmptyVault() {
    if (cap === null) return;
    return runAction('Deploying testnet vault', async () => {
      const fresh = await deployVault(selectedScheme, cap, (title, detail, txUrl) => {
        setBusy(title);
        pushLog(txUrl ? 'confirmed' : 'info', title, detail, txUrl);
      });
      setSession(fresh);
      setRoutes([]);
      setSplitUrl('');
      setCheckResults({});
      setNextScheme(selectedScheme === 'MlDsa87' ? 'MlDsa65' : 'MlDsa87');
      setAction(focusChecks ? 'treasury' : 'deposit');
      await refreshState(fresh);
    });
  }

  function settleInvoice() {
    if (!session || splitUrl) return;
    return runAction('Settling invoice #1001', async () => {
      if (!routes.includes(SPLIT_INVOICE_ID)) {
        const reg = await session.client.registerRoute(session.admin, {
          muxedId: SPLIT_INVOICE_ID, asset: session.xlmSac, expectedAmount: invoice.amount,
          expiresAt: 0n, autoSplit: true,
          splits: session.recipients.map((recipient, index) => ({recipient, bps: invoice.bps[index]})),
        });
        setRoutes(prev => [...prev, SPLIT_INVOICE_ID]);
        pushLog('confirmed', 'Split invoice #1001 registered', 'Merchant 1 · Invoice #1001', transactionUrl(reg.hash));
      }
      setBusy('Paying three recipients');
      const result = await session.client.depositMuxed(session.customer, {
        toMuxedWAddress: encodeMuxedDepositAddress(session.contractId, SPLIT_INVOICE_ID),
        asset: session.xlmSac, amount: invoice.offered,
      });
      const [accepted, unpulled] = result.retval;
      setSplitUrl(transactionUrl(result.hash));
      pushLog(
        'confirmed',
        'Invoice #1001 settled',
        `${fmtXlm(accepted)} collected · ${fmtXlm(unpulled)} left untouched with customer`,
        transactionUrl(result.hash),
      );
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
      pushLog('confirmed', 'Treasury key rotated', `${schemeLabel(session.pqKey.scheme)} → ${schemeLabel(nextScheme)}`, transactionUrl(res.hash));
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
        'confirmed',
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
    const label = useUnknown ? 'Sending to unknown #9999' : `Sending ${fmtXlm(deposit)} to #${invoiceSeq}`;
    await runAction(label, async () => {
      const amount = deposit;
      const res = await session.client.sendPassiveSacTransfer(session.customer, {
        assetContractId: session.xlmSac,
        toMuxedWAddress: targetW,
        amount,
      });
      pushLog(
        'confirmed',
        `Direct SAC transfer landed on W... (${fmtXlm(amount)})`,
        `Zero memo used · Ledger ${res.ledger} -> ${shortAddr(targetW)}`,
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
        if (dep.muxedId === defaultDepositId && rec.retval === false) setInvoiceCredited(true);
        newlyReconciled++;
        pushLog(
          'confirmed',
          rec.retval
            ? `Quarantined unknown W... deposit (ID ${dep.muxedId})`
            : `Reconciled #${dep.invoiceSeq} into sub-ledger (${fmtXlm(dep.amount)})`,
          `to_muxed_id=${dep.muxedId} · Quarantined=${String(rec.retval)}`,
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
        'confirmed',
        `Refunded quarantined deposit (${fmtXlm(quarantineBal)})`,
        `Returned safely to customer ${shortAddr(session.customer.publicKey())}`,
        transactionUrl(res.hash),
      );
      await refreshState(session);
    });
  }

  async function handleOperationalSweep() {
    if (!session || currentMuxedId === null || sweep === null) return;
    await runAction('Executing Tier-1 Ed25519 sweep', async () => {
      const amount = sweep;
      const res = await session.client.sweepOperational(session.admin, {
        asset: session.xlmSac,
        recipient: session.treasury,
        muxedId: currentMuxedId,
        amount,
      });
      pushLog(
        'confirmed',
        `Tier-1 Ed25519 sweep (${fmtXlm(amount)})`,
        `CPU: ${res.instructions?.toLocaleString() ?? 'n/a'} insn · Fee: ${res.minResourceFee} stroops · XDR: ${res.xdrBase64Bytes} B`,
        transactionUrl(res.hash),
      );
      await refreshState(session);
    });
  }

  async function handleEmergencyLockdown() {
    if (!session) return;
    await runAction('Engaging emergency lockdown', async () => {
      const res = await session.client.engageEmergencyLockdown(session.admin);
      pushLog(
        'confirmed',
        'Emergency lockdown engaged',
        'Ed25519 hot sweeps and refunds are now blocked. ML-DSA remains active.',
        transactionUrl(res.hash),
      );
      await refreshState(session);
    });
  }

  async function handleLivePostQuantumSweep() {
    if (!session || !config || currentMuxedId === null || sweep === null) return;
    await runAction(`Signing ${schemeLabel(session.pqKey.scheme)} & sweeping`, async () => {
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

      const t0 = performance.now();
      const proof = signPqProof({ keypair: session.pqKey, digest, context: PQ_CONTEXT.SWEEP, deadline });
      const signMs = (performance.now() - t0).toFixed(1);

      const res = await session.client.sweepPostQuantum(session.admin, {
        asset: session.xlmSac,
        recipient: session.treasury,
        muxedId: currentMuxedId,
        amount,
        proof,
      });
      if (config.quantumLockdown && currentMuxedId === defaultDepositId) setLockdownSweep(true);
      pushLog(
        'confirmed',
        `${schemeLabel(session.pqKey.scheme)} sweep (${fmtXlm(amount)})`,
        `Local sign: ${signMs} ms · Nonce #${config.pqNonce} · CPU: ${res.instructions?.toLocaleString() ?? 'n/a'} insn · Fee: ${res.minResourceFee} stroops`,
        transactionUrl(res.hash),
      );
      await refreshState(session);
    });
  }

  async function handleLiftLockdownPq() {
    if (!session || !config) return;
    await runAction('Lifting lockdown via ML-DSA', async () => {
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
        'confirmed',
        `Lockdown lifted via ${schemeLabel(session.pqKey.scheme)}`,
        `Tier-1 operational sweeps restored (nonce #${config.pqNonce}).`,
        transactionUrl(res.hash),
      );
      await refreshState(session);
    });
  }

  function recordSimulationOutcome(spec: AuthCheckSpec, result: SimulationOnlyResult) {
    let view: CheckOutcomeView;
    if (result.status === 'network_error') {
      view = { status: 'network_error', headline: 'Network / RPC error', detail: result.message };
    } else if (result.status === 'unexpected_pass') {
      view = {
        status: 'sim_unexpected',
        headline: 'Unexpected simulation pass',
        detail: result.note,
      };
    } else if (result.matchedExpected) {
      view = {
        status: 'sim_rejected',
        headline: spec.expectedError,
        detail: result.decodedError,
      };
    } else {
      view = {
        status: 'sim_unexpected',
        headline: `Expected ${spec.expectedError}`,
        detail: `Got different rejection: ${result.decodedError}`,
      };
    }
    setCheckResults(prev => ({ ...prev, [spec.id]: view }));
    pushLog(view.status, `Auth check · ${spec.title}`, view.detail);
  }

  async function executeSingleCheck(spec: AuthCheckSpec, currentCfg: VaultConfigView) {
    if (!session) return;
    const targetMuxedId = currentMuxedId ?? defaultDepositId;
    const probeAmount = sweep ?? 1_000_000n;
    const adminPub = session.admin.publicKey();

    let result: SimulationOnlyResult;
    if (spec.id === 'whitelist') {
      result = await session.client.simulateOperationalSweep(
        adminPub,
        {
          asset: session.xlmSac,
          recipient: Keypair.random().publicKey(),
          muxedId: targetMuxedId,
          amount: 100n,
        },
        spec.expectedError,
      );
    } else if (spec.id === 'dailyCap') {
      const overCapAmount = currentCfg.dailyEd25519Limit + 1n;
      result = await session.client.simulateOperationalSweep(
        adminPub,
        {
          asset: session.xlmSac,
          recipient: session.treasury,
          muxedId: targetMuxedId,
          amount: overCapAmount,
        },
        spec.expectedError,
      );
    } else if (spec.id === 'lockdown') {
      result = await session.client.simulateOperationalSweep(
        adminPub,
        {
          asset: session.xlmSac,
          recipient: session.treasury,
          muxedId: targetMuxedId,
          amount: 100n,
        },
        spec.expectedError,
      );
    } else {
      const deadline = deadlineInTenMinutes();
      const digest = computeSweepDigest({
        networkPassphrase: Networks.TESTNET,
        vaultContractId: session.contractId,
        nonce: currentCfg.pqNonce,
        deadline,
        asset: session.xlmSac,
        recipient: session.treasury,
        muxedId: targetMuxedId,
        amount: probeAmount,
      });
      const signingKey = spec.id === 'wrongKey' ? generatePqKeypair(session.pqKey.scheme) : session.pqKey;
      const context = spec.id === 'wrongCtx' ? PQ_CONTEXT.POLICY : PQ_CONTEXT.SWEEP;
      const proof = signPqProof({ keypair: signingKey, digest, context, deadline });
      if (spec.id === 'flipBit') {
        const flipped = new Uint8Array(proof.signature);
        flipped[0] ^= 0x01;
        proof.signature = flipped;
      }
      result = await session.client.simulatePostQuantumSweep(
        adminPub,
        {
          asset: session.xlmSac,
          recipient: session.treasury,
          muxedId: targetMuxedId,
          amount: probeAmount,
          proof,
        },
        spec.expectedError,
      );
    }
    recordSimulationOutcome(spec, result);
  }

  async function handleRunCheck(spec: AuthCheckSpec) {
    if (!session || !config) return;
    setBusy(`Simulating check: ${spec.title}`);
    try {
      await executeSingleCheck(spec, config);
    } finally {
      setBusy('');
    }
  }

  async function handleRunAvailableChecks() {
    if (!session || !config) return;
    const isLocked = config.quantumLockdown;
    const runnable = AUTH_CHECKS.filter(
      spec => spec.mode === 'always' || (spec.mode === 'locked' ? isLocked : !isLocked),
    );
    setBusy(`Running ${runnable.length} simulation-only checks`);
    try {
      for (const spec of runnable) {
        setBusy(`Simulating: ${spec.title}`);
        await executeSingleCheck(spec, config);
      }
    } finally {
      setBusy('');
    }
  }

  const latest = logs[0];
  const locked = Boolean(config?.quantumLockdown);
  const step1Done = Boolean(splitUrl);
  const step2Done = invoiceCredited;
  const step3Done = lockdownSweep;

  return <>
    <div className="page-head">
      <div><h1>Testnet sandbox</h1>
        <p>{session ? 'Isolated Testnet contract with temporary in-tab keys. Reloading ends access to this vault.'
          : 'Deploy a live Counterlock vault on Stellar Testnet with Friendbot XLM. No wallet or keys required.'}</p>
      </div>
      {session && <button className="btn" disabled={!!busy}
        onClick={() => runAction('Refreshing balances', () => refreshState(session))}>
        <RefreshCw />Refresh balances</button>}
    </div>

    {!session && <div className="grid setup">
      <section className="panel block">
        <h2><Box />Launch live vault</h2>
        <p>{focusChecks
          ? 'Launch a vault to test authorization. Run five simulations before lockdown, then engage lockdown to try the sixth. No deposit is required.'
          : 'Start with a live three-way split for invoice #1001, or deploy an empty vault to try each step manually.'}</p>
        <fieldset disabled={!!busy}>
          <div className="field-block">
            <span className="field-label">Post-quantum treasury scheme</span>
            <div className="switch scheme-switch" role="group" aria-label="Treasury signature">
              {schemes.map(s => <button key={s.code} type="button" aria-pressed={selectedScheme === s.scheme}
                onClick={() => setSelectedScheme(s.scheme)}>ML-DSA-{s.code}</button>)}
            </div>
            <p className="field-hint">NIST category {PQ_SCHEME_META[selectedScheme].nistLevel} · {PQ_SCHEME_META[selectedScheme].pkBytes.toLocaleString('en-US')} B public key → 32 B on-chain pubkey field</p>
          </div>
          <Field label="Ed25519 daily hot limit (XLM)" value={dailyCapXlm} onChange={setDailyCapXlm} numeric invalid={cap === null} />
          {cap === null && <p role="alert">Use a non-negative amount with up to 7 decimal places.</p>}
          <div className="launch-actions">
            <button className="btn primary" onClick={launchWithCheckout} disabled={cap === null || !!busy}>
              {busy ? <><LoaderCircle className="spin" />{busy}…</> : <>Run live #1001 checkout <ArrowRight /></>}
            </button>
            <button className="btn" onClick={launchEmptyVault} disabled={cap === null || !!busy}>
              Deploy empty vault
            </button>
          </div>
          <p className="field-hint">Runs staged Testnet RPC transactions (Friendbot + contract deploy + init). If confirmation times out, check the transaction link before retrying.</p>
        </fieldset>
      </section>
      <section className="panel block tour">
        <h2><Network />3-step guided walkthrough</h2>
        <ol>
          <li><strong>Checkout (#1001)</strong><p>Customer offers 0.15 XLM on a 0.1000003 XLM invoice. Three payees are paid directly; 0.0499997 XLM stays untouched.</p></li>
          <li><strong>Fund &amp; Reconcile (#1002)</strong><p>Because #1001 pays recipients directly, register #1002, send 0.5 XLM without a memo, and reconcile to load sweepable vault funds.</p></li>
          <li><strong>Lock &amp; Recover (ML-DSA)</strong><p>Run 6 simulation-only authorization checks, engage lockdown, and sweep with native Protocol 30 ML-DSA.</p></li>
        </ol>
      </section>
    </div>}

    <div aria-live="polite">
      {(busy || latest) && <div className={'notice ' + (busy ? 'info' : latest.status)}>
        {busy ? <><LoaderCircle className="spin" size={17} /> {busy}…</> : <>
          <StatusBadge status={latest.status} />
          <span>{latest.title} · {latest.detail}</span>
          {latest.txUrl && <LabLink href={latest.txUrl}>Receipt</LabLink>}
          {!session && latest.status === 'network_error' && <a href="#overview">View recorded run →</a>}
        </>}
      </div>}
    </div>

    {session && config && snapshot && <>
      <section className="panel stepper" aria-label="Contract-verified 3-step walkthrough">
        <button
          className={'step-card' + (step1Done ? ' done' : action === 'split' ? ' active' : '')}
          onClick={() => setAction('split')}
        >
          <span className="step-num">{step1Done ? <Check size={14} /> : '1'}</span>
          <div>
            <strong>Checkout (#1001)</strong>
            <span>{step1Done ? 'Three-way split confirmed' : 'Settle exact invoice split'}</span>
          </div>
        </button>
        <button
          className={'step-card' + (step2Done ? ' done' : action === 'deposit' ? ' active' : '')}
          onClick={() => setAction('deposit')}
        >
          <span className="step-num">{step2Done ? <Check size={14} /> : '2'}</span>
          <div>
            <strong>Fund &amp; Reconcile (#1002)</strong>
            <span>{step2Done ? 'Invoice #1002 credited' : 'Load vault balance for sweeps'}</span>
          </div>
        </button>
        <button
          className={'step-card' + (step3Done ? ' done' : action === 'treasury' ? ' active' : '')}
          onClick={() => setAction('treasury')}
        >
          <span className="step-num">{step3Done ? <Check size={14} /> : '3'}</span>
          <div>
            <strong>Lock &amp; Recover (ML-DSA)</strong>
            <span>{step3Done ? 'ML-DSA sweep in lockdown confirmed' : 'Run auth checks, lock & sweep'}</span>
          </div>
        </button>
      </section>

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
            {action === 'treasury' ? 'Treasury & authorization checks' : action === 'split' ? 'Step 1 · Split invoice #1001' : 'Step 2 · Invoice #1002 & quarantine'}
          </h2>
          <div className="switch" role="group" aria-label="Sandbox workflow">
            <button aria-pressed={action === 'split'} onClick={() => setAction('split')}>1. Auto-split</button>
            <button aria-pressed={action === 'deposit'} onClick={() => setAction('deposit')}>2. Deposit</button>
            <button aria-pressed={action === 'treasury'} onClick={() => setAction('treasury')}>3. Treasury</button>
          </div>
        </div>
        <fieldset disabled={!!busy}>
          {action === 'split' && <div className="grid">
            <div>
              <h3>Collect only the amount due</h3>
              <p>The customer offers {fmtXlm(invoice.offered)}. Counterlock collects {fmtXlm(invoice.amount)} and leaves {fmtXlm(invoice.offered - invoice.amount)} untouched.</p>
              <CopyAddress value={encodeMuxedDepositAddress(session.contractId, SPLIT_INVOICE_ID)} label="split invoice address" />
              <div className="row">
                {splitUrl ? <>
                  <LabLink href={splitUrl}>View confirmed split</LabLink>
                  <button className="btn primary" onClick={() => setAction('deposit')}>Next: Fund #1002 <ArrowRight /></button>
                </> : <button className="btn primary" onClick={settleInvoice}>Pay &amp; split invoice <ArrowRight /></button>}
              </div>
              <p className="field-hint">Auto-split sends funds directly to the 3 recipients, so the vault holds 0 XLM until you fund invoice #1002 in Step 2.</p>
            </div>
            <div>
              <h3>{splitUrl ? 'Settled' : 'Expected'} payouts</h3>
              {splitInvoice(invoice.amount).map((amount, index) =>
                <div className="proof-row" key={index}>
                  <strong>{['Merchant','Platform','Affiliate'][index]} · {invoice.bps[index]/100}%</strong>
                  <CopyAddress value={session.recipients[index]} label="recipient" />
                  <code>{fmtXlm(amount)}</code>
                </div>)}
              <p>Integer remainder stroops go to the merchant so zero stroops are stranded.</p>
            </div>
          </div>}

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
              <p>Read SAC transfer events from Stellar RPC and credit registered invoices into sweepable vault balance. Unknown IDs go to quarantine.</p>
              <div className="row">
                <button className={'btn' + (snapshot.unreconciledSurplus > 0n ? ' primary' : '')}
                  onClick={handleScanAndReconcile}>3. Scan &amp; reconcile</button>
                {!!balance && <button className="btn primary" onClick={() => setAction('treasury')}>Next: Lock &amp; recover <ArrowRight /></button>}
              </div>
              {registered && balance === null && <p>Refresh balances to load this invoice.</p>}
              <details>
                <summary>Try stray unknown transfer (#9999)</summary>
                <p>Send the same payment amount to unregistered #9999, scan above to isolate it in quarantine, then refund.</p>
                <div className="row">
                  <button className="btn" disabled={!deposit} onClick={() => handlePassiveDeposit(true)}>Send to #9999</button>
                  <button className="btn" disabled={quarantineBal <= 0n || locked} onClick={handleRefundQuarantine}>
                    Refund {fmtXlm(quarantineBal)}</button>
                </div>
                {locked && <p className="warning">Lift lockdown in Treasury to enable refunds.</p>}
              </details>
              {observedEvents.map(ev => <div className="proof-row" key={ev.eventId}>
                <span>#{ev.invoiceSeq} · {fmtXlm(ev.amount)} · Ledger {ev.ledger}</span>
                <LabLink href={transactionUrl(ev.txHash)}>Transfer</LabLink>
              </div>)}
            </div>
          </div>}

          {action === 'treasury' && <>
            <div className="grid">
              <div>
                <h3>Live sweep to treasury</h3>
                <p>Invoice #{invoiceSeq} → {shortAddr(session.treasury)}</p>
                <Field label="Withdrawal (XLM)" value={sweepXlm} onChange={setSweepXlm} numeric invalid={!sweep} />
                {!ready && <p className="warning">{!sweep ? 'Enter a positive amount with up to 7 decimal places.' :
                  'Reconcile invoice #1002 in Step 2 to fund a sweepable vault balance (simulation checks below work immediately).'}</p>}
                <div className="row">
                  <button className="btn" disabled={!ready || locked} onClick={handleOperationalSweep}>Ed25519 sweep</button>
                  <button className="btn primary" disabled={!ready} onClick={handleLivePostQuantumSweep}>
                    Sign with {schemeLabel(config.pqScheme)}</button>
                </div>
              </div>
              <div>
                <h3>Emergency lockdown &amp; key rotation</h3>
                <p>Lockdown immediately pauses hot-key sweeps and refunds. Native Protocol 30 ML-DSA can still sweep or lift lockdown.</p>
                <button className={'btn ' + (locked ? 'primary' : 'warning')}
                  onClick={locked ? handleLiftLockdownPq : handleEmergencyLockdown}>
                  <ShieldCheck />{locked ? 'Sign to lift lockdown' : 'Engage lockdown'}</button>
                <details>
                  <summary>Rotate treasury ML-DSA key</summary>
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
            </div>

            <div className="auth-panel" id="auth-checks">
              <div className="panel-head">
                <div>
                  <h3>Authorization checks · Simulation Only</h3>
                  <p>Runs Soroban RPC <code>simulateTransaction</code> directly without signing or submitting. Never mutates vault state or spends fees.</p>
                </div>
                <button className="btn" onClick={handleRunAvailableChecks}>
                  <Play size={15} />Run available checks ({locked ? '4' : '5'})
                </button>
              </div>
              <div className="checks-grid">
                {AUTH_CHECKS.map(spec => {
                  const unavailable = (spec.mode === 'locked' && !locked) || (spec.mode === 'unlocked' && locked);
                  const outcome = checkResults[spec.id];
                  return (
                    <div className="check-card" key={spec.id}>
                      <div className="check-top">
                        <div>
                          <strong>{spec.title}</strong>
                          <code>{spec.target} → {spec.expectedError}</code>
                        </div>
                        <button
                          className="btn check-run-btn"
                          disabled={unavailable || !!busy}
                          onClick={() => handleRunCheck(spec)}
                        >
                          Simulate
                        </button>
                      </div>
                      <p>{spec.summary}</p>
                      {unavailable && (
                        <p className="field-hint">
                          {spec.mode === 'locked'
                            ? 'Engage emergency lockdown above to run this check.'
                            : 'Lift lockdown above to test unlocked hot-key limits.'}
                        </p>
                      )}
                      {outcome && (
                        <div className="check-outcome">
                          <StatusBadge status={outcome.status} />
                          <code>{outcome.detail}</code>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </>}
        </fieldset>
      </section>
    </>}

    {!!logs.length && <section className="panel block log">
      <h2><History />Session activity</h2>
      {logs.map((entry, index) => <div key={logs.length - index} className={'entry ' + entry.status}>
        <div>
          <div className="entry-head">
            <StatusBadge status={entry.status} />
            <strong>{entry.title}</strong>
          </div>
          <p>{entry.detail}</p>
        </div>
        <time>{entry.time}</time>
        {entry.txUrl && <LabLink href={entry.txUrl}>Receipt</LabLink>}
      </div>)}
    </section>}
  </>;
}
