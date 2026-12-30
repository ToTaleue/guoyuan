import { Icon } from '../WorkspaceIcon'
import { LoadingText } from '../Loading'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Table } from 'antd'
import { SourceDrawer, type SourceLocation } from '../SourceDetails'
import { ApiError, request } from '../api'
import { lineagePath } from '../lineage/types'

type Indicator = { indicatorId: string; code: string; name: string; frequency: string | null; unit: string | null; coverage: { startDate: string; endDate: string; rowCount: number } | null }
type Observation = { date: string; value: number; sourceFileId: string; sourceSheet: string; sourceRow: number; sourceColumn: string }
type Series = { indicatorId: string; from: string; to: string; points: Observation[]; lineageUrl: string; batchId: string }
const formatValue = (value: number) => value.toLocaleString('en-US', { maximumSignificantDigits: 15 })
const frequencyLabels: Record<string, string> = { daily: '日频', weekly: '周频', monthly: '月频', quarterly: '季频', yearly: '年频' }
const dayAfter = (date: string) => {
  const result = new Date(`${date}T00:00:00Z`)
  result.setUTCDate(result.getUTCDate() + 1)
  return result.toISOString().slice(0, 10)
}
function defaultRange(indicator: Indicator) {
  if (!indicator.coverage) return { from: '', through: '' }
  const through = indicator.coverage.endDate
  const yearAgo = new Date(`${through}T00:00:00Z`)
  yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 5)
  return { from: [indicator.coverage.startDate, yearAgo.toISOString().slice(0, 10)].sort()[1], through }
}
function ObservationChart({ points, unit }: { points: Observation[]; unit: string | null }) {
  const [hovered, setHovered] = useState<Observation>()
  if (!points.length) return <div className="event-empty">该区间暂无观测</div>
  const values = points.map(point => point.value)
  const start = Date.parse(points[0].date), end = Date.parse(points[points.length - 1].date)
  const min = Math.min(...values), max = Math.max(...values)
  const padding = (max - min || Math.abs(max) || 1) * .08
  const low = min - padding, high = max + padding
  const x = (date: string) => 88 + (Date.parse(date) - start) / (end - start || 1) * 774
  const y = (value: number) => 254 - (value - low) / (high - low) * 222
  const active = hovered ?? points[points.length - 1]
  return <div className="indicator-plot">
    <header className="indicator-reading"><strong>{formatValue(active.value)}</strong><span>{unit ?? '单位未标注'}</span><small>{active.date}</small></header>
    <svg viewBox="0 0 880 290" role="img" aria-label="指标历史观测折线图" onPointerMove={event => {
      const bounds = event.currentTarget.getBoundingClientRect()
      const target = start + ((event.clientX - bounds.left) / bounds.width * 880 - 88) / 774 * (end - start)
      setHovered(points.reduce((closest, point) => Math.abs(Date.parse(point.date) - target) < Math.abs(Date.parse(closest.date) - target) ? point : closest))
    }} onPointerLeave={() => setHovered(undefined)}>
      {Array.from({ length: 5 }, (_, index) => {
        const value = low + index / 4 * (high - low), yy = y(value)
        return <g key={index}><line x1="88" x2="862" y1={yy} y2={yy} stroke="var(--border)"/><text x="80" y={yy + 4} textAnchor="end" fill="var(--muted)" fontSize="11">{Number(value.toPrecision(5)).toLocaleString()}</text></g>
      })}
      <polyline fill="none" stroke="var(--accent)" strokeWidth="1.8" points={points.map(point => `${x(point.date)},${y(point.value)}`).join(' ')}/>
      <line x1={x(active.date)} x2={x(active.date)} y1="32" y2="254" stroke="var(--muted)" strokeDasharray="4 4"/>
      <circle cx={x(active.date)} cy={y(active.value)} r="4" fill="var(--accent)"/>
      <text x="88" y="279" fill="var(--muted)" fontSize="12">{points[0].date}</text>
      {points.length > 1 && <text x="862" y="279" textAnchor="end" fill="var(--muted)" fontSize="12">{points[points.length - 1].date}</text>}
    </svg>
  </div>
}
export function IndicatorHistory({ token, onSessionExpired }: { token: string; onSessionExpired: () => void }) {
  const [indicators, setIndicators] = useState<Indicator[]>([])
  const [selected, setSelected] = useState<Indicator>()
  const [query, setQuery] = useState('')
  const [range, setRange] = useState({ from: '', through: '' })
  const [submitted, setSubmitted] = useState({ from: '', through: '' })
  const [series, setSeries] = useState<Series>()
  const [location, setLocation] = useState<SourceLocation>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)
  function select(item: Indicator) {
    setSelected(item)
    const dates = defaultRange(item)
    setRange(dates)
    setSubmitted(dates)
    setSeries(undefined)
  }
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    request<Indicator[]>('/api/data/indicators', { signal: controller.signal }, token).then(items => {
      if (controller.signal.aborted) return
      setIndicators(items)
      const first = items.find(item => item.code === 'commodity_futures_turnover' && item.coverage) ?? items.find(item => item.coverage)
      if (first) select(first)
    }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setError(error instanceof Error ? error.message : '指标查询失败')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [token, onSessionExpired, attempt])
  useEffect(() => {
    if (!selected || !submitted.from || !submitted.through) return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setSeries(undefined)
    request<Series>(`/api/data/indicators/${selected.indicatorId}/observations?from=${submitted.from}&to=${dayAfter(submitted.through)}`, { signal: controller.signal }, token)
      .then(result => { if (!controller.signal.aborted) setSeries(result) })
      .catch(error => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onSessionExpired()
        else setError(error instanceof Error ? error.message : '观测查询失败')
      }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [selected, submitted, token, onSessionExpired])
  const filtered = indicators.filter(item => `${item.name} ${item.code}`.toLowerCase().includes(query.toLowerCase()))
  const points = series?.points ?? []
  const valid = !!range.from && !!range.through && range.from <= range.through && (Date.parse(range.through) - Date.parse(range.from)) / 86400000 < 3660
  return <div className="indicator-layout">
    <section className="market-panel indicator-list">
      <div className="panel-heading"><strong>指标序列</strong><span>{indicators.length} 项</span></div>
      <div className="watch-filters"><label className="search-field"><Icon name="search" size={15}/><input placeholder="搜索指标名称或代码" aria-label="搜索指标" value={query} onChange={event => setQuery(event.target.value)}/></label></div>
      <div className="indicator-rows">{filtered.map(item => <button key={item.indicatorId} className={selected?.indicatorId === item.indicatorId ? 'selected' : ''} onClick={() => select(item)}><strong>{item.name}</strong><small>{item.coverage?.rowCount.toLocaleString() ?? '0'} 条观测 · {item.unit ?? '单位未标注'}</small></button>)}</div>
    </section>
    <div className="indicator-main">
      <section className="market-panel">
        <div className="panel-heading"><strong>{selected?.name ?? '指标观测'}</strong><span>{selected?.frequency ? frequencyLabels[selected.frequency] ?? selected.frequency : '频率未标注'}</span></div>
        {selected?.coverage && <><div className="dataset-filters"><span>观测区间</span><input type="date" aria-label="开始日期" value={range.from} min={selected.coverage.startDate} max={selected.coverage.endDate} onChange={event => setRange(old => ({ ...old, from: event.target.value }))}/><span>至</span><input type="date" aria-label="截止日期" value={range.through} min={selected.coverage.startDate} max={selected.coverage.endDate} onChange={event => setRange(old => ({ ...old, through: event.target.value }))}/><button className="dataset-button" disabled={!valid} onClick={() => setSubmitted({ ...range })}>查询</button><span className="data-status">最多十年</span></div>
        <div className="indicator-coverage">源数据覆盖 {selected.coverage.startDate} 至 {selected.coverage.endDate}</div></>}
        {error ? <div className="event-empty">{error}<button className="retry-button" onClick={() => selected ? setSubmitted({ ...submitted }) : setAttempt(value => value + 1)}>重试</button></div> : loading ? <div className="event-empty"><LoadingText>正在读取观测…</LoadingText></div> : <ObservationChart key={`${selected?.indicatorId}/${series?.from}/${series?.to}`} points={points} unit={selected?.unit ?? null}/>}
        {series && <div className="chart-footer"><span>{points.length} 条原始观测</span><Link to={lineagePath('dwd_indicator_value')}>查看数据血缘 <Icon name="right" size={13}/></Link></div>}
      </section>
      <section className="market-panel"><div className="panel-heading"><strong>观测明细</strong><span>{points.length} 条</span></div><Table<Observation> size="small" loading={loading} dataSource={[...points].reverse()} rowKey="date" pagination={{ pageSize: 10, showSizeChanger: false }} scroll={{ x: 510 }} columns={[
        { title: '观测日期', dataIndex: 'date' },
        { title: '观测值', render: (_, point) => formatValue(point.value) },
        { title: '工作表', dataIndex: 'sourceSheet' },
        { title: '源行列', render: (_, point) => <button className="source-link" onClick={() => setLocation({ sourceId: point.sourceFileId, row: point.sourceRow, sheet: point.sourceSheet, column: point.sourceColumn, label: `${selected?.name} · ${point.date} · ${point.value}`, batchId: series?.batchId, dataset: 'dwd_indicator_value', lineageUrl: series?.lineageUrl })}>{point.sourceColumn}{point.sourceRow} <Icon name="arrow" size={13}/></button> },
      ]}/></section>
    </div>
    <SourceDrawer location={location} onClose={() => setLocation(undefined)} token={token} onSessionExpired={onSessionExpired}/>
  </div>
}
