import { useEffect, useMemo, useRef, useState } from 'react'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, MarkLineComponent, MarkPointComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { ChevronDown, ChevronLeft, ChevronRight, Download, Expand, Info, Minimize2, Star } from 'lucide-react'
import {
  atDate,
  cnNumber,
  csv,
  delta,
  digits,
  meanAt,
  nameOf,
  price,
  shiftDate,
  signed,
  tone,
  unit,
} from './market'
import type { Asset, Quote } from './market'

echarts.use([
  LineChart,
  GridComponent,
  TooltipComponent,
  MarkLineComponent,
  MarkPointComponent,
  CanvasRenderer,
])
const blue = '#235ed7'
const ochre = '#d6a04d'
const windows = [
  [1, '1月'],
  [3, '3月'],
  [6, '6月'],
  [12, '1年'],
  [24, '2年'],
] as const
interface ChartProps {
  q: Quote
  asOf: string
  watch: boolean
  toggle: () => void
  onSearch: () => void
  onDate: (iso: string) => void
  onDetail: (day: string) => void
}

export function Sparkline({ values, id }: { values: number[]; id: string }) {
  if (values.length < 2) return null
  const lo = Math.min(...values)
  const spread = Math.max(...values) - lo || 1
  const path = values
    .map(
      (v, i) =>
        (i ? 'L' : 'M') +
        ((i * 126) / (values.length - 1)).toFixed(2) +
        ',' +
        (46 - ((v - lo) / spread) * 40).toFixed(2),
    )
    .join('')
  return (
    <svg className="spark" aria-hidden="true" viewBox="0 0 126 56" preserveAspectRatio="none">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity=".21" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={path + 'L126,56L0,56Z'} fill={'url(#' + id + ')'} />
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

function chartOptions(a: Asset, start: number, end: number, width: number, showMA: boolean) {
  const selected = a.series.slice(start, end + 1)
  const dates = selected.map((p) => p[0])
  const values = selected.map((p) => p[1])
  const ma = values.map((_, i) => meanAt(a, i + start))
  const last = values.length - 1
  const all = showMA ? [...values, ...ma.filter(Number.isFinite)] : values
  const yMin = Math.min(...all),
    yMax = Math.max(...all)
  const span = yMax - yMin || Math.abs(yMax) * 0.01 || 1
  const raw = span / 4.6
  const scale = 10 ** Math.floor(Math.log10(raw))
  const step = ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n * scale >= raw) || 10) * scale
  const lo = Math.floor((yMin - span * 0.05) / step) * step
  const hi = Math.ceil((yMax + span * 0.05) / step) * step
  const precision = Math.max(0, Math.min(6, Number.isInteger(step) ? 0 : Math.ceil(-Math.log10(step)) + 1))
  const yLabel = (v: number) => cnNumber(v, precision) + (a.measure === 'yield' ? '%' : '')
  const count = Math.max(2, Math.min(last + 1, Math.floor(width / 105) + 1))
  const labelIndexes = Array.from({ length: count }, (_, i) => Math.round((i * last) / (count - 1)))
  const tiny = width < 520
  const markLabel = (i: number) => ({
    coord: [i, values[i]],
    symbol: 'circle',
    symbolSize: 5,
    itemStyle: { color: blue },
    label: {
      show: true,
      position: i === values.indexOf(yMin) ? 'bottom' : 'top',
      distance: 6,
      color: '#42516c',
      fontWeight: 500,
      fontSize: 12,
      formatter: cnNumber(values[i], digits(a)),
    },
  })
  const extrema = [values.indexOf(Math.max(...values)), values.indexOf(Math.min(...values))].filter(
    (i) => i > last * 0.055 && i < last * 0.92,
  )
  return {
    animation: false,
    grid: {
      left: tiny ? 4 : 7,
      top: 20,
      right: tiny ? 21 : 34,
      bottom: 13,
      containLabel: true,
      outerBoundsMode: 'none',
    },
    textStyle: { fontFamily: '"Segoe UI", "Microsoft YaHei", sans-serif' },
    tooltip: {
      trigger: 'axis',
      confine: true,
      renderMode: 'richText',
      transitionDuration: 0,
      backgroundColor: '#10294b',
      padding: [10, 15],
      borderWidth: 0,
      textStyle: { color: '#fff', fontSize: 12, lineHeight: 21 },
      axisPointer: { type: 'line', lineStyle: { color: '#8193ad', type: 'dashed' } },
      formatter: (p: { dataIndex: number }[]) => {
        const i = p[0].dataIndex
        return (
          dates[i] +
          '\n' +
          (a.measure === 'yield' ? '收益率' : '收盘价') +
          '   ' +
          price(a, values[i]) +
          (showMA ? '\nMA20     ' + price(a, ma[i]) : '') +
          (a.lines ? '\n源文件第 ' + a.lines[start + i] + ' 行' : '')
        )
      },
    },
    xAxis: {
      type: 'category',
      data: dates,
      boundaryGap: false,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        margin: 16,
        color: '#8491a7',
        fontSize: 12,
        hideOverlap: true,
        interval: (i: number) => labelIndexes.includes(i),
        formatter: (d: string) =>
          last > 160 ? d.slice(0, 7).replace('-', '/') : d.slice(5).replace('-', '/'),
      },
    },
    yAxis: {
      type: 'value',
      min: lo,
      max: hi,
      interval: step,
      splitLine: { lineStyle: { color: '#e5eaf2', width: 1, type: [4, 4] } },
      axisLabel: { formatter: yLabel, margin: tiny ? 8 : 16, color: '#8491a7', fontSize: tiny ? 10 : 12 },
    },
    series: [
      {
        name: a.name,
        type: 'line',
        data: values,
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 7,
        lineStyle: { width: 2.3, color: blue, join: 'round', cap: 'round' },
        smooth: 0.1,
        itemStyle: { color: blue },
        z: 4,
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(45,112,243,.32)' },
            { offset: 0.68, color: 'rgba(77,143,254,.10)' },
            { offset: 1, color: 'rgba(76,143,251,.015)' },
          ]),
        },
        markPoint: {
          silent: true,
          data: [
            ...(!tiny ? extrema.map(markLabel) : []),
            {
              coord: [last, values[last]],
              symbol: 'circle',
              symbolSize: 10,
              itemStyle: {
                color: blue,
                borderWidth: 2,
                borderColor: '#fff',
                shadowBlur: 8,
                shadowColor: '#7da8ff',
              },
              label: { show: false },
            },
          ],
        },
        markLine: {
          silent: true,
          symbol: 'none',
          label: { show: false },
          lineStyle: { width: 1, type: 'dashed', color: '#4f86ef', opacity: 0.55 },
          data: [{ yAxis: values[last] }],
        },
      },
      ...(showMA
        ? [
            {
              name: 'MA20',
              type: 'line',
              showSymbol: false,
              data: ma.map((v) => (Number.isFinite(v) ? v : null)),
              lineStyle: { color: ochre, width: 1.8 },
              smooth: 0.15,
              z: 3,
            },
          ]
        : []),
    ],
  }
}

