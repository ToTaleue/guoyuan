import { Alert, Form, Input, Modal } from 'antd'
import { useEffect, useRef, useState } from 'react'
import { ApiError, request } from './api'

type Credentials = { username: string; password: string; confirmPassword: string }
type Account = { username: string; role: string }

export default function AccountModal({ token, onClose, onSessionExpired }: {
  token: string; onClose: () => void; onSessionExpired: () => void
}) {
  const [form] = Form.useForm<Credentials>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<Account>()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  async function submit({ username, password }: Credentials) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    setError('')
    setCreated(undefined)
    try {
      const account = await request<Account>('/api/auth/accounts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }), signal: controller.signal,
      }, token)
      if (controller.signal.aborted) return
      form.resetFields()
      setCreated(account)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof ApiError) {
        if (error.status === 401) {
          form.resetFields()
          onClose()
          onSessionExpired()
          return
        }
        if (error.status === 403) setError('仅管理员可以创建账号')
        else if (error.status === 409) setError('用户名已被占用')
        else if (error.status === 400) setError('账号信息不符合要求，请检查用户名和密码')
        else setError('创建账号失败，请稍后重试')
      } else setError('创建账号失败，请稍后重试')
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  function close() {
    form.resetFields()
    onClose()
  }

  return <Modal open title="创建普通账号" okText="创建账号" cancelText="关闭" onOk={() => form.submit()}
    onCancel={close} confirmLoading={loading} maskClosable={!loading} closable={!loading}
    keyboard={!loading} cancelButtonProps={{ disabled: loading }}>
    {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}/>}
    {created && <Alert type="success" showIcon message={`账号 ${created.username} 已创建（角色 ${created.role}）`} style={{ marginBottom: 16 }}/>}
    <Form form={form} layout="vertical" requiredMark={false} onFinish={submit} disabled={loading}>
      <Form.Item name="username" label="用户名" rules={[
        { required: true, whitespace: true, message: '请输入用户名' },
        { max: 64, message: '用户名最多 64 个字符' },
      ]}>
        <Input autoComplete="off"/>
      </Form.Item>
      <Form.Item name="password" label="密码" extra="至少 15 位，最多 256 位" rules={[
        { required: true, whitespace: true, message: '请输入密码' },
        { min: 15, max: 256, message: '密码长度须为 15–256 位' },
      ]}>
        <Input.Password autoComplete="new-password"/>
      </Form.Item>
      <Form.Item name="confirmPassword" label="确认密码" dependencies={['password']} rules={[
        { required: true, message: '请确认密码' },
        ({ getFieldValue }) => ({ validator(_, value) {
          return !value || value === getFieldValue('password') ? Promise.resolve() : Promise.reject(new Error('两次输入的密码不一致'))
        } }),
      ]}>
        <Input.Password autoComplete="new-password"/>
      </Form.Item>
    </Form>
  </Modal>
}
