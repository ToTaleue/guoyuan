import { Alert, Button, Empty, Table, Tag } from 'antd'
import { useEffect, useState } from 'react'
import { ApiError, request, type Session } from './api'
import './replay.css'

type ReplayStatus = { mode: 'file' | 'demo'; phase: 'READY' | 'RUNNING' | 'SENT' | 'FAILED' }
type Quote = {
  batch_id: string; revision: string | number; wind_code: string; trade_date: string; display_name: string; value: string | number
  measure: 'yield' | 'close'; change_unit: 'bp' | 'ratio'
  return_1d: number | null; yield_change_1d_bp: number | null; volatility_20: number | null
  drawdown_20: number | null; momentum_20: number | null; trend_20: number | null
  rsi_14: number | null; macd_hist_2x: number | null
  window_status: 'ok' | 'warmup' | 'nonpositive_price'; state_name: string | null
}
type Warning = {
  event_id: string; display_name: string; wind_code: string; trade_date: string; rule_version: string
  change_unit: 'bp' | 'ratio'; volatility_20: number; volatility_95: number; crossing: boolean
  new_shock: boolean; score: number; score_threshold: number; shock: number; shock_gate: number
}
type News = {
  event_id: string; trade_date: string; published_at: string; source: string; source_record_key: string
  source_type?: string; content_id: string | null; title: string; summary: string; simulated?: boolean
  sentiment: 'strong_negative' | 'negative' | 'neutral' | 'positive'; alert_level: 'high' | 'medium' | 'info'
  matched_keywords: string[]; asset_ids: string[]; wind_codes: string[]
}
const sentimentLabels = { strong_negative: '强烈利空', negative: '利空', neutral: '中性', positive: '利好' }
const sentimentColors = { strong_negative: 'red', negative: 'orange', neutral: undefined, positive: 'green' }
type Frame = { type: 'ready' | 'heartbeat' } | { type: 'snapshot'; assets: Quote[] } | { type: 'alert.triggered'; event: Warning } | { type: 'news.received'; event: News }

const phaseLabel = {
  READY: '等待开始', RUNNING: '正在回放', SENT: '行情已发送，预警随计算结果送达', FAILED: '回放中断，可继续',
}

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

function regime(row: Quote) {
  if (row.state_name) return <Tag color="blue">{row.state_name}</Tag>
  if (row.window_status === 'warmup') return <Tag>窗口预热中</Tag>
  if (row.window_status === 'nonpositive_price') return <Tag>窗口含非正价格</Tag>
  return '—'
}

