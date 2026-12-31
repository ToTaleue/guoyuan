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

for (const mode of ['password', 'demo'] as const) {
  test(`waits for the logout cookie response before ${mode} login`, async ({ page }) => {
    const operations: string[] = []
    let releaseLogout!: () => void
    const waitForLogout = new Promise<void>(resolve => { releaseLogout = resolve })
    await page.route('**/api/auth/login-options', r => r.fulfill({ json: { demoLoginEnabled: true } }))
    await page.route('**/api/auth/logout', async r => {
      operations.push('logout-start')
      expect(r.request().method()).toBe('POST')
      await waitForLogout
      await r.fulfill({ status: 204 })
      operations.push('logout-end')
    })
    await login(page, '/', ['USER'])
    await page.route('**/api/auth/{login,demo}', r => {
      operations.push('login')
      return r.fulfill({ json: { accessToken: 'next-token', expiresIn: 3600, roles: ['USER'] } })
    })
    await page.getByRole('button', { name: '账户菜单' }).click()
    await page.getByRole('button', { name: '退出登录' }).click()
    await expect(page.getByLabel('用户名')).toBeVisible()
    await expect.poll(() => operations).toEqual(['logout-start'])
    expect(await page.evaluate(() => sessionStorage.getItem('guoyuan.auth.session'))).toBeNull()
    if (mode === 'demo') {
      await page.getByRole('button', { name: /体验登录/ }).click()
    } else {
      await page.getByLabel('用户名').fill('next-user')
      await page.getByLabel('密码').fill('next-password')
      await page.locator('button[type=submit]').click()
    }
    expect(operations).toEqual(['logout-start'])
    releaseLogout()
    await expect(page.getByRole('button', { name: '账户菜单' })).toBeVisible()
    expect(operations).toEqual(['logout-start', 'logout-end', 'login'])
  })
}

test('applies the saved dark theme before the app script loads', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('guoyuan.appearance', 'dark'))
  await page.route('**/assets/*.js', route => route.abort())
  await page.goto(url!)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('#root')).toBeEmpty()
  await page.unroute('**/assets/*.js')
  await login(page, '/')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: '账户菜单' }).click()
  await page.getByRole('button', { name: '外观 深色' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect.poll(() => page.evaluate(() => localStorage.getItem('guoyuan.appearance'))).toBe('light')
})

test('keeps preferences and login usable when browser storage fails', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    for (const method of ['getItem', 'setItem', 'removeItem']) {
      Object.defineProperty(Storage.prototype, method, {
        value: () => { throw new DOMException('Storage unavailable', 'SecurityError') },
      })
    }
  })
  await login(page, '/history', ['USER'])
  await page.getByRole('button', { name: '折叠导航' }).click()
  await expect(page.getByRole('button', { name: '展开导航' })).toBeVisible()
  await page.getByRole('button', { name: '账户菜单' }).click()
  await page.getByRole('button', { name: '外观 浅色' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(page.getByLabel('用户名')).toBeVisible()
  expect(errors).toEqual([])
})

test('recovers navigation after a lazy route fails to load', async ({ page }) => {
  await page.route('**/assets/ReplayPage-*.js', route => route.abort())
  await login(page, '/replay', ['USER'])
  await expect(page.getByText('页面加载异常')).toBeVisible()
  await expect(page.getByRole('button', { name: '刷新页面' })).toBeVisible()
  await page.getByRole('link', { name: '返回首页' }).click()
  await expect(page.getByRole('heading', { name: '市场概况' })).toBeVisible()
  await expect(page.getByText('页面加载异常')).toHaveCount(0)
})

