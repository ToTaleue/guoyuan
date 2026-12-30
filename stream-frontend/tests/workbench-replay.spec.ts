import { expect, test, type WebSocketRoute } from '@playwright/test'

test('starts workbench replay and receives and restores volatility alerts', async ({ page }) => {
  const url = process.env.WORKBENCH_REPLAY_URL
  test.skip(!url, 'Requires a workbench and a fresh on-demand replay project')
  test.setTimeout(150_000)

  await page.goto(`${url}/replay`)
  await page.getByLabel('用户名').fill(process.env.GUOYUAN_AUTH_ADMIN_USERNAME || 'admin')
  await page.getByLabel('密码').fill(process.env.GUOYUAN_AUTH_ADMIN_PASSWORD || '')
  let sockets = 0
  let heartbeats = 0
  let largestSnapshot = 0
  let snapshotAssets = 0
  let regressions = 0
  const latest = new Map<string, { trade_date: string; revision: bigint }>()
  const received = new Set<string>()
  const receivedNews = new Set<string>()
  const expectNews = process.env.REPLAY_MODE === 'demo' || process.env.REPLAY_NEWS_EXPECTED === 'true'
  let newsWarning = false
  let simulatedNews = false
  let firstAlert: { event_id: string; trade_date: string; display_name: string; simulated: boolean } | undefined
  page.on('websocket', socket => {
    if (!socket.url().endsWith('/ws/replay')) return
    sockets++
    socket.on('framereceived', ({ payload }) => {
      const frame = JSON.parse(payload.toString())
      if (frame.type === 'heartbeat') heartbeats++
      if (frame.type === 'snapshot') {
        largestSnapshot = Math.max(largestSnapshot, Buffer.byteLength(payload))
        snapshotAssets = Math.max(snapshotAssets, frame.assets.length)
        for (const row of frame.assets) {
          const key = `${row.batch_id}/${row.wind_code}/${row.measure}`
          const revision = BigInt(row.revision)
          const previous = latest.get(key)
          if (previous && (row.trade_date < previous.trade_date ||
            (row.trade_date === previous.trade_date && revision < previous.revision))) regressions++
          latest.set(key, { trade_date: row.trade_date, revision })
        }
      }
      if (frame.type === 'news.received') {
        receivedNews.add(frame.event.event_id)
        newsWarning ||= frame.event.alert_level !== 'info'
        simulatedNews ||= frame.event.simulated === true
      }
      if (frame.type !== 'alert.triggered') return
      firstAlert ??= frame.event
      received.add(frame.event.event_id)
    })
  })
  await page.getByRole('button', { name: /^登\s*录$/ }).click({ timeout: 10_000 })
  await expect(page.getByText('推送已连接')).toBeVisible({ timeout: 30_000 })
  const start = page.getByRole('button', { name: '开始回放' })
  await expect(start).toBeEnabled()
  await start.click()
  await expect(page.locator('tbody tr[data-row-key]').first()).toBeVisible({ timeout: 60_000 })
  await expect.poll(() => firstAlert?.simulated, { timeout: 90_000 }).toBe(process.env.REPLAY_MODE === 'demo')
  const alerts = page.locator('details[data-event-id]')
  const delivered = page.locator(`details[data-event-id="${firstAlert!.event_id}"]`)
  await expect(delivered).toBeVisible()
  await delivered.locator('summary').click()
  await expect(delivered.getByText('规则版本', { exact: false })).toBeVisible()
  await expect(page.getByText('行情已发送，预警随计算结果送达')).toBeVisible({ timeout: 90_000 })
  await expect.poll(() => snapshotAssets).toBe(process.env.REPLAY_MODE === 'demo' ? 4 : 39)
  await expect.poll(() => heartbeats, { timeout: 20_000 }).toBeGreaterThan(0)
  expect(largestSnapshot).toBeLessThan(30 * 1024)
  console.log(`最大行情帧 ${largestSnapshot} 字节`)
  expect(sockets).toBe(1)
  const news = page.locator('details[data-news-id]')
  if (expectNews) {
    await expect.poll(() => receivedNews.size).toBeGreaterThan(0)
    expect(newsWarning).toBe(true)
    expect(simulatedNews).toBe(process.env.REPLAY_MODE === 'demo')
    await expect(news.first()).toBeVisible()
    await page.getByRole('button', { name: '仅资讯预警' }).click()
    await expect(news.first()).toContainText('资讯预警')
    await news.first().locator('summary').click()
    await expect(news.first()).toContainText('来源记录')
    await page.getByRole('button', { name: '全部', exact: true }).click()
  }

  await page.getByRole('link', { name: '数据目录', exact: true }).click()
  await page.getByRole('link', { name: '实时回放', exact: true }).click()
  await expect(page.getByText('推送已连接')).toBeVisible()
  expect(sockets).toBeGreaterThan(1)
  await expect(alerts.first()).toBeVisible()
  await page.reload()
  await expect(alerts.first()).toBeVisible()
  await expect.poll(() => alerts.evaluateAll(nodes => {
    const values = nodes.map(node => node.getAttribute('data-event-id'))
    return values.length - new Set(values).size
  })).toBe(0)
  if (expectNews) {
    await expect(news.first()).toBeVisible()
    const keys = await page.evaluate(async () => {
      const session = JSON.parse(sessionStorage.getItem('guoyuan.auth.session')!)
      const response = await fetch('/api/replay/news/recent', { headers: { Authorization: `Bearer ${session.accessToken}` } })
      if (!response.ok) throw Error(`News API ${response.status}`)
      return (await response.json() as {event_id: string}[]).map(item => item.event_id).sort()
    })
    expect(keys.length).toBeGreaterThan(0)
    expect(keys.length).toBeLessThanOrEqual(50)
    expect(new Set(keys).size).toBe(keys.length)
    await expect.poll(() => news.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-news-id')).sort())).toEqual(keys)
    console.log(`资讯 WS ${receivedNews.size} 条，刷新后补读 ${keys.length} 条`)
  }
  expect(regressions).toBe(0)
  console.log(`浏览器通过 WebSocket 收到 ${received.size} 条唯一预警，首条为 ${firstAlert?.trade_date} ${firstAlert?.display_name}`)
})

test('retains newer quotes across slow HTTP snapshots and socket reconnects', async ({ page }) => {
  const url = process.env.WORKBENCH_REPLAY_URL
  test.skip(!url, 'Requires a workbench')
  const quote = {
    batch_id: 'a'.repeat(64), wind_code: 'TEST.SH', measure: 'close', trade_date: '2025-10-02',
    revision: '9007199254740993', display_name: '测试指数', value: '302.4', change_unit: 'ratio',
    return_1d: 0.0123, volatility_20: null, window_status: 'warmup', state_name: null,
  }
  const stale = { ...quote, revision: '9007199254740992', value: '201.3' }
  const bond = { ...quote, wind_code: 'BOND', measure: 'yield', display_name: '测试债券', value: '2.1',
    change_unit: 'bp', yield_change_1d_bp: 1.25, window_status: 'ok', state_name: '稳定' }
  const username = process.env.GUOYUAN_AUTH_ADMIN_USERNAME || 'admin'
  const response = await page.request.post(`${url}/api/auth/login`, { data: {
    username, password: process.env.GUOYUAN_AUTH_ADMIN_PASSWORD,
  } })
  expect(response.ok()).toBe(true)
  const { accessToken, expiresIn, roles } = await response.json()
  await page.addInitScript(session => sessionStorage.setItem('guoyuan.auth.session', JSON.stringify(session)),
    { username, accessToken, expiresAt: Date.now() + expiresIn * 1000, roles })
  await page.route('**/api/replay/status', route => route.fulfill({ json: { mode: 'file', phase: 'SENT' } }))
  await page.route('**/api/replay/alerts/recent', route => route.fulfill({ json: [] }))
  const item = { event_id: 'a'.repeat(64), trade_date: '2025-10-02', published_at: '2025-10-02', title: '测试资讯',
    source: '测试来源', source_record_key: 'fixture', summary: '测试摘要', content_id: '42',
    sentiment: 'negative', alert_level: 'high', matched_keywords: ['加息'], asset_ids: [], wind_codes: ['TEST.SH'] }
  const missed = { ...item, event_id: 'b'.repeat(64), title: '断线期间资讯' }
  let newsReads = 0
  await page.route('**/api/replay/news/recent', route => route.fulfill({ json: ++newsReads > 2 ? [item, missed] : [item] }))
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket('**/ws/replay', socket => { sockets.push(socket) })
  let requests = 0
  let releaseSlowResponse!: () => void
  const slowResponse = new Promise<void>(resolve => { releaseSlowResponse = resolve })
  await page.route('**/api/replay/latest', async route => {
    const id = ++requests
    if (id === 1) await route.fulfill({ json: { assets: [] } })
    else if (id === 2) {
      await slowResponse
      await route.fulfill({ json: { assets: [stale] } })
    } else await route.fulfill({ json: { assets: [stale, bond] } })
  })
  const indexRow = page.getByRole('row').filter({ hasText: '测试指数' })
  await page.goto(`${url}/replay`)
  await expect.poll(() => [sockets.length, requests]).toEqual([1, 1])
  sockets[0].send(JSON.stringify({ type: 'ready' }))
  await expect.poll(() => requests).toBe(2)
  sockets[0].send(JSON.stringify({ type: 'snapshot', assets: [quote] }))
  sockets[0].send(JSON.stringify({ type: 'news.received', event: item }))
  await expect(page.locator('details[data-news-id]')).toHaveCount(1)
  await expect(indexRow).toContainText('302.4')
  await expect(indexRow).toContainText('1.23%')
  await expect(indexRow).toContainText('窗口预热中')
  const slowFinished = page.waitForResponse('**/api/replay/latest')
  releaseSlowResponse()
  await slowFinished
  sockets[0].close()
  await expect.poll(() => sockets.length).toBe(2)
  sockets[1].send(JSON.stringify({ type: 'ready' }))
  const bondRow = page.getByRole('row').filter({ hasText: '测试债券' })
  await expect(bondRow).toContainText('1.25 bp')
  await expect(bondRow).toContainText('稳定')
  await expect(indexRow).toContainText('302.4')
  await expect(page.locator('details[data-news-id]')).toHaveCount(2)
  await expect(page.getByText('断线期间资讯')).toBeVisible()
})