export default function ReplayPage({ session, onSessionExpired }: { session: Session; onSessionExpired: () => void }) {
  const [status, setStatus] = useState<ReplayStatus | null>()
  const [connected, setConnected] = useState(false)
  const [quotes, setQuotes] = useState<Quote[]>([])
  const [warnings, setWarnings] = useState<Warning[]>([])
  const [news, setNews] = useState<News[]>([])
  const [newsError, setNewsError] = useState(false)
  const [alertsOnly, setAlertsOnly] = useState(false)
  const [historyError, setHistoryError] = useState(false)
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState('')
  const mode = status?.mode
  const token = session.accessToken

  useEffect(() => {
    const controller = new AbortController()
    async function checkStatus() {
      try {
        setStatus(await request<ReplayStatus>('/api/replay/status', { signal: controller.signal, cache: 'no-store' }, token))
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onSessionExpired()
        else setStatus(null)
      }
    }
    void checkStatus()
    const poll = window.setInterval(() => void checkStatus(), 2000)
    return () => { controller.abort(); window.clearInterval(poll) }
  }, [token, onSessionExpired])

  useEffect(() => {
    if (!mode) return
    setQuotes([])
    setWarnings([])
    setNews([])
    setNewsError(false)
    setHistoryError(false)
    const controller = new AbortController()
    let socket: WebSocket
    let retry: number | undefined
    let snapshotVersion = 0
    let refreshVersion = 0
    const latest = new Map<string, Quote>()
    let ready = false
    const options = { signal: controller.signal, cache: 'no-store' as const }
    function mergeQuotes(assets: Quote[]) {
      let changed = false
      for (const row of assets) {
        const key = quoteKey(row)
        const previous = latest.get(key)
        if (!previous || newerQuote(row, previous)) {
          latest.set(key, row)
          changed = true
        }
      }
      if (changed) setQuotes(Array.from(latest.values()))
    }
    function refresh() {
      const version = snapshotVersion
      const requestVersion = ++refreshVersion
      request<{ assets: Quote[] }>('/api/replay/latest', options, token).then(data => {
        if (!controller.signal.aborted && version === snapshotVersion && requestVersion === refreshVersion) mergeQuotes(data.assets)
      }).catch(error => {
        if (!controller.signal.aborted && error instanceof ApiError && error.status === 401) onSessionExpired()
      })
      request<News[]>('/api/replay/news/recent', options, token).then(data => {
        if (controller.signal.aborted) return
        setNews(current => mergeNews(current, data))
        setNewsError(false)
      }).catch(error => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onSessionExpired()
        else setNewsError(true)
      })
      request<Warning[]>('/api/replay/alerts/recent', options, token).then(data => {
        if (controller.signal.aborted) return
        setWarnings(current => mergeWarnings(current, data))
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
        const data = JSON.parse(message.data) as Frame
        if (data.type === 'ready') {
          ready = true
          setConnected(true)
          refresh()
        } else if (data.type === 'snapshot') {
          snapshotVersion++
          mergeQuotes(data.assets)
        } else if (data.type === 'alert.triggered') {
          setWarnings(current => mergeWarnings(current, [data.event]))
        } else if (data.type === 'news.received') {
          setNews(current => mergeNews(current, [data.event]))
        }
      }
      connection.onclose = () => {
        if (controller.signal.aborted || socket !== connection) return
        refreshVersion++
        ready = false
        setConnected(false)
        retry = window.setTimeout(connect, 2000 + Math.random() * 1000)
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
    }
  }, [mode, token, onSessionExpired])

  async function start() {
    setStartError('')
    setStarting(true)
    try {
      setStatus(await request<ReplayStatus>('/api/replay/start', { method: 'POST' }, token))
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setStartError(error instanceof ApiError && error.status === 403 ? '仅管理员可以启动回放。' : '启动回放失败，请重试。')
    } finally {
      setStarting(false)
    }
  }

  const resuming = status?.phase === 'READY' && (quotes.length > 0 || warnings.length > 0 || news.length > 0)
  const displayedNews = alertsOnly ? news.filter(item => item.alert_level !== 'info') : news
  return <div className="market-page replay-page">
    <header className="market-page-heading"><h1>实时回放</h1>
      {status && <Tag color={status.mode === 'file' ? 'blue' : 'gold'}>{status.mode === 'file' ? '赛题历史行情' : '模拟日行情'}</Tag>}
    </header>
    {status === undefined && <p role="status">正在连接回放服务…</p>}
    {status === null && <Alert type="info" showIcon message="回放服务未启动或暂时不可用"/>}
    {status && <>
      <section className="market-panel replay-controls">
        <p role="status"><Tag color={connected ? 'green' : undefined}>{connected ? '推送已连接' : '正在重连'}</Tag>
          {resuming ? '已读取上次回放记录，继续时只发送未完成的交易日' : phaseLabel[status.phase]}</p>
        {(status.phase === 'READY' || status.phase === 'FAILED') && (session.roles?.includes('ADMIN') ?? true) &&
          <Button type="primary" disabled={!connected} loading={starting} onClick={() => void start()}>
            {resuming || status.phase === 'FAILED' ? '继续回放' : '开始回放'}
          </Button>}
        {startError && <p role="alert">{startError}</p>}
      </section>
      <section className="market-panel replay-alerts">
        <header><h2>高波动预警</h2>{warnings.length > 0 && <small>最近 {warnings.length} 条 · 展开查看触发依据</small>}</header>
        {historyError && <Alert type="warning" showIcon message="暂时无法读取最近的已发送预警"/>}
        {!warnings.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无预警"/>}
        {warnings.length > 0 && <div className="replay-feed" role="region" aria-label="最近高波动预警" tabIndex={0}>
        {warnings.map(item => <details key={item.event_id} data-event-id={item.event_id}>
          <summary><time>{item.trade_date}</time>　<strong>{item.display_name}</strong>　{item.crossing ? '波动上穿' : '冲击触发'}{item.crossing && item.new_shock ? ' / 冲击触发' : ''}</summary>
          {item.crossing && <p>20 日波动率 {formatChange(item.volatility_20, item.change_unit)}，阈值 {formatChange(item.volatility_95, item.change_unit)}</p>}
          {item.new_shock && <p>风险评分 {formatChange(item.score, 'ratio')}，阈值 {formatChange(item.score_threshold, 'ratio')}。冲击值 {item.shock.toFixed(2)}，门槛 {item.shock_gate.toFixed(2)}</p>}
          <p>规则版本 <code style={{ overflowWrap: 'anywhere' }}>{item.rule_version}</code></p>
        </details>)}
        </div>}
      </section>
      <section className="market-panel replay-quotes">
        {quotes.length > 0 && <small>{quotes.length} 个资产 · 各自最新交易日</small>}
        <h2>最新日行情</h2>
        <Table size="small" rowKey={quoteKey} dataSource={quotes} pagination={{ pageSize: 10, hideOnSinglePage: true }}
          locale={{ emptyText: '等待 Flink 完成首个日窗口' }} scroll={{ x: 1330 }} columns={[
            { title: '资产', dataIndex: 'display_name' },
            { title: '交易日', dataIndex: 'trade_date' },
            { title: '收盘价或收益率', render: (_, row) => `${Number(row.value).toLocaleString('zh-CN', { maximumFractionDigits: 4 })}${row.measure === 'yield' ? '%' : ''}` },
            { title: '日变化', render: (_, row) => formatChange(row.measure === 'yield' ? row.yield_change_1d_bp : row.return_1d, row.change_unit) },
            { title: '20 日波动率', render: (_, row) => formatChange(row.volatility_20, row.change_unit) },
            { title: '20 日回撤', render: (_, row) => formatChange(row.drawdown_20, row.change_unit) },
            { title: '20 日动量', render: (_, row) => formatChange(row.momentum_20, row.change_unit) },
            { title: '20 日趋势', render: (_, row) => formatChange(row.trend_20, 'ratio') },
            { title: 'RSI (14)', render: (_, row) => formatIndicator(row.rsi_14, 2) },
            { title: 'MACD 柱', render: (_, row) => formatIndicator(row.macd_hist_2x, 4) },
            { title: '市场状态', render: (_, row) => regime(row) },
          ]}/>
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
              <Tag color={sentimentColors[item.sentiment]}>{sentimentLabels[item.sentiment]}</Tag>
              {item.alert_level !== 'info' && <Tag color={item.alert_level === 'high' ? 'red' : 'orange'}>资讯预警</Tag>}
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
    </>}
  </div>
}
