import { Alert, Button, Card, Divider, Form, Input } from 'antd'
import { useEffect, useRef, useState } from 'react'
import { ApiError, fetchLoginOptions, login, loginDemo, type Session } from './api'
import { MarketBackdrop } from './MarketBrand'
import { LoadingSpinner } from './Loading'
import './login.css'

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
    <section className="login-brand">
      <div className="login-wordmark"><img src="/mark.svg" alt="" width="40" height="40"/> 国元</div>
      <div className="login-title"><h1>市场状态监控</h1><p>多资产行情 <span/> 市场特征 <span/> 风险预警</p></div>
      <MarketBackdrop/>
    </section>
    <section className="login-form">
    <Card className="login-card" variant="outlined">
      <h2>登录工作台</h2>
      {error && <Alert type="error" message={error} showIcon className="login-error"/>}
      <Form layout="vertical" onFinish={(values: { username: string; password: string }) =>
        submit('password', () => login(values.username, values.password))} requiredMark={false}>
        <Form.Item name="username" label="用户名" rules={[{ required: true, message: '请输入用户名' }]}>
          <Input autoComplete="username" placeholder="请输入用户名" autoFocus />
        </Form.Item>
        <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
          <Input.Password autoComplete="current-password" placeholder="请输入密码" />
        </Form.Item>
        <Button htmlType="submit" type="primary" block disabled={pending !== undefined}
          loading={pending === 'password' && { icon: <LoadingSpinner/> }}>登录</Button>
      </Form>
      {demoEnabled && <div className="login-demo">
        <Divider plain>或</Divider>
        <Button block disabled={pending !== undefined} loading={pending === 'demo' && { icon: <LoadingSpinner/> }}
          onClick={() => void submit('demo', loginDemo)}>体验登录（免密浏览）</Button>
        <p>与普通用户权限一致，可查看行情、态势、资讯、特征与预警并体验实时回放；数据与运维及创建账号需管理员登录。</p>
      </div>}
    </Card>
    </section>
  </main>
}

function loginErrorMessage(error: unknown, demo: boolean) {
  if (error instanceof ApiError) {
    if (error.status === 429) return '登录请求过于频繁，请稍后重试'
    if (demo && error.status === 403) return '体验登录暂不可用，请使用账号登录'
    if (!demo && error.status === 401) return '用户名或密码错误'
  }
  return '暂时无法登录，请检查网关或重试'
}
