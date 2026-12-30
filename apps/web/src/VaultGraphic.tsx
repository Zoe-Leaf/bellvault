// A layered isometric vault. Each layer shares the same projected footprint.
export function VaultGraphic() {
  return <svg className="vault-graphic" viewBox="0 0 280 220" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="edge">
        <stop stopColor="#efffc6"/><stop offset=".24" stopColor="#74952c"/>
        <stop offset=".49" stopColor="#f5ffbd"/><stop offset=".7" stopColor="#779833"/>
        <stop offset="1" stopColor="#dbff83"/>
      </linearGradient>
      <linearGradient id="face" x2="1" y2=".25">
        <stop stopColor="#b6ef45"/><stop offset=".045" stopColor="#4e7117"/>
        <stop offset=".14" stopColor="#223c0f"/><stop offset=".46" stopColor="#6b9926"/>
        <stop offset=".5" stopColor="#c7ff62"/><stop offset=".515" stopColor="#557e1d"/>
        <stop offset=".58" stopColor="#293c12"/><stop offset=".85" stopColor="#182809"/>
        <stop offset="1" stopColor="#98cf39"/>
      </linearGradient>
      <linearGradient id="lid" x1=".2" y1="0" x2=".75" y2="1">
        <stop stopColor="#edffad"/><stop offset=".26" stopColor="#b9ff3d"/>
        <stop offset=".68" stopColor="#92d52a"/><stop offset="1" stopColor="#eaff88"/>
      </linearGradient>
      <linearGradient id="base" x2=".9" y2=".5">
        <stop stopColor="#658a24"/><stop offset=".55" stopColor="#172607"/><stop offset="1" stopColor="#92b832"/>
      </linearGradient>
      <radialGradient id="haze">
        <stop stopColor="#bfff23" stopOpacity=".45"/><stop offset="1" stopColor="#8cff13" stopOpacity="0"/>
      </radialGradient>
      <path id="plate" d="M56 70Q47 65 56 60L131 20Q140 15 149 20L224 60Q233 65 224 70L149 110Q140 115 131 110Z"/>
      <g id="tier" strokeLinejoin="round">
        <path d="M51.5 65v18q0 3 4.5 5l75 40q9 5 18 0l75-40q4.5-2 4.5-5V65Z" fill="url(#face)" stroke="url(#edge)"/>
        <path d="M52 78q0 3 5 5l74 40q9 5 18 0l74-40q5-2 5-5" stroke="#d2ff61" strokeWidth="1.1" opacity=".42"/>
        <use href="#plate" fill="url(#base)" stroke="#daff87" strokeWidth="1.5"/>
      </g>
    </defs>
    <ellipse cx="140" cy="126" rx="139" ry="93" fill="url(#haze)"/>
    {[1.47, 1.24, 1.1].map((scale,i) =>
      <use key={scale} href="#plate" transform={`translate(140 139) scale(${scale}) translate(-140 -65)`}
        stroke="#b5e468" opacity={0.17 + i * 0.11} strokeDasharray={i === 1 ? '3 5' : undefined} />)}
    <use href="#tier" y="62" />
    <use href="#tier" y="31" />
    <use href="#tier" />
    <use href="#plate" fill="url(#lid)" stroke="#f8ffd9" strokeWidth="1.6" />
    <use href="#plate" transform="translate(14 6.5) scale(.9)" stroke="#f1ffc4" opacity=".64" />
    <g transform="translate(140 65) scale(1.22 .82)" fill="#243809">
      <path d="M-12 -4v-6a12 12 0 0 1 24 0v6H7v-6a7 7 0 0 0-14 0v6z"/>
      <rect x="-18" y="-6" width="36" height="24" rx="5"/>
      <path d="M-1.7 6a3.5 3.5 0 1 1 3.4 0l1 6h-5.4z" fill="#c7ff52"/>
    </g>
    {[0,31,62].map(y => <g transform={`translate(0 ${y})`} key={y}>
      <path d="M148 117l15-8" stroke="#e8ffb2" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M62 79l3 1.6m4 2.2 3 1.6" stroke="#d1ff7d" strokeWidth="2"/>
    </g>)}
  </svg>;
}
