import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ApiError } from './api'
import { datasetPath } from './page-data'
import { ResultsState, datasetNames, dimensionNames, useData, type Dataset } from './DatasetCatalog'
import { Icon, type IconName } from './WorkspaceIcon'
import { cachedMarkets, loadMarkets, sortMarkets, type MarketSummary } from './history/market-data'
import { AssetBadge } from './history/AssetBadge'
import { changeClass, dailyChange, isYield, last, priceText, signed, Sparkline } from './history/quote'
import { ComparisonChart } from './ComparisonChart'
import './home.css'

type Props = { isAdmin: boolean; token: string; onSessionExpired: () => void }
const datasetLinks: Record<string, [IconName, string]> = {
  dwd_asset_daily: ['chart', '/history'],
  dwd_indicator_value: ['layers', '/history?tab=indicators'],
  dwd_calendar_release: ['calendar', '/history?tab=calendar'],
}
const assetLink = (market: MarketSummary) => '/history?asset=' + encodeURIComponent(market.code)

function Coverage(props: Props) {
  const result = useData<Dataset[]>(datasetPath, props)
  return <section className="market-panel home-summary coverage">
    <header><h2>数据概况</h2><div>
      <Link to="/lineage">查看血缘</Link>
      <Link to="/catalog">数据目录与质量 <Icon name="right" size={14}/></Link>
    </div></header>
    <ResultsState {...result}/>
    {result.data?.length === 0 && <div className="event-empty">暂无已入库的数据</div>}
    <div className="coverage-grid">
      {result.data?.map(dataset => {
        const [icon, path] = datasetLinks[dataset.name] ?? ['database', '/catalog']
        const dim = dataset.targets.find(t => t.table.startsWith('dim_'))
        const fact = dataset.targets.find(t => t.table === dataset.name)
        return <Link key={dataset.name} to={path} className="coverage-item">
          <span className="coverage-icon"><Icon name={icon}/></span>
          <span><b>{datasetNames[dataset.name] ?? dataset.name}</b>
            {dim && <small>{dim.rowCount.toLocaleString('zh-CN')} 个{dimensionNames[dim.table] ?? '条目'}</small>}
          </span>
          <strong>{fact?.rowCount.toLocaleString('zh-CN') ?? '—'}<small> 条</small></strong>
          <Icon name="right" size={14}/>
        </Link>
      })}
    </div>
  </section>
}

function Quotes({ markets, date }: { markets: MarketSummary[]; date: string }) {
  return <section className="home-quotes" aria-label="重点行情">
    {markets.map(market => {
      const change = dailyChange(market)
      return <Link className="market-panel home-quote" key={market.code} to={assetLink(market)}>
        <span className="quote-title"><AssetBadge market={market}/><b>{market.name}</b><small>{market.code}</small></span>
        <div className="quote-values">
          <span><strong>{priceText(market)}</strong>
            <span className={changeClass(change)}>{change == null ? '—' : signed(change) + '%'}</span>
          </span>
          <Sparkline market={market}/>
        </div>
        {last(market).date !== date && <time>截至 {last(market).date}</time>}
      </Link>
    })}
  </section>
}

function Movers({ markets, date }: { markets: MarketSummary[]; date: string }) {
  const [gainers, setGainers] = useState(true)
  const quotes = markets.flatMap(market => {
    const value = dailyChange(market)
    return last(market).date === date && value !== null ? [{ market, value }] : []
  }).sort((a, b) => b.value - a.value)
  const up = quotes.filter(q => q.value > 0)
  const down = quotes.filter(q => q.value < 0).reverse()
  const neutral = quotes.length - up.length - down.length
  const shown = (gainers ? up : down).slice(0, 5)
  return <section className="market-panel home-movers">
    <header><h2>涨跌分布</h2><span>{date} · {quotes.length} 个价格标的</span></header>
    <div className="breadth">
      <div><b className="up">上涨 {up.length}</b><span>平盘 {neutral}</span><b className="down">下跌 {down.length}</b></div>
      <div className="breadth-bar" aria-hidden="true">
        <i style={{ flex: up.length }}/><i style={{ flex: neutral }}/><i style={{ flex: down.length }}/>
      </div>
    </div>
    <div className="mover-tabs">
      {[true, false].map(flag => <button key={String(flag)} aria-pressed={flag === gainers} onClick={() => setGainers(flag)}>
        {flag ? '涨幅榜' : '跌幅榜'}
      </button>)}
      <Link to="/history">全部行情 <Icon name="right" size={14}/></Link>
    </div>
    <ol>{shown.map(({ market, value }, index) => <li key={market.code}>
      <Link to={assetLink(market)}><span>{index + 1}</span><b title={market.name}>{market.name}</b>
        <span>{priceText(market)}</span><strong className={changeClass(value)}>{signed(value)}%</strong>
      </Link>
    </li>)}</ol>
    {!shown.length && <div className="event-empty">当日暂无{gainers ? '上涨' : '下跌'}标的</div>}
  </section>
}

export default function HomePage(props: Props) {
  const { token, onSessionExpired } = props
  const [markets, setMarkets] = useState(() => cachedMarkets(token))
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    loadMarkets(token).then(result => {
      if (active) setMarkets(result)
    }).catch(reason => {
      if (!active) return
      if (reason instanceof ApiError && reason.status === 401) onSessionExpired()
      else setError('行情暂时无法加载')
    })
    return () => { active = false }
  }, [token, onSessionExpired, attempt])
  const prices = sortMarkets((markets ?? []).filter(m => !isYield(m) && m.points.length > 0))
  const focus = prices.slice(0, 4)
  const date = prices.map(m => last(m).date).sort().at(-1)
  return <div className="market-page home-page">
    <header className="market-page-heading">
      <div><h1>市场概况</h1>{date && <span className="data-status"><i/>历史行情 · {date}</span>}</div>
      <nav>{import.meta.env.VITE_FEATURES_ENABLED === 'true' && <Link to="/regime">市场态势</Link>}<Link to="/history?tab=calendar"><Icon name="calendar" size={16}/>经济日历</Link></nav>
    </header>
    <ResultsState loading={!markets && !error} error={error} retry={() => { setError(''); setAttempt(n => n + 1) }}/>
    {markets && !date && <div className="market-panel event-empty">暂无价格行情</div>}
    {date && <>
      <Quotes markets={focus} date={date}/>
      <div className="home-center">
        <ComparisonChart markets={focus}/>
        <Movers markets={prices} date={date}/>
      </div>
    </>}
    {props.isAdmin && <Coverage {...props}/>}
  </div>
}
