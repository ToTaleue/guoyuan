import { useId } from 'react'
import type { MarketSummary } from './market-data'

export const number = (value: number, decimals = 2) => value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
export const signed = (value: number, digits = 2) => `${value >= 0 ? '+' : ''}${number(value, digits)}`
export const isYield = (market: MarketSummary) => market.measure === 'yield'
export const last = <T extends { date: string; value: number }>(market: { points: T[] }) => market.points[market.points.length - 1]
export const priceText = (market: MarketSummary) => number(last(market).value, isYield(market) ? 4 : 2) + (isYield(market) ? '%' : '')
export const changeClass = (value: number | null) => value === null ? '' : value > 0 ? 'up' : value < 0 ? 'down' : ''

export function dailyChange(market: MarketSummary, point = last(market)) {
  const prior = market.points[market.points.indexOf(point) - 1]
  if (!prior || (!isYield(market) && prior.value === 0)) return null
  return isYield(market) ? (point.value - prior.value) * 100 : (point.value / prior.value - 1) * 100
}

export function Sparkline({ market }: { market: MarketSummary }) {
  const id = useId()
  const values = market.points.slice(-35).map(point => point.value)
  const low = Math.min(...values), high = Math.max(...values)
  const path = values.map((value, index) => {
    const x = 3 + index / Math.max(1, values.length - 1) * 144
    const y = 39 - (value - low) / (high - low || 1) * 36
    return `${index === 0 ? 'M' : 'L'}${x},${y}`
  }).join(' ')
  return <svg className={`sparkline ${changeClass(dailyChange(market))}`} viewBox="0 0 150 42" preserveAspectRatio="none" role="img" aria-label={`${market.name}近${values.length}个观测日走势`}>
    <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
      <stop offset="0%" stopColor="currentColor" stopOpacity=".21"/>
      <stop offset="100%" stopColor="currentColor" stopOpacity="0"/>
    </linearGradient></defs>
    <path d={`${path} L${values.length > 1 ? 147 : 3},42 L3,42 Z`} fill={`url(#${id})`}/>
    <path d={path} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
  </svg>
}
