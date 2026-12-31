import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { RefreshCw, X } from 'lucide-react'
import { format, loadMetrics, percent, ranges, serviceInfo, type RangeKey, type Service, type Value } from './prometheus'
import MetricChart, { clock, Sparkline } from './MetricChart'
import './monitoring.css'
import { ApiError } from '../api'

function useMetrics(range: RangeKey, token: string, onSessionExpired: () => void) {
  const [data, setData] = useState<Awaited<ReturnType<typeof loadMetrics>>>()
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let pending: AbortController | undefined
    async function refresh() {
      if (document.hidden || pending) return
      const controller = new AbortController()
      pending = controller
      setRefreshing(true)
      try {
        const next = await loadMetrics(range, token, controller.signal)
        if (!controller.signal.aborted) {
          setData(next)
          setError('')
        }
      } catch (reason) {
        if (controller.signal.aborted) return
        if (reason instanceof ApiError && reason.status === 401) onSessionExpired()
        else if (reason instanceof ApiError && reason.status === 403) {
          setData(undefined)
          setError('无权访问监控数据，仅管理员可查看。')
        } else setError(reason instanceof Error ? reason.message : '指标查询失败')
      } finally {
        if (pending === controller) {
          setRefreshing(false)
          pending = undefined
        }
      }
    }
    function cancel() {
      pending?.abort()
      pending = undefined
    }
    function visibility() {
      if (document.hidden) cancel()
      else void refresh()
    }
    void refresh()
    const timer = window.setInterval(refresh, 10000)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
      cancel()
    }
  }, [range, revision, token, onSessionExpired])
  return { data, error, refreshing, refresh: () => setRevision(value => value + 1) }
}

function sum(values: Value[]) {
  const present = values.filter(value => value != null)
  return present.length ? present.reduce((total, value) => total + value, 0) : null
}

function weighted(values: Value[], rates: Value[]) {
  let total = 0
  let weight = 0
  values.forEach((value, i) => {
    const rate = rates[i]
    if (value != null && rate != null && rate > 0) {
      total += value * rate
      weight += rate
    }
  })
  return weight ? total / weight : null
}

function latencyText(seconds: Value) {
  return seconds == null ? '—' : `${format(seconds * 1000)} ms`
}

function Summary({ rows, focused }: { rows: Service[], focused: boolean }) {
  const rates = rows.map(row => row.qps)
  const rate = sum(rates)
  const latency = weighted(rows.map(row => row.latency), rates)
  const error = rate === 0 ? 0 : weighted(rows.map(row => row.errorRate), rates)
  const used = sum(rows.map(row => row.heapUsed))
  const throughput = rows[0].qpsSeries.map((_, i) => sum(rows.map(row => row.qpsSeries[i])))
  const delays = rows[0].latencySeries.map((_, i) => weighted(rows.map(row => row.latencySeries[i]), rows.map(row => row.qpsSeries[i])))
  return <div className="mon-summary">
    <div className="mon-panel"><span>{focused ? '当前服务 QPS' : '总请求速率'}</span>
      <div><b>{format(rate)}</b> req/s <Sparkline values={throughput}/></div></div>
    <div className="mon-panel"><span>平均响应时间</span>
      <div><b>{format(latency == null ? null : latency * 1000)}</b>{latency != null && ' ms'} <Sparkline values={delays}/></div></div>
    <div className="mon-panel"><span>服务端 5xx 错误率</span>
      <div><b>{format(error == null ? null : error * 100)}</b> %
        {error != null && <span className={`mon-badge ${error > 0 ? 'mon-danger' : ''}`}>{error > 0 ? '有异常' : '无异常'}</span>}</div></div>
    <div className="mon-panel"><span>{focused ? '当前堆内存' : '集群 JVM 堆占用'}</span>
      <div><b>{format(used == null ? null : used / 1048576, 1)}</b> MiB <span className="mon-count">{rows.length} 个实例</span></div></div>
  </div>
}

