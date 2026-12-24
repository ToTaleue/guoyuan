import { request } from '../api'
import { loadPageData } from '../page-data'

export type SourceType = 'news' | 'x_post' | 'wechat' | 'research_report'
export type Direction = 'bullish' | 'bearish' | 'neutral' | 'unknown'
export type Statement = 'opinion' | 'forecast' | 'fact' | 'mention'
export type Publisher = { publisherId: string; displayName: string }
export type HighlightSegment = { text: string; matched: boolean }
export type Highlight = { field: string; segments: HighlightSegment[] }
export type DirectionalImpact = { assetMention: string; direction: 'bullish' | 'bearish'; statementType: Statement }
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
  directionalImpacts?: DirectionalImpact[]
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
  reconstructedSections: { sectionId: string; title: string | null; text: string; sourceRefs: unknown }[]
  impacts: {
    assetId: string | null; assetMention: string; direction: Direction; statementType: Statement; evidence: string
    attribution: string | null; conditionText: string | null; horizonText: string | null
    evidenceRef: { sectionId: string; charSpan: number[]; imageId: string | null; regionId: string | null }
  }[]
}
export type ContentPage = { items: Card[]; nextCursor: string | null; totalCount: number }

const defaultDateRange = { key: '90d', label: '近 90 天', days: 90 } as const

export const contentDateRanges = [
  { key: '3d', label: '近 3 天', days: 3 },
  { key: '7d', label: '近 7 天', days: 7 },
  { key: '30d', label: '近 30 天', days: 30 },
  defaultDateRange,
  { key: '1y', label: '近 1 年', days: 365 },
] as const
export const contentPageSize = 8

function dateString(date: Date) {
  return date.toISOString().slice(0, 10)
}

export function exclusiveEnd(date: string) {
  const end = new Date(`${date}T00:00:00Z`)
  end.setUTCDate(end.getUTCDate() + 1)
  return dateString(end)
}

export function contentDates(params: URLSearchParams, now = new Date()) {
  const from = params.get('from') ?? ''
  const through = params.get('through') ?? ''
  if (from || through) return { preset: '', from, through }
  const key = params.get('dateRange')
  if (key === 'all') return { preset: key, from: '', through: '' }
  const preset = contentDateRanges.find(range => range.key === key) ?? defaultDateRange
  // Read the local calendar day, then use UTC for arithmetic across daylight-saving changes.
  const start = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))
  const today = dateString(start)
  start.setUTCDate(start.getUTCDate() - preset.days + 1)
  return { preset: preset.key, from: dateString(start), through: today }
}

function firstContentPath() {
  const { from, through } = contentDates(new URLSearchParams())
  return `/api/data/content?${new URLSearchParams({ limit: String(contentPageSize), page: '1', from, to: exclusiveEnd(through) })}`
}

export function loadFirstContent(token: string) {
  return loadPageData<ContentPage>(firstContentPath(), token)
}

export function loadContent(params: URLSearchParams, token: string, signal: AbortSignal) {
  const path = params.has('q') ? '/api/data/content/search' : '/api/data/content'
  const url = `${path}?${params}`
  return url === firstContentPath() ? loadPageData<ContentPage>(url, token) : request<ContentPage>(url, { signal }, token)
}

export function loadContentDetail(id: string, token: string, signal: AbortSignal) {
  return request<Detail>(`/api/data/content/${encodeURIComponent(id)}`, { signal }, token)
}
