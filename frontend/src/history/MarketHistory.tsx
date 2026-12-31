import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { cachedMarket, cachedMarkets, clearMarketCache, defaultMarketCode, loadEarlierMarket, loadMarket, loadMarkets, sortMarkets } from './market-data'
import { MarketChart, type ChartRange } from './MarketChart'
import type { Market, MarketSummary, Point } from './market-data'
import { ApiError } from '../api'
import { SourceDrawer, type SourceLocation } from '../SourceDetails'
import { Icon } from '../WorkspaceIcon'
import { LoadingText } from '../Loading'
import { AssetBadge } from './AssetBadge'
import { lineagePath } from '../lineage/types'

const EconomicCalendar = lazy(() => import('./EconomicCalendar').then(module => ({ default: module.EconomicCalendar })))
const IndicatorHistory = lazy(() => import('./IndicatorHistory').then(module => ({ default: module.IndicatorHistory })))

const favoriteStorageKey = 'guoyuan.prototype.favorite-assets'
const defaultFavorites = ['000300.SH', 'SPX.GI', 'NDX.GI', 'HSI.HI']
const largeScreen = '(min-width: 1600px) and (min-height: 950px)'

const ranges = [ ['1M', 30], ['3M', 90], ['6M', 180], ['1Y', 365] ] as const
const number = (value: number, decimals = 2) => value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
const signed = (value: number, digits = 2) => `${value >= 0 ? '+' : ''}${number(value, digits)}`
const isYield = (market: MarketSummary) => market.measure === 'yield'
const last = <T extends { date: string; value: number }>(market: { points: T[] }) => market.points[market.points.length - 1]
const previous = (market: MarketSummary) => market.points[market.points.length - 2]
const dailyChange = (market: MarketSummary, point = last(market)) => {
  const prior = point === last(market) ? previous(market) : market.points[market.points.indexOf(point) - 1]
  if (!prior) return 0
  return isYield(market) ? (point.value - prior.value) * 100 : (point.value / prior.value - 1) * 100
}
const priceText = (market: MarketSummary) => number(last(market).value, isYield(market) ? 4 : 2) + (isYield(market) ? '%' : '')
const changeClass = (value: number) => value > 0 ? 'up' : value < 0 ? 'down' : ''

function PriceChange({ market, point }: { market: MarketSummary; point?: Point }) {
  const change = dailyChange(market, point)
  return <span className={`price-change ${changeClass(change)}`}>
    {change !== 0 && <Icon name={change > 0 ? 'rise' : 'fall'} size={13}/>}
    {signed(change)}{isYield(market) ? ' bp' : '%'}
  </span>
}
const unitNames: Record<string, string> = { index_points: '点', percent: '%', USD: '美元', usd: '美元' }
const unitText = (market: MarketSummary) => unitNames[market.unit] ?? market.unit

function Watchlist({ markets, selected, select, favoriteCodes, toggleFavorite }: {
  markets: MarketSummary[]
  selected: MarketSummary
  select: (market: MarketSummary) => void
  favoriteCodes: string[]
  toggleFavorite: (market: MarketSummary) => void
}) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('全部')
  const categories = ['全部', ...new Set(markets.map(market => market.category))]
  const shown = markets.filter(market => (category === '全部' || market.category === category) && `${market.name} ${market.code}`.toLowerCase().includes(query.toLowerCase()))
  return <section className="market-panel watchlist">
    <div className="panel-heading"><strong>观察列表</strong><span>{markets.length} 个资产</span></div>
    <div className="watch-filters"><label className="search-field"><Icon name="search" size={15}/><input aria-label="搜索资产" placeholder="搜索名称或代码" value={query} onChange={event => setQuery(event.target.value)} /></label><select aria-label="资产类别" value={category} onChange={event => setCategory(event.target.value)}>{categories.map(item => <option key={item}>{item}</option>)}</select></div>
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
          ><Icon name="star" size={16} filled={favorited}/></button>
          <button className="watch-select" onClick={() => select(market)}>
            <span className="watch-asset"><AssetBadge market={market}/><span><b>{market.name}</b><small>{market.code}</small></span></span>
            <span><b className="numeric">{priceText(market)}</b><small><PriceChange market={market}/></small></span>
          </button>
        </div>
      })}
    </div>
  </section>
}

