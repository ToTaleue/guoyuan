import { useLayoutEffect, useRef, useState } from 'react'
import { AreaSeries, ColorType, CrosshairMode, LineStyle, createChart } from 'lightweight-charts'
import type { IChartApi, ISeriesApi, MouseEventParams } from 'lightweight-charts'
import type { Market, Point } from './market-data'

export type ChartRange = { days: number }

type Props = {
  market: Market
  range: ChartRange
  onHover: (point?: Point) => void
  onSelect: (point: Point) => void
  onNearStart: () => void
}

export function MarketChart(props: Props) {
  const { market, range } = props
  const host = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi>()
  const seriesRef = useRef<ISeriesApi<'Area'>>()
  const latest = useRef(props)
  latest.current = props
  const displayed = useRef<Point[]>([])
  const [ticks, setTicks] = useState<{ x: number; date: string }[]>([])
  const updating = useRef(false)

  useLayoutEffect(() => {
    const element = host.current!
    const styles = () => {
      const computed = getComputedStyle(element)
      const accent = computed.getPropertyValue('--accent').trim()
      return {
        background: computed.getPropertyValue('--panel').trim(),
        text: computed.getPropertyValue('--muted').trim(),
        grid: computed.getPropertyValue('--border').trim(),
        area: { lineColor: accent, topColor: `${accent}38`, bottomColor: `${accent}02` },
      }
    }
    const colors = styles()
    const chart = createChart(element, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: colors.background }, textColor: colors.text, fontFamily: 'Inter, sans-serif', attributionLogo: true },
      grid: { vertLines: { visible: false }, horzLines: { color: colors.grid, style: LineStyle.Dashed } },
      rightPriceScale: { borderColor: colors.grid, scaleMargins: { top: .1, bottom: .1 } },
      timeScale: { borderColor: colors.grid, minBarSpacing: .1, rightOffset: 1, minimumHeight: 28, tickMarkFormatter: () => '' },
      crosshair: { mode: CrosshairMode.Magnet },
      localization: { locale: 'zh-CN', dateFormat: 'yyyy-MM-dd' },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true } },
    })
    const precision = market.measure === 'yield' ? 4 : 2
    const series = chart.addSeries(AreaSeries, {
      ...colors.area, lineWidth: 2,
      priceFormat: { type: 'price', precision, minMove: 10 ** -precision },
    })
    chartRef.current = chart
    seriesRef.current = series

    const pointFor = (event: MouseEventParams) => {
      if (!event.point || !event.seriesData.has(series)) return undefined
      if (event.logical === undefined) return undefined
      return displayed.current[Math.round(event.logical)]
    }
    chart.subscribeCrosshairMove(event => latest.current.onHover(pointFor(event)))
    chart.subscribeClick(event => {
      const point = pointFor(event)
      if (point) latest.current.onSelect(point)
    })
    // Label actual observations inside the plot edges. Keep the native time axis for dragging and zooming.
    const scale = chart.timeScale()
    function updateLabels() {
      const width = scale.width()
      const count = Math.max(2, Math.floor(width / 96))
      const labels: typeof ticks = []
      for (let i = 0; i < count; i++) {
        const index = scale.coordinateToLogical(40 + i * (width - 80) / (count - 1))
        const date = index === null ? undefined : displayed.current[Math.round(index)]?.date
        if (!date) continue
        const x = scale.timeToCoordinate(date)
        if (x === null || x < 34 || x > width - 34) continue
        if (labels.length && x - labels[labels.length - 1].x < 76) continue
        labels.push({ x, date })
      }
      setTicks(labels)
    }
    scale.subscribeSizeChange(updateLabels)
    scale.subscribeVisibleLogicalRangeChange(visible => {
      updateLabels()
      if (!updating.current && visible && visible.from < 24) latest.current.onNearStart()
    })
    const appearance = new MutationObserver(() => {
      const next = styles()
      chart.applyOptions({
        layout: { background: { type: ColorType.Solid, color: next.background }, textColor: next.text },
        grid: { horzLines: { color: next.grid } },
        rightPriceScale: { borderColor: next.grid }, timeScale: { borderColor: next.grid },
      })
      series.applyOptions(next.area)
    })
    appearance.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      appearance.disconnect()
      chart.remove()
      chartRef.current = undefined
      seriesRef.current = undefined
      displayed.current = []
    }
  }, [market.measure])

  useLayoutEffect(() => {
    const chart = chartRef.current!
    const series = seriesRef.current!
    const oldRange = chart.timeScale().getVisibleLogicalRange()
    const oldCount = displayed.current.length
    const added = market.points.length - oldCount
    updating.current = true
    displayed.current = market.points
    series.setData(market.points.map(point => ({ time: point.date, value: point.value })))
    chart.timeScale().applyOptions({ fixLeftEdge: market.loadedFrom <= market.startDate })
    // Logical indices move right when observations are prepended. Keep the dates under the pointer in place.
    if (oldRange && oldCount > 0) {
      chart.timeScale().setVisibleLogicalRange({ from: oldRange.from + added, to: oldRange.to + added })
    }
    updating.current = false
    const visible = chart.timeScale().getVisibleLogicalRange()
    if (oldCount > 0 && visible && visible.from < 24) latest.current.onNearStart()
  }, [market.points, market.loadedFrom, market.startDate])

  useLayoutEffect(() => {
    const chart = chartRef.current!
    const points = displayed.current
    const cutoff = new Date(`${points[points.length - 1].date}T00:00:00Z`)
    cutoff.setUTCDate(cutoff.getUTCDate() - range.days)
    const fromDate = cutoff.toISOString().slice(0, 10)
    const from = points.findIndex(point => point.date >= fromDate)
    const visible = { from: Math.max(0, from), to: points.length }
    chart.priceScale('right').setAutoScale(true)
    chart.timeScale().setVisibleLogicalRange(visible)
  }, [range])

  return <div className="market-chart" aria-label={`${market.name}历史日线，可拖动时间轴与价格轴缩放`}>
    <div className="chart-canvas" ref={host}/>
    {ticks.map(({ x, date }) => <time className="chart-tick" key={date} dateTime={date} style={{ left: x }}>{date}</time>)}
  </div>
}
