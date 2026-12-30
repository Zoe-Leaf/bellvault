// The active invoice matches scripts/verify-testnet.mjs. All monetary values are in stroops.
export const invoice = {
  amount: 1_000_003n,
  offered: 1_500_000n,
  bps: [9650, 250, 100],
} as const;

export function splitInvoice(total: bigint) {
  const platform = total * BigInt(invoice.bps[1]) / 10_000n;
  const affiliate = total * BigInt(invoice.bps[2]) / 10_000n;
  return [total - platform - affiliate, platform, affiliate];
}

export function parseXlm(raw: string, allowZero = false): bigint | null {
  const value = raw.trim();
  if (!/^\d{1,32}(?:\.\d{1,7})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const n = BigInt(whole + fraction.padEnd(7, '0'));
  return (n === 0n && !allowZero) || n >= 2n ** 127n ? null : n;
}

export function parseId(raw: string): number | null {
  return /^\d{1,10}$/.test(raw) && Number(raw) <= 0xffffffff ? Number(raw) : null;
}

export function xlm(stroops: bigint | string) {
  const n = BigInt(stroops);
  const digits = (n < 0n ? -n : n).toString().padStart(8, '0');
  const frac = digits.slice(-7).replace(/0+$/, '');
  return (n < 0n ? '-' : '') + digits.slice(0, -7) + (frac && '.' + frac);
}
export const fmtXlm = (amount: bigint | string) => xlm(amount) + ' XLM';
export const shortAddr = (address: string) => address.slice(0, 7) + '…' + address.slice(-6);
