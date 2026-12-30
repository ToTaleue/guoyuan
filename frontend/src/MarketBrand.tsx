import { memo } from 'react'

export const MarketBackdrop = memo(function MarketBackdrop() {
  return <svg className="market-backdrop" aria-hidden="true" viewBox="0 0 800 450" preserveAspectRatio="none">
    <defs>
      <linearGradient id="ribbon" x2="1" y2="0.45">
        <stop stopColor="#b1ecff" stopOpacity=".16"/>
        <stop offset=".45" stopColor="#40b4ff" stopOpacity=".65"/>
        <stop offset="1" stopColor="#d2f3ff" stopOpacity=".9"/>
      </linearGradient>
      <linearGradient id="thread">
        <stop stopColor="#ffc44f" stopOpacity=".15"/>
        <stop offset=".42" stopColor="#ffc44f"/>
        <stop offset="1" stopColor="#fff2bd"/>
      </linearGradient>
    </defs>
    <g fill="none">
      {Array.from({ length: 54 }, (_, i) => <path key={i} stroke="url(#ribbon)" strokeWidth=".8"
        d={`M-10 ${115 + i * 4.1} C155 ${40 + i * 8} 300 ${411 - i * 3.3} 468 ${237 - i * 1.4} S690 ${270 + 3.5 * i} 820 ${15 + i * 5}`}/>)}
      {Array.from({ length: 34 }, (_, i) => <path key={i} stroke="#72c7ff" opacity=".31" strokeWidth=".8"
        d={`M-10 ${350 - i * 3.9} C151 ${347 - i * 5} 163 ${190 - i * 5.8} 415 ${251 + i * 2} S700 ${115 + i * 8} 820 ${89 - i * 2}`}/>)}
      <path d="M-5 313 Q116 313 238 199 T483 198 T805 45" stroke="url(#thread)" strokeWidth="2.2"/>
    </g>
    {[[238,199], [483,198]].map(([x, y]) => <g key={x}>
      <circle cx={x} cy={y} r="14" fill="#ffca54" opacity=".16"/>
      <circle cx={x} cy={y} r="5" fill="#ffca54" stroke="#fff8e1" strokeWidth="2"/>
    </g>)}
  </svg>
})
