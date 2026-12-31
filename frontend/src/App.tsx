import { SidebarAlerts, SidebarHint } from './SidebarAlerts'
import { ConfigProvider, Result, theme } from 'antd'
import { Link, NavLink, Route, Routes, useLocation } from 'react-router'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { logoutSession, type Session } from './api'
import { clearMarketCache, prefetchMarkets } from './history/market-data'
import { calendarQualityPath, clearPageData, datasetPath, loadPageData, publishersPath } from './page-data'
import { loadFirstContent } from './content/content-data'
import { Icon, type IconName } from './WorkspaceIcon'
import { ErrorBoundary } from './ErrorBoundary'
import { LoadingSpinner, LoadingText } from './Loading'
import './history/market.css'
import './workspace.css'
import './features/features.css'
import './features/regime.css'

const AccountModal = lazy(() => import('./AccountModal'))
const loadHome = () => import('./HomePage')
const HomePage = lazy(loadHome)
const loadCatalog = () => import('./DatasetCatalog')
const loadHistory = () => import('./history/MarketHistory')
const loadContent = () => import('./content/ContentWorkspace')
const loadLineage = () => import('./LineagePage')
const loadMonitoring = () => import('./monitoring/MonitoringPage')
const loadReplay = () => import('./ReplayPage')

const LoginPage = lazy(() => import('./LoginPage'))
const DatasetCatalog = lazy(() => loadCatalog().then(module => ({ default: module.DatasetCatalog })))
const MarketHistory = lazy(() => loadHistory().then(module => ({ default: module.MarketHistory })))
const LineagePage = lazy(() => loadLineage().then(module => ({ default: module.LineagePage })))
const ContentWorkspace = lazy(loadContent)
const MonitoringPage = lazy(loadMonitoring)
const ReplayPage = lazy(loadReplay)

const adminPaths = ['/catalog', '/lineage', '/monitoring']

async function prefetchPage(path: string, token: string, isAdmin: boolean) {
  if (!isAdmin && adminPaths.includes(path)) return
  switch (path) {
    case '/': await Promise.allSettled([loadHome(), ...(isAdmin ? [loadPageData(datasetPath, token)] : []), prefetchMarkets(token)]); break
    case '/regime': await Promise.allSettled([loadRegime()]); break
    case '/alerts': await Promise.allSettled([loadAlerts()]); break
    case '/features': await Promise.allSettled([loadFeatures()]); break
    case '/history':
      await Promise.allSettled([loadHistory(), import('./history/EconomicCalendar'), prefetchMarkets(token)])
      break
    case '/content':
      await Promise.allSettled([loadContent(), loadPageData(publishersPath, token), loadFirstContent(token)])
      break
    case '/catalog':
      await Promise.allSettled([loadCatalog(), loadPageData(datasetPath, token), loadPageData(calendarQualityPath, token)])
      break
    case '/lineage':
      await Promise.allSettled([loadLineage()])
      break
    case '/monitoring':
      await Promise.allSettled([loadMonitoring()])
      break
    case '/replay':
      await Promise.allSettled([loadReplay()])
      break
  }
}

const sessionKey = 'guoyuan.auth.session'
const featuresEnabled = import.meta.env.VITE_FEATURES_ENABLED === 'true'
const loadRegime = () => import('./RegimePage')
const loadAlerts = () => import('./AlertsPage')
const loadFeatures = () => import('./FeaturePage')
const RegimePage = lazy(loadRegime)
const AlertsPage = lazy(loadAlerts)
const FeaturePage = lazy(() => loadFeatures().then(module => ({ default: module.FeaturePage })))
const pages: { path: string; name: string; icon: IconName; group?: string }[] = [
  { path: '/', name: '市场概况', icon: 'home', group: '行情与态势' },
  { path: '/history', name: '行情指标', icon: 'chart' },
  { path: '/regime', name: '市场态势', icon: 'radar' },
  { path: '/content', name: '资讯研报', icon: 'inbox' },
  { path: '/replay', name: '实时回放', icon: 'play', group: '量化与预警' },
  { path: '/features', name: '特征与模型', icon: 'sliders' },
  { path: '/alerts', name: '预警与事件', icon: 'bell' },
  { path: '/catalog', name: '数据资产', icon: 'database', group: '数据与运维' },
  { path: '/lineage', name: '数据血缘', icon: 'lineage' },
  { path: '/monitoring', name: '运行监控', icon: 'monitor' },
]
function navigationFor(isAdmin: boolean) {
  return pages.filter(page => (isAdmin || !adminPaths.includes(page.path)) &&
    (featuresEnabled || !['/regime','/alerts','/features','/replay'].includes(page.path)))
}