function uptime(seconds: Value) {
  if (seconds == null) return '—'
  if (seconds < 60) return `${Math.floor(seconds)}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`
}

function memory(row: Service) {
  const mib = (bytes: Value) => format(bytes == null || bytes < 0 ? null : bytes / 1048576, 1)
  return `${mib(row.heapUsed)} / ${mib(row.heapMax)} MiB`
}

function HealthCard({ row, selected, toggle }: { row: Service, selected: boolean, toggle: () => void }) {
  const pct = percent(row.heapUsed, row.heapMax)
  return <button className="mon-panel mon-service" style={{ '--service': row.color } as CSSProperties}
    aria-pressed={selected} onClick={toggle}>
    <span className="mon-identity"><i/><strong>{row.name}</strong><code>{row.id}</code>
      <span className={row.up === 1 ? 'mon-ok' : 'mon-danger'}>{row.up === 1 ? `正常 · ${uptime(row.uptime)}` : row.up == null ? '未知' : '异常'}</span>
    </span>
    <span className="mon-stats">
      <span>QPS<b>{format(row.qps)}</b></span>
      <span>平均延迟<b>{latencyText(row.latency)}</b></span>
      <span>CPU<b>{format(row.cpu == null ? null : row.cpu * 100)}%</b></span>
    </span>
    <span className="mon-memory">JVM 堆 <span>{memory(row)} ({format(pct, 1)}%)</span></span>
    <span className="mon-track"><span style={{ width: `${Math.min(100, Math.max(0, pct ?? 0))}%` }}/></span>
  </button>
}

function MetricsTable({ title, headings, rows, cells, children }: {
  title: string, headings: string[], rows: Service[], cells: (row: Service) => string[], children?: ReactNode
}) {
  return <section className="mon-panel"><h2>{title}</h2>{children}
    <div className="mon-scroll"><table aria-label={title}>
      <thead><tr>{['服务', ...headings].map(label => <th key={label}>{label}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.id}>
        <th scope="row"><i style={{ background: row.color }}/>{row.name} <code>{row.id}</code></th>
        {cells(row).map((cell, i) => <td key={headings[i]}>{cell}</td>)}
      </tr>)}</tbody>
    </table></div>
    {!rows.length && <p>当前服务暂无连接池数据</p>}
  </section>
}

function Infrastructure({ rows }: { rows: Service[] }) {
  const pools = rows.filter(row => [row.hikariActive, row.hikariIdle, row.hikariPending, row.hikariMax].some(v => v != null))
  return <>
    <MetricsTable title="JVM 线程与 GC 摘要" headings={['活跃线程', '堆已用 / 上限', '堆占用率', '最近 GC 最大暂停', 'GC 时间占比']}
      rows={rows} cells={row => [format(row.threads, 0), memory(row), `${format(percent(row.heapUsed, row.heapMax))}%`,
        `${format(row.gcMax == null ? null : row.gcMax * 1000)} ms`, `${format(row.gcRate == null ? null : row.gcRate * 100)}%`]}/>
    <MetricsTable title="数据库连接池 (HikariCP)" headings={['活跃', '空闲', '等待', '上限', '使用率']} rows={pools}
      cells={row => [format(row.hikariActive, 0), format(row.hikariIdle, 0), format(row.hikariPending, 0),
        format(row.hikariMax, 0), `${format(percent(row.hikariActive, row.hikariMax))}%`]}>
      <p>仅展示上报 HikariCP 连接池指标的服务。</p>
    </MetricsTable>
  </>
}