function PriceHeader({ market, hovered }: { market: Market; hovered?: Point }) {
  return <div className="price-header"><div><div className="asset-label">{market.category} <span>·</span> {market.code}</div><h2><AssetBadge market={market}/>{market.name}</h2><div className="price-line"><strong className="numeric">{hovered ? number(hovered.value, isYield(market) ? 4 : 2) + (isYield(market) ? '%' : '') : priceText(market)}</strong><PriceChange market={market} point={hovered}/><small>{hovered?.date ?? last(market).date}</small></div></div><div className="measure-label">{isYield(market) ? '到期收益率' : '收盘价'}<br/><span>{unitText(market)} · 日线</span></div></div>
}

function RangeBar({ range, setRange }: { range: ChartRange; setRange: (range: ChartRange) => void }) {
  return <div className="range-bar">
    <span>历史走势</span>
    <div>{ranges.map(([label, value]) => <button key={value} className={range.days === value ? 'active' : ''} onClick={() => setRange({ days: value })}>{label}</button>)}
      <button title="恢复最新时间范围和自动价格比例" onClick={() => setRange({ days: range.days })}><Icon name="reset" size={13}/> 复位</button>
    </div>
  </div>
}

type PriceChartProps = {
  range: ChartRange
  setRange: (range: ChartRange) => void
  token: string
  onSessionExpired: () => void
  onSelectDate: (date: string) => void
  onBatchChanged: () => void
}

function SelectedPriceChart({ summary, ...props }: PriceChartProps & { summary: MarketSummary }) {
  const { token, onSessionExpired, onBatchChanged } = props
  const [market, setMarket] = useState(() => cachedMarket(summary, token))
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    loadMarket(summary, token).then(next => {
      if (controller.signal.aborted) return
      if (next.points.length === 0) setError('当前批次没有可用的行情观测')
      else setMarket(next)
    }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else if (error instanceof ApiError && error.status === 409) onBatchChanged()
      else setError(error instanceof Error ? error.message : '行情查询失败')
    })
    return () => controller.abort()
  }, [summary, token, onSessionExpired, onBatchChanged, attempt])
  if (error) return <section className="market-panel event-empty">{error}<button className="retry-button" onClick={() => setAttempt(value => value + 1)}>重试</button></section>
  if (!market) return <section className="market-panel event-empty"><LoadingText>正在读取 {summary.name} 日线…</LoadingText></section>
  return <PriceChartPanel initialMarket={market} {...props}/>
}

function PriceChartPanel({ initialMarket, range, setRange, token, onSessionExpired, onSelectDate, onBatchChanged }: PriceChartProps & { initialMarket: Market }) {
  const [market, setMarket] = useState(initialMarket)
  const [hovered, setHovered] = useState<Point>()
  const [source, setSource] = useState<Point>()
  const [location, setLocation] = useState<SourceLocation>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const currentMarket = useRef(market)
  const pending = useRef<AbortController>()
  const failure = useRef(false)
  useEffect(() => () => {
    pending.current?.abort()
    pending.current = undefined
  }, [])

  async function loadEarlier() {
    if (pending.current || failure.current || currentMarket.current.loadedFrom <= currentMarket.current.startDate) return
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    try {
      const next = await loadEarlierMarket(currentMarket.current, token, controller.signal)
      if (controller.signal.aborted) return
      currentMarket.current = next
      setMarket(next)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else if (error instanceof ApiError && error.status === 409) onBatchChanged()
      else {
        failure.current = true
        setError(error instanceof Error ? error.message : '更早行情查询失败')
      }
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        setLoading(false)
      }
    }
  }

  const sourcePoint = source ?? last(market)
  return <section className="market-panel chart-panel">
    <PriceHeader market={market} hovered={hovered}/>
    <RangeBar range={range} setRange={next => { setHovered(undefined); setRange(next) }}/>
    <MarketChart market={market} range={range} onHover={setHovered} onNearStart={loadEarlier} onSelect={point => {
      setSource(point)
      onSelectDate(point.date)
    }}/>
    <div className="chart-history-status" aria-live="polite">
      {loading ? <LoadingText>正在加载更早行情…</LoadingText> : error ? <>{error}<button onClick={() => { failure.current = false; setError(''); void loadEarlier() }}>重试</button></> : market.loadedFrom <= market.startDate ? `已加载全部历史 · ${market.points[0].date}` : `已加载至 ${market.points[0].date} · 向更早日期拖动或缩小时间轴查看更多`}
    </div>
    <div className="chart-footer">
      <span>{market.code} · DWD 日行情 · 点击图中日期查看日历</span>
      {sourcePoint.sourceFileId && <button className="source-link" onClick={() => setLocation({ sourceId: sourcePoint.sourceFileId, row: sourcePoint.sourceLine, label: `${market.name} · ${sourcePoint.date} · ${sourcePoint.value}`, batchId: market.batchId, dataset: 'dwd_asset_daily', lineageUrl: market.lineageUrl })}>源文件 · {sourcePoint.date} · 第 {sourcePoint.sourceLine} 行</button>}
      <Link to={lineagePath('dwd_asset_daily')}>查看数据血缘 <Icon name="right" size={13}/></Link>
    </div>
    <SourceDrawer location={location} onClose={() => setLocation(undefined)} token={token} onSessionExpired={onSessionExpired}/>
  </section>
}

