import { triggerName, type Warning } from './replay-warning'
import { useSearchParams } from 'react-router'
import { loadMarkets } from './history/market-data'
import { pillStyle, stateColor } from './features/data'
import { Alert, Button, Descriptions, Drawer, Empty, Popconfirm, Select, Table, Tag } from 'antd'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { ApiError, request, type Session } from './api'
import { ReplayChart, type ReplayPoint } from './ReplayChart'
import { Icon } from './WorkspaceIcon'
import { LoadingText } from './Loading'
import './replay.css'

type ReplayStatus = { mode: 'file' | 'demo'; phase: 'READY' | 'RUNNING' | 'SENT' | 'RESETTING' | 'FAILED'; round?: number }
type ChainHealth = {
  kafka: { reachable: boolean; end: number | null; committed: number | null }
  flink: { state: string; checkpoints: number; failed: number; completedAt: number | null }
  clickhouse: boolean; redis: boolean; refreshedAt: string | null
}
type Quote = {
  replay_round?: number
  batch_id: string; revision: string | number; wind_code: string; trade_date: string; display_name: string; value: string | number
  measure: 'yield' | 'close'; change_unit: 'bp' | 'ratio'
  return_1d: number | null; yield_change_1d_bp: number | null; volatility_20: number | null
  drawdown_20: number | null; momentum_20: number | null; trend_20: number | null
  rsi_14: number | null; macd_hist_2x: number | null
  window_status: 'ok' | 'warmup' | 'nonpositive_price'; state_name: string | null
}

type News = {
  replay_round?: number
  event_id: string; trade_date: string; published_at: string; source: string; source_record_key: string
  source_type?: string; content_id: string | null; title: string; summary: string; simulated?: boolean
  sentiment: 'strong_negative' | 'negative' | 'neutral' | 'positive'; alert_level: 'high' | 'medium' | 'info'
  matched_keywords: string[]; asset_ids: string[]; wind_codes: string[]
}
const sentimentLabels = { strong_negative: '强烈利空', negative: '利空', neutral: '中性', positive: '利好' }
const sentimentColors = { strong_negative: 'var(--market-down)', negative: 'var(--market-down)', neutral: 'var(--muted)', positive: 'var(--market-up)' }
type Frame = { type: 'ready' | 'heartbeat' | 'reset'; round?: number } | { type: 'snapshot'; assets: Quote[]; round?: number } | { type: 'alert.triggered'; event: Warning } | { type: 'news.received'; event: News }

const phaseLabel = {
  READY: '等待开始', RUNNING: '正在回放', SENT: '行情已发送，预警随计算结果送达', FAILED: '回放中断，可继续', RESETTING: '正在重置回放',
}

const MAX_CHART_POINTS = 2000

function quoteKey(row: Quote) {
  return `${row.batch_id}/${row.wind_code}/${row.measure}`
}

function newerQuote(row: Quote, previous: Quote) {
  if (row.trade_date !== previous.trade_date) return row.trade_date > previous.trade_date
  return BigInt(row.revision) > BigInt(previous.revision)
}

function mergeWarnings(current: Warning[], incoming: Warning[]) {
  const byId = new Map(incoming.map(item => [item.event_id, item]))
  for (const item of current) {
    if (!byId.has(item.event_id)) byId.set(item.event_id, item)
  }
  return Array.from(byId.values()).sort((a, b) => b.trade_date.localeCompare(a.trade_date)).slice(0, 30)
}

function mergeNews(current: News[], incoming: News[]) {
  const byId = new Map(current.map(item => [item.event_id, item]))
  for (const item of incoming) byId.set(item.event_id, item)
  return Array.from(byId.values()).sort((a, b) => b.trade_date.localeCompare(a.trade_date)
    || b.published_at.localeCompare(a.published_at) || b.event_id.localeCompare(a.event_id)).slice(0, 50)
}