export default function MonitoringPage({ dark, token, onSessionExpired }: { dark: boolean; token: string; onSessionExpired: () => void }) {
  const [range, setRange] = useState<RangeKey>('15m')
  const [focus, setFocus] = useState('')
  const [infra, setInfra] = useState(false)
  const [ratio, setRatio] = useState(false)
  const { data, error, refreshing, refresh } = useMetrics(range, token, onSessionExpired)
  const rows = data?.rows.map(row => ({ ...row, ...serviceInfo(row.id, dark) })) ?? []
  const healthy = rows.filter(row => row.up === 1).length
  const selected = rows.find(row => row.id === focus)
  const visible = selected ? [selected] : rows
  const toggle = (id: string) => setFocus(current => current === id ? '' : id)
  const chart = { rows: visible, times: data?.times ?? [], toggle }
  return <section className="monitoring">
    <header className="mon-header">
      <h1>运行监控</h1>
      <span role="status" className={`mon-badge ${error || healthy < rows.length ? 'mon-danger' : ''}`}>
        <i/>{data ? `${healthy} / ${rows.length} 服务正常` : error ? '采集失败' : '正在采集'} · 每 10 秒刷新
      </span>
      <div className="mon-actions">
        <div className="mon-switch" role="group" aria-label="时间范围">
          {(Object.keys(ranges) as RangeKey[]).map(key => <button key={key} aria-pressed={range === key}
            onClick={() => setRange(key)}>{ranges[key].label}</button>)}
        </div>
        <button className="mon-refresh" aria-label="手动刷新" title="手动刷新（北京时间）" onClick={refresh} disabled={refreshing}>
          <RefreshCw size={14}/>{data ? clock(data.end) : '刷新'}</button>
      </div>
    </header>
    <div className="mon-tabs">
      <div role="tablist" className="dataset-tabs" aria-label="运行监控">
        {['服务总览', '基础设施与 JVM'].map((title, i) => <button key={title} role="tab" aria-selected={infra === Boolean(i)}
          aria-controls="monitor-panel" id={`monitor-tab-${i}`} onClick={() => setInfra(Boolean(i))}
          onKeyDown={event => {
            if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
              document.getElementById(`monitor-tab-${1 - i}`)?.focus()
              setInfra(!i)
            }
          }}>{title}</button>)}
      </div>
      {selected && <button className="mon-filter" aria-label="清除聚焦" onClick={() => setFocus('')}>
        已聚焦：{selected.name} ({selected.id}) <X size={14}/></button>}
    </div>
    {data && data.range !== range && <div role="status">当前图表显示最近一次成功采集的{ranges[data.range].label}数据</div>}
    {error ? <div role="alert" className="mon-danger">{error} <button onClick={refresh}>重试</button></div> :
      data?.partial && <div role="status">部分指标查询失败，将在下一次刷新时重试</div>}
    <div id="monitor-panel" role="tabpanel" aria-labelledby={`monitor-tab-${Number(infra)}`} aria-busy={refreshing}>
      {data && (infra ? <Infrastructure rows={visible}/> : <>
        <Summary rows={visible} focused={!!selected}/>
        <div className="mon-cards" aria-label="核心服务健康矩阵">
          {rows.map(row => <HealthCard key={row.id} row={row} selected={row === selected} toggle={() => toggle(row.id)}/>)}
        </div>
        <div className="mon-charts">
          <MetricChart {...chart} title="每秒请求数" unit="req/s" metric="qpsSeries"/>
          <MetricChart {...chart} title="平均响应时间" unit="ms" metric="latencySeries"/>
          <MetricChart {...chart} title="进程 CPU 使用率" unit="%" metric="cpuSeries"/>
          <MetricChart {...chart} title="JVM 堆内存" unit={ratio ? '%' : 'MiB'} metric={ratio ? 'heapPctSeries' : 'heapSeries'}>
            <div className="mon-switch">
              <button aria-pressed={!ratio} onClick={() => setRatio(false)}>用量 MiB</button>
              <button aria-pressed={ratio} onClick={() => setRatio(true)}>占比 %</button>
            </div>
          </MetricChart>
        </div>
      </>)}
    </div>
  </section>
}
