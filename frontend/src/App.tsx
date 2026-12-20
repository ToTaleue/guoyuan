import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import {
  ArrowUpRight,
  Bell,
  CalendarDays,
  ChevronDown,
  Database,
  History,
  LoaderCircle,
  Menu,
  Search,
  Settings2,
  UserRound,
  X,
} from 'lucide-react'
import { loadGateway } from './gateway'
import { delta, initialWatch, price, quote, unit } from './market'
import type { Quote, Snapshot } from './market'
import { MarketChart } from './MarketChart'
import { Calendar, Heatmap, SearchAssets, Tickers, WatchList } from './Overview'
import { Alerts, findAlerts, Markets } from './Research'
import type { Rule } from './Research'
import './style.css'
import './secondary.css'

const offlineData = document.getElementById('snapshot')?.textContent
const logo = document.querySelector<HTMLLinkElement>('link[rel=icon]')?.href || '/mark.svg'
const Catalog = lazy(() => import('./Catalog').then((x) => ({ default: x.Catalog })))
const nav = [
  ['/history', '市场总览'],
  ['/markets', '行情中心'],
  ['/features', '特征分析'],
  ['/alerts', '风险预警'],
  ['/catalog', '数据目录'],
] as const
const sheets = {
  search: '搜索资产',
  watch: '管理自选',
  detail: '行情与来源',
  source: '数据连接',
  rules: '预警规则',
}
type Sheet = keyof typeof sheets
const Waves = memo(function Waves() {
  return (
    <svg className="waves" viewBox="0 0 1440 180" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="silk">
          <stop stopColor="#78bbff" stopOpacity="0" />
          <stop offset=".43" stopColor="#76bcfa" stopOpacity=".48" />
          <stop offset="1" stopColor="#5392e6" stopOpacity=".11" />
        </linearGradient>
        <linearGradient id="gold">
          <stop stopColor="#e9cd93" stopOpacity="0" />
          <stop offset=".49" stopColor="#e8cc96" stopOpacity=".65" />
          <stop offset="1" stopColor="#fbe3a6" stopOpacity=".13" />
        </linearGradient>
      </defs>
      <g fill="none" strokeWidth=".7">
        {Array.from({ length: 27 }, (_, i) => (
          <path
            key={i}
            stroke="url(#silk)"
            d={
              'M180 ' +
              (99 + i * 3) +
              ' C 475 ' +
              (207 - i * 4) +
              ' 660 ' +
              (-80 + i * 5) +
              ' 898 ' +
              (65 + i * 2) +
              ' S 1220 ' +
              (110 - i * 5) +
              ' 1510 ' +
              (-22 + i * 3)
            }
          />
        ))}
        {Array.from({ length: 12 }, (_, i) => (
          <path
            key={i}
            stroke="url(#gold)"
            d={
              'M390 ' +
              (119 + i * 3) +
              ' C 620 ' +
              (150 - i * 5) +
              ' 728 ' +
              (12 + i * 2) +
              ' 928 ' +
              (60 + i * 4) +
              ' S 1240 ' +
              (155 - i * 4) +
              ' 1510 ' +
              (-26 + i * 3)
            }
          />
        ))}
      </g>
    </svg>
  )
})

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className="modal"
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="modal-in">
        <div className="cap">
          <h2>{title}</h2>
          <button className="icon" aria-label="关闭窗口" onClick={close}>
            <X size={20} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

