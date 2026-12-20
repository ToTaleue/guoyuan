import { ProLayout } from '@ant-design/pro-layout'
import { Alert, Button, Card, ConfigProvider, Empty, Form, Input, Result, Space, theme } from 'antd'
import { Link, Navigate, Route, Routes, useLocation } from 'react-router'
import { useCallback, useEffect, useState } from 'react'
import { ApiError, login } from './api'
import type { Session } from './api'
import { MarketHistory } from './history/MarketHistory'
import { LineagePage } from './LineagePage'

const sessionKey = 'guoyuan.auth.session'
const pages = [
  { path: '/history', name: '历史行情与事件' },
  { path: '/catalog', name: '数据目录' },
  { path: '/lineage', name: '数据血缘' },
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
  const [session, setSession] = useState<Session | null>(readSession)
  const logout = useCallback(() => {
    sessionStorage.removeItem(sessionKey)
    setSession(null)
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

  return <ConfigProvider theme={{ algorithm: theme.darkAlgorithm, token: { colorPrimary: '#52a8ff' } }}>
    {!session ? <LoginPage onLogin={onLogin}/> : <ProLayout
      title="市场状态监控"
      logo={false}
      layout="mix"
      siderWidth={184}
      navTheme="realDark"
      contentStyle={{ padding: 0 }}
      locale="zh-CN"
      location={location}
      route={{ routes: pages }}
      menu={{ locale: false }}
      actionsRender={() => [<Space key="account"><span>{session.username}</span><Button type="text" onClick={logout}>退出登录</Button></Space>]}
      menuItemRender={(item, menuItem) => (
        item.path ? <Link to={item.path}>{menuItem}</Link> : menuItem
      )}
    >
      <main>
        <Routes>
          <Route index element={<Navigate replace to="/history" />} />
          <Route path="/history" element={<MarketHistory token={session.accessToken} onSessionExpired={logout}/>}/>
          <Route path="/catalog" element={<div className="market-page"><h1>数据目录</h1><Card><Empty description="待接入数据集和来源信息" /></Card></div>}/>
          <Route path="/lineage" element={<LineagePage/>}/>
          <Route path="*" element={<Result status="404" title="找不到页面" extra={<Link to="/history">返回历史行情</Link>} />}/>
        </Routes>
      </main>
    </ProLayout>}
  </ConfigProvider>
}
