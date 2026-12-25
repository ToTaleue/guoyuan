import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const data = new URL('../../cleaned-data/', import.meta.url)
const packageName = process.env.WORKBENCH_SOURCES_PACKAGE === 'smoke' ? 'smoke' : 'release'

test('queries data, features and states through GraphQL and reconciles the quality table', async ({ page }) => {
  const url = process.env.WORKBENCH_SOURCES_URL
  test.skip(!url, 'Requires a workbench with the matching delivery packages')
  test.setTimeout(90_000)
  const history: { datasets: { dataset: string; batch_id: string; facts: { rows: number } }[] } = JSON.parse(
    readFileSync(new URL('warehouse/manifest.json', data), 'utf8'),
  )
  const content: { source_counts: Record<string, number> } = JSON.parse(
    readFileSync(new URL(`content-delivery/${packageName}/manifest.json`, data), 'utf8'),
  )
  const endpoint = `${url}/api/data/graphql`
  expect((await page.request.post(endpoint, { data: { query: '{ assets { assetId } }' } })).status()).toBe(401)
  await page.goto(`${url}/catalog`)
  await page.getByLabel('用户名').fill(process.env.GUOYUAN_AUTH_ADMIN_USERNAME || 'admin')
  await page.getByLabel('密码').fill(process.env.GUOYUAN_AUTH_ADMIN_PASSWORD || '')
  const qualityResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/data/quality')
  await page.getByRole('button', { name: /^登\s*录$/ }).click()
  const response = await qualityResponse
  expect(response.status()).toBe(200)
  const restQuality = await response.json()
  const table = page.getByRole('region', { name: '数据质量监控' }).getByRole('table')
  await expect(table.getByRole('row')).toHaveCount(8)
  await expect(table.getByRole('row', { name: /日行情/ })).toContainText('314,269')
  await expect(table.getByRole('row', { name: /经济日历/ })).toContainText('待核查')
  await expect(table.getByRole('row', { name: /研报/ })).toContainText(content.source_counts.research_report.toLocaleString('zh-CN'))

  const token = await page.evaluate(() => JSON.parse(sessionStorage.getItem('guoyuan.auth.session') || '{}').accessToken as string)
  const headers = { Authorization: `Bearer ${token}` }
  const graphql = async (query: string, variables?: Record<string, string>) => {
    const result = await page.request.post(endpoint, { headers, data: { query, variables } })
    expect(result.status()).toBe(200)
    return result.json()
  }
  const meta = await graphql(`{
    assets { assetId windCode measure }
    datasets { name batchId targets { table rowCount } }
    indicators { indicatorId coverage { startDate endDate } }
    __schema { queryType { fields { name } } }
  }`)
  expect(meta.errors).toBeUndefined()
  expect(meta.data.datasets.find((item: { name: string }) => item.name === history.datasets[0].dataset).batchId)
    .toBe(history.datasets[0].batch_id)
  const assetId = meta.data.assets.find((asset: { windCode: string }) => asset.windCode === '000300.SH').assetId
  const indicator = meta.data.indicators.find((item: { coverage: { startDate: string } | null }) => item.coverage)
  const dayAfter = new Date(Date.parse(indicator.coverage.startDate) + 86_400_000).toISOString().slice(0, 10)
  const selection = await graphql(`query($asset: ID!, $batch: ID!, $indicator: ID!, $start: String!, $end: String!) {
    dailyPrices(assetId: $asset, from: "2025-06-25", to: "2025-06-26", batchId: $batch) { points { tradeDate value sourceLine } }
    indicatorObservations(indicatorId: $indicator, from: $start, to: $end) { points { date value sourceSheet } }
    calendar { events { release { releaseId formerStatus actualStatus } } }
    content(sourceTypes: ["research_report"], limit: 1) { totalCount nextCursor items { contentId sourceType } }
    featureHistory(batchId: $batch, assetId: $asset, measure: "close", tradeDate: "2025-06-25") { assetId tradeDate value stateName featureVersion }
    marketStates(batchId: $batch, from: "2025-06-25", to: "2025-06-25") { assetId tradeDate stateName }
  }`, { asset: assetId, batch: history.datasets[0].batch_id, indicator: indicator.indicatorId, start: indicator.coverage.startDate, end: dayAfter })
  expect(selection.errors).toBeUndefined()
  const market = selection.data
  expect(market.dailyPrices.points).toEqual([{ tradeDate: '2025-06-25', value: '3960.0662', sourceLine: '5694' }])
  expect(market.indicatorObservations.points).not.toHaveLength(0)
  expect(market.calendar.events).not.toHaveLength(0)
  expect(market.content.totalCount).toBe(String(content.source_counts.research_report))
  const next = await graphql(`query($cursor: String!) {
    content(sourceTypes: ["research_report"], limit: 1, cursor: $cursor) { items { contentId } }
  }`, { cursor: market.content.nextCursor })
  expect(next.errors).toBeUndefined()
  expect(next.data.content.items[0].contentId).not.toBe(market.content.items[0].contentId)
  expect(market.featureHistory).toHaveLength(1)
  expect(market.featureHistory[0]).toMatchObject({ assetId, value: market.dailyPrices.points[0].value, tradeDate: '2025-06-25' })
  expect(market.marketStates.find((row: { assetId: string }) => row.assetId === assetId)).toMatchObject({
    tradeDate: '2025-06-25', stateName: market.featureHistory[0].stateName,
  })

  const result = await graphql('{ dataQuality { checkedAt sources { source available checks { name dimension observed expected status } } } }')
  expect(result.errors).toBeUndefined()
  expect(result.data.dataQuality.checkedAt).toBe(restQuality.checkedAt)
  const counts = { ...content.source_counts, ...Object.fromEntries(history.datasets.map(item => [item.dataset, item.facts.rows])) }
  for (const source of result.data.dataQuality.sources) {
    expect(source.available).toBe(true)
    const rows = String(counts[source.source] ?? 0)
    const baseline = source.checks.find((check: { name: string }) => check.name === 'warehouse_rows')
    expect(baseline).toEqual({ name: 'warehouse_rows', dimension: 'COMPLETENESS', observed: rows, expected: rows, status: 'PASS' })
    const parity = source.checks.find((check: { name: string }) => ['import_result_rows', 'search_rows'].includes(check.name))
    expect(parity).toMatchObject({ dimension: 'CONSISTENCY', observed: rows, expected: rows, status: 'PASS' })
    expect(source.checks.find((check: { name: string }) => check.name === 'coverage_age_days')).toMatchObject({
      dimension: 'TIMELINESS', status: rows === '0' ? 'UNVERIFIED' : 'OBSERVED',
    })
  }
  const invalid = await graphql('{ calendar(date: "invalid") { date } assets { assetId } }')
  expect(invalid.errors[0]).toMatchObject({ path: ['calendar'], extensions: { classification: 'BAD_REQUEST' } })
  expect(invalid.data.assets).toHaveLength(39)
  const expensive = await graphql(`{ ${Array.from({ length: 15 }, (_, i) => `p${i}: assets { assetId }`).join(' ')} }`)
  expect(expensive.errors[0].message).toMatch(/complexity/i)
})
