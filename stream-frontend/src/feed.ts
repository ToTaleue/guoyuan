import { useEffect, useState } from 'react'

export type Daily = {
  batch_id: string; wind_code: string; display_name: string; measure: 'close' | 'yield'
  trade_date: string; value: number | string; unit: string; change_unit: 'bp' | 'ratio'
  return_1d: number | null; yield_change_1d_bp: number | null
  volatility_20: number | null; momentum_20: number | null; drawdown_20: number | null
  reversal_5: number | null; ma_20: number | null; trend_20: number | null
  lower_20: number | null; upper_20: number | null; breakout: number | null
  sample_count: number; window_status: string; state_name: string | null; state: number | null
  separation: number | null; volatility_95: number | null
  source_file_id: string; source_line: number; feature_version: string; model_version: string | null
  written_at: string; available_at: string | null; kafka_offset: string; simulated: boolean
  observations: string; late_count: string
}
export type Health = {
  kafka: { reachable: boolean; end: number | null; committed: number | null }
  flink: { state: string; checkpoints: number; failed: number; completedAt: number | null }
  clickhouse: boolean; redis: boolean; refreshedAt: string | null
}
type Snapshot = { assets: Daily[]; source: 'redis' | 'clickhouse' }
export const key = (r: Daily) => [r.batch_id, r.wind_code, r.measure].join('/')
export const delta = (r: Daily) => r.measure === 'yield' ? r.yield_change_1d_bp : r.return_1d
export const change = (n: number | null, r: Daily, signed = true) => n == null ? '—' :
  (n > 0 && signed ? '+' : '') + (r.measure === 'yield' ? n.toFixed(2) + ' bp' : (100 * n).toFixed(2) + '%')
export const value = (r: Daily) => Number(r.value).toLocaleString('zh-CN', {
  minimumFractionDigits: r.measure === 'yield' ? 4 : 2, maximumFractionDigits: 4,
}) + (r.measure === 'yield' ? '%' : '')
export const tone = (n: number | null) => !n ? 'flat' : n > 0 ? 'rise' : 'fall'
export const regime = (r: Daily) => r.state_name || (r.window_status === 'warmup' ? '预热中'
  : r.window_status !== 'ok' ? '窗口无效' : '未推断')

async function query<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/stream/' + url, { signal, cache: 'no-store' })
  if (!response.ok) throw Error(String(response.status))
  return response.json()
}

export function useFeed() {
  const [health, setHealth] = useState<Health>()
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [connected, setConnected] = useState(false)
  const [alertId, setAlertId] = useState('')
  const [stale, setStale] = useState(false)
  useEffect(() => {
    let socket: WebSocket, retry: number, seq = 0
    const ctl = new AbortController()
    const latest = () => {
      const mine = ++seq
      query<Snapshot>('latest', ctl.signal).then(data => {
        if (mine === seq) { setSnapshot(data); setStale(false) }
      }).catch(() => { if (mine === seq && !ctl.signal.aborted) setStale(true) })
    }
    const check = () => query<Health>('health', ctl.signal).then(setHealth)
      .catch(() => { if (!ctl.signal.aborted) setHealth(undefined) })
    function connect() {
      socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/market')
      socket.onopen = () => { setConnected(true); latest() }
      socket.onmessage = event => {
        const data = JSON.parse(event.data)
        if (data.type === 'snapshot') latest()
        if (data.type === 'alert.triggered' && data.event?.event_id) setAlertId(data.event.event_id)
      }
      socket.onclose = () => {
        if (ctl.signal.aborted) return
        setConnected(false)
        retry = window.setTimeout(connect, 2500)
      }
    }
    latest()
    check()
    connect()
    const poll = window.setInterval(() => { check(); latest() }, 5000)
    return () => { ctl.abort(); clearTimeout(retry); clearInterval(poll); socket.close() }
  }, [])
  return { snapshot, health, connected, alertId, stale }
}

export function useHistory(selected: Daily | undefined, days: number) {
  const [result, setResult] = useState<{ id: string; rows: Daily[]; error?: boolean }>()
  const id = selected ? key(selected) : ''
  const revision = [selected?.trade_date, selected?.observations, selected?.written_at].join()
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!id) return
    const [batch, asset, measure] = id.split('/')
    const url = 'history?' + new URLSearchParams({ batch, asset, measure, limit: String(days) })
    const ctl = new AbortController()
    query<Daily[]>(url, ctl.signal).then(rows => setResult({ id, rows: rows.reverse() }))
      .catch(() => {
        if (!ctl.signal.aborted) setResult({ id, rows: [], error: true })
      })
    return () => ctl.abort()
  }, [id, revision, days, retry])
  return { result: result?.id === id ? result : undefined, reload: () => setRetry(n => n + 1) }
}
