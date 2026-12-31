import { ConfigProvider, Result, theme } from 'antd'
import { Link, NavLink, Route, Routes, useLocation } from 'react-router'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import type { Session } from './api'
import { clearMarketCache, loadMarkets, prefetchMarkets } from './history/market-data'
import { calendarQualityPath, clearPageData, datasetPath, loadPageData, publishersPath } from './page-data'
import { loadFirstContent } from './content/content-data'
import { Icon, type IconName } from './WorkspaceIcon'
import { LoadingSpinner, LoadingText } from './Loading'
import './history/market.css'
import './workspace.css'

const loadHome = () => import('./HomePage')
const loadCatalog = () => import('./DatasetCatalog')
const loadHistory = () => import('./history/MarketHistory')
const loadContent = () => import('./content/ContentWorkspace')
const loadLineage = () => import('./LineagePage')
const loadMonitoring = () => import('./monitoring/MonitoringPage')
const loadReplay = () => import('./ReplayPage')

const LoginPage = lazy(() => import('./LoginPage'))
const AccountModal = lazy(() => import('./AccountModal'))
const HomePage = lazy(loadHome)
const DatasetCatalog = lazy(() => loadCatalog().then(module => ({ default: module.DatasetCatalog })))
const MarketHistory = lazy(() => loadHistory().then(module => ({ default: module.MarketHistory })))
const LineagePage = lazy(() => loadLineage().then(module => ({ default: module.LineagePage })))
const ContentWorkspace = lazy(loadContent)
const MonitoringPage = lazy(loadMonitoring)
const ReplayPage = lazy(loadReplay)

