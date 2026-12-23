import { expect, test, type Page } from '@playwright/test'

async function exercise(page: Page, target: string) {
  const panel = page.getByRole('region', { name: '特征分析' })
  await expect(panel.locator('.fh-matrix b')).toHaveCount(16)
  await panel.getByRole('button', { name: '协方差' }).click()
  await expect(panel).toContainText('样本协方差')
  await panel.getByLabel('跨资产交易日').selectOption({ index: 2 })
  if (target.startsWith('workbench')) {
    const selected = await panel.getByLabel('跨资产交易日').inputValue()
    const updated = page.waitForResponse(r => r.url().includes('/api/features/v1/groups?') && r.ok())
    await page.getByRole('button', { name: /^刷\s*新$/ }).click()
    await updated
    await expect(panel.getByLabel('跨资产交易日')).toHaveValue(selected)
  }
  await panel.locator('.fh-comparison summary').click()
  await expect(panel.locator('.fh-votes > div')).toHaveCount(4)
  await expect(panel.locator('.fh-vote-labels')).toContainText('聚类投票')
  await panel.getByLabel('跨资产交易日').selectOption({ index: 0 })
  await expect(panel.locator('.fh-vote-labels')).not.toContainText('未齐备')
  await page.screenshot({ path: 'test-results/' + target + '-matrix.png', animations: 'disabled' })
  await panel.getByRole('button', { name: '技术指标' }).click()
  await expect(panel.getByRole('slider')).toHaveCount(2)
  await panel.getByRole('button', { name: '布林带' }).click()
  await expect(panel).toContainText('上轨')
  const cursor = panel.getByRole('slider').last()
  const day = await cursor.getAttribute('aria-valuetext')
  await cursor.press('ArrowLeft')
  await expect(cursor).not.toHaveAttribute('aria-valuetext', day!)
  await panel.getByRole('button', { name: '回到最新' }).click()
  await expect(cursor).toHaveAttribute('aria-valuetext', day!)
  await page.screenshot({ path: 'test-results/' + target + '-charts.png', animations: 'disabled' })
  await panel.getByRole('button', { name: '模型解释' }).click()
  await expect(panel.locator('.fh-contrib i').first()).toBeVisible()
  await expect(panel).toContainText('平方距离差')
  await panel.getByRole('button', { name: '事件与预警' }).click()
  await expect(panel.locator('.fh-signal').first()).toBeVisible()
  await panel.locator('.fh-signal summary').first().click()
  await expect(panel.locator('.fh-signal').first()).toContainText('guoyuan-events-v1')
  await panel.getByRole('button', { name: '更早事件' }).click()
  await expect(panel).toContainText('第 2 页')
  await panel.getByRole('button', { name: '全市场' }).click()
  await expect(panel).toContainText('第 1 页')
  await panel.getByRole('button', { name: '特征字典' }).click()
  await panel.getByLabel('搜索特征').fill('macd_dif')
  await expect(panel.locator('.fh-directory > div')).toHaveCount(1)
  if (target.startsWith('workbench')) {
    await panel.getByLabel('搜索特征').fill('macdDif')
    await expect(panel.locator('.fh-directory > div')).toHaveCount(1)
    await panel.locator('.fh-directory summary').click()
    await expect(panel.locator('.fh-directory')).toContainText('接口字段 macdDif')
  }
  await panel.locator('.fh-directory button').click()
  await panel.getByLabel('搜索特征').clear()
  await panel.getByLabel('特征范围').selectOption('watch')
  await expect(panel.locator('.fh-directory > div')).toHaveCount(1)
  const download = page.waitForEvent('download')
  await panel.getByRole('button', { name: '导出筛选结果' }).click()
  expect((await download).suggestedFilename()).toBe('guoyuan-features.json')
  if (process.env.CHECK_RESEARCH === 'true') {
    await panel.getByRole('button', { name: '研究回测' }).click()
    await expect(panel.locator('.fh-backtest > div')).toHaveCount(4)
    await panel.getByLabel('交易成本').selectOption('10')
    await panel.getByLabel('回测区间').selectOption('validation')
    await expect(panel.locator('.fh-portfolios > div')).toHaveCount(4)
    await expect(panel).toContainText('2024-')
    await page.screenshot({ path: 'test-results/' + target + '-research.png', animations: 'disabled' })
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

test('standalone features on historical data', async ({ page, request }) => {
  const snapshot = await (await request.get('/api/stream/latest')).json()
  test.skip(!snapshot.assets.some((row: { wind_code: string; model_version?: string; observations: string }) =>
    row.wind_code === '000300.SH' && row.model_version && Number(row.observations) >= 250),
    'Full warehouse replay required')
  await page.goto('/')
  await exercise(page, 'standalone')
})

for (const width of [1440, 390]) {
  test('authenticated feature workbench ' + width, async ({ page }) => {
    const workbench = process.env.WORKBENCH_URL
    test.skip(!workbench, 'Set WORKBENCH_URL to test the logged-in main workbench')
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(workbench!)) throw Error('Local workbench only')
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewportSize({ width, height: width > 500 ? 1000 : 844 })
    await page.goto(workbench!)
    await page.getByLabel('用户名').fill(process.env.GUOYUAN_AUTH_ADMIN_USERNAME!)
    await page.getByLabel('密码').fill(process.env.GUOYUAN_AUTH_ADMIN_PASSWORD!)
    await page.locator('button[type="submit"]').click()
    const history = page.waitForResponse(r => r.url().includes('/api/features/v1/history?') && r.ok())
    await page.locator('a[href="/features"]').click()
    const response = await history
    const query = new URL(response.url()).searchParams
    expect(query.get('assetId')).toMatch(/^[1-9][0-9]*$/)
    const [quote] = await response.json()
    expect(quote.assetId).toBe(query.get('assetId'))
    expect(quote.batchId).toBe(query.get('batchId'))
    expect(quote.windCode).toBe(query.get('windCode'))
    await expect(page.locator('.fh-summary')).toContainText('资产 ID ' + quote.assetId)
    await expect(page.locator('.fh-summary')).toContainText('有效变动 ' + quote.sampleCount + ' / 20')
    if (quote.availableAt == null) await expect(page.locator('.fh-summary')).toContainText('可用时间 未提供')
    await exercise(page, 'workbench-' + width)
    await page.getByRole('button', { name: '账户菜单' }).click()
    await page.getByText('外观', { exact: false }).first().click()
    await page.keyboard.press('Escape')
    await expect(page.locator('.workspace-account-menu')).not.toBeVisible()
    await page.locator('.fh-tabs').getByRole('button', { name: '跨资产' }).click()
    await expect(page.locator('.fh-matrix')).toBeVisible()
    await page.screenshot({ path: 'test-results/dark-' + width + '.png', animations: 'disabled' })
    expect(await page.locator('.workspace-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    expect(errors).toEqual([])
  })
}
