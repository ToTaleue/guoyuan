// Disposable visual prototype based on the locally running OpenMetadata 2.1.1 AI mode.
import { useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './prototype.css'

const icons = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z',
  chart: 'M3 3v17h18M6 15l5-5 4 3 6-7',
  compass: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM16 8l-2.5 5.5L8 16l2.5-5.5L16 8Z',
  lineage: 'M8 12h5m0-7v14m0-14h3m-3 7h3m-3 7h3M5 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM19 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM19 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  database: 'M4 6c0-2 3.6-3.5 8-3.5s8 1.5 8 3.5-3.6 3.5-8 3.5S4 8 4 6Zm0 0v12c0 2 3.6 3.5 8 3.5s8-1.5 8-3.5V6M4 12c0 2 3.6 3.5 8 3.5s8-1.5 8-3.5',
  table: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm-1 6h18M9 9v12M3 15h18',
  inbox: 'M5 3h14l3 12v5H2v-5L5 3Zm-3 12h6l2 3h4l2-3h6',
  globe: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM2 12h20M12 2c-5 5-5 15 0 20 5-5 5-15 0-20Z',
  user: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2',
  help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM9 9a3 3 0 1 1 4 2.8c-1 .5-1 1.2-1 2.2m0 3h.01',
  settings: 'M10 2h4l1 3 3 1 3 3-1 3 1 3-3 3-3 1-1 3h-4l-1-3-3-1-3-3 1-3-1-3 3-3 3-1 1-3Zm2 14a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11ZM18 2v4m-2-2h4m-4 5h4',
  exit: 'M10 3h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-8M3 12h12m-4-4 4 4-4 4',
  languages: 'M3 5h12M9 2v3m4 0c-1 6-5 10-10 12m3-8c2 3 5 6 9 8m0 4 4-10 4 10m-7-3h6',
  right: 'm9 6 6 6-6 6', up: 'm6 15 6-6 6 6', down: 'm6 9 6 6 6-6', both: 'm8 8 4-4 4 4m-8 8 4 4 4-4',
  panel: 'M4 3h16v18H4zM9 3v18', grid: 'M3 4h8v16H3zM13 4h8v16h-8z', list: 'M4 3h16v7H4zM4 14h16v7H4z',
  calendar: 'M4 5h16a1 1 0 0 1 1 1v14H3V6a1 1 0 0 1 1-1Zm3-3v6m10-6v6M3 10h18',
  layers: 'm12 2 10 5-10 5L2 7l10-5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  check: 'M8 4H5v17h14V4h-3M9 2h6v5H9zM8 13l3 3 5-6',
  heart: 'M3 12h4l2-4 4 8 2-4h4M4 8C4 3 10 2 12 6c3-4 9-3 9 2 0 5-5 9-9 13l-5-5',
  search: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 6 6',
  arrow: 'M5 19 19 5M8 5h11v11', star: 'm12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z',
  close: 'm6 6 12 12M6 18 18 6', spark: 'm12 2 2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5Z',
} as const

type IconName = keyof typeof icons
function Icon({ name, size = 19, filled = false }: { name: IconName; size?: number; filled?: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]}/></svg>
}

const assets = [
  { name: '日行情', table: 'dwd_asset_daily', type: 'ClickHouse', dimension: 'dim_asset', source: '行情 CSV 与代码对照', description: '资产收盘价及收益率日频观测' },
  { name: '指标观测', table: 'dwd_indicator_value', type: 'ClickHouse', dimension: 'dim_indicator', source: '指标工作簿', description: '宏观经济与商品期货指标序列' },
  { name: '经济日历', table: 'dwd_calendar_release', type: 'ClickHouse', dimension: 'dim_indicator_definition', source: '经济日历工作簿', description: '经济指标发布值及历史事件' },
]
const pages = [{ name: '主页', icon: 'home' }, { name: '行情指标', icon: 'chart' }, { name: '数据目录', icon: 'compass' }, { name: '数据血缘', icon: 'lineage' }] as const
const markets = [
  { name: '沪深300', code: '000300.SH', category: '股票指数', price: '4,285.64', change: '+0.68%', seed: 3 },
  { name: '标普500', code: 'SPX.GI', category: '股票指数', price: '6,078.32', change: '+0.42%', seed: 8 },
  { name: '纳斯达克100', code: 'NDX.GI', category: '股票指数', price: '21,622.14', change: '-0.24%', seed: 11 },
  { name: '恒生指数', code: 'HSI.HI', category: '股票指数', price: '24,812.50', change: '+1.12%', seed: 16 },
  { name: 'COMEX黄金期货', code: 'GC', category: '商品', price: '3,182.70', change: '+0.36%', seed: 21 },
  { name: 'Brent原油', code: 'BRENT', category: '商品', price: '72.81', change: '-0.61%', seed: 24 },
  { name: '美元指数DXY', code: 'DXY', category: '外汇', price: '100.24', change: '-0.18%', seed: 28 },
  { name: '比特币BTC', code: 'BTC', category: '数字资产', price: '98,532.14', change: '+1.43%', seed: 32 },
]
type PreviewMarket = typeof markets[number]
const defaultFavorites = markets.slice(0, 4).map(market => market.code)


