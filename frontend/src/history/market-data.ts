import { request } from '../api'

export type Point = { date: string; value: number; sourceFileId: string; sourceLine: number }
export type Market = {
  name: string
  code: string
  category: string
  measure: string
  unit: string
  points: Point[]
  lineageUrl: string
}

type Asset = { assetId: string; name: string; windCode: string; assetClass: string; measure: string; unit: string }
type DailySeries = { points: { tradeDate: string; value: number; sourceFileId: string; sourceLine: number }[]; lineageUrl: string }

export async function loadMarkets(token: string, signal: AbortSignal): Promise<Market[]> {
  const options = { signal }
  const assets = await request<Asset[]>('/api/data/assets', options, token)
  const markets: Market[] = []
  // Bound simultaneous queries while loading the observation list and sparklines.
  for (let start = 0; start < assets.length; start += 6) {
    const group = await Promise.all(assets.slice(start, start + 6).map(async asset => {
      const daily = await request<DailySeries>(`/api/data/assets/${asset.assetId}/daily`, options, token)
      return {
        name: asset.name,
        code: asset.windCode,
        category: asset.assetClass,
        measure: asset.measure,
        unit: asset.unit,
        points: daily.points.map(point => ({ date: point.tradeDate, value: point.value, sourceFileId: point.sourceFileId, sourceLine: point.sourceLine })),
        lineageUrl: daily.lineageUrl,
      }
    }))
    markets.push(...group)
  }
  return markets.filter(market => market.points.length > 0)
}
