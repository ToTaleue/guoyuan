import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { loadMarkets } from './market-data'
import type { Market, Point } from './market-data'
import { ApiError } from '../api'
import { EconomicCalendar } from './EconomicCalendar'
import { IndicatorHistory } from './IndicatorHistory'
import './market.css'

const favoriteStorageKey = 'guoyuan.prototype.favorite-assets'
const defaultFavorites = ['000300.SH', 'SPX.GI', 'NDX.GI', 'HSI.HI']
const largeScreen = '(min-width: 1600px) and (min-height: 950px)'

const ranges = [ ['1M', 30], ['3M', 90], ['6M', 180], ['1Y', 365] ] as const
const preferred = ['沪深300', '标普500', '纳斯达克100', '恒生指数', 'COMEX黄金期货', 'Brent原油', '美元指数DXY', '中国10年国债收益率', '美国10年期国债收益率', '比特币BTC']
const number = (value: number, decimals = 2) => value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
const signed = (value: number, digits = 2) => `${value >= 0 ? '+' : ''}${number(value, digits)}`
const isYield = (market: Market) => market.measure === 'yield'
const last = (market: Market) => market.points[market.points.length - 1]
const previous = (market: Market) => market.points[market.points.length - 2]
const dailyChange = (market: Market, point = last(market)) => {
  const prior = point === last(market) ? previous(market) : market.points[market.points.indexOf(point) - 1]
  if (!prior) return 0
  return isYield(market) ? (point.value - prior.value) * 100 : (point.value / prior.value - 1) * 100
}
const changeText = (market: Market, point?: Point) => `${signed(dailyChange(market, point))}${isYield(market) ? ' bp' : '%'}`
const priceText = (market: Market) => number(last(market).value, isYield(market) ? 4 : 2) + (isYield(market) ? '%' : '')
const changeClass = (value: number) => value >= 0 ? 'up' : 'down'
const unitNames: Record<string, string> = { index_points: '点', percent: '%', USD: '美元', usd: '美元' }
const unitText = (market: Market) => unitNames[market.unit] ?? market.unit

function Chart({ market, days, hovered, onHover, onSelectDate }: { market: Market; days: number; hovered?: Point; onHover: (point?: Point) => void; onSelectDate: (date: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const cutoff = new Date(`${last(market).date}T00:00:00Z`)
  cutoff.setUTCDate(cutoff.getUTCDate() - days)
  const points = market.points.filter(point => point.date >= cutoff.toISOString().slice(0, 10))
  const active = hovered && points.find(point => point.date === hovered.date)
  useEffect(() => {
    const canvas = ref.current!
    const draw = () => {
      const { width, height } = canvas.getBoundingClientRect()
      const context = canvas.getContext('2d')!
      const dpr = window.devicePixelRatio || 1
      canvas.width = width * dpr
      canvas.height = height * dpr
      context.scale(dpr, dpr)
      const left = 12, right = width - 72, top = 17, bottom = height - 34
      const values = points.map(point => point.value)
      const min = Math.min(...values), max = Math.max(...values)
      const padding = (max - min || Math.abs(max) || 1) * .09
      const low = min - padding, high = max + padding
      const x = (i: number) => left + i / Math.max(1, points.length - 1) * (right - left)
      const y = (value: number) => bottom - (value - low) / (high - low) * (bottom - top)
      const colors = getComputedStyle(canvas)
      const grid = colors.getPropertyValue('--border').trim()
      const text = colors.getPropertyValue('--muted').trim()
      const line = colors.getPropertyValue('--accent').trim()
      context.font = '11px ui-monospace, monospace'
      context.fillStyle = text
      context.strokeStyle = grid
      context.lineWidth = 1
      for (let i = 0; i <= 5; i++) {
        const value = high - i / 5 * (high - low)
        const yy = y(value)
        context.beginPath(); context.moveTo(left, yy); context.lineTo(right, yy); context.stroke()
        context.fillText(number(value, isYield(market) ? 3 : 1), right + 11, yy + 4)
      }
      for (let i = 0; i <= 5; i++) {
        const index = Math.round(i / 5 * (points.length - 1))
        const xx = x(index)
        context.beginPath(); context.moveTo(xx, top); context.lineTo(xx, bottom); context.stroke()
        context.textAlign = i === 0 ? 'left' : i === 5 ? 'right' : 'center'
        context.fillText(points[index].date.slice(5), xx, bottom + 23)
      }
      context.textAlign = 'left'
      const gradient = context.createLinearGradient(0, top, 0, bottom)
      gradient.addColorStop(0, '#43a6f62b')
      gradient.addColorStop(1, '#2463c700')
      context.beginPath()
      points.forEach((point, index) => index === 0 ? context.moveTo(x(index), y(point.value)) : context.lineTo(x(index), y(point.value)))
      context.lineTo(right, bottom); context.lineTo(left, bottom); context.closePath()
      context.fillStyle = gradient; context.fill()
      context.beginPath()
      points.forEach((point, index) => index === 0 ? context.moveTo(x(index), y(point.value)) : context.lineTo(x(index), y(point.value)))
      context.strokeStyle = line; context.lineWidth = 1.8; context.stroke()
      const index = active ? points.indexOf(active) : points.length - 1
      const point = points[index]
      const xx = x(index), yy = y(point.value)
      context.strokeStyle = text; context.lineWidth = 1; context.setLineDash([4, 4])
      context.beginPath(); context.moveTo(left, yy); context.lineTo(right, yy)
      if (active) { context.moveTo(xx, top); context.lineTo(xx, bottom) }
      context.stroke(); context.setLineDash([])
      context.fillStyle = line; context.beginPath(); context.arc(xx, yy, 4, 0, Math.PI * 2); context.fill()
      context.fillRect(right + 3, yy - 11, 68, 22)
      context.fillStyle = '#fff'; context.fillText(number(point.value, isYield(market) ? 3 : 2), right + 8, yy + 4)
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    const appearance = new MutationObserver(draw)
    appearance.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => { observer.disconnect(); appearance.disconnect() }
  }, [market, days, active])
  return <canvas className="market-chart" ref={ref} aria-label={`${market.name}历史日线`} onPointerMove={event => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const ratio = (event.clientX - bounds.left - 12) / (bounds.width - 84)
    const index = Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1))))
    onHover(points[index])
  }} onPointerLeave={() => onHover()} onClick={event => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const ratio = (event.clientX - bounds.left - 12) / (bounds.width - 84)
    const index = Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1))))
    onSelectDate(points[index].date)
  }} />
}