function Plot({
  q,
  start,
  end,
  showMA,
  onSelect,
  onMove,
}: {
  q: Quote
  start: number
  end: number
  showMA: boolean
  onSelect: (date: string) => void
  onMove: (n: number) => void
}) {
  const element = useRef<HTMLDivElement>(null)
  const control = useRef({ onMove, onSelect })
  control.current = { onMove, onSelect }
  useEffect(() => {
    const el = element.current!
    const chart = echarts.init(el)
    const paint = () => {
      chart.resize()
      chart.setOption(chartOptions(q.a, start, end, el.clientWidth, showMA), true)
    }
    paint()
    const observer = new ResizeObserver(paint)
    observer.observe(el)
    let sx = 0,
      sy = 0
    function down(e: PointerEvent) {
      sx = e.clientX
      sy = e.clientY
    }
    function up(e: PointerEvent) {
      const dx = e.clientX - sx
      if (Math.abs(e.clientY - sy) > Math.max(Math.abs(dx), 10)) return
      if (Math.abs(dx) > 10) {
        control.current.onMove(-Math.round((dx / Math.max(el.clientWidth - 80, 200)) * (end - start + 1)))
      } else {
        const rect = el.getBoundingClientRect()
        const pos = [e.clientX - rect.left, e.clientY - rect.top]
        if (chart.containPixel({ gridIndex: 0 }, pos)) {
          const [i] = chart.convertFromPixel({ gridIndex: 0 }, pos) as number[]
          const point = q.a.series[start + Math.round(i)]
          if (point) control.current.onSelect(point[0])
        }
      }
    }
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointerup', up)
    return () => {
      observer.disconnect()
      chart.dispose()
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointerup', up)
    }
  }, [q.a, start, end, showMA])
  return (
    <div
      ref={element}
      className="plot"
      role="img"
      aria-label={q.a.name + '历史走势，拖动平移区间，单击查看当日数据'}
    />
  )
}

