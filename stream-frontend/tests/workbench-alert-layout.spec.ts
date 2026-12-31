import { expect, test } from '@playwright/test'

test('keeps quotes visible with a full page of recent replay alerts', async ({ page }) => {
  const url = process.env.WORKBENCH_URL
  test.skip(!url, 'Requires the authenticated workbench')
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(url!)) throw Error('Local workbench only')
  const quote = {
    batch_id: 'a'.repeat(64), wind_code: 'TEST.SH', measure: 'close', display_name: '测试指数',
    trade_date: '2025-10-31', value: '302.4', change_unit: 'ratio', return_1d: 0.0123, revision: '1',
    volatility_20: 0.028, drawdown_20: -0.15, momentum_20: 0.04, trend_20: -0.01, rsi_14: 36,
    macd_hist_2x: -0.25, window_status: 'ok', state_name: '震荡',
  }
  const alerts = Array.from({ length: 30 }, (_, n) => ({
    ...quote, event_id: String(n), rule_version: 'b'.repeat(64), crossing: true, new_shock: false,
    volatility_95: 0.026, trade_date: '2025-10-' + String(31 - n).padStart(2, '0'),
  }))
  // No replay start, topic writes or model calls. Only the local browser uses these fixtures.
  await page.route('**/api/**', r => r.fulfill({ status: 503, json: {} }))
  await page.route('**/api/auth/login', r => r.fulfill({ json: { accessToken: 'fixture-admin', expiresIn: 3600, roles: ['ADMIN'] } }))
  await page.route('**/api/replay/news/recent', r => r.fulfill({ json: [] }))
  await page.route('**/api/replay/health', r => r.fulfill({ json: {
    kafka: { reachable: true, end: 105, committed: 100 },
    flink: { state: 'RUNNING', checkpoints: 12, failed: 1, completedAt: Date.parse('2025-10-31T00:30:00Z') },
    clickhouse: true, redis: true, refreshedAt: '2025-10-31T08:40:00Z',
  } }))
  await page.route('**/api/replay/status', r => r.fulfill({ json: { mode: 'file', phase: 'READY' } }))
  await page.route('**/api/replay/alerts/recent', r => r.fulfill({ json: alerts }))
  await page.route('**/api/replay/latest', r => r.fulfill({ json: { assets: [quote] } }))
  await page.routeWebSocket('**/ws/replay', socket => socket.send(JSON.stringify({ type: 'ready' })))
  await page.goto(url! + '/replay')
  await page.getByLabel('用户名').fill('fixture-admin')
  await page.getByLabel('密码').fill('fixture-password')
  await page.locator('button[type=submit]').click()
  const feed = page.getByRole('region', { name: '最近高波动预警' })
  const first = feed.locator('details').first()
  const last = feed.locator('details').last()
  const quoteRow = page.locator('tbody tr[data-row-key]').first()
  await expect(feed.locator('details')).toHaveCount(30)
  await expect(quoteRow).toContainText('测试指数')
  await expect(page.getByRole('button', { name: '继续回放' })).toBeVisible()
  await expect(page.getByText(/已读取上次回放记录/)).toBeVisible()
  const chain = page.getByRole('button', { name: /链路状态/ })
  await expect(chain.locator('.replay-chain-lights > span.is-ready')).toHaveCount(5)
  await chain.click()
  const drawer = page.getByRole('dialog', { name: '实时计算链路状态' })
  await expect(drawer).toContainText('消息末尾偏移')
  await expect(drawer).toContainText('105')
  await expect(drawer).toContainText('100')
  await expect(drawer).toContainText('未提交差值（含收盘封口标记）')
  await expect(drawer).toContainText('12 / 1')
  await expect(drawer).toContainText('RUNNING')
  await expect(drawer).toContainText('08:30:00')
  await expect(drawer).toContainText('16:40:00')
  await drawer.getByRole('button', { name: '关闭' }).click()
  await expect(drawer).not.toBeVisible()
  await first.locator('summary').click()
  await expect(first.locator('code')).toHaveText('b'.repeat(64))
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await feed.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    expect(await page.locator('.workspace-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await quoteRow.scrollIntoViewIfNeeded()
    await expect(quoteRow).toBeInViewport()
  }
  await last.locator('summary').click()
  await expect(last.locator('code')).toHaveText('b'.repeat(64))
  await quoteRow.scrollIntoViewIfNeeded()
  await expect(quoteRow).toBeInViewport()
})