function Watchlist({ markets, selected, select, favoriteCodes, toggleFavorite }: {
  markets: Market[]
  selected: Market
  select: (market: Market) => void
  favoriteCodes: string[]
  toggleFavorite: (market: Market) => void
}) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('全部')
  const categories = ['全部', ...new Set(markets.map(market => market.category))]
  const shown = markets.filter(market => (category === '全部' || market.category === category) && `${market.name} ${market.code}`.toLowerCase().includes(query.toLowerCase()))
  return <section className="market-panel watchlist">
    <div className="panel-heading"><strong>观察列表</strong><span>{markets.length} 个资产</span></div>
    <div className="watch-filters"><input aria-label="搜索资产" placeholder="搜索名称或代码" value={query} onChange={event => setQuery(event.target.value)} /><select aria-label="资产类别" value={category} onChange={event => setCategory(event.target.value)}>{categories.map(item => <option key={item}>{item}</option>)}</select></div>
    <div className="watch-columns"><span>资产</span><span>收盘 / 日变动</span></div>
    <div className="watch-rows">
      {shown.map(market => {
        const favorited = favoriteCodes.includes(market.code)
        const favoriteLabel = `${favorited ? '取消收藏' : '收藏'}${market.name}`
        return <div key={market.code} className={`watch-row ${market.code === selected.code ? 'selected' : ''}`}>
          <button
            className="watch-star"
            aria-label={favoriteLabel}
            aria-pressed={favorited}
            title={favoriteLabel}
            onClick={() => toggleFavorite(market)}
          >{favorited ? '★' : '☆'}</button>
          <button className="watch-select" onClick={() => select(market)}>
            <span><b>{market.name}</b><small>{market.code}</small></span>
            <span><b className="numeric">{priceText(market)}</b><small className={changeClass(dailyChange(market))}>{changeText(market)}</small></span>
          </button>
        </div>
      })}
    </div>
  </section>
}

function PriceHeader({ market, hovered }: { market: Market; hovered?: Point }) {
  return <div className="price-header"><div><div className="asset-label">{market.category} <span>·</span> {market.code}</div><h2>{market.name}</h2><div className="price-line"><strong className="numeric">{hovered ? number(hovered.value, isYield(market) ? 4 : 2) + (isYield(market) ? '%' : '') : priceText(market)}</strong><span className={changeClass(dailyChange(market, hovered))}>{changeText(market, hovered)}</span><small>{hovered?.date ?? last(market).date}</small></div></div><div className="measure-label">{isYield(market) ? '到期收益率' : '收盘价'}<br/><span>{unitText(market)} · 日线</span></div></div>
}

