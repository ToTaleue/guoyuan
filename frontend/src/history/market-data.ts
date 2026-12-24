import { request } from '../api'
import { calendarPath, createSessionCache, loadPageData } from '../page-data'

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

export const defaultMarketCode = '000300.SH'
const preferred = ['沪深300', '标普500', '纳斯达克100', '恒生指数', 'COMEX黄金期货', 'Brent原油', '美元指数DXY', '中国10年国债收益率', '美国10年期国债收益率', '比特币BTC']
const summaries = createSessionCache<MarketSummary[]>(1, markets => markets.length > 0)
const dailySeries = createSessionCache<Market>(64, market => market.points.length > 0)
const summaryPath = '/api/data/assets/summary'

export function clearMarketCache() {
  summaries.clear()
  dailySeries.clear()
}

function seriesKey(market: MarketSummary) {
  return `${market.batchId}:${market.assetId}`
}

export function cachedMarkets(token: string) {
  return summaries.read(token, summaryPath)
}

export function cachedMarket(market: MarketSummary, token: string) {
  return dailySeries.read(token, seriesKey(market))
}

export function sortMarkets(markets: MarketSummary[]) {
  const rank = (market: MarketSummary) => preferred.includes(market.name) ? preferred.indexOf(market.name) : 999
  return [...markets].sort((a, b) => rank(a) - rank(b))
}

export function loadMarkets(token: string) {
  return summaries.load(token, summaryPath, async signal => {
    const response = await request<SummaryResponse>(summaryPath, { signal }, token)
    return response.assets.map(({ asset, points }) => ({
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
  })
}

export function loadMarket(market: MarketSummary, token: string) {
  return dailySeries.load(token, seriesKey(market), async signal => {
    const params = new URLSearchParams({ batchId: market.batchId })
    const daily = await request<DailySeries>(`/api/data/assets/${market.assetId}/daily?${params}`, { signal }, token)
    return { ...market, loadedFrom: daily.from, points: daily.points.map(toPoint) }
  })
}

export async function prefetchMarkets(token: string) {
  const markets = await loadMarkets(token)
  if (cachedMarkets(token) !== markets) return
  const selected = markets.find(market => market.code === defaultMarketCode) ?? sortMarkets(markets)[0]
  if (selected) {
    const date = selected.points.at(-1)?.date
    await Promise.allSettled([loadMarket(selected, token), ...(date ? [loadPageData(calendarPath(date), token)] : [])])
  }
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
