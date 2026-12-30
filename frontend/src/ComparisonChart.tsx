import { useMemo, useState } from 'react'
import type { MarketSummary } from './history/market-data'
import { signed } from './history/quote'

const colors = ['var(--accent)', 'var(--line-amber)', 'var(--line-teal)', 'var(--line-violet)']
const periods = [5, 10, 20]

// Use only dates with a close for every selected market. Never carry a holiday price forward.
function comparison(markets: MarketSummary[], period: number) {
  const prices = markets.map(market => new Map(market.points.map(p => [p.date, p.value])))
  const dates = markets[0]?.points.map(p => p.date).filter(date => prices.every(points => points.has(date))).slice(-period) ?? []
  if (dates.length < 2 || prices.some(points => points.get(dates[0]) === 0)) return null
  const series = prices.map(points => dates.map(date => (points.get(date)! / points.get(dates[0])! - 1) * 100))
  const values = series.flat()
  const min = Math.min(...values), max = Math.max(...values)
  const rough = (max - min || 1) / 5
  const order = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 2.5, 5, 10].find(n => n * order >= rough)! * order
  const low = min === max ? -2 * step : Math.floor(min / step) * step
  const high = min === max ? 2 * step : Math.ceil(max / step) * step
  const ticks = Array.from({ length: Math.round((high - low) / step) + 1 }, (_, i) => low + i * step)
  return { dates, series, ticks, x: (i: number) => i / (dates.length - 1) * 100, y: (v: number) => (high - v) / (high - low) * 100 }
}

export function ComparisonChart({ markets }: { markets: MarketSummary[] }) {
  const [period, setPeriod] = useState(20)
  const [hidden, setHidden] = useState<string[]>([])
  const [cursor, setCursor] = useState<number>()
  const active = useMemo(() => markets.filter(m => !hidden.includes(m.code)), [markets, hidden])
  const chart = useMemo(() => comparison(active, period), [active, period])
  const index = chart && cursor !== undefined ? Math.min(cursor, chart.dates.length - 1) : undefined
  const color = (m: MarketSummary) => colors[markets.indexOf(m)]
  function inspect(event: React.MouseEvent<HTMLDivElement>) {
    if (!chart) return
    const rect = event.currentTarget.getBoundingClientRect()
    setCursor(Math.max(0, Math.round((event.clientX - rect.left) / rect.width * (chart.dates.length - 1))))
  }
  return <section className="market-panel comparison">
    <header><h2>相对走势</h2><div className="compare-period" role="group" aria-label="对比窗口">
      {periods.map(n => <button key={n} aria-pressed={n === period} onClick={() => { setPeriod(n); setCursor(undefined) }}>{n}日</button>)}
    </div></header>
    <div className="compare-legend" role="group" aria-label="选择对比资产">
      {markets.map(m => {
        const enabled = active.includes(m)
        return <button key={m.code} aria-pressed={enabled} disabled={enabled && active.length === 1}
          onClick={() => { setHidden(enabled ? [...hidden, m.code] : hidden.filter(c => c !== m.code)); setCursor(undefined) }}>
          <i style={{ background: color(m) }}/>{m.name}
        </button>
      })}
    </div>
    {chart ? <>
      <div className="compare-plot" tabIndex={0} role="slider" aria-label="查看对比日期"
        aria-valuemin={0} aria-valuemax={chart.dates.length - 1} aria-valuenow={index ?? chart.dates.length - 1}
        aria-valuetext={chart.dates[index ?? chart.dates.length - 1]}
        onPointerMove={inspect} onClick={inspect}
        onPointerLeave={event => { if (event.pointerType === 'mouse') setCursor(undefined) }} onBlur={() => setCursor(undefined)}
        onFocus={() => setCursor(i => i ?? chart.dates.length - 1)}
        onKeyDown={event => {
          const end = chart.dates.length - 1
          const move: Record<string, number> = {
            Home: 0, End: end, ArrowLeft: Math.max(0, (index ?? end) - 1), ArrowRight: Math.min(end, (index ?? end) + 1),
          }
          if (Object.hasOwn(move, event.key)) { event.preventDefault(); setCursor(move[event.key]) }
          if (event.key === 'Escape') setCursor(undefined)
        }}>
        {chart.ticks.map(tick => <div key={tick} className={`compare-rule ${tick === 0 ? 'zero' : ''}`} style={{ top: chart.y(tick) + '%' }}>
          <span>{+tick.toFixed(3)}%</span>
        </div>)}
        <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
          {chart.series.map((values, i) => <polyline key={active[i].code} fill="none" stroke={color(active[i])}
            strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"
            points={values.map((v, j) => chart.x(j) + ',' + chart.y(v)).join(' ')}/>)}
        </svg>
        {[0, 1, 2, 3, 4].map(i => Math.round(i * (chart.dates.length - 1) / 4)).filter((i, j, array) => j === array.indexOf(i))
          .map(i => <time key={i} style={{ left: chart.x(i) + '%' }}>{chart.dates[i].slice(5)}</time>)}
        {index !== undefined && <div className="compare-guide" style={{ left: chart.x(index) + '%' }}>
          {chart.series.map((values, i) => <i key={i} style={{ top: chart.y(values[index]) + '%', background: color(active[i]) }}/>)}
          <div className={`compare-tip ${chart.x(index) > 50 ? 'on-left' : ''}`}>
            <strong>{chart.dates[index]}</strong>
            {chart.series.map((values, i) => <div key={i}><i style={{ background: color(active[i]) }}/>{active[i].name}<b>{signed(values[index])}%</b></div>)}
          </div>
        </div>}
      </div>
      <footer><span>首日归零 · {chart.dates.length} 个共同交易日</span><span>{chart.dates[0]} 至 {chart.dates.at(-1)}</span></footer>
    </> : <div className="event-empty">共同交易日不足，请调整对比资产</div>}
  </section>
}
