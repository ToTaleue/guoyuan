import { expect, test, type Page } from '@playwright/test'

const url = process.env.WORKBENCH_URL

test.beforeEach(async ({ page }) => {
  test.skip(!url, 'Requires a local workbench preview')
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(url!)) throw Error('Local workbench only')
  await page.route('**/api/**', r => r.fulfill({ status: 503, json: {} }))
})

async function login(page: Page, path: string, roles?: string[]) {
  await page.route('**/api/auth/login', r => r.fulfill({ json: { accessToken: 'fixture-token', expiresIn: 3600, roles } }))
  await page.goto(url! + path)
  await page.getByLabel('用户名').fill('fixture-user')
  await page.getByLabel('密码').fill('fixture-password')
  await page.locator('button[type=submit]').click()
  await expect(page.getByRole('button', { name: '账户菜单' })).toBeVisible()
}

test('degrades health polling without blocking quotes and expires on 401', async ({ page }) => {
  let polls = 0
  await page.route('**/api/replay/status', r => r.fulfill({ json: { mode: 'file', phase: 'SENT' } }))
  await page.route('**/api/replay/latest', r => r.fulfill({ json: { assets: [{
    batch_id: 'a', revision: 1, wind_code: 'TEST.SH', trade_date: '2025-10-31', display_name: '测试指数', value: 302,
    measure: 'close', change_unit: 'ratio', window_status: 'ok', state_name: '震荡',
  }] } }))
  await page.route('**/api/replay/{news,alerts}/recent', r => r.fulfill({ json: [] }))
  await page.route('**/api/replay/health', r => {
    expect(r.request().headers().authorization).toBe('Bearer fixture-token')
    return r.fulfill({ status: ++polls === 1 ? 503 : 401, json: {} })
  })
  await page.routeWebSocket('**/ws/replay', socket => socket.send(JSON.stringify({ type: 'ready' })))
  await login(page, '/replay', ['ADMIN'])
  await expect.poll(() => polls).toBe(1)
  await expect(page.getByRole('button', { name: /链路状态/ })).toContainText('暂不可用')
  await expect(page.locator('tbody tr[data-row-key]').first()).toContainText('测试指数')
  await page.getByRole('button', { name: /链路状态/ }).click()
  await expect(page.getByRole('dialog')).toContainText('链路状态暂不可用')
  await expect(page.getByRole('dialog')).toContainText('WebSocket')
  await expect(page.getByLabel('用户名')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('administrator creates accounts with validation, success and conflict feedback', async ({ page }) => {
  const submitted: unknown[] = []
  await page.route('**/api/auth/accounts', async r => {
    expect(r.request().method()).toBe('POST')
    expect(r.request().headers().authorization).toBe('Bearer fixture-token')
    expect(r.request().headers()['content-type']).toContain('application/json')
    const body = r.request().postDataJSON()
    submitted.push(body)
    const failures: Record<string, number> = { duplicate: 409, forbidden: 403, invalid: 400, expired: 401 }
    const status = failures[body.username]
    await r.fulfill(status ? { status, json: {} } : { status: 201, json: { username: body.username, role: 'USER' } })
  })
  await login(page, '/', ['ADMIN'])
  const open = async () => {
    await page.getByRole('button', { name: '账户菜单' }).click()
    await page.locator('.workspace-account-menu').getByRole('button', { name: '创建账号' }).click()
  }
  await open()
  const modal = page.getByRole('dialog', { name: '创建普通账号' })
  const user = modal.getByLabel('用户名')
  const password = modal.getByLabel('密码', { exact: true })
  const confirm = modal.getByLabel('确认密码')
  const submit = modal.getByRole('button', { name: '创建账号' })
  await submit.click()
  await expect(modal).toContainText('请输入用户名')
  await user.fill('ordinary')
  await password.fill('short')
  await confirm.fill('different')
  await submit.click()
  await expect(modal).toContainText('密码长度须为 15–256 位')
  await expect(modal).toContainText('两次输入的密码不一致')
  expect(submitted).toHaveLength(0)
  await password.fill('fixture-password-long')
  await confirm.fill('fixture-password-long')
  await submit.click()
  await expect(modal).toContainText('账号 ordinary 已创建（角色 USER）')
  expect(submitted).toEqual([{ username: 'ordinary', password: 'fixture-password-long' }])
  await expect(password).toHaveValue('')
  await expect(confirm).toHaveValue('')
  await user.fill('duplicate')
  await password.fill('fixture-password-long')
  await confirm.fill('fixture-password-long')
  await submit.click()
  await expect(modal).toContainText('用户名已被占用')
  await modal.getByRole('button', { name: /^关\s*闭$/ }).click()
  await open()
  await expect(password).toHaveValue('')
  await expect(confirm).toHaveValue('')
  await password.fill('fixture-password-long')
  await confirm.fill('fixture-password-long')
  for (const [username, feedback] of [['forbidden', '仅管理员可以创建账号'], ['invalid', '账号信息不符合要求']]) {
    await user.fill(username)
    await submit.click()
    await expect(modal).toContainText(feedback)
  }
  await user.fill('expired')
  await submit.click()
  await expect(modal).toHaveCount(0)
  await expect(page.getByLabel('用户名')).toBeVisible()
})

for (const roles of [['USER'], undefined]) {
  test(`hides account creation from ${roles ? 'ordinary users' : 'sessions without roles'}`, async ({ page }) => {
    await login(page, '/', roles)
    await page.getByRole('button', { name: '账户菜单' }).click()
    await expect(page.locator('.workspace-account-menu')).toBeVisible()
    await expect(page.locator('.workspace-account-menu').getByRole('button', { name: '创建账号' })).toHaveCount(0)
  })
}

test('renders quality advice alongside the seven data sources', async ({ page }) => {
  const check = (name: string, observed: number | null, expected: number | null, status: string, dimension = 'CONSISTENCY') =>
    ({ name, observed, expected, status, dimension })
  const baseline = check('warehouse_rows', 314269, 314269, 'PASS', 'COMPLETENESS')
  const source = (name: string, checks: ReturnType<typeof check>[], available = true) =>
    ({ source: name, available, batchId: null, readyAt: null, firstDate: null, lastDate: null, checks })
  await page.route('**/api/data/datasets', r => r.fulfill({ json: [] }))
  await page.route('**/api/data/sources', r => r.fulfill({ json: [] }))
  await page.route('**/api/data/quality', r => r.fulfill({ json: { checkedAt: '2025-10-31T00:00:00Z', sources: [
    source('dwd_asset_daily', [baseline, check('import_result_rows', 314269, 314269, 'PASS')]),
    source('dwd_indicator_value', [baseline, check('duplicate_keys', 2, 0, 'REVIEW'),
      check('missing_source_locator', 1, 0, 'REVIEW'), check('blank', 20, null, 'OBSERVED'), check('missing_available_at', 100, null, 'OBSERVED', 'TIMELINESS')]),
    source('dwd_calendar_release', [baseline, check('calendar_review', 4, 0, 'REVIEW'), check('unmapped_series', 3, 0, 'REVIEW'),
      check('rejected', 2, null, 'OBSERVED'), check('conflict', 1, null, 'OBSERVED')]),
    source('news', [baseline, check('search_rows', 314268, 314269, 'REVIEW')]),
    source('x_post', [check('warehouse_rows', 1, null, 'UNVERIFIED', 'COMPLETENESS'), check('missing_published_at', 1, null, 'OBSERVED', 'TIMELINESS')]),
    source('wechat', [check('warehouse_rows', 1, 2, 'REVIEW', 'COMPLETENESS')]),
    source('research_report', [], false),
  ] } }))
  await login(page, '/catalog', ['USER'])
  const table = page.getByRole('region', { name: '数据质量监控' }).getByRole('table')
  await expect(table.getByRole('row')).toHaveCount(8)
  await expect(table.getByRole('columnheader', { name: '核查与修复建议' })).toBeVisible()
  const row = (name: string) => table.getByRole('row').filter({ hasText: name })
  await expect(row('日行情')).toContainText('314,269')
  await expect(row('日行情')).toContainText('核心校验通过，无需修复')
  for (const text of ['待核查', '幂等导入', '源文件映射', '空白单元格已跳过', '补充采集时点']) await expect(row('指标观测')).toContainText(text)
  for (const text of ['待核查', 'calendar_value_issues.csv', 'calendar_value_corrections.csv', '拒收或冲突样本']) await expect(row('经济日历')).toContainText(text)
  await expect(row('金融新闻')).toContainText('重建搜索索引')
  await expect(row('科技帖')).toContainText('content-manifest')
  await expect(row('科技帖')).toContainText('补充采集时点')
  await expect(row('公众号')).toContainText('重跑入库')
  await expect(row('研报')).toContainText('确认就绪批次后重跑导入')
  await page.setViewportSize({ width: 320, height: 844 })
  expect(await page.locator('.workspace-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})

test('shows alert profile, run status, ledger and rule version in feature analysis', async ({ page }) => {
  const row = {
    batchId: 'a'.repeat(64), assetId: '1', windCode: '000300.SH', displayName: '沪深300', tradeDate: '2025-10-31',
    measure: 'close', value: 3000, qualityStatus: 'ok', sampleCount: 20, eventTypes: [], stateName: '震荡',
    featureVersion: 'v1', writtenAt: '2025-10-31T00:00:00Z', volatility20: .02, momentum20: .04,
  }
  await page.route('**/api/features/v1/latest', r => r.fulfill({ json: { batchId: row.batchId, assets: [row] } }))
  await page.route('**/api/features/v1/history?*', r => r.fulfill({ json: [row] }))
  await page.route('**/api/features/v1/events?*', r => r.fulfill({ json: [] }))
  const version = 'b'.repeat(64)
  await page.route('**/api/features/v1/alerts?*', r => r.fulfill({ json: {
    status: { profile: 'precise', ruleVersion: version, example: true, disabled: null, consuming: true, publishing: false,
      totals: { decisions: 1200, events: 9, pending: 2 } },
    history: { events: [{ eventId: '1', tradeDate: '2025-10-30', score: .83, crossing: true, newShock: false }] },
  } }))
  await login(page, '/features', ['USER'])
  await page.getByRole('button', { name: '事件与预警' }).click()
  const panel = page.getByRole('region', { name: '特征分析' })
  for (const text of ['严格档', '示例规则', '消费 运行中 · 发布 已暂停', '判断 1,200 条', '触发 9 条', '待发 2 条', '波动上穿']) await expect(panel).toContainText(text)
  await panel.getByText('规则版本', { exact: true }).click()
  await expect(panel.locator('code')).toHaveText(version)
  await page.setViewportSize({ width: 320, height: 844 })
  expect(await page.locator('.workspace-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})