function formatChange(value: number | null, unit: Quote['change_unit']) {
  if (value == null) return '—'
  return unit === 'bp' ? `${value.toFixed(2)} bp` : `${(100 * value).toFixed(2)}%`
}

function formatIndicator(value: number | null, digits: number) {
  return value == null ? '—' : value.toFixed(digits)
}

function dailyChange(row: Quote) {
  const value = row.measure === 'yield' ? row.yield_change_1d_bp : row.return_1d
  const direction = value == null || value === 0 ? '' : value > 0 ? 'up' : 'down'
  return <span className={`price-change ${direction}`}>{direction === 'up' ? '+' : ''}{formatChange(value, row.change_unit)}</span>
}

const metrics = [
  { title: '20 日波动率', format: (row: Quote) => formatChange(row.volatility_20, row.change_unit) },
  { title: '20 日回撤', format: (row: Quote) => formatChange(row.drawdown_20, row.change_unit) },
  { title: '20 日动量', format: (row: Quote) => formatChange(row.momentum_20, row.change_unit) },
  { title: '20 日趋势', format: (row: Quote) => formatChange(row.trend_20, 'ratio') },
  { title: 'RSI (14)', format: (row: Quote) => formatIndicator(row.rsi_14, 2) },
  { title: 'MACD 柱', format: (row: Quote) => formatIndicator(row.macd_hist_2x, 4) },
]

const DEFAULT_ASSET = 'B00.IPE'
const FALLBACK_ASSETS = ['CL00.NYM', '000300.SH']

function regime(row: Quote) {
  if (row.state_name) return <span className="status-pill" style={pillStyle(stateColor(row.state_name))}>{row.state_name}</span>
  if (row.window_status === 'warmup') return <Tag>窗口预热中</Tag>
  if (row.window_status === 'nonpositive_price') return <Tag>窗口含非正价格</Tag>
  return '—'
}

function healthTime(value: number | string | null | undefined) {
  return value == null ? '—' : new Date(value).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
}

function ChainDetails({ health, connected }: { health: ChainHealth | null; connected: boolean }) {
  const count = (value: number | null | undefined) => value == null ? '—' : value.toLocaleString('zh-CN')
  const lag = health?.kafka.end != null && health.kafka.committed != null ? health.kafka.end - health.kafka.committed : null
  return <>
    {!health && <Alert type="info" message="链路状态暂不可用" showIcon/>}
    <Descriptions title="Kafka" column={1} size="small" className="replay-chain-details">
      <Descriptions.Item label="连接状态">{health?.kafka.reachable ? '已连接' : '暂不可用'}</Descriptions.Item>
      <Descriptions.Item label="消息末尾偏移">{count(health?.kafka.end)}</Descriptions.Item>
      <Descriptions.Item label="Flink 已提交位置">{count(health?.kafka.committed)}</Descriptions.Item>
      <Descriptions.Item label="未提交差值（含收盘封口标记）">{count(lag)}</Descriptions.Item>
    </Descriptions>
    <Descriptions title="Java Flink" column={1} size="small" className="replay-chain-details">
      <Descriptions.Item label="作业状态">{health?.flink.state ?? '暂不可用'}</Descriptions.Item>
      <Descriptions.Item label="检查点成功 / 失败">{count(health?.flink.checkpoints)} / {count(health?.flink.failed)}</Descriptions.Item>
      <Descriptions.Item label="最近完成（北京时间）">{healthTime(health?.flink.completedAt)}</Descriptions.Item>
    </Descriptions>
    <Descriptions title="持久化与推送" column={1} size="small" className="replay-chain-details">
      <Descriptions.Item label="ClickHouse">{health?.clickhouse ? '可查询' : '暂不可用'}</Descriptions.Item>
      <Descriptions.Item label="Redis">{health?.redis ? '可用' : '暂不可用'}</Descriptions.Item>
      <Descriptions.Item label="WebSocket">{connected ? '已连接' : '重连中'}</Descriptions.Item>
      <Descriptions.Item label="快照最近刷新（北京时间）">{healthTime(health?.refreshedAt)}</Descriptions.Item>
    </Descriptions>
  </>
}

