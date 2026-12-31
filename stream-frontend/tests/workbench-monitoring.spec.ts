import { expect, test } from '@playwright/test'

test('shows native service metrics through the authenticated Prometheus gateway', async ({ page }) => {
  const url = process.env.WORKBENCH_URL
  test.skip(!url, 'Requires the integrated workbench and Prometheus')
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(url!)) throw Error('Local workbench only')
  test.setTimeout(90_000)
  await page.goto(url! + '/monitoring')
  await page.getByLabel('用户名').fill(process.env.GUOYUAN_AUTH_ADMIN_USERNAME || 'admin')
  await page.getByLabel('密码').fill(process.env.GUOYUAN_AUTH_ADMIN_PASSWORD!)
  await page.locator('button[type=submit]').click()
  await expect(page.getByRole('heading', { name: '运行监控' })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: '6 / 6 服务正常' })).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('iframe[title="服务运行指标"]')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '打开 Grafana' })).toHaveCount(0)
  const token = await page.evaluate(() => JSON.parse(sessionStorage.getItem('guoyuan.auth.session') || '{}').accessToken as string)
  const headers = { Authorization: `Bearer ${token}` }
  const endpoint = url! + '/api/monitoring/prometheus'
  const unauthenticated = await page.request.get(endpoint + '/query', { params: { query: 'up' } })
  expect(unauthenticated.status()).toBe(401)
  const expected = ['alert-service', 'api-gateway', 'auth-service', 'data-service', 'feature-service', 'push-service']
  const services = async (query: string) => {
    const response = await page.request.get(endpoint + '/query', {
      headers, params: { query },
    })
    expect(response.ok()).toBe(true)
    const { data } = await response.json()
    const series: { metric: { service: string }, value: [number, string] }[] = data.result
    return series.filter(row => Number(row.value[1]) > 0).map(row => row.metric.service)
  }
  for (const query of ['up{job="workbench"}', 'sum by(service) (jvm_memory_used_bytes{area="heap"})']) {
    await expect.poll(() => services(query), { timeout: 30_000 }).toEqual(expect.arrayContaining(expected))
  }
  const cards = page.locator('.mon-service')
  await expect(cards).toHaveCount(expected.length)
  for (const service of expected) {
    const card = cards.filter({ hasText: service })
    await expect(card).toBeVisible()
    if (['feature-service', 'alert-service'].includes(service)) await expect(card).toContainText('正常')
  }
  await cards.filter({ hasText: 'feature-service' }).click()
  const focus = page.getByRole('button', { name: '清除聚焦' })
  await expect(focus).toContainText(/已聚焦.*feature-service/)
  await expect(page.locator('.mon-legend button')).toHaveCount(4)
  await focus.click()
  await expect(focus).toHaveCount(0)
  await expect(page.locator('.mon-legend button')).toHaveCount(24)

  const hour = page.getByRole('button', { name: '1 小时', exact: true })
  const rangeRequest = page.waitForResponse(response => {
    const target = new URL(response.url())
    return target.pathname === '/api/monitoring/prometheus/query_range' && target.searchParams.get('step') === '60'
      && Number(target.searchParams.get('end')) - Number(target.searchParams.get('start')) === 3600
  })
  await hour.click()
  const rangeResponse = await rangeRequest
  expect(rangeResponse.ok()).toBe(true)
  expect((await rangeResponse.request().allHeaders()).authorization).toBe(headers.Authorization)
  await expect(hour).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false', { timeout: 15_000 })
  const ratio = page.getByRole('button', { name: '占比 %' })
  await ratio.click()
  await expect(ratio).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('slider', { name: /JVM 堆内存/ })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('tab', { name: '基础设施与 JVM' }).click()
  const jvm = page.getByRole('table', { name: /JVM/ })
  const pools = page.getByRole('table', { name: /HikariCP/ })
  for (const service of expected) await expect(jvm).toContainText(service)
  await expect(pools.locator('tbody tr').first()).toContainText(/-service/)
  await expect(pools.locator('tbody td').first()).toHaveText(/^\d+$/)
})


test('denies unauthenticated and ordinary demo sessions access to Prometheus', async ({ request }) => {
  const url = process.env.WORKBENCH_URL
  test.skip(!url, 'Requires the integrated workbench')
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(url!)) throw Error('Local workbench only')
  const endpoint = url! + '/api/monitoring/prometheus/query'
  expect((await request.get(endpoint, { params: { query: 'up' } })).status()).toBe(401)
  const options = await request.get(url! + '/api/auth/login-options')
  test.skip(!(await options.json()).demoLoginEnabled, 'Demo login is disabled')
  const response = await request.post(url! + '/api/auth/demo')
  expect(response.ok()).toBe(true)
  const demo = await response.json()
  expect(demo.roles).toContain('USER')
  expect(demo.roles).not.toContain('ADMIN')
  expect((await request.get(endpoint, { headers: { Authorization: `Bearer ${demo.accessToken}` }, params: { query: 'up' } })).status()).toBe(403)
})
