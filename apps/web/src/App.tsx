import { lazy, Suspense, useEffect, useState } from 'react';
import { LayoutGrid, Box, ChartNoAxesColumn, Braces, ArrowUpRight, CodeXml } from 'lucide-react';
import { BrandMark } from './ui';
import { Overview } from './Overview';
import { Benchmarks } from './Benchmarks';

const Sandbox = lazy(() => import('./Sandbox'));
const Tools = lazy(() => import('./Tools'));
const tabs = { Overview: LayoutGrid, Sandbox: Box, Benchmarks: ChartNoAxesColumn, Tools: Braces };
const names = Object.keys(tabs) as (keyof typeof tabs)[];
type PageName = keyof typeof tabs;

function parseRoute(hash: string): { page: PageName; focusChecks: boolean; report?: boolean } {
  const normalized = hash.toLowerCase();
  if (normalized === '#receipts') {
    return { page: 'Benchmarks', focusChecks: false, report: true };
  }
  if (normalized === '#sandbox-checks') {
    return { page: 'Sandbox', focusChecks: true };
  }
  const page = names.find(name => '#' + name.toLowerCase() === normalized) ?? 'Overview';
  return { page, focusChecks: false };
}

export default function App() {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  const [visited, setVisited] = useState(() => route.page === 'Sandbox');
  useEffect(() => {
    function navigate() {
      const next = parseRoute(location.hash);
      setRoute(next);
      if (next.page === 'Sandbox') setVisited(true);
      if (!next.focusChecks && !next.report) window.scrollTo(0, 0);
    }
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);

  const { page, focusChecks } = route;
  useEffect(() => {
    if (route.report) {
      document.getElementById('settlement-heading')?.focus({ preventScroll: true });
      document.getElementById('receipts')?.scrollIntoView({ block: 'start' });
    }
  }, [route.report]);
  return <>
    <header><div className="wrap topbar">
      <a className="brand" href="#overview"><BrandMark />Counterlock</a>
      <nav aria-label="Main navigation">
        {names.map(name => {
          const Icon = tabs[name];
          return <a key={name} aria-current={name === page ? 'page' : undefined}
            href={'#' + name.toLowerCase()}><Icon size={17} />{name}</a>;
        })}
      </nav>
      <div className="utilities">
        <span className="network">Stellar Testnet</span>
        <a className="source" href="https://github.com/Zoe-Leaf/bellvault" target="_blank" rel="noreferrer" aria-label="Counterlock (BellVault) on GitHub">
          <CodeXml size={18} /><span>GitHub</span><ArrowUpRight size={14} />
        </a>
      </div>
    </div></header>
    <main className="wrap">
      {page === 'Overview' && <Overview
        openSandbox={() => { location.hash = 'sandbox'; }}
        openChecks={() => { location.hash = 'sandbox-checks'; }}
        openProofs={() => { location.hash = 'benchmarks'; }}
      />}
      {page === 'Benchmarks' && <Benchmarks />}
      <Suspense fallback={<p role="status">Loading the Stellar SDK…</p>}>
        {page === 'Tools' && <Tools />}
        {visited && <div hidden={page !== 'Sandbox'}><Sandbox focusChecks={focusChecks} /></div>}
      </Suspense>
    </main>
    <footer className="wrap">
      <span>Counterlock <span className="dot-sep">·</span> Powered by BellVault Protocol 30 contract</span>
      <span>Testnet only · No real funds</span>
    </footer>
  </>;
}
