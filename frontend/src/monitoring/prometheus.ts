import { ApiError, request } from '../api'
export const ranges = {
  '15m': { label: '15 分钟', durationSec: 900, stepSec: 15 },
  '1h': { label: '1 小时', durationSec: 3600, stepSec: 60 },
  '6h': { label: '6 小时', durationSec: 21600, stepSec: 300 },
  '24h': { label: '24 小时', durationSec: 86400, stepSec: 900 },
}
export type RangeKey = keyof typeof ranges
const services = new Map([
  ['api-gateway', ['API 网关', '#005bac', '#66a8ff']],
  ['data-service', ['行情数据服务', '#e67e22', '#f59f45']],
  ['feature-service', ['特征计算服务', '#008f6b', '#3fd0a3']],
  ['alert-service', ['实时预警服务', '#7c5cdb', '#a98ef5']],
  ['auth-service', ['认证鉴权服务', '#d94862', '#f5768d']],
  ['push-service', ['消息推送服务', '#0ea5b7', '#3ec9db']],
])

export function serviceInfo(id: string, dark: boolean) {
  const known = services.get(id)
  if (known) return { id, name: known[0], color: known[dark ? 2 : 1] }
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  const palette = dark ? ['#ffc56b', '#95de73', '#e6a5ed', '#99c2d3'] : ['#a16207', '#528124', '#a53aac', '#477285']
  return { id, name: id, color: palette[hash % palette.length] }
}

const http = 'job="workbench",uri!~"/actuator/.*"'
const qps = `sum by (service) (rate(http_server_requests_seconds_count{${http}}[1m]))`
const active = `(${qps} > 0)`
const queries = {
  up: 'up{job="workbench"}',
  uptime: 'process_uptime_seconds{job="workbench"}',
  qps,
  latency: `sum by (service) (rate(http_server_requests_seconds_sum{${http}}[1m])) / ${active}`,
  errorRate: `(sum by (service) (rate(http_server_requests_seconds_count{job="workbench",status=~"5..",uri!~"/actuator/.*"}[1m])) or 0 * ${qps}) / ${active}`,
  cpu: 'process_cpu_usage{job="workbench"}',
  heapUsed: 'sum by (service) (jvm_memory_used_bytes{job="workbench",area="heap"})',
  heapMax: 'sum by (service) (jvm_memory_max_bytes{job="workbench",area="heap"})',
  threads: 'jvm_threads_live_threads{job="workbench"}',
  gcMax: 'max by (service) (jvm_gc_pause_seconds_max{job="workbench"})',
  gcRate: 'sum by (service) (rate(jvm_gc_pause_seconds_sum{job="workbench"}[5m]))',
  hikariActive: 'sum by (service) (hikaricp_connections_active{job="workbench"})',
  hikariIdle: 'sum by (service) (hikaricp_connections_idle{job="workbench"})',
  hikariPending: 'sum by (service) (hikaricp_connections_pending{job="workbench"})',
  hikariMax: 'sum by (service) (hikaricp_connections_max{job="workbench"})',
}
const trends = { qpsSeries: qps, latencySeries: queries.latency, cpuSeries: queries.cpu, heapSeries: queries.heapUsed }
export type Value = number | null
export type Service = ReturnType<typeof serviceInfo> & Record<keyof typeof queries, Value> &
  Record<keyof typeof trends | 'heapPctSeries', Value[]>

export function format(value: Value, digits = 2) {
  return value != null && Number.isFinite(value) ? value.toFixed(digits) : '—'
}

export function percent(used: Value, max: Value) {
  return used != null && max != null && max > 0 ? used / max * 100 : null
}

function sample(raw: unknown): Value {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

async function query<T>(expression: string, token: string, signal: AbortSignal, parse: (row: Row) => T, range?: URLSearchParams) {
  const params = new URLSearchParams(range)
  params.set('query', expression)
  const endpoint = range ? 'query_range' : 'query'
  const result = await request<{ status: string; data?: { result: (Row & { metric?: { service?: string } })[] } }>(`/api/monitoring/prometheus/${endpoint}?${params}`, { signal }, token)
  if (result.status !== 'success' || !Array.isArray(result.data?.result)) throw Error('Prometheus 查询失败')
  const values = new Map<string, T>()
  for (const row of result.data.result) {
    const id = row?.metric?.service
    if (typeof id === 'string' && id) values.set(id, parse(row))
  }
  return values
}

type Row = { value?: [number, string], values?: [number, string][] }

async function collect<K extends string, T>(expressions: Record<K, string>, fetchMetric: (expression: string) => Promise<Map<string, T>>) {
  const keys = Object.keys(expressions) as K[]
  const results = await Promise.allSettled(keys.map(key => fetchMetric(expressions[key])))
  const metrics: Partial<Record<K, Map<string, T>>> = {}
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') metrics[keys[i]] = result.value
    else if (result.reason instanceof ApiError && [401, 403].includes(result.reason.status)) throw result.reason
  })
  return metrics
}

export async function loadMetrics(range: RangeKey, token: string, signal: AbortSignal) {
  const { durationSec, stepSec } = ranges[range]
  const end = Math.floor(Date.now() / 1000)
  const start = end - durationSec
  const params = new URLSearchParams({ start: String(start), end: String(end), step: String(stepSec) })
  const times = Array.from({ length: durationSec / stepSec + 1 }, (_, i) => start + i * stepSec)
  const [instant, history] = await Promise.all([
    collect(queries, expression => query(expression, token, signal, row => sample(row.value?.[1]))),
    collect(trends, expression => query(expression, token, signal, row => {
      const points = new Map(row.values ?? [])
      return times.map(time => sample(points.get(time)))
    }, params)),
  ])
  signal.throwIfAborted()
  const metrics = [...Object.values(instant), ...Object.values(history)]
  if (!metrics.length) throw Error('无法连接监控数据源（Prometheus），请检查监控服务状态')
  if (metrics.every(metric => metric.size === 0)) throw Error('Prometheus 暂无工作台服务数据')
  const ids = new Set(services.keys())
  for (const metric of metrics) for (const id of metric.keys()) ids.add(id)
  const rows = Array.from(ids, id => {
    const value = (key: keyof typeof queries) => instant[key]?.get(id) ?? null
    const series = (key: keyof typeof trends, factor = 1) => times.map((_, i) => {
      const point = history[key]?.get(id)?.[i]
      return point == null ? null : point * factor
    })
    const heapSeries = series('heapSeries', 1 / 1048576)
    const heapMax = value('heapMax')
    const qps = instant.qps && !instant.qps.has(id) && value('up') === 1 ? 0 : value('qps')
    const heapLimit = heapMax == null ? null : heapMax / 1048576
    return {
      id, up: value('up'), uptime: value('uptime'), qps,
      latency: qps === 0 ? null : value('latency'), errorRate: qps === 0 ? 0 : value('errorRate'),
      cpu: value('cpu'), heapUsed: value('heapUsed'), heapMax, threads: value('threads'),
      gcMax: value('gcMax'), gcRate: value('gcRate'), hikariActive: value('hikariActive'),
      hikariIdle: value('hikariIdle'), hikariPending: value('hikariPending'), hikariMax: value('hikariMax'),
      qpsSeries: series('qpsSeries'), latencySeries: series('latencySeries', 1000), cpuSeries: series('cpuSeries', 100),
      heapSeries, heapPctSeries: heapSeries.map(point => percent(point, heapLimit)),
    }
  })
  return { rows, times, range, end, partial: metrics.length < Object.keys(queries).length + Object.keys(trends).length }
}