test('pauses replay and sidebar requests while hidden and refreshes on return', async ({ page }) => {
  const calls = { status: 0, health: 0, alerts: 0 }
  await page.clock.install()
  await page.route('**/api/replay/status', r => {
    calls.status++
    return r.fulfill({ json: { mode: 'file', phase: 'READY' } })
  })
  await page.route('**/api/replay/health', r => {
    calls.health++
    return r.fulfill({ json: {} })
  })
  await page.route('**/api/features/v1/latest', r => {
    calls.alerts++
    return r.fulfill({ json: { batchId: 'fixture', assets: [] } })
  })
  await page.route('**/api/replay/latest', r => r.fulfill({ json: { assets: [] } }))
  await page.route('**/api/replay/{news,alerts}/recent', r => r.fulfill({ json: [] }))
  await page.routeWebSocket('**/ws/replay', socket => socket.send(JSON.stringify({ type: 'ready' })))
  await login(page, '/replay', ['ADMIN'])
  await expect(page.getByText('推送已连接')).toBeVisible()
  await expect.poll(() => Object.values(calls).every(count => count > 0)).toBe(true)
  const visibility = (hidden: boolean) => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  await visibility(true)
  const baseline = { ...calls }
  await page.clock.fastForward(31_000)
  expect(calls).toEqual(baseline)
  await visibility(false)
  await expect.poll(() => calls).toEqual({ status: baseline.status + 1, health: baseline.health + 1, alerts: baseline.alerts + 1 })
})

test('compares matching trading dates, excludes yields from rankings and opens the right asset', async ({ page }) => {
  const series = (windCode: string, name: string, values: number[], measure = 'close') => ({
    asset: { assetId: windCode, windCode, name, startDate: '2026-04-01', measure, unit: 'index_points', assetClass: '指数' },
    points: values.map((value, i) => ({ tradeDate: '2026-04-0' + (i + 1), value })),
  })
  const a = series('000300.SH', '沪深300', [100, 105, 110])
  const b = series('SPX.GI', '标普500', [100, 0, 90])
  b.points.splice(1, 1)
  const older = series('OLD', '休市标的', [10, 20])
  const bond = series('YIELD', '国债', [1, 2, 3], 'yield')
  await page.route('**/api/data/datasets', r => r.fulfill({ json: [] }))
  await page.route('**/api/data/assets/summary', r => r.fulfill({ json: { batchId: 'fixture', assets: [a, b, older, bond] } }))
  await page.route('**/api/data/assets/SPX.GI/daily**', r => r.fulfill({ json: {
    batchId: 'fixture', from: b.asset.startDate, points: b.points,
  } }))
  await login(page, '/')
  await expect(page.getByRole('heading', { name: '市场概况' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '行情指标' })).toBeVisible()
  const chart = page.getByRole('slider', { name: '查看对比日期' })
  await page.getByRole('button', { name: '休市标的' }).click()
  await expect(page.locator('.comparison footer')).toContainText('2 个共同交易日')
  await chart.press('End')
  await expect(page.locator('.compare-tip')).toContainText('+10.00%')
  await expect(page.locator('.compare-tip')).toContainText('-10.00%')
  await expect(page.locator('.home-movers')).toContainText('2 个价格标的')
  await expect(page.locator('.home-movers ol')).toContainText('沪深300')
  await page.getByRole('button', { name: '跌幅榜' }).click()
  await expect(page.locator('.home-movers ol')).toContainText('标普500')
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 820 })
    await expect.poll(() => page.locator('.workspace-content').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }
  await page.getByRole('button', { name: '打开导航' }).click()
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '打开导航' })).toBeFocused()
  await page.locator('.home-movers li a').click()
  await expect(page.locator('.price-header h2')).toContainText('标普500')
})

test('only reserves a reading pane when the content list has a selection', async ({ page }) => {
  const item = {
    contentId: '1', sourceType: 'news', title: '历史资讯', contentDate: '2025-01-02',
    publishedAt: null, publisher: null, sourceCoverage: 'metadata_only', previewText: null,
    detailRevision: '1', highlights: [],
  }
  await page.route('**/api/data/content/publishers', r => r.fulfill({ json: [] }))
  await page.route('**/api/data/content?*', r => {
    const items = new URL(r.request().url()).searchParams.has('from') ? [] : [item]
    return r.fulfill({ json: { items, nextCursor: null, totalCount: items.length } })
  })
  await login(page, '/content')
  const results = page.locator('.cp-results')
  await expect(page.locator('.cp-date-presets button[aria-pressed=true]')).toHaveText('全部')
  await expect(page.locator('.cp-direction-filter')).toHaveAttribute('aria-pressed', 'true')
  await expect(results).toContainText(item.title)
  await page.locator('.cp-date-presets button').first().click()
  await expect(results).toContainText('没有符合条件的资讯')
  await expect.poll(() => results.evaluate(el => el.parentElement!.clientWidth - el.clientWidth)).toBeLessThanOrEqual(2)
  await page.getByRole('button', { name: '查看全部', exact: true }).click()
  await expect(results).toContainText(item.title)
  await expect(page.locator('.cp-reading-panel')).toBeVisible()
})

