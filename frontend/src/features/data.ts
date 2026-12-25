import { createContext, useContext, useEffect, useState } from 'react'

export type Num = number | null
export type FeatureRow = {
  batchId: string; tradeDate: string; windCode: string; displayName: string
  assetId?: string; availableAt: string | null; sourceAvailableAt: string | null
  qualityStatus: 'ok' | 'warmup' | 'nonpositive_price'; sampleCount: number
  measure: 'close' | 'yield'; value: string | number; featureVersion: string
  sourceFileId: string; sourceLine: number; eventTypes: string[]
  modelVersion: string | null; stateName: string | null; simulated: boolean; writtenAt: string
  volatility20: Num; momentum20: Num; drawdown20: Num; separation: Num
  indicatorVersion?: string; indicatorSamples?: Num
  ema12?: Num; ema26?: Num; ema50?: Num
  macdDif?: Num; macdDea?: Num; macdHist2x?: Num; macdCross?: Num
  rsi14?: Num; bollingerUpper20?: Num; bollingerMid20?: Num; bollingerLower20?: Num
  downsideVolatility20?: Num; volatilityPercentile252?: Num
  modelFeatures?: string[]; featureContributions?: number[]; modelTrainEnd?: string | null
  distanceMarginSq?: Num; runnerUpName?: string | null
}
export type Group = {
  tradeDate: string; equityCodes: string[]; sampleCount: number; aligned: boolean
  groupVersion: string; equityCount: number; curveCount: number; turnoverTrillion: Num
  liquidity20: Num; riskAppetite20: Num; meanCorrelation60: Num; liquiditySamples: Num
  correlation60: Num[]; covariance60: Num[]
  spread10y1yBp: Num; spread5y1yBp: Num; spread30y10yBp: Num
}
export type Reader = <T>(path: string, signal: AbortSignal) => Promise<T>

// Group windows, alert delivery and catalog changes can settle after the final daily snapshot.
export const PanelRevision = createContext('')
export function useRefresh() {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const refresh = () => { if (!document.hidden) setTick(n => n + 1) }
    const timer = window.setInterval(refresh, 15000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  return { tick: String(tick), refresh: () => setTick(n => n + 1) }
}

// Keep a successful same-scope snapshot visible while fetching a newer one.
export function useQuery<T>(read: (path: string, signal: AbortSignal) => Promise<T>, path: string, revision = '') {
  const panelRevision = useContext(PanelRevision)
  const [result, setResult] = useState<{ path: string; data?: T; error?: boolean }>()
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const { signal } = controller
    read(path, signal).then(data => {
      if (!signal.aborted) setResult({ path, data })
    }).catch(() => {
      if (!signal.aborted) setResult({ path, error: true })
    })
    return () => controller.abort()
  }, [read, path, revision, panelRevision, retry])
  return { ...(result?.path === path ? result : {}), reload: () => setRetry(n => n + 1) }
}

export const fmt = (n: Num | undefined, digits = 2, suffix = '') =>
  n == null ? '—' : n.toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: digits }) + suffix
export const pct = (n: Num | undefined) => n == null ? '—' : fmt(100 * n, 2, '%')
export const dateAfter = (day: string) => new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)
