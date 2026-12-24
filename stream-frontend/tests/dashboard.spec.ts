import { test, expect } from '@playwright/test'
import type { Daily } from '../src/feed'

test('snapshot, live socket, asset, date range and provenance', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  const snapshot = await request.get('/api/stream/latest')
  expect(snapshot.ok()).toBeTruthy()
  const { assets } = await snapshot.json() as { assets: Daily[] }
  const bond = assets.find(a => a.measure === 'yield')!
  expect(bond).toBeTruthy()
  const socket = page.waitForEvent('websocket', ws => ws.url().endsWith('/ws/market'))
  await page.goto('/')
  expect((await socket).isClosed()).toBe(false)
  await expect(page.getByText('推送已连接', { exact: true })).toBeVisible()
  await expect(page.locator('.chart svg')).toBeVisible()
  await expect(page.locator('tbody tr')).toHaveCount(5)
  await page.getByText('20 日', { exact: true }).click()
  await expect(page.locator('.chart svg')).toBeVisible()
  await page.getByLabel('搜索资产').fill('---missing')
  await expect(page.getByText('未找到相关资产')).toBeVisible()
  await page.getByLabel('搜索资产').fill(bond.wind_code)
  await page.locator('button.asset').first().click()
  await expect(page.locator('.title-row h2')).toHaveText(bond.display_name)
  await expect(page.locator('.metrics')).toContainText('bp')
  await expect(page.locator('tbody tr').first()).toContainText(bond.trade_date)
  await page.getByRole('button', { name: '查看链路详情' }).click()
  await expect(page.getByText(bond.source_file_id, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.ant-drawer-content-wrapper')).not.toBeVisible()
  expect(errors).toEqual([])
})

for (const [width, height] of [[1440, 1050], [390, 844]]) {
  test('visible charts and no page overflow at width ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto('/')
    await expect(page.locator('.chart svg')).toBeVisible()
    await expect(page.locator('tbody tr')).toHaveCount(5)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(page.locator('.risk')).toBeVisible()
    await expect(page.getByText('正在读取预警记录…')).not.toBeVisible()
    await page.screenshot({ path: 'test-results/market-' + width + '.png', fullPage: true, animations: 'disabled' })
  })
}