function RangeBar({ days, setDays }: { days: number; setDays: (days: number) => void }) {
  return <div className="range-bar"><span>历史走势</span><div>{ranges.map(([label, value]) => <button key={value} className={days === value ? 'active' : ''} onClick={() => setDays(value)}>{label}</button>)}</div></div>
}

function Sparkline({ market }: { market: Market }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    const context = canvas.getContext('2d')!
    const values = market.points.slice(-35).map(point => point.value)
    const low = Math.min(...values), high = Math.max(...values)
    context.clearRect(0, 0, canvas.width, canvas.height)
    const colors = getComputedStyle(canvas)
    context.strokeStyle = colors.getPropertyValue(dailyChange(market) >= 0 ? '--up' : '--down').trim()
    context.lineWidth = 2
    context.beginPath()
    values.forEach((value, i) => {
      const x = 3 + i / Math.max(1, values.length - 1) * (canvas.width - 6)
      const y = canvas.height - 3 - (value - low) / (high - low || 1) * (canvas.height - 6)
      if (i === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    })
    context.stroke()
  }, [market])
  return <canvas ref={ref} className="sparkline" width={150} height={42} aria-label={`${market.name}近35个观测日走势`} />
}


function FavoriteAssets({ markets, selected, select, pageSize, page, setPage }: {
  markets: Market[]
  selected: Market
  select: (market: Market) => void
  pageSize: number
  page: number
  setPage: (page: number) => void
}) {
  const pageCount = Math.max(1, Math.ceil(markets.length / pageSize))
  const visible = markets.slice(page * pageSize, (page + 1) * pageSize)
  return <section aria-label="收藏资产">
    <div className="favorites-heading">
      <h2>重点资产</h2>
      <div className="favorites-controls">
        <span>{markets.length} 个收藏</span>
        {pageCount > 1 && <div className="favorites-pagination">
          <button aria-label="上一页收藏资产" disabled={page === 0} onClick={() => setPage(page - 1)}>‹</button>
          <span aria-live="polite">{page + 1} / {pageCount}</span>
          <button aria-label="下一页收藏资产" disabled={page === pageCount - 1} onClick={() => setPage(page + 1)}>›</button>
        </div>}
      </div>
    </div>
    {visible.length === 0 ? <div className="market-panel favorites-empty">点击观察列表中的 ☆ 收藏资产</div> : <div className="overview-grid">
      {visible.map(market => <button
        className={`market-panel overview-card ${market.code === selected.code ? 'selected' : ''}`}
        key={market.code}
        aria-pressed={market.code === selected.code}
        onClick={() => select(market)}
      >
        <span>{market.name} <small>{market.category}</small></span>
        <strong className="numeric">{priceText(market)}</strong>
        <div>
          <span className={changeClass(dailyChange(market))}>{changeText(market)}</span>
          <Sparkline market={market}/>
        </div>
      </button>)}
    </div>}
  </section>
}

export function MarketHistory({ token, onSessionExpired }: { token: string; onSessionExpired: () => void }) {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'indicators' ? 'indicators' : 'prices'
  const setTab = (value: 'prices' | 'indicators') => setParams(value === 'indicators' ? { tab: value } : {})
  const calendarOnly = params.get('tab') === 'calendar'
  return <div className="market-page">
    <div className="market-page-heading"><h1>行情指标</h1></div>
    <div className="dataset-tabs" role="tablist" aria-label="行情指标类型">
      <button role="tab" aria-selected={tab === 'prices' && !calendarOnly} onClick={() => setTab('prices')}>资产行情</button>
      <button role="tab" aria-selected={tab === 'indicators'} onClick={() => setTab('indicators')}>指标观测</button>
      <button role="tab" aria-selected={calendarOnly} onClick={() => setParams({ tab: 'calendar' })}>经济日历</button>
    </div>
    {calendarOnly ? <CalendarHistory token={token} onSessionExpired={onSessionExpired}/> : tab === 'prices' ? <PriceHistory token={token} onSessionExpired={onSessionExpired}/> : <IndicatorHistory token={token} onSessionExpired={onSessionExpired}/>}
  </div>
}

function CalendarHistory({ token, onSessionExpired }: { token: string; onSessionExpired: () => void }) {
  const [date, setDate] = useState('')
  return <EconomicCalendar date={date} setDate={setDate} token={token} onSessionExpired={onSessionExpired}/>
}