function Sparkline({ market }: { market: MarketSummary }) {
  const id = useId()
  const values = market.points.slice(-35).map(point => point.value)
  const low = Math.min(...values), high = Math.max(...values)
  const path = values.map((value, index) => {
    const x = 3 + index / Math.max(1, values.length - 1) * 144
    const y = 39 - (value - low) / (high - low || 1) * 36
    return `${index === 0 ? 'M' : 'L'}${x},${y}`
  }).join(' ')
  return <svg className={`sparkline ${changeClass(dailyChange(market))}`} viewBox="0 0 150 42" preserveAspectRatio="none" role="img" aria-label={`${market.name}近35个观测日走势`}>
    <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
      <stop offset="0%" stopColor="currentColor" stopOpacity=".21"/>
      <stop offset="100%" stopColor="currentColor" stopOpacity="0"/>
    </linearGradient></defs>
    <path d={`${path} L${values.length > 1 ? 147 : 3},42 L3,42 Z`} fill={`url(#${id})`}/>
    <path d={path} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
  </svg>
}


function FavoriteAssets({ markets, selected, select, pageSize, page, setPage }: {
  markets: MarketSummary[]
  selected: MarketSummary
  select: (market: MarketSummary) => void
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
          <button aria-label="上一页收藏资产" disabled={page === 0} onClick={() => setPage(page - 1)}><Icon name="left" size={16}/></button>
          <span aria-live="polite">{page + 1} / {pageCount}</span>
          <button aria-label="下一页收藏资产" disabled={page === pageCount - 1} onClick={() => setPage(page + 1)}><Icon name="right" size={16}/></button>
        </div>}
      </div>
    </div>
    {visible.length === 0 ? <div className="market-panel favorites-empty">点击观察列表中的 <Icon name="star" size={14}/> 收藏资产</div> : <div className="overview-grid">
      {visible.map(market => <button
        className={`market-panel overview-card ${market.code === selected.code ? 'selected' : ''}`}
        key={market.code}
        aria-pressed={market.code === selected.code}
        onClick={() => select(market)}
      >
        <span><span className="overview-name"><AssetBadge market={market}/><span title={market.name}>{market.name}</span></span><small>{market.category}</small></span>
        <strong className="numeric">{priceText(market)}</strong>
        <div>
          <PriceChange market={market}/>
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
      <button role="tab" aria-selected={tab === 'prices' && !calendarOnly} onClick={() => setTab('prices')}><Icon name="chart" size={16}/>资产行情</button>
      <button role="tab" aria-selected={tab === 'indicators'} onClick={() => setTab('indicators')}><Icon name="heart" size={16}/>指标观测</button>
      <button role="tab" aria-selected={calendarOnly} onClick={() => setParams({ tab: 'calendar' })}><Icon name="calendar" size={16}/>经济日历</button>
    </div>
    <Suspense fallback={<div className="market-panel event-empty"><LoadingText>正在加载行情指标…</LoadingText></div>}>
      {calendarOnly ? <CalendarHistory token={token} onSessionExpired={onSessionExpired}/> : tab === 'prices' ? <PriceHistory token={token} onSessionExpired={onSessionExpired}/> : <IndicatorHistory token={token} onSessionExpired={onSessionExpired}/>}
    </Suspense>
  </div>
}

function CalendarHistory({ token, onSessionExpired }: { token: string; onSessionExpired: () => void }) {
  const [date, setDate] = useState('')
  return <EconomicCalendar date={date} setDate={setDate} token={token} onSessionExpired={onSessionExpired}/>
}

function PriceHistory({ token, onSessionExpired }: { token: string; onSessionExpired: () => void }) {
  const [markets, setMarkets] = useState(() => sortMarkets(cachedMarkets(token) ?? []))
  const [params] = useSearchParams()
  const requestedDate = params.get('date') ?? ''
  const [selectedCode, setSelectedCode] = useState(params.get('asset') || defaultMarketCode)
  const [range, setRange] = useState<ChartRange>({ days: 180 })
  const [calendarDate, setCalendarDate] = useState(() => /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && Number.isFinite(Date.parse(requestedDate)) && new Date(requestedDate).toISOString().slice(0,10) === requestedDate ? requestedDate : '')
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
    loadMarkets(token).then(items => {
      if (controller.signal.aborted) return
      setMarkets(sortMarkets(items))
      if (items.length === 0) setError('当前批次没有可用的行情观测')
    }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setError(error instanceof Error ? error.message : '行情查询失败')
    })
    return () => controller.abort()
  }, [token, onSessionExpired, attempt])
  const refreshMarkets = useCallback(() => {
    clearMarketCache()
    setMarkets([])
    setCalendarDate('')
    setAttempt(value => value + 1)
  }, [])
  const selected = markets.find(market => market.code === selectedCode) ?? markets[0]
  const favorites = favoriteCodes.flatMap(code => {
    const market = markets.find(item => item.code === code)
    return market ? [market] : []
  })
  const page = Math.min(favoritePage, Math.max(0, Math.ceil(favorites.length / pageSize) - 1))
  const toggleFavorite = (market: MarketSummary) => {
    if (favoriteCodes.includes(market.code)) {
      setFavoriteCodes(favoriteCodes.filter(code => code !== market.code))
      setFavoritePage(Math.min(page, Math.max(0, Math.ceil((favorites.length - 1) / pageSize) - 1)))
    } else {
      setFavoriteCodes([...favoriteCodes, market.code])
      setFavoritePage(Math.floor(favorites.length / pageSize))
    }
  }
  const select = (market: MarketSummary) => {
    setSelectedCode(market.code)
    setCalendarDate(last(market).date)
    const index = favorites.findIndex(item => item.code === market.code)
    if (index !== -1) setFavoritePage(Math.floor(index / pageSize))
  }
  return <div>
    <div className="price-status"><span className="data-status"><i/> 历史数据 · {selected ? last(selected).date : error ? '查询失败' : <LoadingText>加载中</LoadingText>}</span></div>
    {error ? <div className="market-panel event-empty">行情查询失败 · {error}<button className="retry-button" onClick={() => setAttempt(attempt + 1)}>重试</button></div> : !selected ? <div className="market-panel event-empty"><LoadingText>正在读取历史行情…</LoadingText></div> : <>
      <FavoriteAssets markets={favorites} selected={selected} select={select} pageSize={pageSize} page={page} setPage={setFavoritePage}/>
      <div className="terminal-layout">
        <SelectedPriceChart key={`${selected.batchId}:${selected.assetId}`} summary={selected} range={range} setRange={setRange} token={token} onSessionExpired={onSessionExpired} onSelectDate={setCalendarDate} onBatchChanged={refreshMarkets}/>
        <aside className="terminal-side">
          <Watchlist markets={markets} selected={selected} select={select} favoriteCodes={favoriteCodes} toggleFavorite={toggleFavorite}/>
        </aside>
      </div>
      <Suspense fallback={<div className="market-panel event-empty"><LoadingText>正在加载经济日历…</LoadingText></div>}>
        <EconomicCalendar date={calendarDate || last(selected).date} setDate={setCalendarDate} token={token} onSessionExpired={onSessionExpired}/>
        <div className="market-content-link">
          <Link to={`/content?${new URLSearchParams({ assetId: selected.assetId, assetName: selected.name, from: calendarDate || last(selected).date, through: calendarDate || last(selected).date })}`} className="source-link">查看{selected.name}当日资讯 <Icon name="arrow" size={14}/></Link>
        </div>
      </Suspense>
    </>}
  </div>
}