function Source({
  isGateway,
  change,
  local,
}: {
  isGateway: boolean
  change: (data: Snapshot, remote: boolean) => void
  local: Snapshot | null
}) {
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const abort = useRef<AbortController>()
  useEffect(() => () => abort.current?.abort(), [])
  async function connect(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const controller = new AbortController()
    abort.current = controller
    setPending('正在连接…')
    setError('')
    try {
      const assets = await loadGateway(
        String(form.get('name')),
        String(form.get('password')),
        controller.signal,
        (i, n) => setPending('正在获取行情 ' + i + ' / ' + n),
      )
      const asOf = assets
        .map((a) => a.series.at(-1)![0])
        .sort()
        .at(-1)!
      change({ assets, asOf, events: [], datasets: [], indicators: [], packageId: '', unmatched: 0 }, true)
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message)
    } finally {
      setPending('')
    }
  }
  if (offlineData)
    return (
      <div className="form">
        <div className="source-summary">
          <Database size={21} />
          <span>
            <b>离线历史快照</b>
            <small>
              {local?.assets.length} 项资产 · {local?.asOf}
            </small>
          </span>
        </div>
        <p>本页内含竞赛数据，仅供授权团队使用。请在开发服务器中连接项目网关。</p>
      </div>
    )
  return (
    <form className="form" onSubmit={connect}>
      <div className="source-summary">
        <Database size={21} />
        <span>
          <b>{isGateway ? '当前使用网关日线' : local ? '当前使用本地快照' : '尚未加载本地快照'}</b>
          <small>
            {isGateway
              ? '仅本次会话有效'
              : local
                ? local.assets.length + ' 项资产 · ' + local.asOf
                : '请先生成 market.json 或连接网关'}
          </small>
        </span>
        {isGateway && local && (
          <button type="button" className="link" onClick={() => change(local, false)}>
            切回本地
          </button>
        )}
      </div>
      <p>
        连接项目网关可读取最近一年日行情。账号由项目管理员提供，仅用于本次加载。网关模式不显示本地日历和数据目录。
      </p>
      <label>
        网关用户名
        <input required name="name" autoComplete="username" />
      </label>
      <label>
        密码
        <input required name="password" type="password" autoComplete="current-password" />
      </label>
      {error && (
        <span role="alert" className="up">
          {error}
        </span>
      )}
      <button className="primary" type="submit" disabled={!!pending}>
        {pending || '连接网关'}
      </button>
    </form>
  )
}