function PriceHistory({ token, onSessionExpired }: { token: string; onSessionExpired: () => void }) {
  const [markets, setMarkets] = useState<Market[]>([])
  const [selectedCode, setSelectedCode] = useState('000300.SH')
  const [days, setDays] = useState(180)
  const [hovered, setHovered] = useState<Point>()
  const [calendarDate, setCalendarDate] = useState('')
  const [sourceDate, setSourceDate] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [favoriteCodes, setFavoriteCodes] = useState<string[]>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(favoriteStorageKey) ?? 'null')
      if (Array.isArray(stored) && stored.every(code => typeof code === 'string')) return [...new Set<string>(stored)]
    } catch {
      // A missing or invalid local preference falls back to the initial four assets.
    }
    return defaultFavorites
  })
  const [pageSize, setPageSize] = useState(() => window.matchMedia(largeScreen).matches ? 8 : 4)
  const [favoritePage, setFavoritePage] = useState(0)
  useEffect(() => {
    localStorage.setItem(favoriteStorageKey, JSON.stringify(favoriteCodes))
  }, [favoriteCodes])
  useEffect(() => {
    const query = window.matchMedia(largeScreen)
    const onChange = () => {
      setPageSize(query.matches ? 8 : 4)
      setFavoritePage(0)
    }
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    loadMarkets(token, controller.signal).then(items => {
      if (controller.signal.aborted) return
      const rank = (market: Market) => preferred.includes(market.name) ? preferred.indexOf(market.name) : 999
      setMarkets([...items].sort((a, b) => rank(a) - rank(b)))
      if (items.length === 0) setError('当前批次没有可用的行情观测')
    }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setError(error instanceof Error ? error.message : '行情查询失败')
    })
    return () => controller.abort()
  }, [token, onSessionExpired, attempt])
  const selected = markets.find(market => market.code === selectedCode) ?? markets[0]
  const sourcePoint = selected && (selected.points.find(point => point.date === sourceDate) ?? last(selected))
  const favorites = favoriteCodes.flatMap(code => {
    const market = markets.find(item => item.code === code)
    return market ? [market] : []
  })
  const page = Math.min(favoritePage, Math.max(0, Math.ceil(favorites.length / pageSize) - 1))
  const toggleFavorite = (market: Market) => {
    if (favoriteCodes.includes(market.code)) {
      setFavoriteCodes(favoriteCodes.filter(code => code !== market.code))
      setFavoritePage(Math.min(page, Math.max(0, Math.ceil((favorites.length - 1) / pageSize) - 1)))
    } else {
      setFavoriteCodes([...favoriteCodes, market.code])
      setFavoritePage(Math.floor(favorites.length / pageSize))
    }
  }
  const select = (market: Market) => {
    setSelectedCode(market.code)
    setCalendarDate(last(market).date)
    setSourceDate('')
    setHovered(undefined)
    const index = favorites.findIndex(item => item.code === market.code)
    if (index !== -1) setFavoritePage(Math.floor(index / pageSize))
  }
  return <div>
    <div className="price-status"><span className="data-status"><i/> 历史数据 · {selected ? last(selected).date : '加载中'}</span></div>
    {error ? <div className="market-panel event-empty">行情查询失败 · {error}<button className="retry-button" onClick={() => setAttempt(attempt + 1)}>重试</button></div> : !selected ? <div className="market-panel event-empty">正在读取历史行情…</div> : <>
      <FavoriteAssets markets={favorites} selected={selected} select={select} pageSize={pageSize} page={page} setPage={setFavoritePage}/>
      <div className="terminal-layout">
        <section className="market-panel chart-panel">
          <PriceHeader market={selected} hovered={hovered}/>
          <RangeBar days={days} setDays={value => { setDays(value); setHovered(undefined) }}/>
          <Chart market={selected} days={days} hovered={hovered} onHover={setHovered} onSelectDate={date => { setCalendarDate(date); setSourceDate(date) }}/>
          <div className="chart-footer">
            <span>{selected.code} · DWD 日行情 · 点击图中日期查看日历</span>
            {sourcePoint?.sourceFileId && <Link to={`/catalog?${new URLSearchParams({ source: sourcePoint.sourceFileId, row: String(sourcePoint.sourceLine) })}`}>源文件 · {sourcePoint.date} · 第 {sourcePoint.sourceLine} 行</Link>}
            <a href={selected.lineageUrl} target="_blank" rel="noreferrer">查看数据血缘 ↗</a>
          </div>
        </section>
        <aside className="terminal-side">
          <Watchlist markets={markets} selected={selected} select={select} favoriteCodes={favoriteCodes} toggleFavorite={toggleFavorite}/>
        </aside>
      </div>
      <EconomicCalendar date={calendarDate || last(selected).date} setDate={setCalendarDate} token={token} onSessionExpired={onSessionExpired}/>
    </>}
  </div>
}
