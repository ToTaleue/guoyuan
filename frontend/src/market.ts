export type Observation = [string, number]
export interface Asset {
  code: string
  name: string
  category: string
  calendar: string
  measure: 'yield' | 'close'
  unit: string
  series: Observation[]
  file?: string
  lines?: number[]
  lineageUrl?: string
}
export interface Release {
  id: string
  date: string
  time: string | null
  country: '中国' | '美国'
  name: string
  unit: string | null
  previous: number | null
  forecast: number | null
  actual: number | null
}
export interface Dataset {
  name: string
  rows: number
  dictionary: number
  sources: number
  rejected: number
  batch: string
  files: { name: string; bytes: number; hash: string }[]
}
export interface Snapshot {
  asOf: string
  packageId: string
  assets: Asset[]
  events: Release[]
  datasets: Dataset[]
  unmatched: number
  indicators: { code: string; name: string; unit: string; series: Observation[] }[]
}
export const labels: Record<string, string> = {
  'GC.CMX': 'COMEX黄金',
  'B00.IPE': '布伦特原油',
  'SI.CMX': 'COMEX白银',
  'HG.CMX': 'COMEX铜',
  'USDX.FX': '美元指数',
  'USDCNH.FX': '美元兑离岸人民币',
  'BTCUSDT.BIN': '比特币',
  S0059749: '中国10年国债',
  G0000891: '美国10年国债',
  'BDI.GI': '波罗的海干散货',
}
export const nameOf = (a: Asset) => labels[a.code] || a.name.replace('收益率', '')
export const lightCodes = ['000300.SH', 'SPX.GI', 'GC.CMX', 'USDX.FX']
export const initialWatch = [
  '000300.SH',
  '000688.SH',
  'HSI.HI',
  'SPX.GI',
  'NDX.GI',
  'GC.CMX',
  'B00.IPE',
  'USDX.FX',
  'S0059749',
  'BTCUSDT.BIN',
]
export const regions = ['全部', '股指', '债券', '商品', '外汇', '另类']
export function category(a: Asset) {
  return (
    ({ 中国权益: '股指', 全球权益: '股指', 大宗商品: '商品', 全球债券: '债券' } as Record<string, string>)[
      a.category
    ] || a.category
  )
}
export function unit(a: Asset) {
  return (
    (
      {
        index_points: '点',
        percent: '%',
        usd_per_barrel: '美元/桶',
        usd_per_troy_ounce: '美元/盎司',
        usd_per_pound: '美元/磅',
        usd_per_mmbtu: '美元/百万英热',
        cny_per_metric_ton: '元/吨',
        usd_per_eur: '美元',
        usd_per_aud: '美元',
        jpy_per_usd: '日元',
        cnh_per_usd: '离岸人民币',
        usdt_per_btc: 'USDT',
      } as Record<string, string>
    )[a.unit] || a.unit
  )
}
export const digits = (a: Asset) =>
  a.measure === 'yield' || (category(a) === '外汇' && a.code !== 'USDX.FX') || a.series.at(-1)![1] < 10
    ? 4
    : 2
export const cnNumber = (n: number, places = 2) =>
  Number.isFinite(n)
    ? n.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })
    : '—'
export const price = (a: Asset, n: number) =>
  cnNumber(n, digits(a)) + (Number.isFinite(n) && a.measure === 'yield' ? '%' : '')
export const tone = (n: number) => (n > 0 ? 'up' : n < 0 ? 'down' : '')
export const signed = (n: number, places = 2) => (n > 0 ? '+' : '') + cnNumber(n, places)
export const delta = (a: Asset, n: number, sign = true) =>
  !Number.isFinite(n) ? '—' : (sign ? signed(n) : cnNumber(n)) + (a.measure === 'yield' ? ' bp' : '%')
