import { Alert, Button, Card, ConfigProvider, Form, Input, Result, theme } from 'antd'
import { Link, NavLink, Route, Routes, useLocation } from 'react-router'
import { useCallback, useEffect, useState } from 'react'
import { Menu, Moon, Sun, X } from 'lucide-react'
import { MarketBackdrop, Wordmark } from './MarketBrand'
import { ApiError, login } from './api'
import type { Session } from './api'
import { MarketHistory } from './history/MarketHistory'
import { clearMarketCache } from './history/market-data'
import { LineagePage } from './LineagePage'
import { DatasetCatalog, HomePage } from './DatasetCatalog'
import { Icon, type IconName } from './WorkspaceIcon'
import './workspace.css'

const sessionKey = 'guoyuan.auth.session'
const pages: { path: string; name: string; icon: IconName }[] = [
  { path: '/', name: '主页', icon: 'home' },
  { path: '/history', name: '行情指标', icon: 'chart' },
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
    <div className="login-layout">
      <section className="login-intro">
        <Wordmark/>
        <h1>多资产市场状态监控</h1>
        <p>资产行情 <span/> 指标观测 <span/> 经济日历</p>
      </section>
      <Card className="login-card" variant="borderless">
        <h2>登录工作台</h2>
        <Form size="large" layout="vertical" onFinish={submit} requiredMark={false}>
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
    </div>
  </main>
}

export function App() {
  const location = useLocation()
  const [dark, setDark] = useState(() => localStorage.getItem('guoyuan.appearance') === 'dark')
  const [collapsed, setCollapsed] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('guoyuan.appearance', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => {
    setAccountOpen(false)
    setMenuOpen(false)
    window.scrollTo(0, 0)
  }, [location.pathname])
  const [session, setSession] = useState<Session | null>(readSession)
  const logout = useCallback(() => {
    sessionStorage.removeItem(sessionKey)
    clearMarketCache()
    setSession(null)
    setMenuOpen(false)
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

  const collapseLabel = collapsed ? '展开导航' : '折叠导航'
  const themeLabel = dark ? '切换浅色外观' : '切换深色外观'

  return <ConfigProvider theme={{
    algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      colorPrimary: dark ? '#8cb3ff' : '#235ed7', borderRadius: 8,
      colorBgContainer: dark ? '#142640' : '#fff', colorText: dark ? '#e9f0fb' : '#132440',
    },
    components: { Table: { headerBg: dark ? '#192f4e' : '#f6f9fd', cellPaddingBlockSM: 12, cellPaddingInlineSM: 16 } },
  }}>
    {!session ? <LoginPage onLogin={onLogin}/> : <div className={`workspace-shell ${collapsed ? 'is-collapsed' : ''}`}>
      <MarketBackdrop/>
      <header className="workspace-bar" onKeyDown={event => {
        if (event.key === 'Escape') { setAccountOpen(false); setMenuOpen(false) }
      }}>
        <div className="workspace-toolbar">
          <Link to="/" aria-label="果园 · 多资产监控主页"><Wordmark/></Link>
          <button className="workspace-icon-button compact-toggle" title={collapseLabel}
            aria-label={collapseLabel} aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
            <Icon name="panel" size={17}/>
          </button>
          {menuOpen && <div className="workspace-dismiss mobile-toggle" onClick={() => setMenuOpen(false)}/>}
          <nav className={`workspace-nav ${menuOpen ? 'is-open' : ''}`} aria-label="主导航" id="workspace-nav">
            {pages.map(page => <NavLink end={page.path === '/'} to={page.path} key={page.path}
              aria-label={page.name} title={page.name} onClick={() => setMenuOpen(false)}>
              <Icon name={page.icon}/><span>{page.name}</span>
            </NavLink>)}
          </nav>
          <button className="workspace-icon-button theme-toggle" aria-label={themeLabel} title={themeLabel}
            onClick={() => setDark(value => !value)}>{dark ? <Sun size={19}/> : <Moon size={18}/>}</button>
          <section className="workspace-account-card">
            <button className="workspace-account" aria-expanded={accountOpen} aria-label="账户菜单"
              onClick={() => { setMenuOpen(false); setAccountOpen(value => !value) }}>
              <span className="workspace-avatar">{session.username.slice(0, 1).toUpperCase()}</span>
              <span className="workspace-account-name">{session.username}</span><Icon name="down" size={15}/>
            </button>
            {accountOpen && <>
              <div className="workspace-dismiss" onClick={() => setAccountOpen(false)}/>
              <div className="workspace-account-menu">
                <div className="workspace-profile">
                  <span className="workspace-avatar">{session.username.slice(0, 1).toUpperCase()}</span>
                  <div><strong>{session.username}</strong><small>果园 · 市场数据工作台</small></div>
                </div>
                <Link to="/history" onClick={() => setAccountOpen(false)}><Icon name="star"/> 我的关注</Link>
                <button onClick={() => setDark(value => !value)}><Icon name="moon"/> 外观 <span>{dark ? '深色' : '浅色'}</span></button>
                <button className="workspace-logout" onClick={logout}><Icon name="exit"/> 退出登录</button>
              </div>
            </>}
          </section>
          <button className="workspace-icon-button mobile-toggle" aria-label="切换导航" aria-expanded={menuOpen}
            aria-controls="workspace-nav" onClick={() => { setAccountOpen(false); setMenuOpen(value => !value) }}>
            {menuOpen ? <X size={22}/> : <Menu size={22}/>}
          </button>
        </div>
      </header>
      <main className="workspace-content">
        <div className="workspace-page" key={location.pathname}>
          <Routes>
            <Route index element={<HomePage token={session.accessToken} onSessionExpired={logout}/>}/>
            <Route path="/history" element={<MarketHistory token={session.accessToken} onSessionExpired={logout}/>}/>
            <Route path="/catalog" element={<DatasetCatalog token={session.accessToken} onSessionExpired={logout}/>}/>
            <Route path="/lineage" element={<LineagePage/>}/>
            <Route path="*" element={<Result status="404" title="找不到页面" extra={<Link to="/">返回主页</Link>} />}/>
          </Routes>
        </div>
      </main>
    </div>}
  </ConfigProvider>
}
