import { useEffect, useRef } from 'react'
import { init, use, type ECharts } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, DataZoomComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { type Daily, change } from './feed'

use([LineChart, GridComponent, TooltipComponent, DataZoomComponent, SVGRenderer])

export function Chart({ rows }: { rows: Daily[] }) {
  const host = useRef<HTMLDivElement>(null)
  const chart = useRef<ECharts | null>(null)
  useEffect(() => {
    const instance = init(host.current!, undefined, { renderer: 'svg' })
    chart.current = instance
    const observer = new ResizeObserver(() => instance.resize())
    observer.observe(host.current!)
    return () => { observer.disconnect(); instance.dispose() }
  }, [])
  useEffect(() => {
    if (!rows.length) return
    const last = rows[rows.length - 1]
    const bond = last.measure === 'yield'
    const dates = rows.map(r => r.trade_date)
    const line = (name: string, color: string, data: (number | null)[], secondary = 0) => ({
      name, type: 'line', data, xAxisIndex: secondary, yAxisIndex: secondary, symbol: 'circle',
      showSymbol: data.length === 1, symbolSize: 6, itemStyle: { color },
      lineStyle: { width: name === 'MA20' ? 1.55 : 2, color, type: name === 'MA20' ? 'dashed' : 'solid' },
    })
    const price = line(bond ? '收益率' : '收盘', '#126760', rows.map(r => Number(r.value)))
    const ma = line('MA20', '#bf7b27', rows.map(r => r.ma_20))
    const vol = line('20 日波动', '#526fbe', rows.map(r => r.volatility_20), 1)
    const x = { type: 'category', boundaryGap: false, data: dates, axisLine: { show: false },
      axisTick: { show: false }, axisPointer: { label: { show: false } } }
    const y = { type: 'value', splitNumber: 4, axisLabel: { color: '#74838d', fontSize: 11 },
      splitLine: { lineStyle: { type: 'dashed', color: '#dfe7e9' } } }
    chart.current?.setOption({
      animation: false,
      grid: [{ left: 74, right: 19, top: 15, height: '55%' }, { left: 74, right: 19, top: '70%', height: '19%' }],
      textStyle: { fontFamily: 'Arial, Microsoft YaHei, sans-serif' },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      tooltip: { trigger: 'axis', renderMode: 'richText', confine: true,
        formatter: (points: { dataIndex: number }[]) => {
          const r = rows[points[0].dataIndex]
          return [r.trade_date, price.name + '   ' + Number(r.value).toFixed(4) + (bond ? '%' : ''),
            ...(r.ma_20 == null ? [] : ['MA20   ' + r.ma_20.toFixed(4)]),
            '日波动   ' + change(r.volatility_20, r, false), '状态   ' + (r.state_name || '—')].join('\n')
        } },
      xAxis: [{ ...x, gridIndex: 0, axisLabel: { show: false } },
        { ...x, gridIndex: 1, axisLabel: { color: '#74838d', hideOverlap: true, fontSize: 11,
          formatter: (date: string) => rows.length > 140 ? date.slice(0, 7) : date.slice(5) } }],
      yAxis: [{ ...y, scale: true, gridIndex: 0, axisLabel: { ...y.axisLabel,
        formatter: (v: number) => bond ? v.toFixed(3) + '%' : v.toLocaleString('en', { maximumFractionDigits: 4 }) } },
        { ...y, min: 0, gridIndex: 1, splitNumber: 2, axisLabel: { ...y.axisLabel,
          formatter: (v: number) => bond ? v.toFixed(1) : (v * 100).toFixed(1) + '%' } }],
      dataZoom: [{ type: 'inside', xAxisIndex: [0, 1], minValueSpan: 3, zoomOnMouseWheel: 'ctrl' }],
      series: [
        { ...price, areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [
          { offset: 0, color: 'rgba(34,158,145,.22)' }, { offset: 1, color: 'rgba(34,158,145,.015)' }] } } },
        ...(bond ? [] : [ma]),
        { ...vol, areaStyle: { color: '#e6ecff' } },
      ],
    }, true)
  }, [rows])
  return <div className="chart" ref={host} role="img" aria-label="历史行情和二十日滚动波动率折线图" />
}
