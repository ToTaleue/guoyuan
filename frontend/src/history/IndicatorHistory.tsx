import { Icon } from '../WorkspaceIcon'
import { LoadingText } from '../Loading'
import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router'
import { Table } from 'antd'
import { SourceDrawer, type SourceLocation } from '../SourceDetails'
import { ApiError, request } from '../api'
import { lineagePath } from '../lineage/types'

type Indicator = { indicatorId: string; code: string; name: string; frequency: string | null; unit: string | null; coverage: { startDate: string; endDate: string; rowCount: number } | null }
type Observation = { date: string; value: number; sourceFileId: string; sourceSheet: string; sourceRow: number; sourceColumn: string }
type Series = { indicatorId: string; from: string; to: string; points: Observation[]; lineageUrl: string; batchId: string }
const formatValue = (value: number) => value.toLocaleString('en-US', { maximumSignificantDigits: 15 })
const formatCompact = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 4 })
const formatSigned = (value: number) => `${value > 0 ? '+' : ''}${formatCompact(value)}`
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
  const fillId = useId()
  const [cursor, setCursor] = useState<number>()
  if (!points.length) return <div className="event-empty">该区间暂无观测</div>
  const values = points.map(point => point.value)
  const start = Date.parse(points[0].date), end = Date.parse(points[points.length - 1].date)
  const min = Math.min(...values), max = Math.max(...values)
  const padding = (max - min || Math.abs(max) || 1) * .08
  const low = min - padding, high = max + padding
  const x = (date: string) => 88 + (Date.parse(date) - start) / (end - start || 1) * 774
  const y = (value: number) => 254 - (value - low) / (high - low) * 222
  const last = points.length - 1
  const index = Math.min(cursor ?? last, last)
  const active = points[index]
  return <div className="indicator-plot">
    <header className="indicator-reading"><strong title={formatValue(active.value)}>{formatCompact(active.value)}</strong><span>{unit ?? '单位未标注'}</span><small>{active.date}</small></header>
    <svg viewBox="0 0 880 290" role="slider" tabIndex={0} aria-label="指标历史观测折线图"
      aria-valuemin={0} aria-valuemax={last} aria-valuenow={index}
      aria-valuetext={`${active.date}，${formatCompact(active.value)} ${unit ?? ''}`.trim()}
      onPointerMove={event => {
        const bounds = event.currentTarget.getBoundingClientRect()
        const target = start + ((event.clientX - bounds.left) / bounds.width * 880 - 88) / 774 * (end - start)
        setCursor(points.reduce((closest, point, i) => Math.abs(Date.parse(point.date) - target) < Math.abs(Date.parse(points[closest].date) - target) ? i : closest, 0))
      }} onPointerLeave={() => setCursor(undefined)} onBlur={() => setCursor(undefined)}
      onFocus={() => setCursor(current => current ?? last)} onKeyDown={event => {
        const move: Record<string, number | undefined> = {
          Home: 0, End: last, ArrowLeft: Math.max(0, index - 1), ArrowRight: Math.min(last, index + 1), Escape: undefined,
        }
        if (Object.hasOwn(move, event.key)) { event.preventDefault(); setCursor(move[event.key]) }
      }}>
      {Array.from({ length: 5 }, (_, index) => {
        const value = low + index / 4 * (high - low), yy = y(value)
        return <g key={index}><line x1="88" x2="862" y1={yy} y2={yy} stroke="var(--border)"/><text x="80" y={yy + 4} textAnchor="end" fill="var(--muted)" fontSize="11">{Number(value.toPrecision(5)).toLocaleString()}</text></g>
      })}
      <defs><linearGradient id={fillId} x2="0" y2="1"><stop stopColor="var(--accent)" stopOpacity=".17"/><stop offset="1" stopColor="var(--accent)" stopOpacity=".01"/></linearGradient></defs>
      <polygon fill={`url(#${fillId})`} points={`88,254 ${points.map(point => `${x(point.date)},${y(point.value)}`).join(' ')} ${x(points[points.length - 1].date)},254`}/>
      <polyline fill="none" stroke="var(--accent)" strokeWidth="1.8" points={points.map(point => `${x(point.date)},${y(point.value)}`).join(' ')}/>
      <line x1={x(active.date)} x2={x(active.date)} y1="32" y2="254" stroke="var(--muted)" strokeDasharray="4 4"/>
      <circle cx={x(active.date)} cy={y(active.value)} r="4" fill="var(--accent)"/>
      <text x="88" y="279" fill="var(--muted)" fontSize="12">{points[0].date}</text>
      {points.length > 1 && <text x="862" y="279" textAnchor="end" fill="var(--muted)" fontSize="12">{points[points.length - 1].date}</text>}
    </svg>
  </div>
}
export function IndicatorHistory({ token, isAdmin, onSessionExpired }: { token: string; isAdmin: boolean; onSessionExpired: () => void }) {
  const [indicators, setIndicators] = useState<Indicator[]>([])
  const [selected, setSelected] = useState<Indicator>()
  const [query, setQuery] = useState('')
  const [range, setRange] = useState({ from: '', through: '' })
  const [submitted, setSubmitted] = useState({ from: '', through: '' })
  const [presetYears, setPresetYears] = useState<number | null>(5)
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
    setPresetYears(5)
    setSeries(undefined)
  }
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    request<Indicator[]>('/api/data/indicators', { signal: controller.signal }, token).then(items => {
      if (controller.signal.aborted) return
      const ordered = [...items].sort((a, b) =>
        Number(b.code === 'commodity_futures_turnover') - Number(a.code === 'commodity_futures_turnover'))
      setIndicators(ordered)
      const first = ordered.find(item => item.code === 'commodity_futures_turnover' && item.coverage) ?? ordered.find(item => item.coverage)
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
  const [frequency, setFrequency] = useState('')
  const frequencies = [...new Set(indicators.flatMap(item => item.frequency ? [item.frequency] : []))]
  const filtered = indicators.filter(item => !frequency || item.frequency === frequency).filter(item => `${item.name} ${item.code}`.toLowerCase().includes(query.toLowerCase()))
  const points = series?.points ?? []
  const latest = points.at(-1)
  const previous = points.at(-2)
  const delta = latest && previous ? latest.value - previous.value : null
  function selectYears(years: number) {
    if (!selected?.coverage) return
    const through = selected.coverage.endDate
    const start = new Date(through)
    start.setUTCFullYear(start.getUTCFullYear() - years)
    const from = start.toISOString().slice(0, 10)
    const dates = { from: from < selected.coverage.startDate ? selected.coverage.startDate : from, through }
    setRange(dates)
    setSubmitted(dates)
    setPresetYears(years)
  }
  const valid = !!range.from && !!range.through && range.from <= range.through && (Date.parse(range.through) - Date.parse(range.from)) / 86400000 < 3660
  return <div className="indicator-layout">
    <section className="market-panel indicator-list">
      <div className="panel-heading"><strong>指标序列</strong><span>{indicators.length} 项</span></div>
      <div className="watch-filters"><label className="search-field"><Icon name="search" size={15}/><input placeholder="搜索指标名称或代码" aria-label="搜索指标" value={query} onChange={event => setQuery(event.target.value)}/></label></div>
      <div className="history-pills">{['', ...frequencies].map(key => <button key={key} aria-pressed={frequency === key} onClick={() => setFrequency(key)}>{frequencyLabels[key] ?? (key || '全部')}</button>)}</div>
      <div className="indicator-rows">{filtered.map(item => <button key={item.indicatorId} className={selected?.indicatorId === item.indicatorId ? 'selected' : ''} onClick={() => select(item)}><strong>{item.name}</strong><small>{item.coverage?.rowCount.toLocaleString() ?? '0'} 条观测 · {item.unit ?? '单位未标注'}</small></button>)}</div>
    </section>
    <div className="indicator-main">
      <section className="market-panel">
        <div className="panel-heading"><strong>{selected?.name ?? '指标观测'}</strong><span>{selected?.frequency ? frequencyLabels[selected.frequency] ?? selected.frequency : '频率未标注'}</span></div>
        {selected?.coverage && <>
        <div className="indicator-kpis">
          <div>最新观测值<b title={latest ? formatValue(latest.value) : undefined}>{latest ? formatCompact(latest.value) : '—'}</b></div>
          <div>较上期变化<b className={delta && delta > 0 ? 'up' : delta ? 'down' : ''} title={delta != null ? formatValue(delta) : undefined}>{delta == null ? '—' : formatSigned(delta)}</b></div>
          <div>覆盖区间<b>{selected.coverage.startDate} 至 {selected.coverage.endDate}</b></div>
          <div>有效观测数<b>{points.length.toLocaleString('zh-CN')}</b></div>
        </div>
        <div className="history-pills">{[1,3,5,10].map(years => <button key={years} aria-pressed={presetYears === years} onClick={() => selectYears(years)}>{years}Y</button>)}</div>
        <details><summary>自定义区间</summary><div className="dataset-filters"><span>观测区间</span><input type="date" aria-label="开始日期" value={range.from} min={selected.coverage.startDate} max={selected.coverage.endDate} onChange={event => setRange(old => ({ ...old, from: event.target.value }))}/><span>至</span><input type="date" aria-label="截止日期" value={range.through} min={selected.coverage.startDate} max={selected.coverage.endDate} onChange={event => setRange(old => ({ ...old, through: event.target.value }))}/><button className="dataset-button" disabled={!valid} onClick={() => { setPresetYears(null); setSubmitted({ ...range }) }}>查询</button><span className="data-status">最多十年</span></div></details>
        <div className="indicator-coverage">源数据覆盖 {selected.coverage.startDate} 至 {selected.coverage.endDate}</div></>}
        {error ? <div className="event-empty">{error}<button className="retry-button" onClick={() => selected ? setSubmitted({ ...submitted }) : setAttempt(value => value + 1)}>重试</button></div> : loading ? <div className="event-empty"><LoadingText>正在读取观测…</LoadingText></div> : <ObservationChart key={`${selected?.indicatorId}/${series?.from}/${series?.to}`} points={points} unit={selected?.unit ?? null}/>}
        {series && <div className="chart-footer"><span>{points.length} 条原始观测</span>{isAdmin && <Link to={lineagePath('dwd_indicator_value')}>查看数据血缘 <Icon name="right" size={13}/></Link>}</div>}
      </section>
      <details className="market-panel"><summary>观测明细 · {points.length} 条</summary><Table<Observation> size="small" loading={loading} dataSource={[...points].reverse()} rowKey="date" pagination={{ pageSize: 10, showSizeChanger: false }} scroll={{ x: 510 }} columns={[
        { title: '观测日期', dataIndex: 'date' },
        { title: '观测值', render: (_, point) => formatValue(point.value) },
        { title: '工作表', hidden: !isAdmin, dataIndex: 'sourceSheet' },
        { title: '源行列', hidden: !isAdmin, render: (_, point) => <button className="source-link" onClick={() => setLocation({ sourceId: point.sourceFileId, row: point.sourceRow, sheet: point.sourceSheet, column: point.sourceColumn, label: `${selected?.name} · ${point.date} · ${point.value}`, batchId: series?.batchId, dataset: 'dwd_indicator_value', lineageUrl: series?.lineageUrl })}>{point.sourceColumn}{point.sourceRow} <Icon name="arrow" size={13}/></button> },
      ]}/></details>
    </div>
    {isAdmin && <SourceDrawer location={location} onClose={() => setLocation(undefined)} token={token} onSessionExpired={onSessionExpired}/>}
  </div>
}