function Topic({ title, summary, icon, children, action, onAction, open, onToggle }: { title: string; summary: string; icon: IconName; children: ReactNode; action: string; onAction: () => void; open: boolean; onToggle: () => void }) {
  return <section className="topic card"><button className="topic-title" onClick={onToggle} aria-expanded={open}><span className={'icon-tile ' + (icon === 'heart' ? 'red' : '')}><Icon name={icon} size={21}/></span><span><strong>{title}</strong><small>{summary}</small></span><span className="grow"/><Icon name={open ? 'up' : 'down'} size={16}/></button>{open && <><div className="topic-body">{children}</div><footer><button className="link" onClick={onAction}>{action}</button></footer></>}</section>
}

function Home({ navigate }: { navigate: (page: string) => void }) {
  const [expanded, setExpanded] = useState([true, true, true, true])
  const [grid, setGrid] = useState(true)
  const toggle = (index: number) => setExpanded(old => old.map((value, i) => i === index ? !value : value))
  const items = [
    { title: '市场概览', summary: '覆盖股票、商品、外汇、债券等 39 项资产', icon: 'chart' as const, action: '打开行情指标', page: '行情指标', content: <><div className="metrics"><span className="tag green"><i/> 3 项上涨</span><span className="tag red"><i/> 1 项下跌</span></div>{markets.slice(0, 3).map(market => <div className="data-row" key={market.code}><span className="connector"><Icon name="chart"/></span><span><b>{market.name}</b><small>{market.code}</small></span><span className="grow"/><span className="right-align"><b>{market.price}</b><small className={market.change.startsWith('+') ? 'positive' : 'negative'}>{market.change}</small></span></div>)}</> },
    { title: '您的数据资产', summary: '3 个连接器中共 14 个资产', icon: 'database' as const, action: '打开数据目录', page: '数据目录', content: <><div className="spread"><div><small>按连接器划分的数据资产</small><h2>14</h2></div><select aria-label="资产统计时间"><option>最近 7 天</option><option>最近 30 天</option></select></div><div className="stack-bar"><i style={{flex:5}}/><i style={{flex:5}}/><i style={{flex:4}}/></div><small>按连接器</small><div className="legend"><span><i/> ClickHouse <b>5</b></span><span><i/> MySQL <b>5</b></span><span><i/> SeaweedFS <b>4</b></span></div></> },
    { title: '数据血缘', summary: '3 组历史数据支持原件回查', icon: 'layers' as const, action: '打开数据血缘', page: '数据血缘', content: <>{assets.map(asset => <div className="data-row" key={asset.table}><span className="connector"><Icon name="table"/></span><span><b>{asset.name}</b><small>{asset.table}</small></span><span className="grow"/><span className="tag green"><i/>已登记</span></div>)}</> },
    { title: '经济日历', summary: '查看重要经济指标及市场事件', icon: 'calendar' as const, action: '打开历史事件', page: '行情指标', content: <div className="empty"><span className="icon-tile"><Icon name="calendar" size={26}/></span><strong>选择资产查看事件</strong><small>在历史行情中查看对应日期的经济事件</small></div> },
  ]
  return <><div className="page-heading"><div><h1>市场与数据概览</h1><p>查看市场行情、数据资产和近期事件。</p></div><div className="toolbar"><button className="outline" onClick={() => setExpanded(expanded.map(() => !expanded.some(Boolean)))}><Icon name="both" size={16}/>{expanded.some(Boolean) ? '全部折叠' : '全部展开'}</button><div className="segmented"><button aria-label="列表" className={!grid ? 'selected' : ''} onClick={() => setGrid(false)}><Icon name="list" size={17}/></button><button aria-label="网格" className={grid ? 'selected' : ''} onClick={() => setGrid(true)}><Icon name="grid" size={17}/></button></div></div></div><div className={'topics ' + (!grid ? 'list-view' : '')}>{items.map((item, index) => <Topic key={item.title} {...item} open={expanded[index]} onToggle={() => toggle(index)} onAction={() => navigate(item.page)}>{item.content}</Topic>)}</div></>
}