function QuoteInfo({ q }: { q: Quote }) {
  const { a } = q
  return (
    <>
      <div className="source-summary">
        <b>{a.name}</b>
        <span>{a.code}</span>
      </div>
      <dl className="record">
        {[
          ['观测日', q.date],
          [
            a.measure === 'yield' ? '国债收益率' : '收盘价',
            price(a, q.value) + (a.measure === 'yield' ? '' : ' ' + unit(a)),
          ],
          ['日变动', delta(a, q.change)],
          ['20日均线', price(a, q.mean)],
          ['交易日历', a.calendar || '—'],
          ['数据表', 'guoyuan_data.dwd_asset_daily'],
          ['来源', a.file || '行情网关'],
          ...(a.lines ? [['原始行号', String(a.lines[q.i])]] : []),
        ].map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {a.lineageUrl && (
        <a className="link" target="_blank" rel="noopener noreferrer" href={a.lineageUrl}>
          在 OpenMetadata 查看血缘
          <ArrowUpRight size={14} />
        </a>
      )}
    </>
  )
}

function cached<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem('guoyuan.' + key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
function persist(key: string, value: unknown) {
  try {
    localStorage.setItem('guoyuan.' + key, JSON.stringify(value))
  } catch {
    /* session state remains usable */
  }
}

export function App() {
  const [local, setLocal] = useState<Snapshot | null>(null)
  const [data, setData] = useState<Snapshot | null>(null)
  const [remote, setRemote] = useState(false)
  const [error, setError] = useState(false)
  const [code, setCode] = useState('000300.SH')
  const [time, setTime] = useState('')
  const [eventDate, setEventDate] = useState('')
  const [watch, setWatch] = useState(() => cached('watch', initialWatch))
  const [sheet, show] = useState<Sheet | null>(null)
  const [menu, showMenu] = useState(false)
  const [detail, inspect] = useState('')
  const [rule, setRule] = useState<Rule>(() => cached('rule', { price: 3, bond: 5 }))
  const path = useLocation().pathname
  const page = nav.find(([key]) => key === path) || nav[0]
  const go = useNavigate()
  const date = time || data?.asOf || ''
  const quotes = useMemo(
    () =>
      data?.assets.filter((a) => a.series.length && a.series[0][0] <= date).map((a) => quote(a, date)) || [],
    [data, date],
  )
  const q = quotes.find((x) => x.a.code === code) || quotes[0]
  const alerts = useMemo(() => findAlerts(quotes, date, rule), [quotes, date, rule])
  const todayCount = alerts.filter((e) => e.day === date).length
  const firstDay = useMemo(
    () =>
      data?.assets
        .map((a) => a.series[0][0])
        .sort()
        .at(-1),
    [data],
  )
  useEffect(() => {
    const controller = new AbortController()
    const request = offlineData
      ? Promise.resolve().then(() => JSON.parse(offlineData))
      : fetch('/data/market.json', { signal: controller.signal }).then((res) => {
          if (!res.ok) throw Error()
          return res.json()
        })
    request
      .then((d: Snapshot) => {
        if (controller.signal.aborted) return
        if (!d.assets?.length || !d.asOf || !d.datasets) throw Error()
        setData(d)
        setLocal(d)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && data && !sheet) {
        e.preventDefault()
        show('search')
      }
      if (e.key === 'Escape') showMenu(false)
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [data, sheet])
  useEffect(() => {
    document.title = page[1] + ' · 多资产市场状态监控'
    window.scrollTo(0, 0)
    showMenu(false)
  }, [page])
  function pick(c: string, day?: string) {
    if (day) chooseDate(day)
    setCode(c)
    show(null)
    if (page[0] !== '/history') go('/history')
    if (window.innerWidth < 850)
      requestAnimationFrame(() =>
        document.querySelector('.main-chart')?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
      )
  }
  function toggle(c: string) {
    const next = watch.includes(c) ? watch.filter((item) => item !== c) : [c, ...watch]
    setWatch(next)
    persist('watch', next)
  }
  function chooseDate(d: string) {
    if (!d || d < (firstDay || '') || d > (data?.asOf || '')) return
    setTime(d)
    setEventDate(d)
  }
  const regular = page[0] === '/history'
  return (
    <div className={'app ' + (regular ? 'home' : 'subpage')}>
      <div className="sky">
        <Waves />
      </div>
      <header className="header">
        <div className="frame header-in">
          <Link to="/history" className="brand" aria-label="多资产监控 · 返回市场总览">
            <img width="38" height="38" alt="" src={logo} />
            <div>
              多资产监控<small>MULTI-ASSET MONITOR</small>
            </div>
          </Link>
          <nav className={menu ? 'open' : ''} aria-label="主导航">
            {nav.map(([url, title]) => (
              <Link
                key={url}
                to={url}
                onClick={() => showMenu(false)}
                aria-current={page[0] === url ? 'page' : undefined}
              >
                {title}
              </Link>
            ))}
          </nav>
          <div className="actions">
            <button
              className="global-search"
              disabled={!data}
              aria-label="搜索资产"
              onClick={() => show('search')}
            >
              <Search size={16} />
              <span>搜索资产或代码</span>
              <kbd>Ctrl K</kbd>
            </button>
            <button
              className="bell icon"
              aria-label="查看预警"
              title={'所选日期有 ' + todayCount + ' 条预警'}
              onClick={() => go('/alerts')}
            >
              <Bell size={20} />
              {todayCount > 0 && <i />}
            </button>
            <span className="nav-split" />
            <button className="profile" aria-label="数据连接" title="数据连接" onClick={() => show('source')}>
              <UserRound size={18} strokeWidth={1.8} />
            </button>
            <button className="hamburger icon" aria-label="切换导航" onClick={() => showMenu(!menu)}>
              {menu ? <X /> : <Menu />}
            </button>
          </div>
        </div>
      </header>
      <main className="frame">
        <div className="headline">
          <div className="title">
            <h1>{page[1]}</h1>
            <span>多资产市场状态监控</span>
          </div>
          {data && (
            <div className="time-settings">
              <button className="source" title="数据连接" onClick={() => show('source')}>
                <span className="pin" />
                {remote ? '网关日线' : '历史快照'}
              </button>
              {page[0] !== '/catalog' && (
                <>
                  {date !== data.asOf && (
                    <button
                      className="return-now"
                      title="回到最新观测日"
                      onClick={() => chooseDate(data.asOf)}
                    >
                      <History size={15} />
                      最新
                    </button>
                  )}
                  <label className="date-select">
                    <CalendarDays size={16} />
                    {date}
                    <span>周{'日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()]}</span>
                    <ChevronDown size={14} />
                    <input
                      aria-label="回溯日期"
                      type="date"
                      max={data.asOf}
                      min={firstDay}
                      value={date}
                      onChange={(e) => chooseDate(e.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
          )}
        </div>
        {!data || !q ? (
          <div className="panel empty loading">
            {error ? (
              <>
                <Database />
                <b>未找到本地行情快照</b>
                <span>在 frontend 目录运行 python scripts/build_snapshot.py 后刷新。</span>
                <button className="outline" onClick={() => show('source')}>
                  连接项目网关
                </button>
              </>
            ) : (
              <>
                <LoaderCircle className="spin" /> 正在读取行情
              </>
            )}
          </div>
        ) : regular ? (
          <div className="board">
            <Tickers quotes={quotes} pick={pick} />
            <MarketChart
              key={q.a.code}
              asOf={date}
              q={q}
              watch={watch.includes(q.a.code)}
              toggle={() => toggle(q.a.code)}
              onSearch={() => show('search')}
              onDate={setEventDate}
              onDetail={(d) => {
                inspect(d)
                show('detail')
              }}
            />
            <WatchList
              quotes={quotes}
              pick={pick}
              active={q.a.code}
              watch={watch}
              openSearch={() => show('watch')}
            />
            <Heatmap quotes={quotes} pick={pick} />
            <Calendar day={eventDate || date} setDay={setEventDate} events={data.events} />
          </div>
        ) : (
          <div className="stack">
            {page[0] === '/catalog' ? (
              remote ? (
                <section className="panel empty loading">
                  数据目录来自本地交付包。
                  <button className="outline" onClick={() => show('source')}>
                    切换数据源
                  </button>
                </section>
              ) : (
                <Suspense fallback={<div className="panel empty">读取数据集…</div>}>
                  <Catalog data={data} onPick={pick} />
                </Suspense>
              )
            ) : page[0] === '/alerts' ? (
              <Alerts items={alerts} rule={rule} onEdit={() => show('rules')} pick={pick} day={date} />
            ) : (
              <Markets
                key={path}
                quotes={quotes}
                watch={watch}
                pick={pick}
                toggle={toggle}
                features={page[0] === '/features'}
              />
            )}
          </div>
        )}
      </main>
      <footer className="frame">
        <span>上海科技大学第一届金融科技竞赛 · 非官方演示</span>
        <button onClick={() => show('source')}>
          <Settings2 size={14} />
          数据连接
        </button>
      </footer>
      {sheet && (
        <Modal title={sheets[sheet]} close={() => show(null)}>
          {(sheet === 'search' || sheet === 'watch') && (
            <SearchAssets
              manage={sheet === 'watch'}
              quotes={quotes}
              watch={watch}
              pick={pick}
              toggle={toggle}
            />
          )}
          {sheet === 'detail' && q && <QuoteInfo q={quote(q.a, detail)} />}
          {sheet === 'source' && (
            <Source
              local={local}
              isGateway={remote}
              change={(d, r) => {
                setData(d)
                setRemote(r)
                setTime('')
                setEventDate('')
                show(null)
                go('/history')
              }}
            />
          )}
          {sheet === 'rules' && (
            <form
              className="form"
              onSubmit={(e) => {
                e.preventDefault()
                const data = new FormData(e.currentTarget)
                const next = { price: Number(data.get('price')), bond: Number(data.get('bond')) }
                setRule(next)
                persist('rule', next)
                show(null)
              }}
            >
              <p>按单日变动的绝对值筛选历史记录，规则仅保存在当前浏览器中。</p>
              <label>
                价格涨跌幅（%）
                <input
                  name="price"
                  type="number"
                  min="0.01"
                  max="100"
                  step="0.01"
                  defaultValue={rule.price}
                  required
                />
              </label>
              <label>
                国债收益率变动（bp）
                <input
                  name="bond"
                  type="number"
                  min="0.01"
                  max="500"
                  step="0.01"
                  defaultValue={rule.bond}
                  required
                />
              </label>
              <button className="primary">保存并重新计算</button>
            </form>
          )}
        </Modal>
      )}
    </div>
  )
}
