import { expect, test } from '@playwright/test'

test('collects task two and platform metrics in the same Grafana dashboard', async ({ page }) => {
  const url = process.env.WORKBENCH_URL
  test.skip(!url, 'Requires the integrated workbench and its local Grafana')
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(url!)) throw Error('Local workbench only')
  test.setTimeout(90_000)
  await page.goto(url! + '/monitoring')
  await page.getByLabel('用户名').fill(process.env.GUOYUAN_AUTH_ADMIN_USERNAME || 'admin')
  await page.getByLabel('密码').fill(process.env.GUOYUAN_AUTH_ADMIN_PASSWORD!)
  await page.locator('button[type=submit]').click()
  const frame = page.locator('iframe[title="服务运行指标"]')
  await expect(frame).toBeVisible()
  const grafanaSrc = new URL((await frame.getAttribute('src'))!, page.url())
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(grafanaSrc.origin)) throw Error('Local Grafana only')
  const grafanaBase = grafanaSrc.pathname.startsWith('/grafana/') ? `${grafanaSrc.origin}/grafana` : grafanaSrc.origin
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
  const body = frame.contentFrame().locator('body')
  await expect(body).toContainText('采集状态')
  for (const service of ['feature-service', 'alert-service']) {
    await expect(body).toContainText(service, { timeout: 15_000 })
  }
})