function Sparkline({ market }: { market: PreviewMarket }) {
  const rising = market.change.startsWith('+')
  const points = Array.from({ length: 35 }, (_, index) => {
    const trend = rising ? 29 - index * .55 : 8 + index * .55
    const variation = Math.sin(index * .65 + market.seed) * 5 + Math.sin(index * 1.9) * 3
    return `${index / 34 * 132},${trend + variation}`
  }).join(' ')
  return <svg className="asset-sparkline" viewBox="0 0 132 40" role="img" aria-label={`${market.name}近期示例走势`}>
    <polyline points={points} fill="none" stroke={rising ? 'var(--green)' : 'var(--red)'} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
}

function History({ favorites, setFavorites }: { favorites: string[]; setFavorites: (codes: string[]) => void }) {
  const [selected, setSelected] = useState(markets[0])
  const [range, setRange] = useState('3M')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('全部')
  const [pageSize, setPageSize] = useState(() => window.matchMedia('(min-width: 1600px) and (min-height: 950px)').matches ? 8 : 4)
  const [favoritePage, setFavoritePage] = useState(0)
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1600px) and (min-height: 950px)')
    const resize = () => {
      setPageSize(media.matches ? 8 : 4)
      setFavoritePage(0)
    }
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [])
  const favoriteMarkets = favorites.flatMap(code => markets.filter(market => market.code === code))
  const pageCount = Math.max(1, Math.ceil(favoriteMarkets.length / pageSize))
  const page = Math.min(favoritePage, pageCount - 1)
  const visibleFavorites = favoriteMarkets.slice(page * pageSize, (page + 1) * pageSize)
  const selectMarket = (market: PreviewMarket) => {
    setSelected(market)
    const index = favorites.indexOf(market.code)
    if (index >= 0) setFavoritePage(Math.floor(index / pageSize))
  }
  const toggleFavorite = (market: PreviewMarket) => {
    if (favorites.includes(market.code)) {
      setFavorites(favorites.filter(code => code !== market.code))
      setFavoritePage(Math.min(page, Math.max(0, Math.ceil((favorites.length - 1) / pageSize) - 1)))
    } else {
      setFavorites([...favorites, market.code])
      setFavoritePage(Math.floor(favorites.length / pageSize))
    }
  }
  const count = range === '1M' ? 30 : range === '3M' ? 70 : range === '6M' ? 110 : 150
  const points = Array.from({ length: count }, (_, index) => `${index / (count - 1) * 700},${155 - index / (count - 1) * 65 + Math.sin(index * .4 + selected.seed) * 19 + Math.sin(index * 1.7) * 8}`).join(' ')
  const shownMarkets = markets.filter(market => (category === '全部' || market.category === category) && `${market.name} ${market.code}`.toLowerCase().includes(query.toLowerCase()))
  const categories = ['全部', ...new Set(markets.map(market => market.category))]
  return <>
    <div className="page-heading">
      <div><h1>行情指标</h1><p>查询资产历史走势，并关联经济日历和指标观测。</p></div>
      <span className="tag">演示数据</span>
    </div>
    <section className="favorite-assets" aria-label="重点资产">
      <div className="favorite-heading">
        <h2>重点资产</h2>
        <div className="favorite-pagination">
          <small>{favorites.length} 个收藏</small>
          {pageCount > 1 && <>
            <button className="outline" aria-label="上一页重点资产" disabled={page === 0} onClick={() => setFavoritePage(page - 1)}>‹</button>
            <small>{page + 1} / {pageCount}</small>
            <button className="outline" aria-label="下一页重点资产" disabled={page === pageCount - 1} onClick={() => setFavoritePage(page + 1)}>›</button>
          </>}
        </div>
      </div>
      {visibleFavorites.length ? <div className="favorite-grid">
        {visibleFavorites.map(market => <button className={'card favorite-card ' + (selected === market ? 'active' : '')} key={market.code} aria-pressed={selected === market} onClick={() => selectMarket(market)}>
          <span className="favorite-name"><b>{market.name}</b><small>{market.category}</small></span>
          <strong>{market.price}</strong>
          <span className="favorite-trend"><b className={market.change[0] === '+' ? 'positive' : 'negative'}>{market.change}</b><Sparkline market={market}/></span>
        </button>)}
      </div> : <div className="card favorite-empty">点击观察列表中的星标收藏资产。</div>}
    </section>
    <div className="history-layout">
      <section className="card chart-card">
        <div className="section-heading">
          <div><b>{selected.name}</b><small>{selected.code} · 日线</small></div>
          <div className="segmented range">{['1M', '3M', '6M', '1Y'].map(value => <button key={value} className={range === value ? 'selected' : ''} onClick={() => setRange(value)}>{value}</button>)}</div>
        </div>
        <div className="chart-content">
          <div className="price">{selected.price} <span className={selected.change[0] === '+' ? 'positive' : 'negative'}>{selected.change}</span></div>
          <svg className="plot" viewBox="0 0 760 250" role="img" aria-label="示例价格走势">
            <defs><linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop stopColor="#316ddd" stopOpacity=".14"/><stop offset="1" stopColor="#316ddd" stopOpacity="0"/></linearGradient></defs>
            {[30, 75, 120, 165, 210].map((y, i) => <g key={y}><line x1="0" x2="700" y1={y} y2={y} stroke="var(--border)"/><text x="710" y={y+4} fill="var(--muted)" fontSize="11">{(Number(selected.price.replace(',','')) * (1.08 - i*.035)).toFixed(0)}</text></g>)}
            <polygon points={`0,210 ${points} 700,210`} fill="url(#area)"/>
            <polyline points={points} fill="none" stroke="#316ddd" strokeWidth="2"/>
            {['09-01','09-22','10-13','11-03','11-24','12-15'].map((date, i) => <text key={date} x={i*136} y="235" fontSize="11" fill="var(--muted)">{date}</text>)}
          </svg>
        </div>
      </section>
      <section className="card watchlist">
        <div className="section-heading"><b>观察列表</b><small>{markets.length} 个资产</small></div>
        <div className="watch-filters">
          <div className="search"><Icon name="search" size={16}/><input placeholder="搜索资产" value={query} onChange={event => setQuery(event.target.value)}/></div>
          <select aria-label="资产类别" value={category} onChange={event => setCategory(event.target.value)}>{categories.map(value => <option key={value}>{value}</option>)}</select>
        </div>
        <div className="watch-rows">
          {shownMarkets.map(market => <div className={'watch-row ' + (selected === market ? 'active' : '')} key={market.code}>
            <button type="button" className={'star ' + (favorites.includes(market.code) ? 'favorited' : '')} aria-label={`${favorites.includes(market.code) ? '取消收藏' : '收藏'}${market.name}`} aria-pressed={favorites.includes(market.code)} onClick={() => toggleFavorite(market)}><Icon name="star" size={16} filled={favorites.includes(market.code)}/></button>
            <button className="watch-asset" onClick={() => selectMarket(market)}>
              <span><b>{market.name}</b><small>{market.code}</small></span>
              <span className="right-align"><b>{market.price}</b><small className={market.change[0] === '+' ? 'positive' : 'negative'}>{market.change}</small></span>
            </button>
          </div>)}
          {shownMarkets.length === 0 && <div className="favorite-empty">没有匹配的资产</div>}
        </div>
      </section>
    </div>
    <section className="card event-table">
      <div className="section-heading"><b>经济日历</b><span className="tag">示例</span></div>
      <table><thead><tr><th>日期</th><th>地区</th><th>事件</th><th>实际值</th><th>前值</th></tr></thead>
        <tbody>{[['12-16','美国','消费者价格指数','2.7%','2.8%'],['12-17','美国','联邦基金利率','4.25%','4.50%'],['12-18','日本','央行利率决议','0.50%','0.50%']].map(row => <tr key={row[0]}>{row.map((cell,i) => <td key={i}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </section>
  </>
}

function Catalog({ navigate }: { navigate: (page: string) => void }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('全部')
  const records = assets.flatMap(asset => [{ name: asset.table, description: asset.description, type: 'ClickHouse', layer: 'DWD' }, { name: asset.dimension, description: `${asset.name}字典`, type: 'MySQL', layer: 'DIM' }])
  const shown = records.filter(row => (filter === '全部' || filter === row.type) && `${row.name} ${row.description}`.toLowerCase().includes(query.toLowerCase()))
  return <><div className="page-heading"><div><h1>数据目录</h1><p>探索已登记的数据表、字典及原始数据来源。</p></div></div><section className="card catalog"><div className="section-heading"><div className="search wide"><Icon name="search" size={17}/><input placeholder="搜索数据资产" value={query} onChange={e => setQuery(e.target.value)}/></div><select value={filter} onChange={e => setFilter(e.target.value)}><option>全部</option><option>ClickHouse</option><option>MySQL</option></select></div><table><thead><tr><th>名称</th><th>描述</th><th>连接器</th><th>数据分层</th><th>血缘</th></tr></thead><tbody>{shown.map(row => <tr key={row.name}><td><span className="table-name"><Icon name="table"/>{row.name}</span></td><td>{row.description}</td><td>{row.type}</td><td><span className="tag">{row.layer}</span></td><td><button className="link" onClick={() => navigate('数据血缘')}>查看 <Icon name="arrow" size={14}/></button></td></tr>)}</tbody></table><footer className="table-footer">共 {shown.length} 项数据表</footer></section></>
}

function Lineage() {
  const [selected, setSelected] = useState(assets[0])
  return <><div className="page-heading"><div><h1>数据血缘</h1><p>查看历史明细与来源文件、维度字典之间的关系。</p></div><a className="outline" href="http://127.0.0.1:8585" target="_blank" rel="noreferrer">OpenMetadata <Icon name="arrow" size={16}/></a></div><div className="tabs">{assets.map(asset => <button className={asset === selected ? 'active' : ''} key={asset.table} onClick={() => setSelected(asset)}>{asset.name}</button>)}</div><section className="card lineage"><div className="section-heading"><div><b>{selected.table}</b><small>guoyuan_clickhouse.default.guoyuan_data</small></div><span className="tag">3 条关系</span></div><div className="graph"><div className="node"><small>ODS · SeaweedFS</small><b><Icon name="database"/>{selected.source}</b></div><span className="edge">→</span><div className="node"><small>MySQL · 字典</small><b><Icon name="table"/>{selected.dimension}</b></div><span className="edge">→</span><div className="node target"><small>DWD · ClickHouse</small><b><Icon name="table"/>{selected.table}</b></div></div><footer className="table-footer"><a className="link" href={`http://127.0.0.1:8585/table/guoyuan_clickhouse.default.guoyuan_data.${selected.table}/lineage`} target="_blank" rel="noreferrer">打开完整血缘 <Icon name="arrow" size={14}/></a></footer></section></>
}

function App() {
  const [page, setPage] = useState('主页')
  const [favorites, setFavorites] = useState(defaultFavorites)
  const [collapsed, setCollapsed] = useState(false)
  const [menu, setMenu] = useState('')
  const [dark, setDark] = useState(false)
  const [domain, setDomain] = useState('全部域')
  const navigate = (next: string) => { setPage(next); setMenu('') }
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light' }, [dark])
  useEffect(() => { const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu('') }; window.addEventListener('keydown', close); return () => window.removeEventListener('keydown', close) }, [])
  return <div className={'shell ' + (collapsed ? 'collapsed' : '')}>
    <aside className="sidebar"><div className="brand-row"><button className="brand" onClick={() => navigate('主页')}><span className="brand-mark"><Icon name="layers" size={29}/></span><span className="brand-text">果园 <small>Guoyuan</small></span></button><button className="icon-button collapse-button" title={collapsed ? '展开' : '折叠'} onClick={() => setCollapsed(!collapsed)}><Icon name="panel" size={17}/></button></div>
      <nav>{pages.map(item => <button key={item.name} title={item.name} className={'nav-item ' + (page === item.name ? 'active' : '')} onClick={() => navigate(item.name)}><Icon name={item.icon} filled={item.icon === 'home' && page === item.name}/><span>{item.name}</span></button>)}</nav>
      <div className="account-card card"><div className="account-row"><button className="account" aria-expanded={menu === 'account'} onClick={() => setMenu(menu === 'account' ? '' : 'account')}><span className="avatar">A</span><span className="account-name"><b>admin</b><small><Icon name="globe" size={13}/>{domain}</small></span><Icon name="both" size={15}/></button><button title="收件箱" className="inbox outline" onClick={() => setMenu(menu === 'inbox' ? '' : 'inbox')}><Icon name="inbox"/></button></div><button className="mode" onClick={() => setMenu(menu === 'mode' ? '' : 'mode')}><span className="mode-icon"><Icon name="layers" size={23}/></span><span>AI 模式</span><span className="grow"/><Icon name="right" size={16}/></button></div>
      {menu && <><div className="dismiss" onClick={() => setMenu('')}/><div className="account-popover card" role="dialog" aria-label={menu === 'account' ? '账户菜单' : '账户选项'}>{menu === 'account' ? <><div className="profile"><span className="avatar large">A</span><span><b>admin</b><small>管理员（超级用户）</small></span><span className="grow"/><Icon name="arrow" size={15}/></div><div className="menu-group"><button className="menu-row" onClick={() => setMenu('domain')}><span className="menu-icon"><Icon name="globe"/></span><span><small>域范围</small><b>{domain}</b></span><span className="grow"/><Icon name="right" size={16}/></button><button className="menu-row" onClick={() => setMenu('role')}><span className="menu-icon"><Icon name="user"/></span><span><small>当前角色</small><b>默认</b></span><span className="grow"/><Icon name="right" size={16}/></button></div><div className="menu-group"><button className="menu-row" onClick={() => navigate('数据目录')}><Icon name="database"/>我的数据和关注</button><button className="menu-row" onClick={() => setMenu('help')}><Icon name="help"/>帮助<span className="grow"/><Icon name="right" size={16}/></button><button className="menu-row" onClick={() => setMenu('language')}><Icon name="languages"/>语言<span className="grow"/>简体中文<Icon name="right" size={16}/></button><button className="menu-row" onClick={() => setMenu('settings')}><Icon name="settings"/>设置</button><button className="menu-row" onClick={() => setMenu('appearance')}><Icon name="moon"/>外观<span className="grow"/>{dark ? '深色' : '浅色'}<Icon name="right" size={16}/></button><button className="menu-row negative" onClick={() => setMenu('logout')}><Icon name="exit"/>退出</button></div></> : <><div className="section-heading"><b>{{domain:'域范围',role:'当前角色',help:'帮助',language:'语言',settings:'设置',appearance:'外观',logout:'退出登录',inbox:'收件箱',mode:'界面模式'}[menu]}</b><button className="icon-button" onClick={() => setMenu('')} aria-label="关闭"><Icon name="close" size={16}/></button></div><div className="menu-group">{menu === 'appearance' ? ['浅色','深色'].map(value => <button className="menu-row" key={value} onClick={() => { setDark(value === '深色'); setMenu('account') }}><Icon name="moon"/>{value}{dark === (value === '深色') && ' ✓'}</button>) : menu === 'domain' ? ['全部域','市场数据','宏观经济'].map(value => <button key={value} className="menu-row" onClick={() => { setDomain(value); setMenu('account') }}>{value}{value === domain && ' ✓'}</button>) : menu === 'settings' ? <button className="menu-row" onClick={() => setMenu('appearance')}><Icon name="moon"/>外观设置</button> : <p className="menu-note">{{role:'默认',help:'果园市场状态监控 · 界面演示',language:'简体中文 ✓',logout:'当前为演示账户',inbox:'暂无新消息',mode:'AI 模式 ✓'}[menu]}</p>}</div></>}</div></>}
    </aside>
    <main className="workspace">{page === '主页' ? <Home navigate={navigate}/> : page === '行情指标' ? <History favorites={favorites} setFavorites={setFavorites}/> : page === '数据目录' ? <Catalog navigate={navigate}/> : <Lineage/>}</main>
  </div>
}

createRoot(document.getElementById('root')!).render(<App/>);
