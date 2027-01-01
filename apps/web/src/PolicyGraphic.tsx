// The outer ring represents the hot-key spending window, the inner seal the treasury.
export function PolicyGraphic() {
  return <svg className="policy-graphic" viewBox="0 0 480 234" fill="none" aria-hidden="true">
    <defs>
      <radialGradient id="dial-glow">
        <stop stopColor="#b8f75b" stopOpacity=".22" />
        <stop offset="1" stopColor="#b8f75b" stopOpacity="0" />
      </radialGradient>
      <linearGradient id="dial-rim" x1="0" y1="0" x2="1" y2=".85">
        <stop stopColor="#8eaa70"/><stop offset=".31" stopColor="#354332"/>
        <stop offset=".71" stopColor="#192119"/><stop offset="1" stopColor="#789361"/>
      </linearGradient>
      <linearGradient id="dial-core" x1=".38" y1="0" x2=".6" y2="1">
        <stop stopColor="#35442c"/><stop offset="1" stopColor="#0d120d"/>
      </linearGradient>
      <linearGradient id="dial-shield" x1="0" y1=".15" x2=".86" y2=".82">
        <stop stopColor="#efffc6"/><stop offset=".54" stopColor="#b8f75b"/><stop offset="1" stopColor="#7ec832"/>
      </linearGradient>
    </defs>
    <g transform="translate(240 117)">
      <ellipse rx="204" ry="117" fill="url(#dial-glow)" />
      <circle r="111" stroke="#b8f75b" strokeOpacity=".17" strokeDasharray="2 6" />
      <circle r="101" stroke="#b8f75b" strokeOpacity=".19" />
      <circle r="101" stroke="#a1d86a" strokeWidth="2" strokeDasharray="43 274.3" transform="rotate(-69)"/>
      <circle r="92" fill="#10150f" stroke="url(#dial-rim)" strokeWidth="2"/>
      {Array.from({length: 72}, (_, i) =>
        <path key={i} d={i % 6 === 0 ? 'M0 -87v10' : 'M0 -87v5'} transform={'rotate(' + (i * 5) + ')'}
          stroke={i % 6 === 0 ? '#b8f75b' : '#4a5c40'} strokeWidth="1.5" />)}
      <circle r="72" stroke="url(#dial-rim)" strokeWidth="2" />
      <circle r="66" fill="url(#dial-core)" stroke="#46523b"/>
      <circle r="60" stroke="#202a1c" strokeWidth="3"/>
      <path d="M0 -41 34 -27V-4Q34 25 0 44Q-34 25 -34 -4V-27Z" fill="url(#dial-shield)" stroke="#d4ff98"/>
      <path d="M0 -40 33 -26V-4Q33 24 0 43Z" fill="#539800" opacity=".19"/>
      <path d="M-10 -5v-6a10 10 0 0 1 20 0v6" stroke="#20330e" strokeWidth="5"/>
      <rect x="-16" y="-6" width="32" height="25" rx="5" fill="#192b09" />
      <path d="M0 4v7" stroke="#caff7b" strokeWidth="4" strokeLinecap="round"/>
    </g>
    <g stroke="#637251" strokeWidth="1.2">
      <path d="M12 76H119L159 116"/><path d="M321 118L361 158H468"/>
    </g>
    <g fill="#b8f75b"><circle cx="159" cy="116" r="3"/><circle cx="321" cy="118" r="3"/></g>
    <g fontSize="12" fontFamily="Geist Mono Variable, monospace" fill="#aab5a6">
      <text x="12" y="46">HOT KEY</text>
      <text x="12" y="66" fill="#f0f6ee" fontSize="15">Ed25519</text>
      <text x="468" y="128" textAnchor="end">TREASURY</text>
      <text x="468" y="148" textAnchor="end" fill="#c4fa7f" fontSize="15">ML-DSA</text>
    </g>
  </svg>;
}
