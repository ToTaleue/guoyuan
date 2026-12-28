import { expect, test } from '@playwright/test'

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
  const received = new Set<string>()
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
  expect(largestSnapshot).toBeLessThan(64 * 1024)
  expect(sockets).toBe(1)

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
  console.log(`浏览器通过 WebSocket 收到 ${received.size} 条唯一预警，首条为 ${firstAlert?.trade_date} ${firstAlert?.display_name}`)
})
