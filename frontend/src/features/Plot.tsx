import { useEffect, useRef, useState } from 'react'
import { fmt, type FeatureRow, type Num } from './data'

export type Trace = { name: string; color: string; field: keyof FeatureRow; dashed?: boolean }
const safe = (v: unknown): Num => v == null || !Number.isFinite(Number(v)) ? null : Number(v)
const pretty = (v: Num) => v == null ? '—' : fmt(v, Math.abs(v) >= 100 ? 2 : Math.abs(v) >= 0.1 ? 3 : 5)

type PlotProps = { rows: FeatureRow[]; lines: Trace[]; cursor: number; move: (i: number) => void
  histogram?: boolean; label: string }

/** A missing point breaks the line. The two charts share a date cursor, including keyboard access. */
export function Plot({ rows, lines, cursor, move, histogram, label }: PlotProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, resize] = useState(740)
  useEffect(() => {
    const observer = new ResizeObserver(entries => resize(Math.max(220, entries[0].contentRect.width)))
    if (ref.current) observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  const h = histogram ? 144 : 182, w = width - 72
  const at = (i: number) => 6 + (i + 0.5) * w / rows.length
  const values = lines.map(({ field }) => rows.map(r => safe(r[field])))
  const bars = histogram ? rows.map(r => r.macdHist2x ?? null) : []
  const valid = [...values.flat(), ...bars].filter((v): v is number => v != null)
  if (!valid.length) return <div className="fh-placeholder">{label} 尚在预热</div>
  if (histogram) valid.push(0)
  const min = Math.min(...valid), max = Math.max(...valid)
  const margin = (max - min) * .09 || Math.abs(max) * .005 || .01
  const upper = max + margin, lower = min - margin
  const y = (v: number) => 8 + (upper - v) * h / (upper - lower)
  const n = rows.length
  const dates = n === 1 ? [0] : n < 4 || width < 440 ? [0, n - 1] : [0, Math.floor((n - 1) / 2), n - 1]
  const current = Math.min(n - 1, cursor)
  return <div className="fh-plot" ref={ref}>
    <div className="fh-legend">{lines.map(({ name, color }, j) =>
      <span key={name}><i style={{ backgroundColor: color }}/>{name} <b>{pretty(values[j][current])}</b></span>)}
      {histogram && <span>MACD 柱 <b>{pretty(bars[current])}</b></span>}
    </div>
    <svg width="100%" height={h + 36} viewBox={`0 0 ${width} ${h + 36}`} role="slider"
      aria-label={label + ' · 使用左右键查看交易日'} tabIndex={0}
      aria-valuemin={0} aria-valuemax={n - 1} aria-valuenow={current} aria-valuetext={rows[current].tradeDate}
      onPointerMove={e => {
        const rect = e.currentTarget.getBoundingClientRect()
        move(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - rect.left) * width / rect.width - 6) * n / w))))
      }}
      onKeyDown={e => {
        const index = e.key === 'ArrowLeft' ? current - 1 : e.key === 'ArrowRight' ? current + 1 :
          e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null
        if (index != null) { e.preventDefault(); move(Math.max(0, Math.min(n - 1, index))) }
      }}>
      {[0, .25, .5, .75, 1].map(t => <g key={t}>
        <line x1="6" x2={w + 6} y1={8 + h * t} y2={8 + h * t} stroke="var(--fh-border)" strokeDasharray="3 3"/>
        <text x={width - 2} y={12 + h * t} textAnchor="end">{pretty(upper - (upper - lower) * t)}</text>
      </g>)}
      {dates.map((i, j) => <text key={i} x={at(i)} y={h + 29}
        textAnchor={j === 0 ? 'start' : j === dates.length - 1 ? 'end' : 'middle'}>
        {rows[i].tradeDate.slice(2)}</text>)}
      {histogram && <line x1={6} x2={w + 6} y1={y(0)} y2={y(0)} stroke="var(--muted)" strokeOpacity=".6"/>}
      {bars.map((v, i) => v == null ? null : <rect key={i} x={at(i) - w * .36 / n} y={y(Math.max(0, v))}
        width={Math.max(0.7, w * .72 / n)} height={Math.abs(y(v) - y(0))}
        fill={v > 0 ? 'var(--fh-up)' : 'var(--fh-down)'} opacity=".72"/>)}
      {values.map((series, j) => <path key={j} fill="none" stroke={lines[j].color} strokeWidth="1.7"
        strokeDasharray={lines[j].dashed ? '5 3' : undefined}
        d={series.map((v, i) => v == null ? '' : (series[i - 1] == null ? 'M' : 'L') +
          at(i).toFixed(2) + ' ' + y(v).toFixed(2)).join(' ')}/>)}
      {histogram && rows.map((r, i) => !r.macdCross || r.macdDif == null ? null :
        <path key={i} d="M-4 4 L0 -4 L4 4 Z" fill={r.macdCross > 0 ? 'var(--fh-up)' : 'var(--fh-down)'}
          transform={`translate(${at(i)},${y(r.macdDif) + r.macdCross * 8}) rotate(${r.macdCross > 0 ? 0 : 180})`}>
          <title>{r.tradeDate} {r.macdCross > 0 ? '金叉' : '死叉'}</title>
        </path>)}
      <line x1={at(current)} x2={at(current)} y1={6} y2={h + 9} stroke="var(--muted)" strokeDasharray="3 2"/>
      {values.map((series, j) => {
        const v = series[current]
        return v == null ? null : <circle key={j} cx={at(current)} cy={y(v)} r={3} fill={lines[j].color}/>
      })}
    </svg>
  </div>
}