async function prefetchPage(path: string, token: string) {
  switch (path) {
    case '/':
      await Promise.allSettled([loadHome(), loadPageData(datasetPath, token), loadMarkets(token)])
      break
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
const FeaturePage = lazy(() => import('./FeaturePage').then(module => ({ default: module.FeaturePage })))

const pages: { path: string; name: string; icon: IconName }[] = [
  { path: '/', name: '主页', icon: 'home' },
  { path: '/history', name: '行情指标', icon: 'chart' },
  ...(featuresEnabled ? [
    { path: '/features', name: '特征分析', icon: 'features' as const },
    { path: '/replay', name: '实时回放', icon: 'replay' as const },
  ] : []),
  { path: '/content', name: '资讯', icon: 'news' },
  { path: '/catalog', name: '数据目录', icon: 'database' },
  { path: '/lineage', name: '数据血缘', icon: 'lineage' },
  { path: '/monitoring', name: '运行监控', icon: 'monitor' },
]

function readSession(): Session | null {
  try {
    const session = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null') as Session | null
    if (session && typeof session.accessToken === 'string' && session.expiresAt > Date.now()) return session
  } catch {
    sessionStorage.removeItem(sessionKey)
  }
  return null
}

export function App() {
  const location = useLocation()
  const [dark, setDark] = useState(() => localStorage.getItem('guoyuan.appearance') === 'dark')
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('guoyuan.nav') === 'collapsed')
  const [navOpen, setNavOpen] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const [createAccountOpen, setCreateAccountOpen] = useState(false)
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('guoyuan.appearance', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => { setAccountOpen(false); setNavOpen(false) }, [location.pathname])
  useEffect(() => {
    if (!navOpen && !accountOpen) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        document.getElementById(navOpen ? 'nav-toggle' : 'account-toggle')?.focus()
        setAccountOpen(false)
        setNavOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navOpen, accountOpen])
  const [session, setSession] = useState<Session | null>(readSession)
  const logout = useCallback(() => {
    sessionStorage.removeItem(sessionKey)
    clearMarketCache()
    clearPageData()
    setSession(null)
    setAccountOpen(false)
    setNavOpen(false)
    setCreateAccountOpen(false)
  }, [])
  const onLogin = (next: Session) => {
    sessionStorage.setItem(sessionKey, JSON.stringify(next))
    setSession(next)
  }
  useEffect(() => {
    if (!session) return
    const timeout = window.setTimeout(logout, Math.max(0, session.expiresAt - Date.now()))
    return () => window.clearTimeout(timeout)
  }, [session, logout])

  useEffect(() => {
    if (!session) return
    const pending = ['/history', '/content', '/catalog', '/lineage']
    let cancelled = false
    let timer: number | undefined
    let idle: number | undefined
    async function preloadNext() {
      const path = pending.shift()
      if (cancelled || !path || !session) return
      await prefetchPage(path, session.accessToken)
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
  }, [session])

  return <ConfigProvider spin={{ indicator: <LoadingSpinner/> }} theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { colorPrimary: dark ? '#82baff' : '#005bac', borderRadius: 6 } }}>
    {!session ? <Suspense fallback={<div className="event-empty"><LoadingText>正在加载登录页…</LoadingText></div>}>
      <LoginPage onLogin={onLogin}/>
    </Suspense> : <div className={`workspace-shell ${collapsed ? 'is-collapsed' : ''}`}>
      <aside className="workspace-sidebar">
        <button id="nav-toggle" className="workspace-icon-button" aria-expanded={navOpen} aria-controls="main-nav"
          aria-label={navOpen ? '收起导航' : '打开导航'} onClick={() => setNavOpen(value => !value)}>
          <Icon name={navOpen ? 'close' : 'menu'} size={21}/>
        </button>
        <div className="workspace-brand-row">
          <Link to="/" className="workspace-brand" aria-label="国元市场状态监控"><img src="/mark.svg" width="40" height="40" alt=""/><span className="workspace-brand-text">国元<small>市场状态监控</small></span></Link>
          <button className="workspace-icon-button" title={collapsed ? '展开导航' : '折叠导航'} aria-label={collapsed ? '展开导航' : '折叠导航'} onClick={() => {
            localStorage.setItem('guoyuan.nav', collapsed ? 'expanded' : 'collapsed')
            setCollapsed(!collapsed)
          }}><Icon name={collapsed ? 'expand' : 'panel'}/></button>
        </div>
        {navOpen && <div className="nav-dismiss" onClick={() => setNavOpen(false)}/>}
        <nav className="workspace-nav" id="main-nav" aria-label="主导航">
          {pages.map(page => <NavLink end={page.path === '/'} to={page.path} key={page.path} title={page.name}
            aria-label={page.name} onClick={() => setNavOpen(false)} onPointerEnter={() => void prefetchPage(page.path, session.accessToken)}
            onFocus={() => void prefetchPage(page.path, session.accessToken)}><Icon name={page.icon}/><span>{page.name}</span></NavLink>)}
        </nav>
        <section className="workspace-account-card">
          <button id="account-toggle" className="workspace-account" aria-expanded={accountOpen} aria-label="账户菜单" onClick={() => { setNavOpen(false); setAccountOpen(value => !value) }}>
            <span className="workspace-avatar">{session.username.slice(0, 1).toUpperCase()}</span>
            <span className="workspace-account-name"><strong>{session.username}</strong><small>{session.roles?.includes('ADMIN') ? '管理员' : '市场数据工作台'}</small></span><Icon name="both" size={15}/>
          </button>
          {accountOpen && <>
            <div className="workspace-dismiss" onClick={() => setAccountOpen(false)}/>
            <div className="workspace-account-menu">
              <div className="workspace-profile"><span className="workspace-avatar">{session.username.slice(0, 1).toUpperCase()}</span><div><strong>{session.username}</strong><small>当前账户</small></div></div>
              <Link to="/history" onClick={() => setAccountOpen(false)}><Icon name="star"/> 我的关注</Link>
              <button onClick={() => setDark(value => !value)}><Icon name={dark ? 'sun' : 'moon'}/> 外观 <span>{dark ? '深色' : '浅色'}</span></button>
              {session.roles?.includes('ADMIN') && <button onClick={() => { setAccountOpen(false); setCreateAccountOpen(true) }}><Icon name="addUser"/> 创建账号</button>}
              <button className="workspace-logout" onClick={logout}><Icon name="exit"/> 退出登录</button>
            </div>
          </>}
        </section>
      </aside>
      <main className="workspace-content" key={location.pathname}>
        <div className="workspace-page">
          <Suspense fallback={<div className="event-empty"><LoadingText>正在加载页面…</LoadingText></div>}>
            <Routes>
              <Route index element={<HomePage token={session.accessToken} onSessionExpired={logout}/>}/>
              <Route path="/history" element={<MarketHistory token={session.accessToken} onSessionExpired={logout}/>}/>
              {featuresEnabled && <Route path="/features" element={<FeaturePage token={session.accessToken} onSessionExpired={logout}/>}/>}
              {featuresEnabled && <Route path="/replay" element={<ReplayPage session={session} onSessionExpired={logout}/>}/>}
              <Route path="/content" element={<ContentWorkspace token={session.accessToken} onSessionExpired={logout}/>}/>
              <Route path="/catalog" element={<DatasetCatalog token={session.accessToken} onSessionExpired={logout}/>}/>
              <Route path="/monitoring" element={<MonitoringPage dark={dark}/>}/>
              <Route path="/lineage" element={<LineagePage token={session.accessToken} onSessionExpired={logout}/>}/>
              <Route path="*" element={<Result status="404" title="找不到页面" extra={<Link to="/">返回主页</Link>} />}/>
            </Routes>
          </Suspense>
        </div>
      </main>
      {createAccountOpen && session.roles?.includes('ADMIN') && <Suspense fallback={null}>
        <AccountModal token={session.accessToken} onClose={() => setCreateAccountOpen(false)} onSessionExpired={logout}/>
      </Suspense>}
    </div>}
  </ConfigProvider>
}
