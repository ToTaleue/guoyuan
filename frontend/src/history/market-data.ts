import { request } from '../api'

type SummaryPoint = { date: string; value: number }
export type Point = SummaryPoint & { sourceFileId: string; sourceLine: number }
export type MarketSummary = {
  assetId: string
  startDate: string
  name: string
  code: string
  category: string
  measure: string
  unit: string
  points: SummaryPoint[]
  lineageUrl: string
  batchId: string
}
export type Market = Omit<MarketSummary, 'points'> & { loadedFrom: string; points: Point[] }

type Asset = { assetId: string; name: string; windCode: string; assetClass: string; measure: string; unit: string; startDate: string }
type SummaryResponse = {
  batchId: string
  lineageUrl: string
  assets: { asset: Asset; points: { tradeDate: string; value: number }[] }[]
}
type DailySeries = { from: string; points: { tradeDate: string; value: number; sourceFileId: string; sourceLine: number }[]; lineageUrl: string; batchId: string }

type Cached<T> = { value: T; expiresAt: number }
const cacheDuration = 60_000
const maxSeries = 64
let sessionCache: {
  token: string
  summaries?: Cached<MarketSummary[]>
  daily: Map<string, Cached<Market>>
} | undefined

export function clearMarketCache() {
  sessionCache = undefined
}

function cacheFor(token: string) {
  if (sessionCache?.token !== token) sessionCache = { token, daily: new Map() }
  return sessionCache
}

function cached<T>(entry?: Cached<T>): T | undefined {
  return entry && entry.expiresAt > Date.now() ? entry.value : undefined
}

function seriesKey(market: MarketSummary) {
  return `${market.batchId}:${market.assetId}`
}

export function cachedMarkets(token: string) {
  return sessionCache?.token === token ? cached(sessionCache.summaries) : undefined
}

export function cachedMarket(market: MarketSummary, token: string) {
  return sessionCache?.token === token ? cached(sessionCache.daily.get(seriesKey(market))) : undefined
}

export async function loadMarkets(token: string, signal: AbortSignal): Promise<MarketSummary[]> {
  const existing = cachedMarkets(token)
  if (existing) return existing
  const cache = cacheFor(token)
  const response = await request<SummaryResponse>('/api/data/assets/summary', { signal }, token)
  const markets = response.assets.map(({ asset, points }) => ({
    assetId: asset.assetId,
    startDate: asset.startDate,
    name: asset.name,
    code: asset.windCode,
    category: asset.assetClass,
    measure: asset.measure,
    unit: asset.unit,
    points: points.map(point => ({ date: point.tradeDate, value: point.value })),
    lineageUrl: response.lineageUrl,
    batchId: response.batchId,
  }))
  if (!signal.aborted && markets.length > 0) cache.summaries = { value: markets, expiresAt: Date.now() + cacheDuration }
  return markets
}

export async function loadMarket(market: MarketSummary, token: string, signal: AbortSignal): Promise<Market> {
  const existing = cachedMarket(market, token)
  if (existing) return existing
  const cache = cacheFor(token)
  const params = new URLSearchParams({ batchId: market.batchId })
  const daily = await request<DailySeries>(`/api/data/assets/${market.assetId}/daily?${params}`, { signal }, token)
  const result = { ...market, loadedFrom: daily.from, points: daily.points.map(toPoint) }
  if (!signal.aborted && result.points.length > 0) {
    const key = seriesKey(market)
    cache.daily.delete(key)
    cache.daily.set(key, { value: result, expiresAt: Date.now() + cacheDuration })
    const oldest = cache.daily.keys().next().value
    if (cache.daily.size > maxSeries && oldest !== undefined) cache.daily.delete(oldest)
  }
  return result
}

function toPoint(point: DailySeries['points'][number]): Point {
  return { date: point.tradeDate, value: point.value, sourceFileId: point.sourceFileId, sourceLine: point.sourceLine }
}

export async function loadEarlierMarket(market: Market, token: string, signal: AbortSignal): Promise<Market> {
  let to = market.loadedFrom
  while (to > market.startDate) {
    const cutoff = new Date(`${to}T00:00:00Z`)
    cutoff.setUTCDate(cutoff.getUTCDate() - 366)
    const from = [cutoff.toISOString().slice(0, 10), market.startDate, '1900-01-01'].sort()[2]
    if (from >= to) break
    const params = new URLSearchParams({ from, to, batchId: market.batchId })
    const daily = await request<DailySeries>(`/api/data/assets/${market.assetId}/daily?${params}`, { signal }, token)
    if (daily.points.length > 0) {
      return { ...market, loadedFrom: from, points: [...daily.points.map(toPoint), ...market.points] }
    }
    to = from
  }
  return { ...market, loadedFrom: market.startDate }
}
