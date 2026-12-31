import { memo, useLayoutEffect, useRef, useState } from 'react'
import { Button } from 'antd'
import { AreaSeries, ColorType, CrosshairMode, LineStyle, createChart, createSeriesMarkers } from 'lightweight-charts'
import type { SeriesMarker, Time } from 'lightweight-charts'

export type ReplayPoint = { time: string; value: number; revision: string }
export type ReplayAlertMarker = { time: string; label: string }

type Props = {
  assetKey: string
  name: string
  measure: 'yield' | 'close'
  points: ReplayPoint[]
  alertMarkers: ReplayAlertMarker[]
}

const ANIMATION_MS = 200
const MIN_VISIBLE_TO = 55

function overviewRange(length: number) {
  return { from: -1, to: Math.max(MIN_VISIBLE_TO, length + 2) }
}

function easeOutCubic(progress: number) {
  return 1 - (1 - progress) ** 3
}

export const ReplayChart = memo(function ReplayChart({ assetKey, name, measure, points, alertMarkers }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const pulse = useRef<HTMLDivElement>(null)
  const controls = useRef<{
    draw: (points: ReplayPoint[]) => void
    drawMarkers: (points: ReplayPoint[], alerts: ReplayAlertMarker[]) => void
    overview: () => void
  }>()
  const [manual, setManual] = useState(false)

  useLayoutEffect(() => {
    const element = host.current!
    const styles = () => {
      const computed = getComputedStyle(element)
      return {
        background: computed.getPropertyValue('--panel').trim() || '#ffffff',
        text: computed.getPropertyValue('--muted').trim() || '#667085',
        grid: computed.getPropertyValue('--border').trim() || '#e4e7ec',
        accent: computed.getPropertyValue('--accent').trim() || '#005bac',
      }
    }
    const colors = styles()
    const chart = createChart(element, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: colors.background }, textColor: colors.text, fontFamily: 'Inter, sans-serif', attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: colors.grid, style: LineStyle.Dashed } },
      rightPriceScale: { borderColor: colors.grid, scaleMargins: { top: 0.14, bottom: 0.12 } },
      timeScale: { borderColor: colors.grid, minBarSpacing: 0.25, rightOffset: 2, shiftVisibleRangeOnNewBar: false },
      crosshair: { mode: CrosshairMode.Magnet },
      localization: { locale: 'zh-CN', dateFormat: 'yyyy-MM-dd' },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true } },
    })
    const precision = measure === 'yield' ? 4 : 2
    const series = chart.addSeries(AreaSeries, {
      lineColor: colors.accent,
      lineWidth: 2,
      topColor: `${colors.accent}30`,
      bottomColor: `${colors.accent}02`,
      priceFormat: { type: 'price', precision, minMove: 10 ** -precision },
    })
    const markers = createSeriesMarkers(series, [])
    const timeScale = chart.timeScale()
    const dot = pulse.current!
    let following = true
    let expanding = false
    let previous: ReplayPoint[] = []
    let rendered: { time: string; value: number } | undefined
    let animationFrame = 0
    let positionFrame = 0
    let visibleMarkers: SeriesMarker<Time>[] = []
    setManual(false)

    // The chart applies range and autoscale changes during its own animation frame.
    // Update the overlay after that frame, using the price actually drawn on the series.
    function positionPulse() {
      positionFrame = 0
      const x = rendered && timeScale.timeToCoordinate(rendered.time)
      const y = rendered && series.priceToCoordinate(rendered.value)
      const { width, height } = chart.paneSize()
      if (x == null || y == null || x < 0 || y < 0 || x > width || y > height) {
        dot.hidden = true
        return
      }
      dot.style.transform = `translate3d(${x}px, ${y}px, 0)`
      dot.hidden = false
    }
    function queuePosition() {
      if (!positionFrame) positionFrame = requestAnimationFrame(positionPulse)
    }
    function updatePoint(time: string, value: number) {
      rendered = { time, value }
      series.update(rendered)
      queuePosition()
    }
    function cancelAdvance() {
      cancelAnimationFrame(animationFrame)
      animationFrame = 0
      expanding = false
    }

    function draw(next: ReplayPoint[]) {
      const append = previous.length > 0 && next.length > previous.length && previous.every((point, index) => {
        const item = next[index]
        return point.time === item.time && point.value === item.value && point.revision === item.revision
      })
      if (!append) {
        cancelAdvance()
        if (next.length === 0) {
          following = true
          setManual(false)
          dot.hidden = true
        }
        const range = timeScale.getVisibleLogicalRange()
        series.setData(next.map(point => ({ time: point.time, value: point.value })))
        const last = next[next.length - 1]
        rendered = last && { time: last.time, value: last.value }
        previous = next
        if (next.length && (following || range)) {
          timeScale.setVisibleLogicalRange(following ? overviewRange(next.length) : range!)
        }
        queuePosition()
        return
      }

      // If another date arrives mid-animation, commit the exact previous target before appending.
      const wasAnimating = animationFrame !== 0
      cancelAdvance()
      const last = previous[previous.length - 1]
      if (wasAnimating) updatePoint(last.time, last.value)
      const startRange = timeScale.getVisibleLogicalRange() ?? overviewRange(previous.length)
      // A snapshot can deliver several dates after a reconnect. Fill all complete dates first.
      for (let index = previous.length; index < next.length - 1; index++) {
        updatePoint(next[index].time, next[index].value)
      }
      const target = next[next.length - 1]
      const startValue = next[next.length - 2].value
      const endRange = overviewRange(next.length)
      previous = next
      expanding = following && (Math.abs(startRange.from - endRange.from) > 0.01 || Math.abs(startRange.to - endRange.to) > 0.01)
      const started = performance.now()
      updatePoint(target.time, startValue)

      function advance(now: number) {
        const progress = Math.min(1, (now - started) / ANIMATION_MS)
        const eased = easeOutCubic(progress)
        updatePoint(target.time, progress === 1 ? target.value : startValue + (target.value - startValue) * eased)
        if (following && expanding) {
          timeScale.setVisibleLogicalRange({
            from: startRange.from + (endRange.from - startRange.from) * eased,
            to: startRange.to + (endRange.to - startRange.to) * eased,
          })
        }
        if (progress < 1) animationFrame = requestAnimationFrame(advance)
        else {
          animationFrame = 0
          expanding = false
        }
      }
      animationFrame = requestAnimationFrame(advance)
    }

    function drawMarkers(next: ReplayPoint[], alerts: ReplayAlertMarker[]) {
      const dates = new Set(next.map(point => point.time))
      const updated: SeriesMarker<Time>[] = alerts.filter(item => dates.has(item.time)).map(item => ({
        time: item.time, position: 'aboveBar', color: getComputedStyle(document.documentElement).getPropertyValue('--risk-high').trim() || '#D97706', shape: 'arrowDown', text: '▲ ' + item.label,
      }))
      if (updated.length === visibleMarkers.length && updated.every((item, index) =>
        item.time === visibleMarkers[index].time && item.text === visibleMarkers[index].text)) return
      markers.setMarkers(updated)
      visibleMarkers = updated
      queuePosition()
    }

    controls.current = {
      draw,
      drawMarkers,
      overview() {
        following = true
        expanding = false
        setManual(false)
        if (previous.length) timeScale.setVisibleLogicalRange(overviewRange(previous.length))
        queuePosition()
      },
    }

    const pauseFollow = () => {
      if (following) {
        following = false
        expanding = false
        setManual(true)
      }
      queuePosition()
    }
    const pointerMoved = (event: PointerEvent) => { if (event.buttons > 0) pauseFollow() }
    element.addEventListener('wheel', pauseFollow, { passive: true, capture: true })
    element.addEventListener('pointermove', pointerMoved, { passive: true, capture: true })
    element.addEventListener('touchmove', pauseFollow, { passive: true, capture: true })
    timeScale.subscribeVisibleLogicalRangeChange(queuePosition)
    timeScale.subscribeSizeChange(queuePosition)

    const appearance = new MutationObserver(() => {
      const next = styles()
      const markerColor = getComputedStyle(document.documentElement).getPropertyValue('--risk-high').trim()
      visibleMarkers = visibleMarkers.map(marker => ({ ...marker, color: markerColor }))
      markers.setMarkers(visibleMarkers)
      chart.applyOptions({
        layout: { background: { type: ColorType.Solid, color: next.background }, textColor: next.text },
        grid: { horzLines: { color: next.grid } },
        rightPriceScale: { borderColor: next.grid },
        timeScale: { borderColor: next.grid },
      })
      series.applyOptions({ lineColor: next.accent, topColor: `${next.accent}30`, bottomColor: `${next.accent}02` })
      queuePosition()
    })
    appearance.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

    return () => {
      cancelAdvance()
      cancelAnimationFrame(positionFrame)
      element.removeEventListener('wheel', pauseFollow, true)
      element.removeEventListener('pointermove', pointerMoved, true)
      element.removeEventListener('touchmove', pauseFollow, true)
      timeScale.unsubscribeVisibleLogicalRangeChange(queuePosition)
      timeScale.unsubscribeSizeChange(queuePosition)
      appearance.disconnect()
      dot.hidden = true
      controls.current = undefined
      chart.remove()
    }
  }, [assetKey, measure])

  useLayoutEffect(() => {
    controls.current?.draw(points)
  }, [assetKey, measure, points])

  useLayoutEffect(() => {
    controls.current?.drawMarkers(points, alertMarkers)
  }, [assetKey, measure, points, alertMarkers])

  return <div className="replay-chart-container">
    {manual && <Button size="small" className="replay-chart-fit" onClick={() => controls.current?.overview()}>全览</Button>}
    <div className="replay-chart" ref={host} role="img" aria-label={`${name}实时回放价格走势，可拖动与缩放`}/>
    <div className="replay-chart-pulse" ref={pulse} hidden aria-hidden="true"/>
  </div>
})