test('degrades health polling without blocking quotes and expires on 401', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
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
  await page.routeWebSocket('**/ws/replay', socket => {
    socket.send('{malformed')
    socket.send('null')
    socket.send(JSON.stringify({ type: 'ready' }))
  })
  await login(page, '/replay', ['ADMIN'])
  await expect(page.getByText('推送已连接')).toBeVisible()
  expect(errors).toEqual([])
  await expect.poll(() => polls).toBe(1)
  await expect(page.getByRole('button', { name: /链路状态/ })).toContainText('暂不可用')
  await expect(page.locator('.replay-quotes tbody tr[data-row-key]').first()).toContainText('测试指数')
  await expect(page.locator('.replay-kpis dd')).toHaveCount(6)
  await expect(page.locator('.replay-chart')).toBeVisible()
  await page.getByRole('button', { name: /链路状态/ }).click()
  await expect(page.getByRole('dialog')).toContainText('链路状态暂不可用')
  await expect(page.getByRole('dialog')).toContainText('WebSocket')
  await expect(page.getByLabel('用户名')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(errors).toEqual([])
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

for (const roles of [['USER'], undefined]) {
  test(`limits data and operations to administrators for ${roles ? 'ordinary users' : 'sessions without roles'}`, async ({ page }) => {
    const blocked: string[] = []
    await page.route('**/api/{data/datasets,data/sources**,data/quality,data/calendar/quality,data/lineage/**,replay/health,monitoring/**}', r => {
      blocked.push(r.request().url())
      return r.fulfill({ status: 403, json: {} })
    })
    const asset = { assetId: '1', windCode: '000300.SH', name: '沪深300', startDate: '2025-10-31', measure: 'close', unit: 'index_points', assetClass: '指数' }
    const point = { tradeDate: '2025-10-31', value: 3000, sourceFileId: 'fixture-source', sourceLine: 2 }
    await page.route('**/api/data/assets/summary', r => r.fulfill({ json: { batchId: 'fixture', assets: [{ asset, points: [point] }] } }))
    await page.route('**/api/data/assets/1/daily**', r => r.fulfill({ json: { batchId: 'fixture', from: asset.startDate, points: [point] } }))
    await page.route('**/api/data/calendar**', r => r.fulfill({ json: { date: '2025-10-31', events: [], batchId: 'fixture' } }))
    await page.route('**/api/data/indicators', r => r.fulfill({ json: [{ indicatorId: '1', code: 'fixture', name: '测试指标', frequency: 'daily', unit: '点', coverage: { startDate: '2025-10-30', endDate: '2025-10-31', rowCount: 2 } }] }))
    await page.route('**/api/data/indicators/1/observations?*', r => r.fulfill({ json: { indicatorId: '1', from: '2025-10-30', to: '2025-11-01', batchId: 'fixture', points: [{ date: '2025-10-30', value: 8, sourceFileId: 'fixture-source', sourceSheet: 'X01', sourceRow: 2, sourceColumn: 'A' }, { date: '2025-10-31', value: 10, sourceFileId: 'fixture-source', sourceSheet: 'X01', sourceRow: 3, sourceColumn: 'A' }] } }))
    let phase = 'READY'
    let round = 1
    const controls: string[] = []
    const status = () => ({ mode: 'file', phase, round })
    await page.route('**/api/replay/status', r => r.fulfill({ json: status() }))
    await page.route('**/api/replay/latest', r => r.fulfill({ json: { assets: [], round } }))
    await page.route('**/api/replay/{news,alerts}/recent', r => r.fulfill({ json: [] }))
    await page.route('**/api/replay/{start,reset}', r => {
      expect(r.request().method()).toBe('POST')
      expect(r.request().headers().authorization).toBe('Bearer fixture-token')
      const action = new URL(r.request().url()).pathname.split('/').at(-1)!
      controls.push(action)
      phase = action === 'start' ? 'RUNNING' : 'READY'
      if (action === 'reset') round++
      return r.fulfill({ json: status() })
    })
    await page.routeWebSocket('**/ws/replay', socket => socket.send(JSON.stringify({ type: 'ready' })))
    await login(page, '/', roles)
    const nav = page.getByRole('navigation', { name: '主导航' })
    for (const name of ['数据资产', '数据血缘', '运行监控']) await expect(nav.getByRole('link', { name })).toHaveCount(0)
    await expect(nav.getByText('数据与运维')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '市场概况' })).toBeVisible()
    await expect(page.getByText('数据概况')).toHaveCount(0)
    for (const path of ['/catalog', '/lineage', '/monitoring']) {
      await page.goto(url! + path)
      await expect(page.getByText('无权访问')).toBeVisible()
      await expect(page.getByRole('link', { name: '返回首页' })).toBeVisible()
    }
    await nav.getByRole('link', { name: '行情指标' }).click()
    await expect(page.locator('.price-header h2')).toContainText(asset.name)
    await expect(page.getByRole('button', { name: /源文件/ })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '查看数据血缘' })).toHaveCount(0)
    await page.getByRole('tab', { name: '指标观测' }).click()
    const observation = page.getByRole('slider', { name: '指标历史观测折线图' })
    await observation.focus()
    await expect(observation).toHaveAttribute('aria-valuenow', '1')
    await observation.press('ArrowLeft')
    await expect(observation).toHaveAttribute('aria-valuetext', '2025-10-30，8 点')
    await expect(page.locator('.indicator-reading')).toContainText('2025-10-30')
    await observation.press('ArrowRight')
    await expect(observation).toHaveAttribute('aria-valuenow', '1')
    await observation.press('Home')
    await expect(observation).toHaveAttribute('aria-valuenow', '0')
    await observation.press('End')
    await expect(observation).toHaveAttribute('aria-valuenow', '1')
    await observation.press('Home')
    await observation.press('Escape')
    await expect(observation).toHaveAttribute('aria-valuenow', '1')
    await page.getByText('观测明细 · 2 条').click()
    await expect(page.getByRole('columnheader', { name: '观测日期' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: '源行列' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '查看数据血缘' })).toHaveCount(0)
    await page.getByRole('tab', { name: '经济日历' }).click()
    await expect(page.getByRole('columnheader', { name: '实际值' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: '来源' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '查看数据血缘' })).toHaveCount(0)
    await nav.getByRole('link', { name: '实时回放' }).click()
    const start = page.getByRole('button', { name: '开始回放' })
    await expect(start).toBeEnabled()
    await expect(page.getByRole('button', { name: /链路状态/ })).toHaveCount(0)
    await start.click()
    await expect.poll(() => controls).toEqual(['start'])
    await page.getByRole('button', { name: '重置回放' }).click()
    await page.getByRole('button', { name: /^重\s*置$/ }).click()
    await expect.poll(() => controls).toEqual(['start', 'reset'])
    await expect(start).toBeEnabled()
    expect(blocked).toEqual([])
  })
}

