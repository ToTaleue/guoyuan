import { ProLayout } from '@ant-design/pro-layout'
import { Card, Empty, Result, Typography } from 'antd'
import { Link, Navigate, Route, Routes, useLocation } from 'react-router'

const pages = [
  { path: '/history', name: '历史行情与事件', empty: '待接入历史行情和经济日历' },
  { path: '/catalog', name: '数据目录', empty: '待接入数据集和来源信息' },
]

export function App() {
  const location = useLocation()

  return (
    <ProLayout
      title="市场状态监控"
      logo={false}
      layout="mix"
      locale="zh-CN"
      location={location}
      route={{ routes: pages }}
      menu={{ locale: false }}
      menuItemRender={(item, menuItem) => (
        item.path ? <Link to={item.path}>{menuItem}</Link> : menuItem
      )}
    >
      <main>
        <Routes>
          <Route index element={<Navigate replace to="/history" />} />
          {pages.map((page) => (
            <Route key={page.path} path={page.path} element={(
              <>
                <Typography.Title level={1}>{page.name}</Typography.Title>
                <Card><Empty description={page.empty} /></Card>
              </>
            )} />
          ))}
          <Route path="*" element={(
            <Result status="404" title="找不到页面" extra={<Link to="/history">返回历史行情</Link>} />
          )} />
        </Routes>
      </main>
    </ProLayout>
  )
}
