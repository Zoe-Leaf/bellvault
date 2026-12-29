import { useMemo, useState } from 'react';
import {
  Address,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import {
  BellVaultClient,
  PQ_CONTEXT,
  PQ_SCHEME_META,
  type AccountingSnapshotView,
  type AssetRiskFlags,
  type ObservedPassiveDeposit,
  type PqKeypair,
  type PqScheme,
  type VaultConfigView,
  buildStellarLabContractUrl,
  buildStellarLabTxUrl,
  bytesToHex,
  computeLockdownDigest,
  computeSweepDigest,
  decodeContractError,
  decodeMuxedDepositAddress,
  encodeMuxedDepositAddress,
  generatePqKeypair,
  hexToBytes,
  inspectStellarAssetFlags,
  packRouteId,
  scanPassiveMuxedDeposits,
  signPqProof,
} from '@bellvault/sdk';
import { VERIFIED_PROOF } from './verifiedProof';

const RPC_URL = 'https://soroban-testnet.stellar.org';
const NETWORK_PASSPHRASE = Networks.TESTNET;

interface LogEntry {
  id: number;
  kind: 'ok' | 'err' | 'info';
  title: string;
  detail: string;
  txUrl?: string;
  time: string;
}

interface SandboxSession {
  contractId: string;
  client: BellVaultClient;
  admin: Keypair;
  treasury: Keypair;
  customer: Keypair;
  attacker: Keypair;
  pqKey: PqKeypair;
  xlmSac: string;
  startLedger: number;
}

function fmtXlm(stroops: bigint | string): string {
  const n = typeof stroops === 'string' ? BigInt(stroops) : stroops;
  const whole = n / 10_000_000n;
  const frac = (n < 0n ? -n : n) % 10_000_000n;
  return `${whole}.${frac.toString().padStart(7, '0').replace(/0+$/, '') || '0'} XLM`;
}

function shortAddr(addr: string): string {
  if (addr.length <= 16) return addr;
  return `${addr.slice(0, 8)}...${addr.slice(-6)}`;
}

export default function App() {
  const [tab, setTab] = useState<'sandbox' | 'benchmarks' | 'tools'>('sandbox');
  const [busy, setBusy] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  // Sandbox setup state
  const [selectedScheme, setSelectedScheme] = useState<PqScheme>('MlDsa65');
  const [dailyCapXlm, setDailyCapXlm] = useState('0.15');
  const [session, setSession] = useState<SandboxSession | null>(null);
  const [config, setConfig] = useState<VaultConfigView | null>(null);
  const [snapshot, setSnapshot] = useState<AccountingSnapshotView | null>(null);
  const [routeSubBal, setRouteSubBal] = useState<bigint>(0n);
  const [quarantineBal, setQuarantineBal] = useState<bigint>(0n);
  const [observedEvents, setObservedEvents] = useState<ObservedPassiveDeposit[]>([]);

  // Route & sweep inputs
  const [merchantId, setMerchantId] = useState('1');
  const [invoiceSeq, setInvoiceSeq] = useState('1001');
  const [depositXlm, setDepositXlm] = useState('0.5');
  const [sweepXlm, setSweepXlm] = useState('0.1');
  const [routeRegistered, setRouteRegistered] = useState(false);

  // Tools tab state
  const [toolContractId, setToolContractId] = useState(VERIFIED_PROOF.contractId);
  const [toolMerchant, setToolMerchant] = useState('42');
  const [toolInvoice, setToolInvoice] = useState('1001');
  const [toolDecodeW, setToolDecodeW] = useState(
    VERIFIED_PROOF.transactions.passiveSacTransferRegistered?.wAddress ?? '',
  );
  const [assetCode, setAssetCode] = useState('USDC');
  const [assetIssuer, setAssetIssuer] = useState(
    'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  );
  const [assetFlags, setAssetFlags] = useState<AssetRiskFlags | null>(null);

  const pushLog = (kind: LogEntry['kind'], title: string, detail: string, txUrl?: string) => {
    setLogs((prev) => [
      {
        id: Date.now() + Math.random(),
        kind,
        title,
        detail,
        txUrl,
        time: new Date().toLocaleTimeString(),
      },
      ...prev,
    ]);
  };

  const currentMuxedId = useMemo(() => {
    const m = Math.max(0, Number.parseInt(merchantId || '0', 10) || 0);
    const s = Math.max(0, Number.parseInt(invoiceSeq || '0', 10) || 0);
    return packRouteId(m, s);
  }, [merchantId, invoiceSeq]);

  const unknownMuxedId = useMemo(() => packRouteId(9, 9999), []);

  const currentWAddress = useMemo(() => {
    if (!session) return '';
    return encodeMuxedDepositAddress(session.contractId, currentMuxedId);
  }, [session, currentMuxedId]);

  const unknownWAddress = useMemo(() => {
    if (!session) return '';
    return encodeMuxedDepositAddress(session.contractId, unknownMuxedId);
  }, [session, unknownMuxedId]);

  async function refreshState(s: SandboxSession, muxId: bigint = currentMuxedId) {
    const [cfg, snap, sub, unalloc] = await Promise.all([
      s.client.getConfig(s.admin.publicKey()),
      s.client.getAccountingSnapshot(s.admin.publicKey(), s.xlmSac),
      s.client.getSubBalance(s.admin.publicKey(), muxId, s.xlmSac),
      s.client.getUnallocatedBalance(s.admin.publicKey(), unknownMuxedId, s.xlmSac),
    ]);
    setConfig(cfg);
    setSnapshot(snap);
    setRouteSubBal(sub);
    setQuarantineBal(unalloc);
  }

  async function runAction(label: string, fn: () => Promise<void>) {
    setBusy(label);
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushLog('err', `${label} — Rejected / Error`, decodeContractError(msg));
    } finally {
      setBusy(null);
    }
  }

  async function launchSandbox() {
    await runAction('Launching fresh BellVault on Stellar Testnet', async () => {
      const server = new rpc.Server(RPC_URL);
      const admin = Keypair.random();
      const treasury = Keypair.random();
      const customer = Keypair.random();
      const attacker = Keypair.random();

      pushLog(
        'info',
        'Funding ephemeral Testnet actors via Friendbot',
        `Admin ${shortAddr(admin.publicKey())}, Treasury ${shortAddr(treasury.publicKey())}, Customer ${shortAddr(customer.publicKey())}`,
      );
      await Promise.all([
        server.requestAirdrop(admin.publicKey()),
        server.requestAirdrop(treasury.publicKey()),
        server.requestAirdrop(customer.publicKey()),
      ]);

      // Generate real NIST FIPS 204 keypair right in the browser!
      const t0 = performance.now();
      const pqKey = generatePqKeypair(selectedScheme);
      const keygenMs = (performance.now() - t0).toFixed(1);
      const meta = PQ_SCHEME_META[selectedScheme];
      pushLog(
        'ok',
        `Generated ${selectedScheme} keypair in browser (${keygenMs} ms)`,
        `Public key ${meta.pkBytes}B compressed to 32B SHA-256 on-chain (${meta.storageSavingsPct}% storage reduction): 0x${bytesToHex(pqKey.publicKeyHash).slice(0, 24)}...`,
      );

      // Deploy a fresh BellVault instance from the already-uploaded Testnet WASM hash!
      const account = await server.getAccount(admin.publicKey());
      const salt = new Uint8Array(32);
      crypto.getRandomValues(salt);
      const wasmHashBytes = hexToBytes(VERIFIED_PROOF.wasmHash);
      const deployTx = new TransactionBuilder(account, {
        fee: '100000',
        networkPassphrase: NETWORK_PASSPHRASE,
      })
        .addOperation(
          Operation.createCustomContract({
            address: Address.fromString(admin.publicKey()),
            wasmHash: wasmHashBytes,
            salt: salt,
          }),
        )
        .setTimeout(60)
        .build();

      const sim = await server.simulateTransaction(deployTx);
      if (rpc.Api.isSimulationError(sim)) {
        throw new Error(sim.error);
      }
      const prepared = rpc.assembleTransaction(deployTx, sim).build();
      prepared.sign(admin);
      const sent = await server.sendTransaction(prepared);
      if (sent.status === 'ERROR') {
        throw new Error(JSON.stringify(sent.errorResult));
      }
      let polled = await server.getTransaction(sent.hash);
      while (polled.status === 'NOT_FOUND') {
        await new Promise((r) => setTimeout(r, 1500));
        polled = await server.getTransaction(sent.hash);
      }
      if (polled.status !== 'SUCCESS' || !polled.returnValue) {
        throw new Error(`Contract deploy failed: ${polled.status}`);
      }
      const contractId = String(scValToNative(polled.returnValue));
      pushLog(
        'ok',
        'Deployed live BellVault contract on Stellar Testnet',
        `Contract ID: ${contractId} (ledger ${polled.ledger})`,
        buildStellarLabContractUrl(contractId, 'testnet'),
      );

      const client = new BellVaultClient({
        rpcUrl: RPC_URL,
        contractId,
        networkPassphrase: NETWORK_PASSPHRASE,
      });
      const xlmSac = client.nativeXlmSacId();
      const capStroops = BigInt(Math.round((Number.parseFloat(dailyCapXlm) || 0.15) * 10_000_000));
      const initRes = await client.init(admin, {
        admin: admin.publicKey(),
        pqScheme: selectedScheme,
        pqPubkeyHash: pqKey.publicKeyHash,
        dailyEd25519Limit: capStroops,
        initialAsset: xlmSac,
        defaultTreasury: treasury.publicKey(),
      });
      pushLog(
        'ok',
        'Initialized BellVault with hash-committed PQ key',
        `Daily Ed25519 cap: ${fmtXlm(capStroops)} | Scheme: ${selectedScheme} | Fee: ${initRes.minResourceFee} stroops`,
        initRes.labUrl,
      );

      const newSession: SandboxSession = {
        contractId,
        client,
        admin,
        treasury,
        customer,
        attacker,
        pqKey,
        xlmSac,
        startLedger: initRes.ledger,
      };
      setSession(newSession);
      setRouteRegistered(false);
      setObservedEvents([]);
      await refreshState(newSession, currentMuxedId);
    });
  }

  async function handleRegisterRoute() {
    if (!session) return;
    await runAction('Registering CAP-0084 route', async () => {
      const res = await session.client.registerRoute(session.admin, {
        muxedId: currentMuxedId,
        asset: session.xlmSac,
        expectedAmount: 0n,
        expiresAt: 0n,
        autoSplit: false,
        splits: [],
      });
      setRouteRegistered(true);
      pushLog(
        'ok',
        `Registered Route (Merchant #${merchantId}, Invoice #${invoiceSeq})`,
        `W... deposit address ready: ${currentWAddress}`,
        res.labUrl,
      );
      await refreshState(session);
    });
  }

  async function handlePassiveDeposit(useUnknown: boolean) {
    if (!session) return;
    const targetW = useUnknown ? unknownWAddress : currentWAddress;
    const label = useUnknown
      ? 'Sending passive SAC transfer to UNREGISTERED W... address'
      : 'Sending passive SAC transfer to registered W... address';
    await runAction(label, async () => {
      const amount = BigInt(Math.round((Number.parseFloat(depositXlm) || 0.5) * 10_000_000));
      const res = await session.client.sendPassiveSacTransfer(session.customer, {
        assetContractId: session.xlmSac,
        toMuxedWAddress: targetW,
        amount,
      });
      pushLog(
        'ok',
        `Passive SAC XLM transfer landed on W... (${fmtXlm(amount)})`,
        `Zero memo used! Ledger ${res.ledger} -> ${targetW}`,
        res.labUrl,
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
      setObservedEvents(found);
      if (found.length === 0) {
        pushLog('info', 'No passive SAC transfer events yet', 'Send XLM to a W... address first.');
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
          rec.labUrl,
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
        res.labUrl,
      );
      await refreshState(session);
    });
  }

  async function handleOperationalSweep() {
    if (!session) return;
    await runAction('Executing Tier-1 Ed25519 Operational Sweep', async () => {
      const amount = BigInt(Math.round((Number.parseFloat(sweepXlm) || 0.1) * 10_000_000));
      const res = await session.client.sweepOperational(session.admin, {
        asset: session.xlmSac,
        recipient: session.treasury.publicKey(),
        muxedId: currentMuxedId,
        amount,
      });
      pushLog(
        'ok',
        `Tier-1 Ed25519 Sweep succeeded (${fmtXlm(amount)})`,
        `CPU: ${res.instructions?.toLocaleString() ?? 'n/a'} insn | Fee: ${res.minResourceFee} stroops | XDR: ${res.xdrBase64Bytes}B`,
        res.labUrl,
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
        'QUANTUM LOCKDOWN ENGAGED (asymmetric panic switch)',
        'All Ed25519 hot-key withdrawals are now frozen on-chain. Only ML-DSA signatures can sweep or unlock.',
        res.labUrl,
      );
      await refreshState(session);
    });
  }

  async function handlePostQuantumSweep(tamperMode: 'none' | 'flipBit' | 'wrongCtx' | 'wrongKey') {
    if (!session || !config) return;
    const labelMap = {
      none: `Signing ${session.pqKey.scheme} in browser & executing PQ Sweep`,
      flipBit: 'Adversarial Test: 1-Bit ML-DSA Signature Tamper',
      wrongCtx: 'Adversarial Test: Cross-Action FIPS 204 Context Replay',
      wrongKey: 'Adversarial Test: Substituted Attacker ML-DSA Key',
    };
    await runAction(labelMap[tamperMode], async () => {
      const amount = BigInt(Math.round((Number.parseFloat(sweepXlm) || 0.1) * 10_000_000));
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const digest = computeSweepDigest({
        networkPassphrase: NETWORK_PASSPHRASE,
        vaultContractId: session.contractId,
        nonce: config.pqNonce,
        deadline,
        asset: session.xlmSac,
        recipient: session.treasury.publicKey(),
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
        recipient: session.treasury.publicKey(),
        muxedId: currentMuxedId,
        amount,
        proof,
      });
      pushLog(
        'ok',
        `Post-Quantum ${session.pqKey.scheme} Sweep VERIFIED ON-CHAIN (${fmtXlm(amount)})`,
        `Browser sign: ${signMs}ms | Nonce #${config.pqNonce} | CPU: ${res.instructions?.toLocaleString() ?? 'n/a'} insn | Fee: ${res.minResourceFee} stroops | XDR: ${res.xdrBase64Bytes}B`,
        res.labUrl,
      );
      await refreshState(session);
    });
  }

  async function handleLiftLockdownPq() {
    if (!session || !config) return;
    await runAction('Lifting Quantum Lockdown via ML-DSA signature', async () => {
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const digest = computeLockdownDigest({
        networkPassphrase: NETWORK_PASSPHRASE,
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
        `Quantum Lockdown LIFTED via ${session.pqKey.scheme}`,
        `Ed25519 Tier-1 operational sweeps restored (nonce #${config.pqNonce}).`,
        res.labUrl,
      );
      await refreshState(session);
    });
  }

  async function handleAttackNonWhitelisted() {
    if (!session) return;
    await runAction('Adversarial Test: Compromised Admin Non-Whitelisted Drain', async () => {
      await session.client.sweepOperational(session.admin, {
        asset: session.xlmSac,
        recipient: session.attacker.publicKey(),
        muxedId: currentMuxedId,
        amount: 100n,
      });
    });
  }

  // Tool computations
  const encodedToolW = useMemo(() => {
    try {
      const id = packRouteId(
        Math.max(0, Number.parseInt(toolMerchant || '0', 10) || 0),
        Math.max(0, Number.parseInt(toolInvoice || '0', 10) || 0),
      );
      return { w: encodeMuxedDepositAddress(toolContractId.trim(), id), id, error: null };
    } catch (e) {
      return { w: '', id: 0n, error: e instanceof Error ? e.message : String(e) };
    }
  }, [toolContractId, toolMerchant, toolInvoice]);

  const decodedToolW = useMemo(() => {
    if (!toolDecodeW.trim()) return null;
    try {
      return { data: decodeMuxedDepositAddress(toolDecodeW.trim()), error: null };
    } catch (e) {
      return { data: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [toolDecodeW]);

  async function handleInspectAsset() {
    await runAction('Inspecting Stellar Horizon Asset Flags', async () => {
      const res = await inspectStellarAssetFlags({
        assetCode: assetCode.trim(),
        assetIssuer: assetIssuer.trim(),
      });
      setAssetFlags(res);
    });
  }

  return (
    <div className="shell">
      <header className="header">
        <div className="brand">
          <h1>
            BellVault <span className="badge accent">Protocol 30 &quot;Bell&quot;</span>
          </h1>
          <p>
            Single-contract institutional deposit router (<strong>CAP-0084</strong> <code>W...</code>{' '}
            muxed contract addresses + RPC <code>getEvents</code> reconciler) protected by
            hash-committed native <strong>CAP-0087 ML-DSA</strong> post-quantum treasury controls.
          </p>
        </div>
        <div className="badges">
          <span className="badge green">Stellar Testnet Live</span>
          <a className="badge" href={VERIFIED_PROOF.contractLabUrl} target="_blank" rel="noreferrer">
            Verified Contract: {shortAddr(VERIFIED_PROOF.contractId)} ↗
          </a>
        </div>
      </header>

      <nav className="tabs">
        <button
          className={`tab ${tab === 'sandbox' ? 'active' : ''}`}
          onClick={() => setTab('sandbox')}
        >
          1. Live Testnet Sandbox (Zero Wallet Needed)
        </button>
        <button
          className={`tab ${tab === 'benchmarks' ? 'active' : ''}`}
          onClick={() => setTab('benchmarks')}
        >
          2. Protocol 30 Benchmarks &amp; On-Chain Proofs
        </button>
        <button
          className={`tab ${tab === 'tools' ? 'active' : ''}`}
          onClick={() => setTab('tools')}
        >
          3. W... Codec &amp; Asset Clawback Guard
        </button>
      </nav>

      {tab === 'sandbox' && (
        <>
          <section className="card">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div>
                <h2>Interactive Live Testnet Vault Session</h2>
                <p className="muted" style={{ margin: '0 0 12px' }}>
                  Deploys a fresh BellVault instance on Stellar Testnet from verified WASM hash{' '}
                  <code>{VERIFIED_PROOF.wasmHash.slice(0, 14)}...</code>, auto-funded via Friendbot.
                  Every click executes a real on-chain Testnet transaction.
                </p>
              </div>
              {session && (
                <a
                  className="badge accent"
                  href={buildStellarLabContractUrl(session.contractId, 'testnet')}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open Vault in Stellar Lab ↗
                </a>
              )}
            </div>

            <div className="row">
              <div className="field" style={{ maxWidth: 240 }}>
                <label>FIPS 204 ML-DSA Security Level</label>
                <select
                  value={selectedScheme}
                  onChange={(e) => setSelectedScheme(e.target.value as PqScheme)}
                  disabled={Boolean(busy)}
                >
                  <option value="MlDsa44">ML-DSA-44 (NIST Cat 2 · 1,312B PK)</option>
                  <option value="MlDsa65">ML-DSA-65 (NIST Cat 3 · 1,952B PK)</option>
                  <option value="MlDsa87">ML-DSA-87 (NIST Cat 5 · 2,592B PK)</option>
                </select>
              </div>
              <div className="field" style={{ maxWidth: 200 }}>
                <label>Tier-1 Daily Ed25519 Cap (XLM)</label>
                <input
                  value={dailyCapXlm}
                  onChange={(e) => setDailyCapXlm(e.target.value)}
                  disabled={Boolean(busy)}
                />
              </div>
              <button
                className="btn primary"
                style={{ marginTop: 12 }}
                onClick={launchSandbox}
                disabled={Boolean(busy)}
              >
                {busy ? `Running: ${busy}...` : session ? 'Spin Up New Testnet Vault' : 'Launch Live Testnet Vault (Auto-Friendbot)'}
              </button>
            </div>

            {session && config && snapshot && (
              <div style={{ marginTop: 16 }}>
                <div className="grid-4">
                  <div className="stat">
                    <div className="stat-label">Actual SAC Balance</div>
                    <div className="stat-value">{fmtXlm(snapshot.actualSacBalance)}</div>
                  </div>
                  <div className="stat">
                    <div className="stat-label">Reconciled Sub-Ledger</div>
                    <div className="stat-value">{fmtXlm(routeSubBal)}</div>
                  </div>
                  <div className="stat">
                    <div className="stat-label">Unreconciled Surplus</div>
                    <div className="stat-value">{fmtXlm(snapshot.unreconciledSurplus)}</div>
                  </div>
                  <div className="stat">
                    <div className="stat-label">Quarantined / Swept</div>
                    <div className="stat-value">
                      {fmtXlm(quarantineBal)} / {fmtXlm(snapshot.totalSwept)}
                    </div>
                  </div>
                </div>
                <div className="row">
                  <span className={`badge ${config.quantumLockdown ? 'red' : 'green'}`}>
                    Quantum Lockdown: {config.quantumLockdown ? 'ENGAGED (Ed25519 Frozen)' : 'OFF'}
                  </span>
                  <span className="badge accent">
                    PQ Scheme: {config.pqScheme} (32B Hash On-Chain)
                  </span>
                  <span className="badge">PQ Nonce: #{config.pqNonce.toString()}</span>
                  <span className="badge">
                    Daily Hot Spent: {fmtXlm(config.dailySpent)} / {fmtXlm(config.dailyEd25519Limit)}
                  </span>
                </div>
              </div>
            )}
          </section>

          {session && config && (
            <div className="grid-2">
              <section className="card">
                <h3>Inbound · CAP-0084 Muxed Deposit Router</h3>
                <h2>Single Contract → Unique W... Deposit Addresses</h2>
                <div className="row">
                  <div className="field">
                    <label>Merchant ID (u32)</label>
                    <input value={merchantId} onChange={(e) => setMerchantId(e.target.value)} />
                  </div>
                  <div className="field">
                    <label>Invoice Seq (u32)</label>
                    <input value={invoiceSeq} onChange={(e) => setInvoiceSeq(e.target.value)} />
                  </div>
                  <div className="field">
                    <label>Deposit Amount (XLM)</label>
                    <input value={depositXlm} onChange={(e) => setDepositXlm(e.target.value)} />
                  </div>
                </div>
                <div className="code-box" style={{ marginBottom: 12 }}>
                  <div><strong>CAP-0084 W... Address</strong> (muxed_id={currentMuxedId.toString()}):</div>
                  <div style={{ color: '#38bdf8', marginTop: 4 }}>{currentWAddress}</div>
                </div>
                <div className="row" style={{ marginBottom: 10 }}>
                  <button className="btn" onClick={handleRegisterRoute} disabled={Boolean(busy)}>
                    1. Register Route {routeRegistered ? '✓' : ''}
                  </button>
                  <button
                    className="btn primary"
                    onClick={() => handlePassiveDeposit(false)}
                    disabled={Boolean(busy)}
                  >
                    2. Send XLM to W... (Zero Memo)
                  </button>
                  <button
                    className="btn green"
                    onClick={handleScanAndReconcile}
                    disabled={Boolean(busy)}
                  >
                    3. Scan RPC getEvents &amp; Reconcile
                  </button>
                </div>
                <div className="row">
                  <button
                    className="btn amber"
                    onClick={() => handlePassiveDeposit(true)}
                    disabled={Boolean(busy)}
                  >
                    Test Unknown W... (Quarantine)
                  </button>
                  <button
                    className="btn"
                    onClick={handleRefundQuarantine}
                    disabled={Boolean(busy) || quarantineBal <= 0n}
                  >
                    Refund Quarantined ({fmtXlm(quarantineBal)})
                  </button>
                </div>
                {observedEvents.length > 0 && (
                  <div style={{ marginTop: 14 }}>
                    <h3>Live RPC getEvents Captured ({observedEvents.length})</h3>
                    {observedEvents.map((ev) => (
                      <div key={ev.eventId} className="code-box" style={{ marginBottom: 6 }}>
                        ledger {ev.ledger} · {fmtXlm(ev.amount)} · <code>to_muxed_id={ev.muxedId?.toString()}</code>{' '}
                        (M#{ev.merchantId}/I#{ev.invoiceSeq}){' '}
                        <a href={buildStellarLabTxUrl(ev.txHash)} target="_blank" rel="noreferrer">
                          TX ↗
                        </a>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="card">
                <h3>Outbound · CAP-0087 ML-DSA Post-Quantum Treasury</h3>
                <h2>Tiered Hot/Cold Auth &amp; Live Adversarial Lab</h2>
                <div className="field">
                  <label>Sweep Amount from Sub-Ledger (XLM) → Treasury {shortAddr(session.treasury.publicKey())}</label>
                  <input value={sweepXlm} onChange={(e) => setSweepXlm(e.target.value)} />
                </div>
                <div className="row" style={{ marginBottom: 12 }}>
                  <button
                    className="btn"
                    onClick={handleOperationalSweep}
                    disabled={Boolean(busy)}
                  >
                    Tier-1 Ed25519 Sweep
                  </button>
                  <button
                    className="btn green"
                    onClick={() => handlePostQuantumSweep('none')}
                    disabled={Boolean(busy)}
                  >
                    Tier-2 {session.pqKey.scheme} Sweep (Browser Sign)
                  </button>
                </div>
                <div className="row" style={{ marginBottom: 14 }}>
                  <button
                    className="btn danger"
                    onClick={handleEmergencyLockdown}
                    disabled={Boolean(busy) || config.quantumLockdown}
                  >
                    Engage Quantum Lockdown (Panic)
                  </button>
                  <button
                    className="btn primary"
                    onClick={handleLiftLockdownPq}
                    disabled={Boolean(busy) || !config.quantumLockdown}
                  >
                    Lift Lockdown ({session.pqKey.scheme} Signed)
                  </button>
                </div>

                <h3>Live On-Chain Adversarial Attack Tests</h3>
                <p className="muted" style={{ margin: '0 0 8px' }}>
                  Trigger real failed simulations against the live Protocol 30 Testnet host:
                </p>
                <div className="row">
                  <button
                    className="btn"
                    onClick={() => handlePostQuantumSweep('flipBit')}
                    disabled={Boolean(busy)}
                  >
                    Attack: 1-Bit Sig Flip
                  </button>
                  <button
                    className="btn"
                    onClick={() => handlePostQuantumSweep('wrongCtx')}
                    disabled={Boolean(busy)}
                  >
                    Attack: Wrong FIPS 204 Context
                  </button>
                  <button
                    className="btn"
                    onClick={() => handlePostQuantumSweep('wrongKey')}
                    disabled={Boolean(busy)}
                  >
                    Attack: Substituted PQ Key
                  </button>
                  <button
                    className="btn"
                    onClick={handleAttackNonWhitelisted}
                    disabled={Boolean(busy)}
                  >
                    Attack: Non-Whitelisted Drain
                  </button>
                </div>
              </section>
            </div>
          )}

          <section className="card">
            <h3>Live Transaction &amp; Verification Audit Log</h3>
            {logs.length === 0 ? (
              <p className="muted">
                Click <strong>Launch Live Testnet Vault</strong> above to spin up an isolated
                BellVault instance and execute real Protocol 30 transactions in your browser.
              </p>
            ) : (
              <div className="log-list">
                {logs.map((entry) => (
                  <div key={entry.id} className={`log-item ${entry.kind}`}>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <strong>{entry.title}</strong>
                      <span className="muted">{entry.time}</span>
                    </div>
                    <div className="mono" style={{ marginTop: 4, color: '#cbd5e1' }}>
                      {entry.detail}
                    </div>
                    {entry.txUrl && (
                      <div style={{ marginTop: 4 }}>
                        <a href={entry.txUrl} target="_blank" rel="noreferrer">
                          Verify on Stellar Lab ↗
                        </a>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {tab === 'benchmarks' && (
        <>
          <section className="card">
            <h2>Live Stellar Testnet Protocol 30 Benchmark (Ed25519 vs ML-DSA-44 / 65 / 87)</h2>
            <p className="muted">
              Measured directly on live Stellar Testnet against deployed contract{' '}
              <a href={VERIFIED_PROOF.contractLabUrl} target="_blank" rel="noreferrer">
                <code>{VERIFIED_PROOF.contractId}</code> ↗
              </a>{' '}
              ({VERIFIED_PROOF.wasmBytes.toLocaleString()} bytes optimized WASM, generated{' '}
              {VERIFIED_PROOF.generatedAt}).
            </p>
            <div style={{ overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Signature Scheme</th>
                    <th>PK (B)</th>
                    <th>Sig (B)</th>
                    <th>On-Chain Key (B)</th>
                    <th>Measured CPU Insn</th>
                    <th>Min Resource Fee</th>
                    <th>XDR Size</th>
                    <th>Live Proof</th>
                  </tr>
                </thead>
                <tbody>
                  {VERIFIED_PROOF.benchmarks.map((row) => (
                    <tr key={row.scheme}>
                      <td><strong>{row.scheme}</strong></td>
                      <td className="num">{row.pkBytes.toLocaleString()}</td>
                      <td className="num">{row.sigBytes.toLocaleString()}</td>
                      <td className="num">{row.onChainKeyBytes}</td>
                      <td className="num">{row.instructions?.toLocaleString() ?? 'n/a'}</td>
                      <td className="num">
                        {row.minResourceFeeStroops.toLocaleString()} stroops ({fmtXlm(BigInt(row.minResourceFeeStroops))})
                      </td>
                      <td className="num">{row.xdrBase64Bytes.toLocaleString()} B</td>
                      <td>
                        <a href={row.labUrl} target="_blank" rel="noreferrer">
                          Lab TX ↗
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted" style={{ marginTop: 12 }}>
              <strong>Transparent measurement note:</strong> Ed25519 Tier-1 uses 3.2×–4.5× fewer CPU
              instructions than ML-DSA-65/87 (1.39M vs 4.44M/6.20M), but its first sweep in the test
              sequence incurred a one-time TTL/storage creation fee for <code>TotalSwept</code>,
              making its stroop fee slightly higher (35,581 stroops) than subsequent ML-DSA sweeps
              (24,683–33,905 stroops ≈ 0.0025–0.0034 XLM). Storing only the 32-byte SHA-256 hash of
              the ML-DSA public key reduces persistent key storage by 97.6%–98.8%.
            </p>
          </section>

          <section className="card">
            <h2>Verified End-to-End Testnet Transaction Ledger</h2>
            <table>
              <thead>
                <tr>
                  <th>Verification Step</th>
                  <th>Transaction Hash / Proof</th>
                  <th>Link</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(VERIFIED_PROOF.transactions).map(([name, tx]) => (
                  <tr key={name}>
                    <td><code>{name}</code></td>
                    <td className="mono">
                      {tx.hash}
                      {tx.wAddress && (
                        <div style={{ color: '#38bdf8' }}>W... = {tx.wAddress}</div>
                      )}
                    </td>
                    <td>
                      <a href={tx.labUrl} target="_blank" rel="noreferrer">
                        Stellar Lab ↗
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      {tab === 'tools' && (
        <div className="grid-2">
          <section className="card">
            <h3>CAP-0084 Codec (SEP-23 Version Byte 0xb0)</h3>
            <h2>Encode &amp; Decode W... Muxed Contract Addresses</h2>
            <div className="field">
              <label>Base Contract ID (C...)</label>
              <input value={toolContractId} onChange={(e) => setToolContractId(e.target.value)} />
            </div>
            <div className="row">
              <div className="field">
                <label>Merchant ID (u32)</label>
                <input value={toolMerchant} onChange={(e) => setToolMerchant(e.target.value)} />
              </div>
              <div className="field">
                <label>Invoice Seq (u32)</label>
                <input value={toolInvoice} onChange={(e) => setToolInvoice(e.target.value)} />
              </div>
            </div>
            <div className="code-box" style={{ marginBottom: 16 }}>
              {encodedToolW.error ? (
                <span style={{ color: '#f87171' }}>{encodedToolW.error}</span>
              ) : (
                <>
                  <div>Packed u64 ID: {encodedToolW.id.toString()}</div>
                  <div style={{ color: '#38bdf8', marginTop: 4 }}>{encodedToolW.w}</div>
                </>
              )}
            </div>

            <div className="field">
              <label>Decode Any W... Muxed Contract Address</label>
              <input value={toolDecodeW} onChange={(e) => setToolDecodeW(e.target.value)} />
            </div>
            {decodedToolW && (
              <div className="code-box">
                {decodedToolW.error ? (
                  <span style={{ color: '#f87171' }}>{decodedToolW.error}</span>
                ) : (
                  <>
                    <div>Base Contract: {decodedToolW.data?.contractId}</div>
                    <div>Muxed u64 ID: {decodedToolW.data?.muxedId.toString()}</div>
                    <div>
                      Unpacked: Merchant #{decodedToolW.data?.merchantId} · Invoice #
                      {decodedToolW.data?.invoiceSeq}
                    </div>
                  </>
                )}
              </div>
            )}
          </section>

          <section className="card">
            <h3>Pre-Allowlist Compliance Check (Live Horizon Testnet)</h3>
            <h2>Asset Clawback &amp; Auth Flag Inspector</h2>
            <p className="muted">
              Per Stellar security best practices, always verify issuer flags before allowlisting a
              SAC token in a pooled vault—clawback-enabled assets can break pooled accounting
              invariants.
            </p>
            <div className="row">
              <div className="field" style={{ maxWidth: 140 }}>
                <label>Asset Code</label>
                <input value={assetCode} onChange={(e) => setAssetCode(e.target.value)} />
              </div>
              <div className="field">
                <label>Issuer Public Key (G...)</label>
                <input value={assetIssuer} onChange={(e) => setAssetIssuer(e.target.value)} />
              </div>
            </div>
            <button
              className="btn primary"
              onClick={handleInspectAsset}
              disabled={Boolean(busy)}
              style={{ marginBottom: 14 }}
            >
              {busy ? 'Checking Horizon...' : 'Inspect Live Asset Flags'}
            </button>
            {assetFlags && (
              <div className="code-box">
                <div>Found on Horizon: {String(assetFlags.found)}</div>
                <div>AUTH_REQUIRED: {String(assetFlags.authRequired)}</div>
                <div>AUTH_REVOCABLE: {String(assetFlags.authRevocable)}</div>
                <div>AUTH_CLAWBACK_ENABLED: {String(assetFlags.authClawbackEnabled)}</div>
                <div>AUTH_IMMUTABLE: {String(assetFlags.authImmutable)}</div>
                {assetFlags.warnings.length > 0 ? (
                  <div style={{ color: '#fbbf24', marginTop: 8 }}>
                    {assetFlags.warnings.map((w, i) => (
                      <div key={i}>⚠ {w}</div>
                    ))}
                  </div>
                ) : (
                  <div style={{ color: '#34d399', marginTop: 8 }}>
                    ✓ No clawback or auth-required hazards detected.
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
