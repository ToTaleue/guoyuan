import { test, expect } from '@playwright/test'
import type { Daily } from '../src/feed'

test('risk history, stable event IDs, scope and evidence', async ({ page, request }) => {
  const { assets } = await (await request.get('/api/stream/latest')).json() as { assets: Daily[] }
  const asset = assets.find(a => a.wind_code === '000300.SH') || assets[0]
  const params = { batch: asset.batch_id, asset: asset.wind_code, measure: asset.measure }
  const url = '/api/stream/alerts'
  const info = await request.get(url, { params })
  expect(info.status()).toBe(200)
  const { status, history } = await info.json()
  await page.goto('/')
  await expect(page.getByRole('article', { name: '高波动预警' })).toBeVisible()
  if (status.disabled) {
    await expect(page.locator('.risk')).toContainText(/预警规则已关闭|等待加载历史预警规则/)
    return
  }
  expect(status.consuming).toBe(true)
  expect(status.totals.events).toBeGreaterThan(0)
  await expect(page.getByText('预警推送已连接', { exact: true })).toBeVisible()
  const buttons = page.locator('.alert-row')
  await expect(buttons).toHaveCount(Math.min(3, history.recent.length))
  const newest = history.recent[0]
  await expect(buttons.first()).toContainText(newest.display_name)
  await buttons.first().click()
  await expect(page.locator('.evidence')).toContainText(newest.event_id)
  await expect(page.locator('.evidence')).toContainText(newest.rule_version)
  if (newest.onset_alert) {
    await expect(page.locator('.evidence')).toContainText('首发提醒')
    await expect(page.locator('.evidence')).toContainText(newest.onset_version)
    await expect(page.locator('.evidence')).toContainText((100 * newest.onset_score).toFixed(3))
  }
  await page.keyboard.press('Escape')
  await page.getByText('当前资产', { exact: true }).click()
  await expect(buttons).toHaveCount(Math.min(3, history.events.length))
  if (!history.events.length) await expect(page.locator('.risk')).toContainText('暂无高波动预警')
  const selected = { ...params, asset:newest.wind_code, measure:newest.measure, before:newest.trade_date }
  const older = await (await request.get(url, { params: selected })).json()
  for (const e of older.history.events) expect(e.trade_date < newest.trade_date).toBeTruthy()
  const invalid: Record<string, string | number>[] = [{ limit: 101 }, { asset: 'X/Y' }, { batch: 'abc' }]
  for (const patch of invalid) {
    expect((await request.get(url, { params: { ...params, ...patch } })).status()).toBe(400)
  }
})

test('all-asset risk ranking only includes matching as-of dates and links to the asset', async ({ page, request }) => {
  const { assets } = await (await request.get('/api/stream/latest')).json() as { assets: Daily[] }
  const asset = assets.find(a => a.wind_code === '000300.SH') || assets[0]
  const params = { batch: asset.batch_id, asset: asset.wind_code, measure: asset.measure }
  const data = await (await request.get('/api/stream/alerts', { params })).json()
  if (data.status.disabled) return
  type Summary = { code: string; measure: string; score: number; day: string; watch: boolean; watchEntry?: boolean
    onsetAlert?: boolean; lowOnset?: boolean; calmLowOnset?: boolean }
  const overview = data.history.overview as Summary[]
  const ranked = overview.filter(s => assets.some(a => a.wind_code === s.code && a.measure === s.measure &&
    a.trade_date === s.day && a.batch_id === asset.batch_id))
    .sort((x, y) => y.score - x.score || x.code.localeCompare(y.code))
  const watching = ranked.filter(s => s.watch)
  await page.goto('/')
  await page.locator('.scores-link').click()
  const list = page.locator('.score-list')
  const rows = list.locator('.score-row')
  await expect(list).toBeInViewport({ ratio: 0.01 })
  await expect.poll(() => list.evaluate(node => {
    const rect = node.getBoundingClientRect()
    return rect.left >= 0 && rect.right <= innerWidth
  })).toBe(true)
  await expect(rows).toHaveCount(ranked.length)
  await expect(rows.first()).toContainText(ranked[0].code)
  await expect(rows.first()).toContainText((100 * ranked[0].score).toFixed(1))
  await list.locator('.ant-segmented').getByText('持续关注', { exact: true }).click()
  await expect(rows).toHaveCount(watching.length)
  if (!watching.length) await expect(list).toContainText('均未超过关注线')
  await list.locator('.ant-segmented').getByText('新进关注', { exact: true }).click()
  const entries = watching.filter(s => s.watchEntry)
  await expect(rows).toHaveCount(entries.length)
  if (!entries.length) await expect(list).toContainText('当前没有新进关注的资产')
  else await expect(rows.first()).toContainText(entries[0].code)
  if (data.status.profile === 'discovery') {
    await list.locator('.ant-segmented').getByText('首发提醒', { exact: true }).click()
    const first = ranked.filter(s => s.onsetAlert)
    await expect(rows).toHaveCount(first.length)
    if (!first.length) await expect(list).toContainText('当前没有首发提醒')
    for (const [i, item] of first.entries()) {
      await expect(rows.nth(i)).toContainText(item.code)
      await expect(rows.nth(i)).toContainText('首发分')
    }
    if (ranked.some(s => s.lowOnset != null)) {
      for (const [label, flag] of [['低首发分', 'lowOnset'], ['平静低分', 'calmLowOnset']] as const) {
        await list.locator('.ant-segmented').getByText(label, { exact: true }).click()
        const candidates = ranked.filter(s => s[flag])
        await expect(rows).toHaveCount(candidates.length)
        for (const [i, item] of candidates.entries()) {
          expect(item.lowOnset && !item.onsetAlert).toBeTruthy()
          await expect(rows.nth(i)).toContainText(item.code)
          await expect(rows.nth(i)).toContainText('首发分')
        }
      }
    }
  }
  await list.getByText('全部已评分', { exact: true }).click()
  const target = ranked.findIndex(s => s.code !== asset.wind_code)
  expect(target).toBeGreaterThanOrEqual(0)
  await rows.nth(target).click()
  await expect(page.locator('.asset-code')).toHaveText(ranked[target].code)
  await expect(page.locator('.asof')).toContainText(ranked[target].day)
})
