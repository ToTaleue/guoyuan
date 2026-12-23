import { Alert, Button, Card, ConfigProvider, Form, Input, Result, theme } from 'antd'
import { Link, NavLink, Route, Routes, useLocation } from 'react-router'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { ApiError, login } from './api'
import type { Session } from './api'
import { MarketHistory } from './history/MarketHistory'
import { clearMarketCache } from './history/market-data'
import { LineagePage } from './LineagePage'
import { DatasetCatalog, HomePage } from './DatasetCatalog'
import { Icon, type IconName } from './WorkspaceIcon'
import { MarketBackdrop } from './MarketBrand'
import './workspace.css'

const sessionKey = 'guoyuan.auth.session'
const featuresEnabled = import.meta.env.VITE_FEATURES_ENABLED === 'true'
const FeaturePage = lazy(() => import('./FeaturePage').then(module => ({ default: module.FeaturePage })))
const pages: { path: string; name: string; icon: IconName }[] = [
  { path: '/', name: '主页', icon: 'home' },
  { path: '/history', name: '行情指标', icon: 'chart' },
  ...(featuresEnabled ? [{ path: '/features', name: '特征分析', icon: 'heart' as const }] : []),
  { path: '/catalog', name: '数据目录', icon: 'compass' },
  { path: '/lineage', name: '数据血缘', icon: 'lineage' },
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

function LoginPage({ onLogin }: { onLogin: (session: Session) => void }) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  async function submit(values: { username: string; password: string }) {
    setLoading(true)
    setError('')
    try {
      onLogin(await login(values.username, values.password))
    } catch (error) {
      setError(error instanceof ApiError && error.status === 401 ? '用户名或密码错误' : '暂时无法登录，请检查网关或重试')
    } finally {
      setLoading(false)
    }
  }

  return <main className="login-page">
    <MarketBackdrop/>
    <Card className="login-card" variant="outlined">
      <h1>市场状态监控</h1>
      <Form layout="vertical" onFinish={submit} requiredMark={false}>
        {error && <Alert type="error" message={error} showIcon className="login-error"/>}
        <Form.Item name="username" label="用户名" rules={[{ required: true, message: '请输入用户名' }]}>
          <Input autoComplete="username" autoFocus />
        </Form.Item>
        <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Button htmlType="submit" type="primary" block loading={loading}>登录</Button>
      </Form>
    </Card>
  </main>
}

export function App() {
  const location = useLocation()
  const [dark, setDark] = useState(() => localStorage.getItem('guoyuan.appearance') === 'dark')
  const [collapsed, setCollapsed] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('guoyuan.appearance', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => { setAccountOpen(false) }, [location.pathname])
  const [session, setSession] = useState<Session | null>(readSession)
  const logout = useCallback(() => {
    sessionStorage.removeItem(sessionKey)
    clearMarketCache()
    setSession(null)
    setAccountOpen(false)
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

  return <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { colorPrimary: dark ? '#82baff' : '#005bac', borderRadius: 6 } }}>
    {!session ? <LoginPage onLogin={onLogin}/> : <div className={`workspace-shell ${collapsed ? 'is-collapsed' : ''}`}>
      <aside className="workspace-sidebar">
        <div className="workspace-brand-row">
          <Link to="/" className="workspace-brand" aria-label="果园市场状态监控"><img src="/mark.svg" width="40" height="40" alt=""/><span className="workspace-brand-text">果园<small>市场状态监控</small></span></Link>
          <button className="workspace-icon-button" title={collapsed ? '展开导航' : '折叠导航'} aria-label={collapsed ? '展开导航' : '折叠导航'} onClick={() => setCollapsed(value => !value)}><Icon name="panel"/></button>
        </div>
        <nav className="workspace-nav" aria-label="主导航">
          {pages.map(page => <NavLink end={page.path === '/'} to={page.path} key={page.path} title={page.name}><Icon name={page.icon}/><span>{page.name}</span></NavLink>)}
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
              <button className="workspace-logout" onClick={logout}><Icon name="exit"/> 退出登录</button>
            </div>
          </>}
        </section>
      </aside>
      <main className="workspace-content">
        <div className="workspace-page" key={location.pathname}>
          <Routes>
            <Route index element={<HomePage token={session.accessToken} onSessionExpired={logout}/>}/>
            <Route path="/history" element={<MarketHistory token={session.accessToken} onSessionExpired={logout}/>}/>
            {featuresEnabled && <Route path="/features" element={
              <Suspense fallback={<p role="status">正在载入特征分析…</p>}>
                <FeaturePage token={session.accessToken} onSessionExpired={logout}/>
              </Suspense>}/>}
            <Route path="/catalog" element={<DatasetCatalog token={session.accessToken} onSessionExpired={logout}/>}/>
            <Route path="/lineage" element={<LineagePage/>}/>
            <Route path="*" element={<Result status="404" title="找不到页面" extra={<Link to="/">返回主页</Link>} />}/>
          </Routes>
        </div>
      </main>
    </div>}
  </ConfigProvider>
}
