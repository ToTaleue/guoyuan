import { Alert, Button, Card, Divider, Form, Input } from 'antd'
import { useEffect, useRef, useState } from 'react'
import { ApiError, fetchLoginOptions, login, loginDemo, type Session } from './api'
import { MarketBackdrop } from './MarketBrand'
import { LoadingSpinner } from './Loading'

export default function LoginPage({ onLogin }: { onLogin: (session: Session) => void }) {
  const [pending, setPending] = useState<'password' | 'demo'>()
  const inFlight = useRef(false)
  const [demoEnabled, setDemoEnabled] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void fetchLoginOptions(controller.signal).then(options => {
      if (!controller.signal.aborted) setDemoEnabled(options.demoLoginEnabled)
    })
    return () => controller.abort()
  }, [])

  async function submit(mode: 'password' | 'demo', authenticate: () => Promise<Session>) {
    if (inFlight.current) return
    inFlight.current = true
    setPending(mode)
    setError('')
    try {
      onLogin(await authenticate())
    } catch (error) {
      setError(loginErrorMessage(error, mode === 'demo'))
    } finally {
      inFlight.current = false
      setPending(undefined)
    }
  }

  return <main className="login-page">
    <MarketBackdrop/>
    <Card className="login-card" variant="outlined">
      <h1>市场状态监控</h1>
      {error && <Alert type="error" message={error} showIcon className="login-error"/>}
      <Form layout="vertical" onFinish={(values: { username: string; password: string }) =>
        submit('password', () => login(values.username, values.password))} requiredMark={false}>
        <Form.Item name="username" label="用户名" rules={[{ required: true, message: '请输入用户名' }]}>
          <Input autoComplete="username" autoFocus />
        </Form.Item>
        <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Button htmlType="submit" type="primary" block disabled={pending !== undefined}
          loading={pending === 'password' && { icon: <LoadingSpinner/> }}>登录</Button>
      </Form>
      {demoEnabled && <div className="login-demo">
        <Divider plain>或</Divider>
        <Button block disabled={pending !== undefined} loading={pending === 'demo' && { icon: <LoadingSpinner/> }}
          onClick={() => void submit('demo', loginDemo)}>只读体验登录（免密浏览）</Button>
        <p>可查看全部行情、特征、资讯、血缘与监控。启动回放与创建账号需管理员登录。</p>
      </div>}
    </Card>
  </main>
}

function loginErrorMessage(error: unknown, demo: boolean) {
  if (error instanceof ApiError) {
    if (error.status === 429) return '登录请求过于频繁，请稍后重试'
    if (demo && error.status === 403) return '只读体验登录暂不可用，请使用账号登录'
    if (!demo && error.status === 401) return '用户名或密码错误'
  }
  return '暂时无法登录，请检查网关或重试'
}