export function MarketChart({ q, asOf, watch, toggle, onSearch, onDate, onDetail }: ChartProps) {
  const { a } = q
  const [month, setMonth] = useState(12)
  const [showMA, setMA] = useState(true)
  const [big, expand] = useState(false)
  const [shift, setShift] = useState(0)
  const body = useRef<HTMLDivElement>(null)
  const initial = Math.min(q.i, Math.max(0, atDate(a, shiftDate(q.date, 0, -month)) + 1))
  const start = Math.max(0, Math.min(initial, initial + shift))
  const end = q.i - initial + start
  const shown = useMemo(() => a.series.slice(start, end + 1), [a, start, end])
  const move = (by: number) => setShift(Math.min(0, Math.max(-initial, start - initial + by)))
  useEffect(() => {
    setShift(0)
  }, [a, q.date])
  useEffect(() => {
    if (!big) return
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') expand(false)
    }
    document.body.classList.add('chart-open')
    window.addEventListener('keydown', close)
    return () => {
      document.body.classList.remove('chart-open')
      window.removeEventListener('keydown', close)
    }
  }, [big])
  const metrics = [
    ['20日波动率', delta(a, q.vol, false), '前 20 次日变动的样本标准差，未年化', false],
    ['20日动量', delta(a, q.momentum), '相对 20 个观测日前的变化', q.momentum],
    ['5日反转', delta(a, q.reversal), '近 5 个观测日变化的相反数', q.reversal],
    ['均线偏离', delta(a, q.deviation), '当前数值相对 20 日均线的偏离', q.deviation],
  ] as const
  return (
    <section className={'panel main-chart' + (big ? ' expanded' : '')} ref={body} aria-label="行情走势">
      <div className="chart-toolbar">
        <div className="instrument">
          <button
            className="instrument-btn"
            onClick={() => {
              expand(false)
              onSearch()
            }}
          >
            {nameOf(a)}
            <ChevronDown size={16} />
          </button>
          <span className="code">{a.code}</span>
          <button
            className={'icon star ' + (watch ? 'saved' : '')}
            onClick={toggle}
            title={watch ? '移出自选' : '加入自选'}
            aria-label={watch ? '移出自选' : '加入自选'}
          >
            <Star size={17} fill={watch ? 'currentColor' : 'none'} />
          </button>
        </div>
        <div className="range-tools">
          <div className="segmented" aria-label="时间范围">
            {windows.map(([n, t]) => (
              <button
                key={n}
                className={n === month ? 'active' : ''}
                onClick={() => {
                  setMonth(n)
                  setShift(0)
                }}
              >
                {t}
              </button>
            ))}
          </div>
          <span className="vline" />
          <button
            className="icon"
            title="下载区间行情 CSV"
            aria-label="下载区间行情 CSV"
            onClick={() =>
              csv(a.code + '_' + shown[0][0] + '_' + shown.at(-1)![0], [
                ['交易日期', a.name + '（' + unit(a) + '）'],
                ...shown,
              ])
            }
          >
            <Download size={17} />
          </button>
          <button
            className="icon"
            title={big ? '退出全屏' : '展开图表'}
            aria-label={big ? '退出全屏' : '展开图表'}
            onClick={() => expand(!big)}
          >
            {big ? <Minimize2 size={18} /> : <Expand size={18} />}
          </button>
        </div>
      </div>
      <div className="chart-quote">
        <button
          className="price-area"
          title={'查看 ' + q.date + ' 来源明细'}
          onClick={() => onDetail(q.date)}
        >
          <b>{price(a, q.value)}</b>
          <span className={tone(q.change)}>
            {a.measure === 'close' && signed(q.value - q.prev, digits(a))}　{delta(a, q.change)}
          </span>
        </button>
        <div className="legend">
          <span>
            <i />
            {a.measure === 'yield' ? '收益率' : '收盘价'}
          </span>
          <button
            className={showMA ? '' : 'off'}
            onClick={() => setMA((s) => !s)}
            aria-pressed={showMA}
            title="显示或隐藏 20 日均线"
          >
            <i />
            MA20
          </button>
        </div>
      </div>
      <div className="plot-shell">
        {(start < initial || q.date !== asOf) && (
          <span className="view-date">
            {start < initial ? shown[0][0] + ' 至 ' + shown.at(-1)![0] : '最近观测日 ' + q.date}
          </span>
        )}
        <Plot
          q={q}
          start={start}
          end={end}
          showMA={showMA}
          onSelect={(d) => {
            onDate(d)
            onDetail(d)
          }}
          onMove={move}
        />
        <div className={'pan-tools' + (start < initial ? ' shifted' : '')}>
          <button
            className="icon"
            title="查看更早行情"
            disabled={start === 0}
            onClick={() => move(-Math.max(1, Math.floor(shown.length * 0.35)))}
          >
            <ChevronLeft size={16} />
          </button>
          {start < initial && <button onClick={() => setShift(0)}>回到最新</button>}
          <button
            className="icon"
            title="查看更晚行情"
            disabled={start === initial}
            onClick={() => move(Math.max(1, Math.floor(shown.length * 0.35)))}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      </div>
      <div className="metrics">
        {metrics.map(([name, v, info, n]) => (
          <div key={name}>
            <span title={info}>
              {name}
              <Info size={13} />
            </span>
            <b className={typeof n === 'number' ? tone(n) : ''}>{v}</b>
          </div>
        ))}
      </div>
    </section>
  )
}
