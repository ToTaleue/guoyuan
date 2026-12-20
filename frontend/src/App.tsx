import { Alert, Button, Card, ConfigProvider, Empty, Form, Input, Result, theme } from 'antd'
import { Link, NavLink, Route, Routes, useLocation } from 'react-router'
import { useCallback, useEffect, useState } from 'react'
import { ApiError, login } from './api'
import type { Session } from './api'
import { MarketHistory } from './history/MarketHistory'
import { LineagePage } from './LineagePage'
import { Icon, type IconName } from './WorkspaceIcon'
import './workspace.css'

const sessionKey = 'guoyuan.auth.session'
const pages: { path: string; name: string; icon: IconName }[] = [
  { path: '/', name: '主页', icon: 'home' },
  { path: '/history', name: '行情指标', icon: 'chart' },
  { path: '/catalog', name: '数据目录', icon: 'compass' },
  { path: '/lineage', name: '数据血缘', icon: 'lineage' },
]

function HomePage() {
  return <div className="market-page">
    <header className="market-page-heading"><h1>主页</h1></header>
    <div className="home-topics">
      {pages.slice(1).map(page => <Link className="market-panel home-topic" key={page.path} to={page.path}>
        <span className="topic-icon"><Icon name={page.icon} size={23}/></span>
        <h2>{page.name}</h2><Icon name="right" size={18}/>
      </Link>)}
    </div>
  </div>
}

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
    <Card className="login-card" bordered>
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

  return <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { colorPrimary: dark ? '#8cb3ff' : '#2e57a7', borderRadius: 8 } }}>
    {!session ? <LoginPage onLogin={onLogin}/> : <div className={`workspace-shell ${collapsed ? 'is-collapsed' : ''}`}>
      <aside className="workspace-sidebar">
        <div className="workspace-brand-row">
          <Link to="/" className="workspace-brand"><span className="workspace-mark"><Icon name="layers" size={25}/></span><span className="workspace-brand-text">果园<small>市场状态监控</small></span></Link>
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
            <Route index element={<HomePage/>}/>
            <Route path="/history" element={<MarketHistory token={session.accessToken} onSessionExpired={logout}/>}/>
            <Route path="/catalog" element={<div className="market-page"><h1>数据目录</h1><Card><Empty description="待接入数据集和来源信息" /></Card></div>}/>
            <Route path="/lineage" element={<LineagePage/>}/>
            <Route path="*" element={<Result status="404" title="找不到页面" extra={<Link to="/">返回主页</Link>} />}/>
          </Routes>
        </div>
      </main>
    </div>}
  </ConfigProvider>
}