test('monitoring requires admin credentials and distinguishes expired sessions from forbidden requests', async ({ page }) => {
  let forbidden = true
  let calls = 0
  await page.route('**/api/monitoring/prometheus/*?*', r => {
    expect(r.request().headers().authorization).toBe('Bearer fixture-token')
    expect(new URL(r.request().url()).pathname).toMatch(/\/api\/monitoring\/prometheus\/query(?:_range)?$/)
    calls++
    return r.fulfill({ status: forbidden ? 403 : 401, json: {} })
  })
  await login(page, '/monitoring', ['ADMIN'])
  await expect(page.getByRole('alert')).toContainText('无权访问监控数据')
  await expect(page.getByRole('link', { name: '打开 Grafana' })).toHaveCount(0)
  expect(calls).toBeGreaterThan(0)
  forbidden = false
  await page.getByRole('button', { name: '手动刷新' }).click()
  await expect(page.getByLabel('用户名')).toBeVisible()
})

test('retries a 503 on the source list once and keeps manual retry available', async ({ page }) => {
  let calls = 0
  await page.route('**/api/data/sources', r => ++calls <= 2
    ? r.fulfill({ status: 503, json: { detail: 'Source catalog is unavailable' } })
    : r.fulfill({ json: [] }))
  await login(page, '/catalog', ['ADMIN'])
  await page.getByRole('button', { name: '逐文件核对' }).click()
  const files = page.locator('.catalog-panel').filter({ hasText: '逐文件核对' })
  const retry = files.getByRole('button', { name: '重试' })
  await expect(retry).toBeVisible()
  expect(calls).toBe(2)
  await retry.click()
  await expect(files.getByRole('status')).toHaveText('0 份文件')
  expect(calls).toBe(3)
})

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
  await login(page, '/catalog', ['ADMIN'])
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
  const filters = page.getByRole('group', { name: '按核查状态筛选来源' })
  await filters.getByRole('button', { name: /待核查/ }).click()
  await expect(table.getByRole('row')).toHaveCount(5)
  await expect(row('日行情')).toHaveCount(0)
  await filters.getByRole('button', { name: /全部来源/ }).click()
  await expect(table.getByRole('row')).toHaveCount(8)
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
  await login(page, '/alerts', ['USER'])
  const panel = page.locator('.feature-page')
  for (const text of ['严格档', '示例规则', '消费 运行中 · 发布 已暂停', '判断 1,200 条', '触发 9 条', '待发 2 条', '波动上穿']) await expect(panel).toContainText(text)
  await panel.getByText('规则版本', { exact: true }).click()
  await expect(panel.locator('code')).toHaveText(version)
  await page.setViewportSize({ width: 320, height: 844 })
  expect(await page.locator('.workspace-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})

const featureRow = {
  batchId: 'a'.repeat(64), assetId: '1', windCode: '000300.SH', displayName: '沪深300', tradeDate: '2025-10-31',
  measure: 'close', value: 3000, qualityStatus: 'ok', sampleCount: 20, eventTypes: [], stateName: '震荡',
  featureVersion: 'guoyuan-daily-v1', writtenAt: '2025-10-31T00:00:00Z', volatility20: .02, momentum20: .04,
  simulated: false,
}

async function mockFeatureRows(page: Page) {
  await page.route('**/api/features/v1/latest', r => r.fulfill({ json: { batchId: featureRow.batchId, assets: [featureRow] } }))
  await page.route('**/api/features/v1/history?*', r => r.fulfill({ json: [featureRow] }))
}

async function expectNoHorizontalOverflow(page: Page) {
  await page.setViewportSize({ width: 320, height: 844 })
  await expect.poll(() => page.locator('.workspace-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
}

test('keeps the feature snapshot, date controls and both chart cursors in sync', async ({ page }) => {
  const earlier = { ...featureRow, tradeDate: '2025-10-30', momentum20: -.0125, stateName: '防御' }
  await page.route('**/api/features/v1/latest', r => r.fulfill({ json: { batchId: featureRow.batchId, assets: [featureRow] } }))
  await page.route('**/api/features/v1/history?*', r => r.fulfill({ json: [featureRow, earlier] }))
  await login(page, '/features', ['USER'])
  const snapshot = page.getByRole('region', { name: '交易日快照' })
  const previous = snapshot.getByRole('button', { name: '前一交易日' })
  const next = snapshot.getByRole('button', { name: '后一交易日' })
  const plots = page.locator('.analysis-grid').getByRole('slider')
  await expect(plots).toHaveCount(2)
  await expect(next).toBeDisabled()
  await previous.click()
  await expect(previous).toBeDisabled()
  await expect(snapshot.locator('.fh-reading')).toContainText('防御')
  await expect(snapshot.locator('.fh-reading')).toContainText('-1.25%')
  await expect(page.locator('.analysis-grid .fh-plot').last().locator('.fh-legend')).toContainText('-1.25%')
  for (const plot of await plots.all()) await expect(plot).toHaveAttribute('aria-valuetext', earlier.tradeDate)
  await plots.last().press('ArrowRight')
  await expect(next).toBeDisabled()
  await expect(plots.first()).toHaveAttribute('aria-valuetext', featureRow.tradeDate)
  await expect(snapshot.locator('.fh-reading')).toContainText('4.00%')
  await expectNoHorizontalOverflow(page)
})

test('preserves feature date ranges and same-route navigation in the URL', async ({ page }) => {
  const earlier = { ...featureRow, tradeDate: '2025-10-30' }
  const first = { ...featureRow, tradeDate: '2025-10-29' }
  await page.route('**/api/features/v1/latest', r => r.fulfill({ json: { batchId: featureRow.batchId, assets: [featureRow] } }))
  await page.route('**/api/features/v1/history?*', r => {
    const before = new URL(r.request().url()).searchParams.get('before')
    return r.fulfill({ json: [featureRow, earlier, first].filter(row => !before || row.tradeDate < before) })
  })
  await login(page, '/features', ['USER'])
  const from = page.getByLabel('起始日')
  const to = page.locator('.fh-date-controls input').nth(1)
  const snapshot = page.getByRole('region', { name: '交易日快照' })
  await expect(snapshot).toContainText(featureRow.tradeDate)
  await from.fill(first.tradeDate)
  await to.fill(earlier.tradeDate)
  await expect(from).toHaveValue(first.tradeDate)
  await expect(to).toHaveValue(earlier.tradeDate)
  await expect(snapshot).toContainText(earlier.tradeDate)
  expect(new URL(page.url()).searchParams.get('from')).toBe(first.tradeDate)
  expect(new URL(page.url()).searchParams.get('date')).toBe(earlier.tradeDate)
  await page.evaluate(() => {
    history.pushState({ idx: (history.state?.idx ?? 0) + 1 }, '', '/features?asset=000300.SH&date=2025-10-29')
    dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(from).toHaveValue('')
  await expect(to).toHaveValue(first.tradeDate)
  await expect(snapshot).toContainText(first.tradeDate)
  await page.goBack()
  await expect(from).toHaveValue(first.tradeDate)
  await expect(to).toHaveValue(earlier.tradeDate)
  await page.goForward()
  await expect(to).toHaveValue(first.tradeDate)
  await page.getByRole('button', { name: /已锁定/ }).click()
  await expect(from).toHaveValue('')
  await expect(to).toHaveValue('')
  await expect(snapshot).toContainText(featureRow.tradeDate)
})

test('shows persistent and discovery evidence with precise thresholds and optional fields', async ({ page }) => {
  await mockFeatureRows(page)
  await page.route('**/api/features/v1/events?*', r => r.fulfill({ json: [] }))
  const status = { disabled: null, consuming: true, publishing: true }
  const current = { tradeDate: featureRow.tradeDate, score: .52, previousScore: .39, watch: true,
    watchThreshold: .4, watchEntry: true, cooldownRemaining: 2 }
  const event = { tradeDate: '2025-10-30', score: .53, crossing: false, newShock: false }
  const persistentEvents = [
    { ...event, eventId: 'persistent', persistentReminder: true, reminderThreshold: .5, reminderGap: 3 },
    { ...event, eventId: 'missing-gap', persistentReminder: true, reminderThreshold: .5 },
    { ...event, eventId: 'unknown-cause' },
  ]
  let profile = 'persistent'
  let onsetReady = true
  await page.route('**/api/features/v1/alerts?*', r => {
    const onset = { onsetAlert: onsetReady, onsetReady, onsetScore: .0651, onsetThreshold: .065, onsetRemaining: onsetReady ? 4 : 0 }
    return r.fulfill({ json: { status: { ...status, profile }, history: {
      latest: [profile === 'discovery' ? { ...current, ...onset } : current],
      events: profile === 'discovery' ? [
        { ...event, ...onset, onsetAlert: true, onsetQuiet: 3, eventId: 'onset' },
        { ...event, ...onset, onsetAlert: true, eventId: 'missing-quiet' },
        ...persistentEvents,
      ] : persistentEvents,
    } } })
  })
  await login(page, '/alerts', ['USER'])
  const panel = page.locator('.feature-page')
  for (const text of ['规则档位 持续提醒', '新进关注', '39.00% → 52.00%', '未来 2 期暂停补发',
    '持续风险补发 · 连续两期 ≥ 50.00%，间隔至少 3 期', '高波动触发']) await expect(panel).toContainText(text)
  await expect(panel).not.toContainText('undefined')
  profile = 'discovery'
  await page.getByRole('button', { name: /^刷\s*新$/ }).click()
  for (const text of ['规则档位 首发增强', '首发分 6.510%，触发线 6.500%', '本期已发首发提醒',
    '接下来 4 期暂停首发', '前 3 期无原规则通知', '首发提醒 · 首发分 6.510%，触发线 6.500%']) await expect(panel).toContainText(text)
  await expect(panel).not.toContainText('undefined')
  onsetReady = false
  await page.getByRole('button', { name: /^刷\s*新$/ }).click()
  await expect(panel).toContainText('未满足连续静默条件')
  await expect(panel).not.toContainText('本期已发首发提醒')
  await expectNoHorizontalOverflow(page)
})

test('shows enhanced equity votes and accepts a classic comparison without context', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', err => errors.push(err.message))
  await mockFeatureRows(page)
  const day = { tradeDate: featureRow.tradeDate, equityCodes: ['000300.SH', '000905.SH', '000852.SH', '399006.SZ'],
    sampleCount: 60, aligned: true, groupVersion: 'guoyuan-groups-v1', equityCount: 4, curveCount: 4,
    turnoverTrillion: 1.2, liquidity20: .04, riskAppetite20: .03, meanCorrelation60: .8, liquiditySamples: 20,
    correlation60: Array(16).fill(.8), covariance60: Array(16).fill(.001),
    spread10y1yBp: 12, spread5y1yBp: 6, spread30y10yBp: 3 }
  const members = day.equityCodes.map((windCode, i) => ({ windCode, value: '3000', referenceVote: 1,
    stateName: i === 0 ? '进攻' : '震荡', ema50: 2900, macdDif: 1.5 }))
  const classic = { referenceLabel: '偏多', modelLabel: '震荡／分化', members }
  let enhanced = true
  await page.route('**/api/features/v1/groups?*', r => {
    const votes = enhanced ? { ...classic, contextLabel: '偏多', contextVersion: 'guoyuan-equity-context-v1',
      contextReason: 'risk_on', positiveMomentumCount: 3, strongRsiCount: 4,
      members: members.map((m, i) => ({ ...m, momentum20: i === 0 ? -.01 : .02, rsi14: 60 })) } : classic
    const expanded = new URL(r.request().url()).searchParams.get('votes') === 'true'
    return r.fulfill({ json: [expanded ? { ...day, equityVotes: votes } : day] })
  })
  await login(page, '/regime', ['USER'])
  await page.getByText('四指数状态对照 · 2025-10-31').click()
  const comparison = page.locator('.fh-comparison')
  for (const text of ['跨资产确认 · 偏多', '正动量 3/4', 'RSI14 高于 50 的有 4/4', '一票进攻、无防御票',
    '20 期动量 -1.00%', 'RSI14 60.00']) await expect(comparison).toContainText(text)
  await expect(comparison.getByText('跨资产确认 · 偏多')).toHaveAttribute('title', 'guoyuan-equity-context-v1')
  enhanced = false
  await page.getByRole('button', { name: /^刷\s*新$/ }).click()
  await expect(comparison).not.toContainText('跨资产确认')
  await expect(comparison).not.toContainText('四指数宽度')
  await expect(comparison).toContainText('聚类投票 · 震荡／分化')
  await expect(comparison.locator('.fh-votes > div')).toHaveCount(4)
  expect(errors).toEqual([])
})

test('renders enhanced research, all three calm review views and legacy research', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', err => errors.push(err.message))
  await mockFeatureRows(page)
  const performance = { netReturn: .12, annualVolatility: .1, maxDrawdown: -.08, turnover: 2,
    start: '2025-01-01', end: featureRow.tradeDate, days: 200 }
  const periods = Object.fromEntries(['0', '5', '10'].map(fee => [fee, { test: performance, validation: performance }]))
  const allocation = { equal: periods, inverse: periods, regime: periods }
  const score = { eligible: 1000, outcomes: 100, signals: 40, hits: 20, falsePositives: 20, precision: .5, recall: .2, f1: .286 }
  const onsetStudy = { threshold: .065, gap: 5, quiet: 3, episodes: 60, covered: 30, added: 5,
    earlier: 2, neverWatched: 1, before: 4, freshBefore: 3, calmBefore: 2, firstDay: 12, firstDayBase: 10,
    freshBase: 7, freshCombined: 10, missed: { belowThreshold: 20, quiet: 5, cooldown: 3, unavailable: 2 },
    combined: score, extra: score, matchedControl: { combined: score, freshBefore: 1, covered: 25 } }
  const ranking = { eligible: 30, outcomes: 6, topSize: 10, onset: { averagePrecision: .2, topHits: 2 },
    risk: { averagePrecision: .3, topHits: 3 }, joint: { averagePrecision: .4, topHits: 4 } }
  const queue = { threshold: .035, reviewed: 10, hits: 4, nonHits: 6, pending: 2, missedSegmentsFound: 3,
    freshBefore: 2, calmBefore: 1, neverWatched: 1, peakMonthNonHits: 2, peakAssetNonHits: 2 }
  const calmReview = { version: 'calm-review-v1', dailyLimit: 1, quiet: 3, gap: 5, low: ranking,
    calm: { ...ranking, eligible: 20, outcomes: 4 }, queues: { onset: queue, risk: queue, joint: queue } }
  const legacy = { first: '2025-01-01', lastEligible: featureRow.tradeDate, balanced: score, proposed: score,
    legacy: score, monthBlockBootstrap: null }
  let enhanced = true
  await page.route('**/api/features/v1/research?*', r => r.fulfill({ json: {
    available: true, version: 'research-v1', checksum: 'c'.repeat(64),
    allocation: { results: enhanced ? { ...allocation, context: periods } : allocation },
    alerts: { ...(enhanced ? { scoreDesign: 'excess-v1', persistentEnabled: true } : {}),
      selected: { threshold: .5, gap: 3 }, candidateCount: 39, calibrationEnd: '2024-12-31',
      test: enhanced ? { ...legacy, onsetStudy, calmReview } : legacy },
  } }))
  await login(page, '/features', ['USER'])
  const panel = page.locator('.feature-page')
  await expect(panel.locator('.fh-portfolios > div')).toHaveCount(5)
  await expect(panel.locator('.fh-portfolios')).toContainText('逆波动 + 跨资产确认')
  const contextLabel = panel.locator('.fh-portfolios').getByText('逆波动 + 跨资产确认')
  expect(await contextLabel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await page.getByRole('link', { name: '预警与事件', exact: true }).click()
  await page.getByRole('button', { name: '预警规则回测' }).click()
  await expect(panel.locator('.fh-backtest > div')).toHaveCount(5)
  await expect(panel).toContainText('增强评分还会计算 7 个')
  const first = panel.getByRole('region', { name: '首发增强回测' })
  await expect(first).toContainText('覆盖 30 / 60 段')
  const review = panel.getByRole('region', { name: '低分样本复核' })
  await expect(review.getByRole('table', { name: '平静期复核清单比较' }).locator('tbody tr')).toHaveCount(3)
  await review.getByRole('button', { name: '低分排序', exact: true }).click()
  await expect(review).toContainText('30 个可评分资产日')
  await expect(review.getByRole('table', { name: '低分排序比较' }).locator('tbody tr')).toHaveCount(3)
  await review.getByRole('button', { name: '平静子集排序' }).click()
  await expect(review).toContainText('20 个可评分资产日')
  await review.getByRole('button', { name: '平静期复核' }).click()
  await expect(review.getByRole('table', { name: '平静期复核清单比较' })).toBeVisible()
  await review.getByText('低分、平静和提前发现如何界定').click()
  await expect(review).toContainText('首发分 ≤ 0.065（6.50%）')
  await expectNoHorizontalOverflow(page)
  await review.getByRole('button', { name: '低分排序', exact: true }).click()
  await expectNoHorizontalOverflow(page)
  enhanced = false
  await page.getByRole('button', { name: /^刷\s*新$/ }).click()
  await expect(panel.locator('.fh-backtest > div')).toHaveCount(4)
  await expect(first).toHaveCount(0)
  await expect(review).toHaveCount(0)
  await page.getByRole('button', { name: '打开导航' }).click()
  await page.getByRole('link', { name: '特征与模型', exact: true }).click()
  await expect(panel.locator('.fh-portfolios > div')).toHaveCount(4)
  await expect(panel).not.toContainText('逆波动 + 跨资产确认')
  await expectNoHorizontalOverflow(page)
  expect(errors).toEqual([])
})
