import { memo } from 'react'

export function Wordmark() {
  return <span className="workspace-brand">
    <img width="38" height="38" alt="" src="/mark.svg"/>
    <span>多资产监控<small>MULTI-ASSET MONITOR</small></span>
  </span>
}

// The same curves sit behind the sign-in page and the workspace header.
export const MarketBackdrop = memo(function MarketBackdrop() {
  return <div className="market-backdrop" aria-hidden="true">
    <svg viewBox="0 0 1440 180" preserveAspectRatio="none">
      <defs>
        <linearGradient id="silk">
          <stop stopColor="#78bbff" stopOpacity="0"/>
          <stop offset=".43" stopColor="#76bcfa" stopOpacity=".48"/>
          <stop offset="1" stopColor="#5392e6" stopOpacity=".11"/>
        </linearGradient>
        <linearGradient id="gold">
          <stop stopColor="#e9cd93" stopOpacity="0"/>
          <stop offset=".49" stopColor="#e8cc96" stopOpacity=".65"/>
          <stop offset="1" stopColor="#fbe3a6" stopOpacity=".13"/>
        </linearGradient>
      </defs>
      <g fill="none" strokeWidth=".7">
        {Array.from({ length: 27 }, (_, i) => <path key={i} stroke="url(#silk)" d={
          `M180 ${99+i*3} C475 ${207-i*4} 660 ${-80+i*5} 898 ${65+i*2} S1220 ${110-i*5} 1510 ${-22+i*3}`
        }/>)}
        {Array.from({ length: 12 }, (_, i) => <path key={i} stroke="url(#gold)" d={
          `M390 ${119+i*3} C620 ${150-i*5} 728 ${12+i*2} 928 ${60+i*4} S1240 ${155-i*4} 1510 ${-26+i*3}`
        }/>)}
      </g>
    </svg>
  </div>
})
