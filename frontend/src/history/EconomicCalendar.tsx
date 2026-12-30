import { Icon } from '../WorkspaceIcon'
import { LoadingText } from '../Loading'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ApiError, request } from '../api'
import { calendarPath, loadPageData, readPageData } from '../page-data'
import { Table } from 'antd'
import { SourceDrawer, type SourceLocation } from '../SourceDetails'
import { lineagePath } from '../lineage/types'

type Detail = { lower: number | null; upper: number | null; votes: Record<string, number>; reference_value: number | null; reference_kind: string | null }
type Release = {
  releaseId: string; clock: number; seriesId: string | null; regionCode: number; fallbackName: string | null
  formerValue: number | null; formerStatus: string; formerDetail: Detail
  forecastValue: number | null; forecastStatus: string; forecastDetail: Detail
  actualValue: number | null; actualStatus: string; actualDetail: Detail
}
type Event = { release: Release; definition: { name: string; unit: string | null; category: string } | null }
type Day = { date: string | null; events: Event[]; lineageUrl: string; batchId: string }
const statusLabels: Record<string, string> = { blank: '空白', unpublished: '未公布', placeholder: '占位值', not_applicable: '不适用', review: '待核查' }
const numeric = (value: number) => value.toLocaleString('en-US', { maximumSignificantDigits: 15 })
function valueText(value: number | null, status: string, detail: Detail) {
  if (status === 'number' && value !== null) return numeric(value)
  if (status === 'range' && detail.lower !== null && detail.upper !== null) return `${numeric(detail.lower)} ~ ${numeric(detail.upper)}`
  if (status === 'votes') return Object.entries(detail.votes).map(([key, count]) => `${key} ${count}`).join(' / ')
  return statusLabels[status] ?? status
}
function clockText(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(value => String(value).padStart(2, '0')).join(':')
}
export function EconomicCalendar({ date, setDate, token, onSessionExpired }: {
  date: string; setDate: (date: string) => void; token: string; onSessionExpired: () => void
}) {
  const [data, setData] = useState(() => readPageData<Day>(calendarPath(date), token))
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(data === undefined)
  const [query, setQuery] = useState('')
  const [location, setLocation] = useState<SourceLocation>()
  const [sourceLoading, setSourceLoading] = useState('')
  const [sourceError, setSourceError] = useState('')
  const [region, setRegion] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const path = calendarPath(date)
    const cached = readPageData<Day>(path, token)
    setLoading(cached === undefined)
    setError('')
    setData(cached)
    setRegion('')
    if (cached !== undefined) return
    const controller = new AbortController()
    loadPageData<Day>(path, token)
      .then(result => { if (!controller.signal.aborted) setData(result) })
      .catch(error => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onSessionExpired()
        else setError(error instanceof Error ? error.message : '经济日历查询失败')
      }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [date, token, onSessionExpired, attempt])
  async function viewSource(event: Event) {
    if (!data || sourceLoading) return
    setSourceLoading(event.release.releaseId)
    setSourceError('')
    try {
      const source = await request<SourceLocation>(`/api/data/calendar/${event.release.releaseId}/source?batchId=${data.batchId}`, {}, token)
      setLocation({ ...source, dataset: 'dwd_calendar_release', batchId: data.batchId, lineageUrl: data.lineageUrl,
        label: `${event.definition?.name ?? event.release.fallbackName ?? '经济日历'} · ${data.date}` })
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setSourceError(error instanceof Error ? error.message : '事件来源查询失败')
    } finally {
      setSourceLoading('')
    }
  }
  const events = data && (!date || data.date === date) ? data.events : []
  const regions = [...new Set(events.map(event => event.release.regionCode))].sort((a, b) => a - b)
  const shown = events.filter(event => (!region || String(event.release.regionCode) === region) &&
    `${event.definition?.name ?? event.release.fallbackName ?? ''} ${event.definition?.category ?? ''}`.toLowerCase().includes(query.toLowerCase()))
  return <section className="market-panel calendar-panel">
    <div className="panel-heading"><strong>经济日历</strong><span>源日期与时刻 · 时区未确认</span></div>
    <div className="dataset-filters">
      <input aria-label="日历日期" type="date" value={date || data?.date || ''} min="1900-01-01" max="2299-12-31" onChange={e => { if (e.target.value) { setDate(e.target.value); setRegion('') } }}/>
      <label className="search-field"><Icon name="search" size={15}/><input aria-label="搜索日历事件" placeholder="搜索事件名称" value={query} onChange={e => setQuery(e.target.value)}/></label>
      <select aria-label="地区" value={region} onChange={e => setRegion(e.target.value)}><option value="">全部地区</option>{regions.map(code => <option key={code} value={code}>地区 {code}</option>)}</select>
      <span className="data-status">{shown.length} / {events.length} 条</span>
    </div>
    {error ? <div className="event-empty">{error}<button className="retry-button" onClick={() => setAttempt(value => value + 1)}>重试</button></div> : <Table<Event> loading={loading} size="small" dataSource={shown} rowKey={event => event.release.releaseId} pagination={{ pageSize: 10, showSizeChanger: false }} scroll={{ x: 750 }} locale={{ emptyText: '该日期暂无符合条件的事件' }} columns={[
      { title: '源时刻', width: 90, render: (_, event) => clockText(event.release.clock) },
      { title: '事件', render: (_, event) => <><strong>{event.definition?.name ?? event.release.fallbackName ?? '未匹配事件'}</strong><div className="table-secondary">地区 {event.release.regionCode} · {event.definition?.category ?? '未匹配指标'}</div></> },
      { title: '前值', render: (_, { release }) => valueText(release.formerValue, release.formerStatus, release.formerDetail) },
      { title: '预测值', render: (_, { release }) => valueText(release.forecastValue, release.forecastStatus, release.forecastDetail) },
      { title: '实际值', render: (_, { release }) => valueText(release.actualValue, release.actualStatus, release.actualDetail) },
      { title: '单位', render: (_, event) => event.definition?.unit ?? '—' },
      { title: '来源', render: (_, event) => <button className="source-link" disabled={!!sourceLoading} onClick={() => void viewSource(event)}>{sourceLoading === event.release.releaseId ? <LoadingText>读取中…</LoadingText> : <>查看 <Icon name="arrow" size={13}/></>}</button> },
    ]}/>}
    {sourceError && <div role="alert" className="event-empty">{sourceError}</div>}
    <SourceDrawer location={location} onClose={() => setLocation(undefined)} token={token} onSessionExpired={onSessionExpired}/>
    {data && <div className="chart-footer"><span>ClickHouse · DWD 经济日历</span><Link to={lineagePath('dwd_calendar_release')}>查看数据血缘 <Icon name="right" size={13}/></Link></div>}
  </section>
}
