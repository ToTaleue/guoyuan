import { expect, test, type Page } from '@playwright/test'
import type { Daily } from '../src/feed'

const url = process.env.MOCK_DASHBOARD_URL
const day = '2025-10-31'
const batch = 'a'.repeat(64)
const assets: Daily[] = ['000300.SH', '000905.SH', '000852.SH', '399006.SZ'].map((wind_code, i) => ({
  batch_id: batch, wind_code, display_name: ['沪深300', '中证500', '中证1000', '创业板指'][i], measure: 'close',
  trade_date: day, value: 3000, unit: 'index_points', change_unit: 'ratio', return_1d: .01, yield_change_1d_bp: null,
  volatility_20: .02, momentum_20: .05, drawdown_20: -.03, reversal_5: -.01, ma_20: 2900, trend_20: .03,
  lower_20: 2800, upper_20: 3100, breakout: 0, sample_count: 20, window_status: 'ok', state_name: '震荡', state: 1,
  separation: .5, volatility_95: .025, source_file_id: 'fixture-source', source_line: 100, feature_version: 'guoyuan-daily-v1',
  model_version: 'b'.repeat(64), written_at: day + 'T08:00:00Z', available_at: null, kafka_offset: '100',
  simulated: false, observations: '60', late_count: '0',
}))
const evidence = {
  ...assets[0], event_id: 'fixture-onset-event', rule_version: 'c'.repeat(64), watch: false, watch_entry: false,
  watch_threshold: .4, score: .35, score_threshold: .65, shock: .8, shock_gate: 1, crossing: false, new_shock: false,
  onset_alert: true, onset_score: .0651, onset_threshold: .065, onset_version: 'fixture-onset-model',
  onset_gap: 5, onset_quiet: 3, onset_remaining: 4, previous_volatility_20: .019, previous_score: .32, previous_shock: .7,
}
const ranked = [
  { code: assets[1].wind_code, score: .75, watch: true, watchEntry: true, onsetScore: .03, lowOnset: true, calmLowOnset: true },
  { code: assets[2].wind_code, score: .6, watch: true, watchEntry: false, onsetScore: .04, lowOnset: true, calmLowOnset: false },
  { code: assets[0].wind_code, score: .35, watch: false, onsetAlert: true, onsetScore: .0651, lowOnset: false, calmLowOnset: false },
  { code: assets[3].wind_code, score: .2, watch: false, onsetScore: .02, lowOnset: false, calmLowOnset: false },
].map(row => ({ ...row, day, measure: 'close' }))

async function mockDashboard(page: Page, profile: () => string, empty: () => boolean = () => false) {
  await page.route('**/api/stream/**', r => r.fulfill({ json: [] }))
  await page.route('**/api/stream/latest', r => r.fulfill({ json: { assets, source: 'redis' } }))
  await page.route('**/api/stream/history?*', r => {
    const code = new URL(r.request().url()).searchParams.get('asset')
    return r.fulfill({ json: assets.filter(a => a.wind_code === code) })
  })
  await page.route('**/api/stream/health', r => r.fulfill({ json: {
    kafka: { reachable: true, end: 100, committed: 100 },
    flink: { state: 'RUNNING', checkpoints: 2, failed: 0, completedAt: Date.parse(day) },
    clickhouse: true, redis: true, refreshedAt: day + 'T08:00:00Z',
  } }))
  await page.route('**/api/stream/alerts?*', r => r.fulfill({ json: {
    status: { profile: profile(), disabled: null, consuming: true, publishing: true,
      totals: { decisions: 4, events: 1, pending: 0 } },
    channel: { connected: true }, history: { latest: [evidence], recent: [evidence], events: [evidence],
      overview: empty() ? ranked.map(s => ({ ...s, watch: false, watchEntry: false, onsetAlert: false,
        lowOnset: false, calmLowOnset: false })) : ranked },
  } }))
  await page.routeWebSocket('**/ws/market', socket => socket.send(JSON.stringify({ type: 'ready' })))
}

test.beforeEach(() => {
  test.skip(!url, 'Requires MOCK_DASHBOARD_URL for a local mock dashboard preview')
  if (!/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(url!)) throw Error('Local dashboard only')
})

test('discovery risk filters, first alert evidence and empty cohorts', async ({ page }) => {
  let empty = false
  await mockDashboard(page, () => 'discovery', () => empty)
  await page.goto(url!)
  const risk = page.getByRole('article', { name: '高波动预警' })
  await expect(risk).toContainText('首发增强 · 回放')
  await expect(risk).toContainText('首发分 6.510，触发线 6.500')
  await risk.locator('.alert-row').click()
  const detail = page.locator('.evidence')
  await expect(detail).toContainText('首发提醒')
  await expect(detail).toContainText('6.510 / 6.500')
  await expect(detail).toContainText('fixture-onset-model')
  await expect(detail).toContainText('fixture-onset-event')
  await page.keyboard.press('Escape')
  await expect(detail).not.toBeVisible()
  await risk.locator('.scores-link').click()
  const list = page.locator('.score-list')
  const rows = list.locator('.score-row')
  const filter = (name: string) => list.locator('.ant-segmented').getByText(name, { exact: true })
  const assertFilter = async (name: string, codes: string[]) => {
    await filter(name).click()
    await expect(rows).toHaveCount(codes.length)
    for (const [i, code] of codes.entries()) await expect(rows.nth(i)).toContainText(code)
  }
  await assertFilter('全部已评分', [assets[1].wind_code, assets[2].wind_code, assets[0].wind_code, assets[3].wind_code])
  await assertFilter('持续关注', [assets[1].wind_code, assets[2].wind_code])
  await assertFilter('新进关注', [assets[1].wind_code])
  await assertFilter('首发提醒', [assets[0].wind_code])
  await expect(rows.first()).toContainText('首发分 6.510')
  await assertFilter('低首发分', [assets[1].wind_code, assets[2].wind_code])
  await expect(rows.first()).toContainText('首发分 3.000 · 平静')
  await expect(rows.nth(1)).toContainText('首发分 4.000')
  await expect(rows.nth(1)).not.toContainText('· 平静')
  await assertFilter('平静低分', [assets[1].wind_code])
  empty = true
  // Wait for the scheduled fetch while retaining the open drawer and selected filter.
  await expect(list).toContainText('当前没有符合条件的平静低分样本', { timeout: 10_000 })
  await expect(rows).toHaveCount(0)
  await assertFilter('低首发分', [])
  await expect(list).toContainText('当前没有符合条件的低首发分样本')
  await assertFilter('首发提醒', [])
  await expect(list).toContainText('当前没有首发提醒')
  await assertFilter('新进关注', [])
  await expect(list).toContainText('当前没有新进关注的资产')
  await assertFilter('持续关注', [])
  await expect(list).toContainText('已评分的资产均未超过关注线')
})

test('shows a readable label for an unknown alert profile', async ({ page }) => {
  await mockDashboard(page, () => 'future-profile')
  await page.goto(url!)
  const risk = page.getByRole('article', { name: '高波动预警' })
  await expect(risk.locator('.rule-label')).toHaveText('future-profile · 回放')
  await risk.locator('.scores-link').click()
  const list = page.locator('.score-list')
  await expect(list.locator('.ant-segmented-item')).toHaveCount(3)
})
