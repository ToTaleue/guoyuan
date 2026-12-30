import { expect, test } from '@playwright/test'

test('shows native service metrics and preserves the Grafana dashboard contract', async ({ page }) => {
  const url = process.env.WORKBENCH_URL
  test.skip(!url, 'Requires the integrated workbench and its local Grafana')
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(url!)) throw Error('Local workbench only')
  test.setTimeout(90_000)
  await page.goto(url! + '/monitoring')
  await page.getByLabel('用户名').fill(process.env.GUOYUAN_AUTH_ADMIN_USERNAME || 'admin')
  await page.getByLabel('密码').fill(process.env.GUOYUAN_AUTH_ADMIN_PASSWORD!)
  await page.locator('button[type=submit]').click()
  await expect(page.getByRole('heading', { name: '运行监控' })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: '6 / 6 服务正常' })).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('iframe[title="服务运行指标"]')).toHaveCount(0)
  const link = page.getByRole('link', { name: '打开 Grafana' })
  await expect(link).toBeVisible()
  const grafanaUrl = new URL((await link.getAttribute('href'))!, page.url())
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(grafanaUrl.origin)) throw Error('Local Grafana only')
  expect(grafanaUrl.pathname).toBe('/grafana/d/guoyuan/services')
  const grafanaBase = grafanaUrl.origin + grafanaUrl.pathname.split('/d/')[0]
  const expected = ['alert-service', 'api-gateway', 'auth-service', 'data-service', 'feature-service', 'push-service']
  const services = async (query: string) => {
    const response = await page.request.get(grafanaBase + '/api/datasources/proxy/uid/prometheus/api/v1/query', {
      params: { query },
    })
    expect(response.ok()).toBe(true)
    const { data } = await response.json()
    const series: { metric: { service: string }, value: [number, string] }[] = data.result
    return series.filter(row => Number(row.value[1]) > 0).map(row => row.metric.service)
  }
  for (const query of ['up{job="workbench"}', 'sum by(service) (jvm_memory_used_bytes{area="heap"})']) {
    await expect.poll(() => services(query), { timeout: 30_000 }).toEqual(expect.arrayContaining(expected))
  }
  // An entirely zero series otherwise falls back to a 0–10,000% axis in Grafana.
  const config = await page.request.get(grafanaBase + '/api/dashboards/uid/guoyuan')
  expect(config.ok()).toBe(true)
  const { dashboard } = await config.json()
  const errors = dashboard.panels.find((panel: { title: string }) => panel.title === '服务端错误率')
  const scale = errors.fieldConfig.defaults
  expect(scale).toMatchObject({ unit: 'percentunit', min: 0 })
  expect(scale.custom.axisSoftMax).toBeGreaterThan(0)
  expect(scale.custom.axisSoftMax).toBeLessThanOrEqual(1)
  expect(scale.max).toBeUndefined()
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
    return target.pathname.endsWith('/query_range') && target.searchParams.get('step') === '60'
      && Number(target.searchParams.get('end')) - Number(target.searchParams.get('start')) === 3600
  })
  await hour.click()
  expect((await rangeRequest).ok()).toBe(true)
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