function readPreference(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

function clearSession() {
  try { sessionStorage.removeItem(sessionKey) } catch { /* Storage may be unavailable. */ }
}

function readSession(): Session | null {
  try {
    const session = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null') as Session | null
    if (session && typeof session.accessToken === 'string' && session.expiresAt > Date.now()) return session
  } catch {
    clearSession()
  }
  return null
}

export function App() {
  const location = useLocation()
  const [dark, setDark] = useState(() => readPreference('guoyuan.appearance') === 'dark')
  const [collapsed, setCollapsed] = useState(() => readPreference('guoyuan.nav') === 'collapsed')
  const [navOpen, setNavOpen] = useState(false)
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const [createAccountOpen, setCreateAccountOpen] = useState(false)
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    try { localStorage.setItem('guoyuan.appearance', dark ? 'dark' : 'light') } catch { /* Keep the in-memory preference. */ }
  }, [dark])
  useEffect(() => { setAlertsOpen(false); setAccountOpen(false); setNavOpen(false) }, [location.key])
  useEffect(() => {
    if (!navOpen && !accountOpen && !alertsOpen) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        document.getElementById(alertsOpen ? 'alerts-toggle' : navOpen ? 'nav-toggle' : 'account-toggle')?.focus()
        setAlertsOpen(false)
        setAccountOpen(false)
        setNavOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navOpen, accountOpen, alertsOpen])
  const [session, setSession] = useState<Session | null>(readSession)
  const currentSession = useRef(session)
  const isAdmin = session?.roles?.includes('ADMIN') === true
  const navigation = navigationFor(isAdmin)
  const forbidden = <Result status="403" title="无权访问" subTitle="该页面仅对管理员开放。" extra={<Link to="/">返回首页</Link>} />
  const logout = useCallback(() => {
    if (!session || currentSession.current !== session) return
    currentSession.current = null
    void logoutSession()
    clearSession()
    clearMarketCache()
    clearPageData()
    setSession(null)
    setAlertsOpen(false)
    setAccountOpen(false)
    setNavOpen(false)
    setCreateAccountOpen(false)
  }, [session])
  const onLogin = (next: Session) => {
    try { sessionStorage.setItem(sessionKey, JSON.stringify(next)) } catch { /* Keep the in-memory session. */ }
    currentSession.current = next
    setSession(next)
  }
  useEffect(() => {
    if (!session) return
    const timeout = window.setTimeout(logout, Math.max(0, session.expiresAt - Date.now()))
    return () => window.clearTimeout(timeout)
  }, [session, logout])

  useEffect(() => {
    if (!session) return
    const pending = navigationFor(isAdmin).map(page => page.path).filter(path => path !== location.pathname)
    let cancelled = false
    let timer: number | undefined
    let idle: number | undefined
    async function preloadNext() {
      const path = pending.shift()
      if (cancelled || !path || !session) return
      await prefetchPage(path, session.accessToken, isAdmin)
      if (!cancelled) schedule()
    }
    function schedule() {
      if (!pending.length) return
      timer = window.setTimeout(() => {
        if (typeof window.requestIdleCallback === 'function') {
          idle = window.requestIdleCallback(() => void preloadNext(), { timeout: 1500 })
        } else {
          void preloadNext()
        }
      }, 300)
    }
    schedule()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (idle !== undefined) window.cancelIdleCallback(idle)
    }
  }, [session, isAdmin])

  return <ConfigProvider spin={{ indicator: <LoadingSpinner/>}} theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { colorPrimary: dark ? '#82baff' : '#005bac', borderRadius: 6 } }}>
    {!session ? <Suspense fallback={<div className="event-empty"><LoadingText>正在加载登录页…</LoadingText></div>}>
      <LoginPage onLogin={onLogin}/>
    </Suspense> : <div className={`workspace-shell ${collapsed ? 'is-collapsed' : ''}`}>
      <aside className="workspace-sidebar">
        {collapsed && <SidebarHint/>}
        <button id="nav-toggle" className="workspace-icon-button" aria-expanded={navOpen} aria-controls="main-nav"
          aria-label={navOpen ? '收起导航' : '打开导航'} onClick={() => setNavOpen(value => !value)}>
          <Icon name={navOpen ? 'close' : 'menu'} size={21}/>
        </button>
        <div className="workspace-brand-row">
          <Link to="/" className="workspace-brand" aria-label="国元市场状态监控"><img src="/mark.svg" width="40" height="40" alt=""/><span className="workspace-brand-text">国元<small>市场状态监控</small></span></Link>
          <button className="workspace-icon-button" title={collapsed ? undefined : '折叠导航'} aria-label={collapsed ? '展开导航' : '折叠导航'} onClick={() => {
            try { localStorage.setItem('guoyuan.nav', collapsed ? 'expanded' : 'collapsed') } catch { /* Keep the in-memory preference. */ }
            setCollapsed(!collapsed)
          }}><Icon name={collapsed ? 'expand' : 'panel'}/></button>
        </div>
        {navOpen && <div className="nav-dismiss" onClick={() => setNavOpen(false)}/>}
        <nav id="main-nav" className="workspace-nav" aria-label="主导航">
          {navigation.map(page => <div key={page.path}>{page.group && <span className="nav-group">{page.group}</span>}<NavLink end={page.path === '/'} aria-label={page.name} onClick={() => setNavOpen(false)} to={page.path} key={page.path} title={collapsed ? undefined : page.name} onPointerEnter={() => void prefetchPage(page.path, session.accessToken, isAdmin)} onFocus={() => void prefetchPage(page.path, session.accessToken, isAdmin)}><Icon name={page.icon}/><span>{page.name}</span></NavLink></div>)}
        </nav>
        {featuresEnabled && <SidebarAlerts token={session.accessToken} onSessionExpired={logout} open={alertsOpen}
          toggle={() => { setAccountOpen(false); setAlertsOpen(value => !value) }}/>}
        <section className="workspace-account-card">
          <button id="account-toggle" className="workspace-account" aria-expanded={accountOpen} aria-label="账户菜单" onClick={() => { setAlertsOpen(false); setNavOpen(false); setAccountOpen(value => !value) }}>
            <span className="workspace-avatar">{session.username.slice(0, 1).toUpperCase()}</span>
            <span className="workspace-account-name"><strong>{session.username}</strong><small>{isAdmin ? '管理员' : '市场数据工作台'}</small></span><Icon name="both" size={15}/>
          </button>
          {accountOpen && <>
            <div className="workspace-dismiss" onClick={() => setAccountOpen(false)}/>
            <div className="workspace-account-menu">
              <div className="workspace-profile"><span className="workspace-avatar">{session.username.slice(0, 1).toUpperCase()}</span><div><strong>{session.username}</strong><small>当前账户</small></div></div>
              <Link to="/history" onClick={() => setAccountOpen(false)}><Icon name="star"/> 我的关注</Link>
              <button onClick={() => setDark(value => !value)}><Icon name={dark ? 'sun' : 'moon'}/> 外观 <span>{dark ? '深色' : '浅色'}</span></button>
              {isAdmin && <button onClick={() => { setAccountOpen(false); setCreateAccountOpen(true) }}><Icon name="addUser"/> 创建账号</button>}
              <button className="workspace-logout" onClick={logout}><Icon name="exit"/> 退出登录</button>
              <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer"><small>图表引擎：TradingView Lightweight Charts</small></a>
            </div>
          </>}
        </section>
      </aside>
      <main className="workspace-content">
        <div className="workspace-page" key={location.pathname + (location.pathname === '/history' ? location.search : '')}>
          <ErrorBoundary>
            <Suspense fallback={<div className="event-empty"><LoadingText>正在加载页面…</LoadingText></div>}>
              <Routes>
                <Route index element={<HomePage isAdmin={isAdmin} token={session.accessToken} onSessionExpired={logout}/>}/>
                {featuresEnabled && <Route path="/regime" element={<RegimePage isAdmin={isAdmin} token={session.accessToken} onSessionExpired={logout}/>}/>}
                {featuresEnabled && <Route path="/alerts" element={<AlertsPage token={session.accessToken} onSessionExpired={logout}/>}/>}
                <Route path="/history" element={<MarketHistory isAdmin={isAdmin} token={session.accessToken} onSessionExpired={logout}/>}/>
                {featuresEnabled && <Route path="/features" element={<FeaturePage isAdmin={isAdmin} token={session.accessToken} onSessionExpired={logout}/>}/>}
                {featuresEnabled && <Route path="/replay" element={<ReplayPage session={session} onSessionExpired={logout}/>}/>}
                <Route path="/content" element={<ContentWorkspace isAdmin={isAdmin} token={session.accessToken} onSessionExpired={logout}/>}/>
                <Route path="/catalog" element={isAdmin ? <DatasetCatalog token={session.accessToken} onSessionExpired={logout}/> : forbidden}/>
                <Route path="/monitoring" element={isAdmin ? <MonitoringPage dark={dark} token={session.accessToken} onSessionExpired={logout}/> : forbidden}/>
                <Route path="/lineage" element={isAdmin ? <LineagePage token={session.accessToken} onSessionExpired={logout}/> : forbidden}/>
                <Route path="*" element={<Result status="404" title="找不到页面" extra={<Link to="/">返回首页</Link>} />}/>
              </Routes>
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>
      {createAccountOpen && isAdmin && <Suspense fallback={null}>
        <AccountModal token={session.accessToken} onClose={() => setCreateAccountOpen(false)} onSessionExpired={logout}/>
      </Suspense>}
    </div>}
  </ConfigProvider>
}