export default function ReplayPage({ session, onSessionExpired }: { session: Session; onSessionExpired: () => void }) {
  const [status, setStatus] = useState<ReplayStatus | null>()
  const [connected, setConnected] = useState(false)
  const [health, setHealth] = useState<ChainHealth | null>(null)
  const [params] = useSearchParams()
  const requested = params.get('asset')
  const [chainOpen, setChainOpen] = useState(false)
  const [quotes, setQuotes] = useState<Quote[]>([])
  const [seriesMap, setSeriesMap] = useState<Map<string, ReplayPoint[]>>(() => new Map())
  const [selectedKey, setSelectedKey] = useState('')
  const chartPanel = useRef<HTMLElement>(null)
  const [warnings, setWarnings] = useState<Warning[]>([])
  const [news, setNews] = useState<News[]>([])
  const [newsError, setNewsError] = useState(false)
  const [alertsOnly, setAlertsOnly] = useState(false)
  const [historyError, setHistoryError] = useState(false)
  const [starting, setStarting] = useState(false)
  const [resetting, setResetting] = useState(false)
  const roundRef = useRef(0)
  const clearRef = useRef<(round: number) => void>(round => { roundRef.current = Math.max(roundRef.current, round) })
  const [startError, setStartError] = useState('')
  const mode = status?.mode
  const token = session.accessToken
  const admin = session.roles?.includes('ADMIN') === true

  useEffect(() => {
    const controller = new AbortController()
    let polling = false
    async function checkStatus() {
      if (document.hidden || polling) return
      polling = true
      try {
        const next = await request<ReplayStatus>('/api/replay/status', { signal: controller.signal, cache: 'no-store' }, token)
        if (controller.signal.aborted || (next.round ?? 0) < roundRef.current) return
        clearRef.current(next.round ?? 0)
        setStatus(next)
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onSessionExpired()
        else setStatus(null)
      } finally {
        polling = false
      }
    }
    void checkStatus()
    const poll = window.setInterval(checkStatus, 2000)
    document.addEventListener('visibilitychange', checkStatus)
    return () => {
      controller.abort()
      window.clearInterval(poll)
      document.removeEventListener('visibilitychange', checkStatus)
    }
  }, [token, onSessionExpired])

  useEffect(() => {
    setHealth(null)
    if (!admin || !mode) return
    const controller = new AbortController()
    let polling = false
    async function checkHealth() {
      if (document.hidden || polling) return
      polling = true
      try {
        const data = await request<ChainHealth>('/api/replay/health', { signal: controller.signal, cache: 'no-store' }, token)
        if (!controller.signal.aborted) setHealth(data?.kafka && data?.flink ? data : null)
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onSessionExpired()
        else setHealth(null)
      } finally {
        polling = false
      }
    }
    void checkHealth()
    const poll = window.setInterval(checkHealth, 5000)
    document.addEventListener('visibilitychange', checkHealth)
    return () => {
      controller.abort()
      window.clearInterval(poll)
      document.removeEventListener('visibilitychange', checkHealth)
    }
  }, [admin, mode, token, onSessionExpired])

  useEffect(() => {
    if (!mode) return
    setQuotes([])
    setSeriesMap(new Map())
    setWarnings([])
    setNews([])
    setNewsError(false)
    setHistoryError(false)
    const controller = new AbortController()
    let socket: WebSocket
    let retry: number | undefined
    let retryCount = 0
    let snapshotVersion = 0
    let refreshVersion = 0
    const latest = new Map<string, Quote>()
    const history = new Map<string, Map<string, ReplayPoint>>()
    let ready = false
    const options = { signal: controller.signal, cache: 'no-store' as const }
    function changeRound(round: number) {
      if (round <= roundRef.current) return
      roundRef.current = round
      snapshotVersion++
      refreshVersion++
      latest.clear()
      history.clear()
      setQuotes([])
      setSeriesMap(new Map())
      setWarnings([])
      setNews([])
      setSelectedKey('')
      setNewsError(false)
      setHistoryError(false)
    }
    clearRef.current = changeRound
    function mergeQuotes(assets: Quote[]) {
      let changed = false
      let historyChanged = false
      const updatedKeys = new Set<string>()
      for (const row of assets) {
        if ((row.replay_round ?? 0) !== roundRef.current) continue
        const key = quoteKey(row)
        const previous = latest.get(key)
        if (!previous || newerQuote(row, previous)) {
          latest.set(key, row)
          changed = true
        }
        const numeric = Number(row.value)
        if (!Number.isFinite(numeric)) continue
        let bucket = history.get(key)
        if (!bucket) {
          bucket = new Map()
          history.set(key, bucket)
        }
        const revision = String(row.revision)
        const existing = bucket.get(row.trade_date)
        if (!existing || BigInt(revision) > BigInt(existing.revision)) {
          bucket.set(row.trade_date, { time: row.trade_date, value: numeric, revision })
          updatedKeys.add(key)
          historyChanged = true
        }
      }
      if (changed) setQuotes(Array.from(latest.values()))
      if (historyChanged) {
        setSeriesMap(current => {
          const next = new Map(current)
          for (const key of updatedKeys) {
            const bucket = history.get(key)!
            const sorted = Array.from(bucket.values())
              .sort((a, b) => a.time.localeCompare(b.time))
              .slice(-MAX_CHART_POINTS)
            next.set(key, sorted)
          }
          return next
        })
      }
    }
    function refresh() {
      const version = snapshotVersion
      const requestVersion = ++refreshVersion
      request<{ assets: Quote[]; round?: number }>('/api/replay/latest', options, token).then(data => {
        if (controller.signal.aborted || version !== snapshotVersion || requestVersion !== refreshVersion) return
        if ((data.round ?? 0) < roundRef.current) return
        changeRound(data.round ?? 0)
        mergeQuotes(data.assets)
      }).catch(error => {
        if (!controller.signal.aborted && error instanceof ApiError && error.status === 401) onSessionExpired()
      })
      request<News[]>('/api/replay/news/recent', options, token).then(data => {
        if (controller.signal.aborted) return
        setNews(current => mergeNews(current, data.filter(item => (item.replay_round ?? 0) === roundRef.current)))
        setNewsError(false)
      }).catch(error => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onSessionExpired()
        else setNewsError(true)
      })
      request<Warning[]>('/api/replay/alerts/recent', options, token).then(data => {
        if (controller.signal.aborted) return
        setWarnings(current => mergeWarnings(current, data.filter(item => (item.replay_round ?? 0) === roundRef.current)))
        setHistoryError(false)
      }).catch(error => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onSessionExpired()
        else setHistoryError(true)
      })
    }
    function connect() {
      const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const connection = new WebSocket(`${scheme}//${location.host}/ws/replay`)
      socket = connection
      connection.onmessage = message => {
        if (controller.signal.aborted || socket !== connection) return
        let data: Frame
        try {
          data = JSON.parse(message.data) as Frame
        } catch { return }
        if (!data || typeof data !== 'object') return
        if ('round' in data && data.round != null) {
          if (data.round < roundRef.current) return
          changeRound(data.round)
        }
        if (data.type === 'reset') {
          refresh()
        } else if (data.type === 'ready') {
          retryCount = 0
          ready = true
          setConnected(true)
          refresh()
        } else if (data.type === 'snapshot' && Array.isArray(data.assets)) {
          snapshotVersion++
          mergeQuotes(data.assets)
        } else if (data.type === 'alert.triggered' && data.event) {
          if ((data.event.replay_round ?? 0) === roundRef.current) setWarnings(current => mergeWarnings(current, [data.event]))
        } else if (data.type === 'news.received' && data.event) {
          if ((data.event.replay_round ?? 0) === roundRef.current) setNews(current => mergeNews(current, [data.event]))
        }
      }
      connection.onclose = () => {
        if (controller.signal.aborted || socket !== connection) return
        refreshVersion++
        ready = false
        setConnected(false)
        const delay = Math.min(15000, 2000 * 2 ** retryCount + Math.random() * 1000)
        retryCount = Math.min(3, retryCount + 1)
        retry = window.setTimeout(connect, delay)
      }
    }
    connect()
    refresh()
    const poll = window.setInterval(() => { if (!ready) refresh() }, 5000)
    return () => {
      controller.abort()
      window.clearInterval(poll)
      window.clearTimeout(retry)
      setConnected(false)
      socket.close()
      clearRef.current = round => { roundRef.current = Math.max(roundRef.current, round) }
    }
  }, [mode, token, onSessionExpired])

  async function start() {
    setStartError('')
    setStarting(true)
    try {
      const next = await request<ReplayStatus>('/api/replay/start', { method: 'POST' }, token)
      clearRef.current(next.round ?? 0)
      setStatus(next)
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setStartError(error instanceof ApiError && error.status === 403 ? '当前账号无权启动回放。' : '启动回放失败，请重试。')
    } finally {
      setStarting(false)
    }
  }

  async function reset() {
    setStartError('')
    setResetting(true)
    try {
      const next = await request<ReplayStatus>('/api/replay/reset', { method: 'POST' }, token)
      clearRef.current(next.round ?? 0)
      setStatus(next)
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setStartError(error instanceof ApiError && error.status === 403 ? '当前账号无权重置回放。' : '重置回放失败，请重试。')
    } finally {
      setResetting(false)
    }
  }

  const resuming = status?.phase === 'READY' && (quotes.length > 0 || warnings.length > 0 || news.length > 0)
  const displayedNews = alertsOnly ? news.filter(item => item.alert_level !== 'info') : news
  const counts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const warning of warnings) counts.set(warning.wind_code, (counts.get(warning.wind_code) ?? 0) + 1)
    return counts
  }, [warnings])
  const activeKey = useMemo(() => {
    const manual = quotes.find(row => quoteKey(row) === selectedKey)
    const linked = quotes.find(row => row.wind_code === requested)
    const preferred = [DEFAULT_ASSET, ...FALLBACK_ASSETS]
      .map(code => quotes.find(row => row.wind_code === code))
      .find(Boolean)
    const chosen = manual ?? linked ?? preferred ?? quotes[0]
    return chosen ? quoteKey(chosen) : ''
  }, [selectedKey, requested, quotes])
  useEffect(() => {
    if (requested) setSelectedKey('')
  }, [requested])
  const activeCard = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (activeKey) activeCard.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [activeKey])
  const activeQuote = useMemo(() => quotes.find(row => quoteKey(row) === activeKey), [quotes, activeKey])
  const activePoints = useMemo(() => activeKey ? (seriesMap.get(activeKey) ?? []) : [], [seriesMap, activeKey])
  const activeCode = activeQuote?.wind_code
  const [history, setHistory] = useState<{ code: string; points: ReplayPoint[] }>()
  const needsHistory = activePoints.length === 1
  useEffect(() => {
    if (!needsHistory || !activeCode) return
    let active = true
    loadMarkets(token).then(markets => {
      const asset = markets.find(row => row.code === activeCode)
      if (active) setHistory({ code: activeCode, points: (asset?.points ?? []).map(point => ({ time: point.date, value: point.value, revision: 'history' })) })
    }).catch(error => {
      if (active && error instanceof ApiError && error.status === 401) onSessionExpired()
    })
    return () => { active = false }
  }, [activeCode, needsHistory, token, onSessionExpired])
  const chartPoints = useMemo(() => {
    if (!activePoints.length || !history || history.code !== activeCode) return activePoints
    const lead = history.points.filter(point => point.time < activePoints[0].time).slice(-60)
    return [...lead, ...activePoints]
  }, [activePoints, activeCode, history])
  const activeAlertMarkers = useMemo(() => {
    if (!activeCode) return []
    const byDate = new Map<string, string>()
    for (const item of warnings) {
      if (item.wind_code !== activeCode) continue
      const label = item.crossing && item.new_shock ? '波动/冲击' : item.new_shock ? '冲击预警' : '波动预警'
      byDate.set(item.trade_date, label)
    }
    return Array.from(byDate.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([time, label]) => ({ time, label }))
  }, [activeCode, warnings])
  const stages = health && [
    { name: 'Kafka', ready: health.kafka.reachable },
    { name: 'Flink', ready: health.flink.state === 'RUNNING' },
    { name: 'ClickHouse', ready: health.clickhouse },
    { name: 'Redis', ready: health.redis },
    { name: 'WebSocket', ready: connected },
  ]
  return <div className="market-page replay-page">
    {!status && <header className="market-page-heading"><h1>实时回放</h1></header>}
    {status === undefined && <LoadingText>正在连接回放服务…</LoadingText>}
    {status === null && <Alert type="info" showIcon message="回放服务未启动或暂时不可用"/>}
    {status && <>
      <section className="market-panel replay-controls">
    <h1>实时回放</h1>
      {status && <Tag color={status.mode === 'file' ? 'blue' : 'gold'}>{status.mode === 'file' ? '赛题历史行情' : '模拟日行情'}</Tag>}
        <time>{quotes.reduce((last,row) => row.trade_date > last ? row.trade_date : last, '') || '等待行情日'}</time>
        <p role="status"><Tag style={{color:connected ? 'var(--health-ok)' : 'var(--health-err)'}}>{connected ? '推送已连接' : '正在重连'}</Tag>
          {resuming ? '已读取上次回放记录，继续时只发送未完成的交易日' : phaseLabel[status.phase]}</p>
        <div className="replay-actions">
          {(status.phase === 'READY' || status.phase === 'FAILED') &&
            <Button type="primary" icon={<Icon name="replay" size={15}/>} disabled={!connected || resetting} loading={starting} onClick={() => void start()}>
              {resuming || status.phase === 'FAILED' ? '继续回放' : '开始回放'}
            </Button>}
          {status.round != null && status.phase !== 'RESETTING' &&
            <Popconfirm title="清空当前回放记录？" description="重置后可从头开始回放。" okText="重置" cancelText="取消" onConfirm={reset}>
              <Button danger loading={resetting} disabled={starting}>重置回放</Button>
            </Popconfirm>}
          {admin && <Button className="replay-chain-button" onClick={() => setChainOpen(true)}
            aria-label={stages ? `链路状态，${stages.filter(stage => stage.ready).length} / 5 正常` : '链路状态暂不可用'}>
            链路状态 {stages ? <>{stages.filter(stage => stage.ready).length}/5 <span className="replay-chain-lights" aria-hidden="true">
              {stages.map(stage => <span key={stage.name} className={stage.ready ? 'is-ready' : ''}
                title={`${stage.name} · ${stage.ready ? '正常' : '待检查'}`}/>)}
            </span></> : <small>暂不可用</small>}
          </Button>}
        </div>
        {admin && <Drawer title="实时计算链路状态" width="min(480px, 100vw)" open={chainOpen} onClose={() => setChainOpen(false)}>
          <ChainDetails health={health} connected={connected}/>
        </Drawer>}
        {startError && <p role="alert">{startError}</p>}
      </section>

      <div className="replay-grid">
      <section ref={chartPanel} className="market-panel replay-chart-panel" aria-labelledby="replay-chart-title">
        <div className="quote-heading"><b>资产行情 · {quotes.length}</b></div>
        <div className="quote-strip">{quotes.map(row => {
          const bond = row.measure === 'yield'
          const change = bond ? row.yield_change_1d_bp : row.return_1d
          const direction = bond ? ['var(--state-rate-up)','var(--state-rate-down)'] : ['var(--market-up)','var(--market-down)']
          return <button ref={quoteKey(row) === activeKey ? activeCard : null} key={quoteKey(row)} aria-pressed={quoteKey(row) === activeKey} onClick={() => setSelectedKey(quoteKey(row))}>
            <b>{row.display_name}</b>{counts.has(row.wind_code) && <small className="warning-count">▲ {counts.get(row.wind_code)}</small>}<small>{row.wind_code}</small>
            <strong>{row.value == null ? '—' : `${Number(row.value).toLocaleString('zh-CN',{ maximumFractionDigits:bond ? 4 : 2 })}${bond ? '%' : ''}`}</strong>
            <span style={{color:change ? direction[change > 0 ? 0 : 1] : 'var(--muted)'}}>{formatChange(change, row.change_unit)}</span>
            <small>20D 波动 {formatChange(row.volatility_20, row.change_unit)}</small>{regime(row)}
          </button>
        })}</div>
        <header>
          <div className="replay-chart-heading">
            <h2 id="replay-chart-title">实时价格走势</h2>
            {activeQuote && <>
              <strong>{Number(activeQuote.value).toLocaleString('zh-CN', { maximumFractionDigits: activeQuote.measure === 'yield' ? 4 : 2 })}{activeQuote.measure === 'yield' ? '%' : ''}</strong>
              <span>{formatChange(activeQuote.measure === 'yield' ? activeQuote.yield_change_1d_bp : activeQuote.return_1d, activeQuote.change_unit)}</span>
              {regime(activeQuote)}
              <small>{activeQuote.trade_date} · 已收 {activePoints.length} 个交易日</small>
            </>}
          </div>
          {quotes.length > 0 && <Select
            className="replay-asset-select"
            size="small"
            showSearch
            optionFilterProp="label"
            aria-label="选择回放资产"
            value={activeKey}
            onChange={setSelectedKey}
            options={quotes.map(row => ({ value: quoteKey(row), label: `${row.display_name}（${row.wind_code}）` }))}
          />}
        </header>
        {activeQuote && activePoints.length > 0
          ? <ReplayChart assetKey={activeKey} name={activeQuote.display_name} measure={activeQuote.measure} points={chartPoints} alertMarkers={activeAlertMarkers}/>
          : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="点击「开始回放」后实时绘制价格曲线"/>}
        {chartPoints.length > activePoints.length && <small className="lead-note">含近期历史引线 · 实时点位随回放追加</small>}
        {activeQuote && <dl className="replay-kpis">{metrics.map(({ title, format }) => <div key={title}><dt>{title}</dt><dd>{format(activeQuote)}</dd></div>)}</dl>}
      </section>
      <aside className="replay-streams">
      <section className="market-panel replay-alerts">
        <header><h2>▲ 高波动预警 · {warnings.length}</h2>{warnings.length > 0 && <small>展开查看触发依据</small>}</header>
        {historyError && <Alert type="warning" showIcon message="暂时无法读取最近的已发送预警"/>}
        {!warnings.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无预警"/>}
        {warnings.length > 0 && <div className="replay-feed" role="region" aria-label="最近高波动预警" tabIndex={0}>
        {warnings.map(item => <details key={item.event_id} data-event-id={item.event_id}>
          <summary><time>{item.trade_date}</time>　<strong>{item.display_name}</strong>　<span className="status-pill is-alert" style={pillStyle('var(--risk-high)')}>▲ {triggerName(item)}</span></summary>
          <Button size="small" disabled={!quotes.some(row => row.wind_code === item.wind_code)} onClick={() => {
            const matched = quotes.find(row => row.wind_code === item.wind_code)
            if (matched) setSelectedKey(quoteKey(matched))
          }}>查看走势</Button>
          {item.crossing && <p>20 日波动率 {formatChange(item.volatility_20, item.change_unit)}，阈值 {formatChange(item.volatility_95, item.change_unit)}</p>}
          {item.new_shock && <p>风险评分 {formatChange(item.score, 'ratio')}，阈值 {formatChange(item.score_threshold, 'ratio')}。冲击值 {item.shock.toFixed(2)}，门槛 {item.shock_gate.toFixed(2)}</p>}
          <p>规则版本 <code style={{ overflowWrap: 'anywhere' }}>{item.rule_version}</code></p>
        </details>)}
        </div>}
      </section>
      <section className="market-panel replay-news">
        <header><h2>实时资讯流</h2><div className="replay-news-filter">
          <small>最近 {news.length} 条</small>
          <Button size="small" type={alertsOnly ? 'default' : 'primary'} aria-pressed={!alertsOnly} onClick={() => setAlertsOnly(false)}>全部</Button>
          <Button size="small" type={alertsOnly ? 'primary' : 'default'} aria-pressed={alertsOnly} onClick={() => setAlertsOnly(true)}>仅资讯预警</Button>
        </div></header>
        {newsError && <Alert type="warning" showIcon message="暂时无法读取最近的资讯"/>}
        {!displayedNews.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={alertsOnly ? '暂无资讯预警' : '暂无回放资讯'}/>}
        {displayedNews.length > 0 && <div className="replay-feed" role="region" aria-label="最近实时资讯" tabIndex={0}>
          {displayedNews.map(item => <details key={item.event_id} data-news-id={item.event_id}>
            <summary><time>{item.trade_date}</time> <Tag>{item.simulated ? '模拟' : '回放'}</Tag>
              <Tag style={{color:sentimentColors[item.sentiment]}}>{sentimentLabels[item.sentiment]}</Tag>
              {item.alert_level !== 'info' && <Tag style={{ color: 'var(--risk-high)' }}>▲ 资讯预警</Tag>}
              <small>{item.source}</small> <strong>{item.title}</strong>
              {item.wind_codes.map(code => <Tag key={code}>{code}</Tag>)}
            </summary>
            <p>{item.summary}</p>
            <p>发布时间 {item.published_at} · 来源 {item.source}</p>
            {!!item.matched_keywords.length && <p>命中关键词 {item.matched_keywords.join('、')}</p>}
            {!!item.wind_codes.length && <p>关联标的 {item.wind_codes.join('、')}</p>}
            {!!item.content_id && <p>内容 ID <code>{item.content_id}</code></p>}
            <p>来源记录 <code>{item.source_type ? `${item.source_type}/` : ''}{item.source_record_key}</code></p>
          </details>)}
        </div>}
      </section>
      </aside></div>
      <section className="market-panel replay-quotes">
        {quotes.length > 0 && <small>{quotes.length} 个资产 · 各自最新交易日</small>}
        <h2>最新日行情</h2>
        <Table size="small" rowKey={quoteKey} dataSource={quotes} pagination={{ pageSize: 10, hideOnSinglePage: true }}
          locale={{ emptyText: '等待 Flink 完成首个日窗口' }} scroll={{ x: 1330 }} columns={[
            { title: '资产', render: (_, row: Quote) => <button className="source-link" onClick={() => {
              setSelectedKey(quoteKey(row))
              chartPanel.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
            }}>{row.display_name}</button> },
            { title: '交易日', dataIndex: 'trade_date' },
            { title: '收盘价或收益率', render: (_, row) => `${Number(row.value).toLocaleString('zh-CN', { maximumFractionDigits: 4 })}${row.measure === 'yield' ? '%' : ''}` },
            { title: '日变化', render: (_, row) => formatChange(row.measure === 'yield' ? row.yield_change_1d_bp : row.return_1d, row.change_unit) },
            ...metrics.map(({ title, format }) => ({ title, render: (_: unknown, row: Quote) => format(row) })),
            { title: '市场状态', render: (_, row) => regime(row) },
          ]}/>
      </section>

    </>}
  </div>
}
