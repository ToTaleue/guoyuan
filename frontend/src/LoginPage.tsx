import { Alert, Button, Card, Form, Input } from 'antd'
import { useState } from 'react'
import { ApiError, login, type Session } from './api'
import { MarketBackdrop } from './MarketBrand'
import { LoadingSpinner } from './Loading'

export default function LoginPage({ onLogin }: { onLogin: (session: Session) => void }) {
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
        <Button htmlType="submit" type="primary" block loading={loading && { icon: <LoadingSpinner/> }}>登录</Button>
      </Form>
    </Card>
  </main>
}
