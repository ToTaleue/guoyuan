import { Button, Result } from 'antd'
import { Component, type ReactNode } from 'react'
import { Link } from 'react-router'

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <Result status="error" title="页面加载异常" subTitle="发生意外错误，请刷新重试或返回首页。"
      extra={[<Button key="reload" type="primary" onClick={() => window.location.reload()}>刷新页面</Button>,
        <Link key="home" to="/">返回首页</Link>]}/>
  }
}
