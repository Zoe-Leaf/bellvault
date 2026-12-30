import { useState, type ReactNode } from 'react';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { shortAddr } from './amounts';

export const transactionUrl = (hash: string) => 'https://stellar.expert/explorer/testnet/tx/' + hash;

export function LabLink({ href, children, className = '' }: {
  href: string; children: ReactNode; className?: string;
}) {
  return <a className={'inline-link ' + className} href={href} target="_blank" rel="noreferrer">
    {children}<ArrowUpRight size={15} />
  </a>;
}

export function CopyAddress({ value, label, full = false }: { value: string; label: string; full?: boolean }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('copied');
      window.setTimeout(() => setStatus('idle'), 1800);
    } catch {
      setStatus('manual');
    }
  }
  if (status === 'manual') return <input aria-label={label} readOnly value={value} onFocus={e => e.target.select()} autoFocus />;
  return <button className="address" onClick={copy} title={value} aria-label={'Copy ' + label}>
    <span aria-live="polite">{status === 'copied' ? 'Copied' : full ? value : shortAddr(value)}</span>
    {status === 'copied' ? <Check size={14} /> : <Copy size={13} />}
  </button>;
}

export function Field({ label, value, onChange, numeric = false, invalid = false, multiline = false }: {
  label: string; value: string; onChange: (s: string) => void; numeric?: boolean; invalid?: boolean; multiline?: boolean;
}) {
  return <label>{label}
    {multiline
      ? <textarea rows={2} value={value} spellCheck={false} aria-invalid={invalid} onChange={e => onChange(e.target.value)} />
      : <input inputMode={numeric ? 'decimal' : 'text'} value={value}
          spellCheck={false} aria-invalid={invalid} onChange={e => onChange(e.target.value)} />}
  </label>;
}

export function BrandMark() {
  return <svg width="33" height="36" viewBox="0 0 34 36" fill="currentColor" aria-hidden="true">
    <path d="m17 1 15 8-15 8.2L2 9zM2 13l13 7.1v6L2 19zm30 0-13 7.1v6l13-7.1zM2 23l13 7.1v5L2 28zm30 0-13 7.1v5L32 28z"/>
  </svg>;
}
