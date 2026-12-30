import { lazy, Suspense, useEffect, useState } from 'react';
import { LayoutGrid, Box, ChartNoAxesColumn, Braces, ArrowUpRight, CodeXml } from 'lucide-react';
import { BrandMark } from './ui';
import { Overview } from './Overview';
import { Benchmarks } from './Benchmarks';

const Sandbox = lazy(() => import('./Sandbox'));
const Tools = lazy(() => import('./Tools'));
const tabs = { Overview: LayoutGrid, Sandbox: Box, Benchmarks: ChartNoAxesColumn, Tools: Braces };
const names = Object.keys(tabs) as (keyof typeof tabs)[];
function currentPage() {
  return names.find(name => '#' + name.toLowerCase() === location.hash) ?? 'Overview';
}

export default function App() {
  const [page, setPage] = useState(currentPage);
  const [visited, setVisited] = useState(() => page === 'Sandbox');
  useEffect(() => {
    function navigate() {
      setPage(currentPage());
      if (currentPage() === 'Sandbox') setVisited(true);
      window.scrollTo(0, 0);
    }
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  return <>
    <header><div className="wrap topbar">
      <a className="brand" href="#overview"><BrandMark />BellVault</a>
      <nav aria-label="Main navigation">
        {names.map(name => {
          const Icon = tabs[name];
          return <a key={name} aria-current={name === page ? 'page' : undefined}
            href={'#' + name.toLowerCase()}><Icon size={17} />{name}</a>;
        })}
      </nav>
      <div className="utilities">
        <span className="network">Stellar Testnet</span>
        <a className="source" href="https://github.com/Zoe-Leaf/bellvault" target="_blank" rel="noreferrer" aria-label="BellVault on GitHub">
          <CodeXml size={18} /><span>GitHub</span><ArrowUpRight size={14} />
        </a>
      </div>
    </div></header>
    <main className="wrap">
      {page === 'Overview' && <Overview openSandbox={() => location.hash = 'sandbox'}
        openProofs={() => location.hash = 'benchmarks'} />}
      {page === 'Benchmarks' && <Benchmarks />}
      <Suspense fallback={<p role="status">Loading the Stellar SDK…</p>}>
        {page === 'Tools' && <Tools />}
        {visited && <div hidden={page !== 'Sandbox'}><Sandbox /></div>}
      </Suspense>
    </main>
    <footer className="wrap"><span>BellVault <span className="dot-sep">·</span> Stellar Protocol 30</span>
      <span>Testnet only · No real funds</span></footer>
  </>;
}