export function variation(a: Asset, last: number, before: number) {
  if (!Number.isFinite(before) || !Number.isFinite(last)) return NaN
  return a.measure === 'yield'
    ? (last - before) * 100
    : before > 0 && last > 0
      ? (last / before - 1) * 100
      : NaN
}
export function matches(a: Asset, q: string) {
  return [nameOf(a), a.name, a.code, a.category, category(a)]
    .join(' ')
    .toLowerCase()
    .includes(q.trim().toLowerCase())
}
export function shiftDate(iso: string, days: number, months = 0) {
  const d = new Date(iso + 'T00:00:00Z')
  if (months) {
    const day = d.getUTCDate()
    d.setUTCMonth(d.getUTCMonth() + months + 1, 0)
    d.setUTCDate(Math.min(day, d.getUTCDate()))
  }
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
export function atDate(a: Asset, date: string) {
  let lo = 0,
    hi = a.series.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (a.series[mid][0] <= date) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}
export const standardDeviation = (values: number[]) => {
  if (values.length < 2) return NaN
  const avg = values.reduce((s, v) => s + v, 0) / values.length
  return Math.sqrt(values.reduce((s, v) => s + (v - avg) ** 2, 0) / (values.length - 1))
}
export function meanAt(a: Asset, i: number, days = 20) {
  if (i < days - 1) return NaN
  let sum = 0
  for (let j = i - days + 1; j <= i; j++) sum += a.series[j][1]
  return sum / days
}
// The price rules in docs/05 are applied as an indicative signal, never as model output.
export type State = '偏多' | '偏空' | '震荡' | '样本不足'
function trendAt(a: Asset, end: number) {
  let fast = NaN,
    slow = NaN,
    trend = NaN
  const history: State[] = []
  for (let i = 0; i <= end; i++) {
    const v = a.series[i][1]
    if (i >= 11) fast = i === 11 ? meanAt(a, i, 12) : fast + ((v - fast) * 2) / 13
    if (i >= 25) slow = i === 25 ? meanAt(a, i, 26) : slow + ((v - slow) * 2) / 27
    if (i >= 49) trend = i === 49 ? meanAt(a, i, 50) : trend + ((v - trend) * 2) / 51
    history.push(
      !Number.isFinite(trend) || !Number.isFinite(fast - slow)
        ? '样本不足'
        : v > trend && fast > slow
          ? '偏多'
          : v < trend && fast < slow
            ? '偏空'
            : '震荡',
    )
  }
  return { history, dif: fast - slow, ema50: trend }
}
export function signals(a: Asset): State[] {
  return trendAt(a, a.series.length - 1).history
}
export function quote(a: Asset, date: string) {
  const i = atDate(a, date)
  const val = (offset = 0) => a.series[i - offset]?.[1] ?? NaN
  const value = val()
  const change = variation(a, value, val(1))
  const returns = i < 20 ? [] : Array.from({ length: 20 }, (_, n) => variation(a, val(n), val(n + 1)))
  const mean = meanAt(a, i)
  const momentum = variation(a, value, val(20))
  const { history, dif, ema50 } = trendAt(a, i)
  return {
    a,
    i,
    value,
    change,
    prev: val(1),
    date: a.series[i]?.[0],
    mean,
    vol: standardDeviation(returns),
    momentum,
    reversal: -variation(a, value, val(5)),
    deviation: variation(a, value, mean),
    history,
    dif,
    ema50,
    state: history[i] ?? '样本不足',
  }
}
export type Quote = ReturnType<typeof quote>

const equityBenchmarks = [
  ['000300.SH', '沪深300'],
  ['000905.SH', '中证500'],
  ['000852.SH', '中证1000'],
  ['399006.SZ', '创业板指'],
] as const

export function equityVotes(quotes: Quote[]) {
  const indices = equityBenchmarks.map(([code, name]) => ({
    code,
    name,
    q: quotes.find((q) => q.a.code === code),
  }))
  // A shared previous close is valid over holidays. Never mix observations from different dates.
  const day = indices
    .map(({ q }) => q?.date || '')
    .sort()
    .at(-1)
  const votes = indices.map(({ code, name, q }) => ({ code, name, q: q?.date === day ? q : undefined }))
  const complete = votes.every(({ q }) => q && q.state !== '样本不足')
  const up = votes.filter(({ q }) => q?.state === '偏多').length
  const down = votes.filter(({ q }) => q?.state === '偏空').length
  const state = !complete ? null : up >= 3 ? '偏多' : down >= 3 ? '偏空' : '震荡／分化'
  return { day, votes, up, down, state }
}
export function sortedBy<T>(items: T[], by: (t: T) => number, desc = true) {
  return [...items].sort((a, b) => {
    const x = by(a),
      y = by(b)
    return !Number.isFinite(x)
      ? Number.isFinite(y)
        ? 1
        : 0
      : !Number.isFinite(y)
        ? -1
        : (desc ? -1 : 1) * (x - y)
  })
}
export function csv(filename: string, rows: (string | number)[][]) {
  const content = rows
    .map((r) =>
      r
        .map((cell) => {
          const safe = typeof cell === 'string' && /^[=+\-@\t\r]/.test(cell) ? "'" + cell : cell
          return '"' + String(safe).replaceAll('"', '""') + '"'
        })
        .join(','),
    )
    .join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['\uFEFF' + content], { type: 'text/csv;charset=utf-8' }))
  a.download = filename + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}
