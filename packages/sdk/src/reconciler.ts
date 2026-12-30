import { sha256 } from '@noble/hashes/sha2.js';
import { Address, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { unpackRouteId } from './muxed.js';

export interface ObservedPassiveDeposit {
  txHash: string;
  eventId: string;
  /** Deterministic 32-byte reconciliation reference `sha256("bellvault:tx:" || txHash || ":" || eventId)`. */
  txRef: Uint8Array;
  ledger: number;
  ledgerClosedAt: string;
  assetContractId: string;
  from: string;
  toVault: string;
  amount: bigint;
  muxedId: bigint | null;
  merchantId: number | null;
  invoiceSeq: number | null;
}

export interface AssetRiskFlags {
  assetCode: string;
  assetIssuer: string;
  found: boolean;
  authRequired: boolean;
  authRevocable: boolean;
  authImmutable: boolean;
  authClawbackEnabled: boolean;
  warnings: string[];
}

const utf8 = new TextEncoder();

export function deriveTxReconciliationRef(txHash: string, eventId: string): Uint8Array {
  return sha256(utf8.encode(`bellvault:tx:${txHash}:${eventId}`));
}

/**
 * Scans Stellar RPC events (`getEvents`, with automatic support for Protocol 30 SAC
 * `to_muxed_id` payloads) for passive transfers sent directly to `W...` muxed contract
 * addresses targeting `vaultContractId`.
 */
export async function scanPassiveMuxedDeposits(params: {
  server: rpc.Server;
  sacContractId: string;
  vaultContractId: string;
  startLedger: number;
  limit?: number;
}): Promise<ObservedPassiveDeposit[]> {
  const transferTopic = xdr.ScVal.scvSymbol('transfer').toXDR('base64');
  // Filter at the RPC so unrelated XLM transfers can't fill the first page.
  const destination = Address.fromString(params.vaultContractId).toScVal().toXDR('base64');
  const res = await params.server.getEvents({
    startLedger: params.startLedger,
    filters: [
      {
        type: 'contract',
        contractIds: [params.sacContractId],
        topics: [[transferTopic, '*', destination, '*']],
      },
    ],
    limit: params.limit ?? 100,
  });

  const deposits: ObservedPassiveDeposit[] = [];
  for (const ev of res.events) {
    if (!ev.topic || ev.topic.length < 3) continue;
    const topics = ev.topic.map((t) => scValToNative(t));
    if (topics[0] !== 'transfer') continue;
    const from = String(topics[1]);
    const to = String(topics[2]);
    if (to !== params.vaultContractId) continue;

    const val = scValToNative(ev.value);
    let amount: bigint;
    let muxedId: bigint | null = null;

    if (typeof val === 'bigint') {
      amount = val;
    } else if (val && typeof val === 'object' && 'amount' in val) {
      amount = BigInt((val as Record<string, unknown>).amount as string | number | bigint);
      const rawMux = (val as Record<string, unknown>).to_muxed_id;
      if (rawMux !== undefined && rawMux !== null) {
        muxedId = BigInt(rawMux as string | number | bigint);
      }
    } else {
      continue;
    }

    const unpacked = muxedId !== null ? unpackRouteId(muxedId) : null;
    deposits.push({
      txHash: ev.txHash,
      eventId: ev.id,
      txRef: deriveTxReconciliationRef(ev.txHash, ev.id),
      ledger: ev.ledger,
      ledgerClosedAt: ev.ledgerClosedAt,
      assetContractId: params.sacContractId,
      from,
      toVault: to,
      amount,
      muxedId,
      merchantId: unpacked ? unpacked.merchantId : null,
      invoiceSeq: unpacked ? unpacked.invoiceSeq : null,
    });
  }

  return deposits;
}

/**
 * Inspects a Stellar classic/SAC asset's issuer flags via Horizon to surface allowlist
 * (`auth_required`) or `auth_clawback_enabled` risks before allowlisting an asset in BellVault.
 */
export async function inspectStellarAssetFlags(params: {
  horizonUrl?: string;
  assetCode: string;
  assetIssuer: string;
}): Promise<AssetRiskFlags> {
  const baseUrl = (params.horizonUrl ?? 'https://horizon-testnet.stellar.org').replace(/\/$/, '');
  const url = `${baseUrl}/assets?asset_code=${encodeURIComponent(params.assetCode)}&asset_issuer=${encodeURIComponent(params.assetIssuer)}&limit=1`;
  const resp = await fetch(url, {signal: AbortSignal.timeout(20_000)});
  if (!resp.ok) {
    throw new Error(`Horizon asset lookup failed (${resp.status})`);
  }
  const data = (await resp.json()) as {
    _embedded?: {
      records?: Array<{
        flags?: {
          auth_required?: boolean;
          auth_revocable?: boolean;
          auth_immutable?: boolean;
          auth_clawback_enabled?: boolean;
        };
      }>;
    };
  };
  const rec = data._embedded?.records?.[0];
  if (!rec) {
    return {
      assetCode: params.assetCode,
      assetIssuer: params.assetIssuer,
      found: false,
      authRequired: false,
      authRevocable: false,
      authImmutable: false,
      authClawbackEnabled: false,
      warnings: ['Asset issuer not found on Horizon; verify issuer address before allowlisting.'],
    };
  }
  const f = rec.flags ?? {};
  const warnings: string[] = [];
  if (f.auth_required) {
    warnings.push('AUTH_REQUIRED is enabled: vault & split recipients require issuer trustline authorization.');
  }
  if (f.auth_clawback_enabled) {
    warnings.push('AUTH_CLAWBACK_ENABLED is active: issuer can claw back tokens, which can reduce actual SAC balance below accounted balances.');
  }
  if (f.auth_revocable) {
    warnings.push('AUTH_REVOCABLE is active: issuer can freeze vault or recipient trustlines.');
  }
  return {
    assetCode: params.assetCode,
    assetIssuer: params.assetIssuer,
    found: true,
    authRequired: Boolean(f.auth_required),
    authRevocable: Boolean(f.auth_revocable),
    authImmutable: Boolean(f.auth_immutable),
    authClawbackEnabled: Boolean(f.auth_clawback_enabled),
    warnings,
  };
}
