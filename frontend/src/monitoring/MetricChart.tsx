import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { format, type Service, type Value } from './prometheus'

export function clock(seconds: number, long = false) {
  const date = new Date((seconds + 8 * 3600) * 1000).toISOString()
  return long ? `${date.slice(5, 10)} ${date.slice(11, 16)}` : date.slice(11, 19)
}

// Horizontal tangents at extrema keep each cubic inside the two sample bounds.
function paths(values: Value[], x: (i: number) => number, y: (v: number) => number, bottom: number) {
  let line = ''
  let area = ''
  let run = ''
  let start = 0
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    if (value == null) continue
    const previous = values[i - 1]
    if (previous == null) {
      start = i
      run = `M${x(i)},${y(value)}`
    } else {
      const mid = (x(i - 1) + x(i)) / 2
      run += `C${mid},${y(previous)} ${mid},${y(value)} ${x(i)},${y(value)}`
    }
    if (values[i + 1] == null) {
      line += start === i ? `${run}h0.01` : run
      area += `${run}L${x(i)},${bottom}H${x(start)}Z`
    }
  }
  return { line, area }
}

export function Sparkline({ values }: { values: Value[] }) {
  const max = Math.max(0, ...values.map(value => value ?? 0)) || 1
  return <svg aria-hidden="true" width="82" height="30" viewBox="0 0 82 30">
    <path d={paths(values, i => i * 80 / (values.length - 1) + 1, v => 28 - v / max * 26, 28).line}
      fill="none" stroke="var(--accent)" strokeWidth="1.6"/>
  </svg>
}

type Props = {
  title: string
  unit: string
  rows: Service[]
  metric: 'qpsSeries' | 'latencySeries' | 'cpuSeries' | 'heapSeries' | 'heapPctSeries'
  times: number[]
  toggle: (id: string) => void
  children?: ReactNode
}

export default function MetricChart({ title, unit, rows, metric, times, toggle, children }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const gradient = useId().replace(/:/g, '')
  const [width, setWidth] = useState(400)
  const [cursor, setCursor] = useState<number | null>(null)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  const long = times.at(-1)! - times[0] >= 86400
  const left = 48
  const right = width - (long ? 40 : 25)
  const bottom = 166
  const x = (i: number) => left + (right - left) * i / (times.length - 1)
  const samples = rows.flatMap(row => row[metric]).filter(value => value != null)
  const ceiling = Math.max(...samples, 0) * 1.05 || 1
  const y = (v: number) => bottom - Math.max(0, Math.min(1, v / ceiling)) * (bottom - 10)
  const ticks = width < 420 ? 2 : 4
  const index = cursor == null ? null : Math.max(0, Math.min(cursor, times.length - 1))
  const points = index == null ? [] : rows.flatMap(row => {
    const value = row[metric][index]
    return value == null ? [] : [{ ...row, value }]
  }).sort((a, b) => b.value - a.value)
  return <section className="mon-panel mon-chart" aria-label={title}>
    <header><h2>{title} <small>{unit}</small></h2>{children}</header>
    <div className="mon-plot" ref={ref}>
      {!samples.length ? <span>当前时间窗暂无采样点</span> : <>
        <svg width="100%" height="196" role="slider" tabIndex={0} aria-label={`${title}，方向键查看采样值`}
          aria-valuemin={0} aria-valuemax={times.length - 1} aria-valuenow={index ?? times.length - 1}
          aria-valuetext={index == null ? '最新' : [clock(times[index], long), ...points.map(p => `${p.name} ${format(p.value)} ${unit}`)].join('，')}
          onPointerMove={event => {
            const offset = event.clientX - event.currentTarget.getBoundingClientRect().left - left
            setCursor(Math.round(offset / (right - left) * (times.length - 1)))
          }} onPointerLeave={() => setCursor(null)} onBlur={() => setCursor(null)}
          onFocus={() => setCursor(current => current ?? times.length - 1)}
          onKeyDown={event => {
            const current = index ?? times.length - 1
            const keys = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: times.length - 1, Escape: null }
            if (Object.hasOwn(keys, event.key)) {
              event.preventDefault()
              setCursor(keys[event.key as keyof typeof keys])
            }
          }}>
          {[0, 1, 2, 3, 4].map(i => {
            const value = ceiling * i / 4
            return <g key={i}>
              <line x1={left} x2={right} y1={y(value)} y2={y(value)} stroke="var(--border)" strokeDasharray="3 4"/>
              <text x={left - 7} y={y(value) + 4} textAnchor="end">{Number(value.toPrecision(3))}</text>
            </g>
          })}
          {Array.from({ length: ticks + 1 }, (_, i) => {
            const tick = Math.round((times.length - 1) * i / ticks)
            return <text key={i} x={x(tick)} y={188} textAnchor="middle">{clock(times[tick], long)}</text>
          })}
          {rows.map((row, i) => {
            const { line, area } = paths(row[metric], x, y, bottom)
            return <g key={row.id}>
              <defs><linearGradient id={`${gradient}-${i}`} x2="0" y2="1">
                <stop stopColor={row.color} stopOpacity={rows.length === 1 ? 0.22 : 0.10}/>
                <stop offset="1" stopColor={row.color} stopOpacity="0"/>
              </linearGradient></defs>
              <path d={area} fill={`url(#${gradient}-${i})`}/>
              <path d={line} fill="none" stroke={row.color} strokeWidth="1.8" strokeLinecap="round"/>
            </g>
          })}
          {index != null && <g>
            <line x1={x(index)} x2={x(index)} y1={8} y2={bottom} stroke="var(--muted)" strokeDasharray="3 3"/>
            {points.map(point => <circle key={point.id} cx={x(index)} cy={y(point.value)} r={4} fill={point.color} stroke="var(--panel)"/>)}
          </g>}
        </svg>
        {index != null && <div className="mon-tip" style={x(index) > width / 2 ? { right: width - x(index) + 6 } : { left: x(index) + 6 }}>
          <b>{clock(times[index], long)} 北京时间</b>
          {points.map(point => <div key={point.id}><i style={{ background: point.color }}/>{point.id}<strong>{format(point.value)} {unit}</strong></div>)}
          {!points.length && '暂无采样点'}
        </div>}
      </>}
    </div>
    <div className="mon-legend">{rows.map(row => <button key={row.id} aria-pressed={rows.length === 1} onClick={() => toggle(row.id)}>
      <i style={{ background: row.color }}/>{row.id}<strong>{format(row[metric].at(-1) ?? null)}</strong>
    </button>)}</div>
  </section>
}
