import { Bitcoin, ChartNoAxesCombined, Coins, DollarSign, Droplet, Landmark } from 'lucide-react'
import type { MarketSummary } from './market-data'

export function AssetBadge({ market }: { market: MarketSummary }) {
  if (market.code === '000300.SH') return <svg className="asset-badge" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="12" fill="#e54442"/>
    <g fill="#ffdb61">
      <path d="M8 5.5l1.2 3.3H13l-3 2 1.2 3.6L8 12.2l-3 2.2 1.1-3.6-3-2h3.7Z"/>
      <circle cx="14" cy="5" r="1"/><circle cx="17" cy="8" r="1"/>
      <circle cx="17" cy="12" r="1"/><circle cx="14" cy="15" r="1"/>
    </g>
  </svg>
  if (['SPX.GI', 'NDX.GI', 'DJI.GI'].includes(market.code)) return <svg className="asset-badge" viewBox="0 0 24 24" aria-hidden="true">
    <rect width="24" height="24" fill="#fff"/>
    <path stroke="#dd4752" strokeWidth="2.05" d="M0 1h24M0 5h24M0 9h24M0 13h24M0 17h24M0 21h24M0 24h24"/>
    <path fill="#375994" d="M0 0h13v13H0z"/>
    {[3, 6.5, 10].map(x => [3, 6.5, 10].map(y => <circle key={`${x}-${y}`} cx={x} cy={y} r=".75" fill="#fff"/>))}
  </svg>
  const Symbol = market.category === '外汇' ? DollarSign
    : market.category === '全球债券' ? Landmark
    : market.code === 'BTCUSDT.BIN' ? Bitcoin
    : ['B00.IPE', 'CL00.NYM', 'NG00.NYM'].includes(market.code) ? Droplet
    : market.category === '大宗商品' ? Coins : ChartNoAxesCombined
  return <span className={`asset-badge asset-badge-symbol ${market.category === '大宗商品' || market.code === 'BTCUSDT.BIN' ? 'asset-badge-gold' : ''}`} aria-hidden="true">
    <Symbol size={13} strokeWidth={2}/>
  </span>
}
