import { request } from '../api'
import { loadPageData } from '../page-data'

export type SourceType = 'news' | 'x_post' | 'wechat' | 'research_report'
export type Direction = 'bullish' | 'bearish' | 'neutral' | 'unknown'
export type Statement = 'opinion' | 'forecast' | 'fact' | 'mention'
export type Publisher = { publisherId: string; displayName: string }
export type HighlightSegment = { text: string; matched: boolean }
export type Highlight = { field: string; segments: HighlightSegment[] }
export type Card = {
  contentId: string
  title: string | null
  sourceType: SourceType
  contentDate: string
  publishedAt: string | null
  publisher: Publisher | null
  sourceCoverage: string
  previewText: string | null
  detailRevision: string
  highlights: Highlight[]
}
export type Detail = {
  item: Card
  author: Publisher | null
  summary: string | null
  summaryKind: string | null
  contextStatus: string | null
  source: { sourceId: string; fileName: string; locator: string; originalUrl: string | null }
  sections: { sectionId: string; text: string; format: 'text' | 'markdown' }[]
  images: { imageId: number; alt: string | null; url: string; regions: { regionId: string; text: string }[] }[]
  impacts: {
    assetId: string | null; assetMention: string; direction: Direction; statementType: Statement; evidence: string
    attribution: string | null; conditionText: string | null; horizonText: string | null
    evidenceRef: { sectionId: string; charSpan: number[] }
  }[]
}
export type ContentPage = { items: Card[]; nextCursor: string | null }

export const contentPageSize = '8'
const firstContentPath = `/api/data/content?limit=${contentPageSize}`

export function loadFirstContent(token: string) {
  return loadPageData<ContentPage>(firstContentPath, token)
}

export function loadContent(params: URLSearchParams, token: string, signal: AbortSignal) {
  const path = params.has('q') ? '/api/data/content/search' : '/api/data/content'
  const url = `${path}?${params}`
  return url === firstContentPath ? loadFirstContent(token) : request<ContentPage>(url, { signal }, token)
}

export function loadContentDetail(id: string, token: string, signal: AbortSignal) {
  return request<Detail>(`/api/data/content/${encodeURIComponent(id)}`, { signal }, token)
}
