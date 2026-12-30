import { ConfigProvider, Result, theme } from 'antd'
import { Link, NavLink, Route, Routes, useLocation } from 'react-router'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import type { Session } from './api'
import { clearMarketCache, prefetchMarkets } from './history/market-data'
import { calendarQualityPath, clearPageData, datasetPath, loadPageData, publishersPath } from './page-data'
import { loadFirstContent } from './content/content-data'
import { Icon, type IconName } from './WorkspaceIcon'
import { LoadingSpinner, LoadingText } from './Loading'
import AccountModal from './AccountModal'
import './history/market.css'
import './workspace.css'

const loadCatalog = () => import('./DatasetCatalog')
const loadHistory = () => import('./history/MarketHistory')
const loadContent = () => import('./content/ContentWorkspace')
const loadLineage = () => import('./LineagePage')
const loadReplay = () => import('./ReplayPage')

const LoginPage = lazy(() => import('./LoginPage'))
const HomePage = lazy(() => loadCatalog().then(module => ({ default: module.HomePage })))
const DatasetCatalog = lazy(() => loadCatalog().then(module => ({ default: module.DatasetCatalog })))
const MarketHistory = lazy(() => loadHistory().then(module => ({ default: module.MarketHistory })))
const LineagePage = lazy(() => loadLineage().then(module => ({ default: module.LineagePage })))
const ContentWorkspace = lazy(loadContent)
const ReplayPage = lazy(loadReplay)

async function prefetchPage(path: string, token: string) {
  switch (path) {
    case '/':
      await Promise.allSettled([loadCatalog(), loadPageData(datasetPath, token)])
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
    case '/replay':
      await Promise.allSettled([loadReplay()])
      break
  }
}

const sessionKey = 'guoyuan.auth.session'
const featuresEnabled = import.meta.env.VITE_FEATURES_ENABLED === 'true'
const FeaturePage = lazy(() => import('./FeaturePage').then(module => ({ default: module.FeaturePage })))
const grafanaBase = (import.meta.env.VITE_GRAFANA_URL || '/grafana').replace(/\/+$/, '')
const dashboardUrl = `${grafanaBase}/d/guoyuan/services?refresh=10s&theme=light`

function MonitoringPage() {
  return <section className="market-page">
    <header className="market-page-heading">
      <h1>运行监控</h1>
      <a className="metadata-link" href={dashboardUrl} target="_blank" rel="noreferrer">打开 Grafana <Icon name="arrow" size={14}/></a>
    </header>
    <iframe title="服务运行指标" src={`${dashboardUrl}&kiosk`} style={{ width: '100%', height: 'calc(100dvh - 110px)', minHeight: 480, border: 0 }}/>
  </section>
}

const pages: { path: string; name: string; icon: IconName }[] = [
  { path: '/', name: '主页', icon: 'home' },
  { path: '/history', name: '行情指标', icon: 'chart' },
  ...(featuresEnabled ? [
    { path: '/features', name: '特征分析', icon: 'heart' as const },
    { path: '/replay', name: '实时回放', icon: 'reset' as const },
  ] : []),
  { path: '/content', name: '资讯', icon: 'inbox' },
  { path: '/catalog', name: '数据目录', icon: 'compass' },
  { path: '/lineage', name: '数据血缘', icon: 'lineage' },
  { path: '/monitoring', name: '运行监控', icon: 'heart' },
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
  const [collapsed, setCollapsed] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const [createAccountOpen, setCreateAccountOpen] = useState(false)
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('guoyuan.appearance', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => { setAccountOpen(false) }, [location.pathname])
  const [session, setSession] = useState<Session | null>(readSession)
  const logout = useCallback(() => {
    sessionStorage.removeItem(sessionKey)
    clearMarketCache()
    clearPageData()
    setSession(null)
    setAccountOpen(false)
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
        <div className="workspace-brand-row">
          <Link to="/" className="workspace-brand" aria-label="国元市场状态监控"><img src="/mark.svg" width="40" height="40" alt=""/><span className="workspace-brand-text">国元<small>市场状态监控</small></span></Link>
          <button className="workspace-icon-button" title={collapsed ? '展开导航' : '折叠导航'} aria-label={collapsed ? '展开导航' : '折叠导航'} onClick={() => setCollapsed(value => !value)}><Icon name="panel"/></button>
        </div>
        <nav className="workspace-nav" aria-label="主导航">
          {pages.map(page => <NavLink end={page.path === '/'} to={page.path} key={page.path} title={page.name} onPointerEnter={() => void prefetchPage(page.path, session.accessToken)} onFocus={() => void prefetchPage(page.path, session.accessToken)}><Icon name={page.icon}/><span>{page.name}</span></NavLink>)}
        </nav>
        <section className="workspace-account-card">
          <button className="workspace-account" aria-expanded={accountOpen} aria-label="账户菜单" onClick={() => setAccountOpen(value => !value)}>
            <span className="workspace-avatar">{session.username.slice(0, 1).toUpperCase()}</span>
            <span className="workspace-account-name"><strong>{session.username}</strong><small>市场数据工作台</small></span><Icon name="both" size={15}/>
          </button>
          {accountOpen && <>
            <div className="workspace-dismiss" onClick={() => setAccountOpen(false)}/>
            <div className="workspace-account-menu" onKeyDown={event => { if (event.key === 'Escape') setAccountOpen(false) }}>
              <div className="workspace-profile"><span className="workspace-avatar">{session.username.slice(0, 1).toUpperCase()}</span><div><strong>{session.username}</strong><small>当前账户</small></div></div>
              <Link to="/history"><Icon name="star"/> 我的关注</Link>
              <button onClick={() => setDark(value => !value)}><Icon name="moon"/> 外观 <span>{dark ? '深色' : '浅色'}</span></button>
              {session.roles?.includes('ADMIN') && <button onClick={() => { setAccountOpen(false); setCreateAccountOpen(true) }}><Icon name="addUser"/> 创建账号</button>}
              <button className="workspace-logout" onClick={logout}><Icon name="exit"/> 退出登录</button>
            </div>
          </>}
        </section>
      </aside>
      <main className="workspace-content">
        <div className="workspace-page" key={location.pathname}>
          <Suspense fallback={<div className="event-empty"><LoadingText>正在加载页面…</LoadingText></div>}>
            <Routes>
              <Route index element={<HomePage token={session.accessToken} onSessionExpired={logout}/>}/>
              <Route path="/history" element={<MarketHistory token={session.accessToken} onSessionExpired={logout}/>}/>
              {featuresEnabled && <Route path="/features" element={<FeaturePage token={session.accessToken} onSessionExpired={logout}/>}/>}
              {featuresEnabled && <Route path="/replay" element={<ReplayPage session={session} onSessionExpired={logout}/>}/>}
              <Route path="/content" element={<ContentWorkspace token={session.accessToken} onSessionExpired={logout}/>}/>
              <Route path="/catalog" element={<DatasetCatalog token={session.accessToken} onSessionExpired={logout}/>}/>
              <Route path="/monitoring" element={<MonitoringPage/>}/>
              <Route path="/lineage" element={<LineagePage token={session.accessToken} onSessionExpired={logout}/>}/>
              <Route path="*" element={<Result status="404" title="找不到页面" extra={<Link to="/">返回主页</Link>} />}/>
            </Routes>
          </Suspense>
        </div>
      </main>
      {createAccountOpen && session.roles?.includes('ADMIN') && <AccountModal token={session.accessToken}
        onClose={() => setCreateAccountOpen(false)} onSessionExpired={logout}/>}
    </div>}
  </ConfigProvider>
}
