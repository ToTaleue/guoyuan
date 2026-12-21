import { request } from '../api'

export type Point = { date: string; value: number; sourceFileId: string; sourceLine: number }
export type Market = {
  assetId: string
  startDate: string
  loadedFrom: string
  name: string
  code: string
  category: string
  measure: string
  unit: string
  points: Point[]
  lineageUrl: string
  batchId: string
}

type Asset = { assetId: string; name: string; windCode: string; assetClass: string; measure: string; unit: string; startDate: string }
type DailySeries = { from: string; points: { tradeDate: string; value: number; sourceFileId: string; sourceLine: number }[]; lineageUrl: string; batchId: string }

export async function loadMarkets(token: string, signal: AbortSignal): Promise<Market[]> {
  const options = { signal }
  const assets = await request<Asset[]>('/api/data/assets', options, token)
  const markets: Market[] = []
  // Bound simultaneous queries while loading the observation list and sparklines.
  for (let start = 0; start < assets.length; start += 6) {
    const group = await Promise.all(assets.slice(start, start + 6).map(async asset => {
      const daily = await request<DailySeries>(`/api/data/assets/${asset.assetId}/daily`, options, token)
      return {
        assetId: asset.assetId,
        startDate: asset.startDate,
        loadedFrom: daily.from,
        name: asset.name,
        code: asset.windCode,
        category: asset.assetClass,
        measure: asset.measure,
        unit: asset.unit,
        points: daily.points.map(toPoint),
        lineageUrl: daily.lineageUrl,
        batchId: daily.batchId,
      }
    }))
    markets.push(...group)
  }
  return markets.filter(market => market.points.length > 0)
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
    const params = new URLSearchParams({ from, to })
    const daily = await request<DailySeries>(`/api/data/assets/${market.assetId}/daily?${params}`, { signal }, token)
    if (daily.points.length > 0) {
      return { ...market, loadedFrom: from, points: [...daily.points.map(toPoint), ...market.points] }
    }
    to = from
  }
  return { ...market, loadedFrom: market.startDate }
}
