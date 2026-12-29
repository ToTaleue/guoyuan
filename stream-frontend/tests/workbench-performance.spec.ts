import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const url = process.env.WORKBENCH_PERF_URL
const project = process.env.WORKBENCH_PERF_PROJECT
const root = resolve(import.meta.dirname, '../..')

test.skip(!url, 'Set WORKBENCH_PERF_URL to benchmark a running workbench')

async function signIn(request: APIRequestContext) {
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  const username = process.env.GUOYUAN_AUTH_ADMIN_USERNAME || 'admin'
  const response = await request.post(`${url}/api/auth/login`, {
    data: { username, password: process.env.GUOYUAN_AUTH_ADMIN_PASSWORD },
  })
  expect(response.status()).toBe(200)
  const { accessToken, expiresIn, roles } = await response.json()
  return { username, accessToken, expiresAt: Date.now() + expiresIn * 1000, roles }
}

async function setSession(page: Page, session: Awaited<ReturnType<typeof signIn>>) {
  await page.addInitScript(value => sessionStorage.setItem('guoyuan.auth.session', JSON.stringify(value)), session)
}

function summary(values: number[]) {
  expect(values.length).toBeGreaterThan(0)
  const sorted = [...values].sort((a, b) => a - b)
  const percentile = (p: number) => Math.round(sorted[Math.ceil(p * sorted.length) - 1])
  return { samples: values.length, p50_ms: percentile(0.50), p95_ms: percentile(0.95), p99_ms: percentile(0.99) }
}

function query(statement: string) {
  return execFileSync('docker', ['compose', '-p', project!, '-f', 'docker-compose.stream.yml', '-f',
    'deploy/workbench-replay.yml', 'exec', '-T', 'clickhouse', 'clickhouse-client', '--query', statement],
  { cwd: root, encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }).trim()
}

function measureClock() {
  return Array.from({ length: 3 }, () => {
    const before = Date.now()
    const docker = Number(execFileSync('docker', ['exec', `${project}-clickhouse-1`, 'date', '+%s%3N'],
      { encoding: 'utf8', timeout: 5000 }).trim())
    expect(Number.isSafeInteger(docker)).toBe(true)
    const after = Date.now()
    return { hostMinusDockerMs: (before + after) / 2 - docker, uncertaintyMs: (after - before) / 2 + 1 }
  }).sort((a, b) => a.uncertaintyMs - b.uncertaintyMs)[0]
}

test('measures fresh browser navigation to workbench data', async ({ browser, request }) => {
  const session = await signIn(request)
  const storageState = await request.storageState()
  const results: Record<string, ReturnType<typeof summary>> = {}
  for (const [path, selector] of [['/', '.home-summary'], ['/history', '.chart-panel canvas'], ['/replay', 'text=推送已连接']]) {
    const timings = []
    for (let sample = 0; sample < 5; sample++) {
      const page = await browser.newPage({ storageState })
      try {
        await setSession(page, session)
        const start = performance.now()
        await page.goto(`${url}${path}`, { waitUntil: 'commit' })
        await page.locator(selector).first().waitFor({ state: 'visible' })
        timings.push(performance.now() - start)
      } finally {
        await page.close()
      }
    }
    results[path] = summary(timings)
  }
  console.log(JSON.stringify({ navigation: results }))
})

test('measures on-demand replay through the workbench WebSocket', async ({ page }) => {
  test.skip(!project, 'Set WORKBENCH_PERF_PROJECT to a fresh profiled workbench replay project')
  test.setTimeout(240_000)
  expect(project).toMatch(/^[a-z0-9][a-z0-9_-]*$/)
  const expectedRows = Number(process.env.WORKBENCH_PERF_ROWS)
  expect(Number.isSafeInteger(expectedRows) && expectedRows > 0).toBe(true)
  expect(query('SELECT count() FROM guoyuan.daily')).toBe('0')
  await setSession(page, await signIn(page.request))

  const arrivals = new Map<string, number>()
  let frames = 0
  let firstSnapshot = 0
  page.on('websocket', socket => {
    if (!socket.url().endsWith('/ws/replay')) return
    socket.on('framereceived', ({ payload }) => {
      const received = Date.now()
      const frame = JSON.parse(payload.toString())
      if (frame.type !== 'snapshot' || !frame.assets.length) return
      firstSnapshot ||= received
      frames++
      for (const quote of frame.assets) {
        const key = `${quote.wind_code}\t${quote.measure}\t${quote.trade_date}`
        if (!arrivals.has(key)) arrivals.set(key, received)
      }
    })
  })
  await page.goto(`${url}/replay`)
  const startButton = page.getByRole('button', { name: '开始回放' })
  await expect(startButton).toBeEnabled()
  const clockBefore = measureClock()
  const started = Date.now()
  await startButton.click()
  await page.locator('tbody tr[data-row-key]').first().waitFor({ state: 'visible' })
  const firstRow = Date.now()
  await expect(page.getByText('行情已发送，预警随计算结果送达')).toBeVisible({ timeout: 70_000 })
  await expect.poll(() => {
    if (Number(query('SELECT count() FROM guoyuan.daily')) < expectedRows) return false
    return Number(query('SELECT count() FROM guoyuan.daily FINAL')) === expectedRows
  }, { timeout: 120_000, intervals: [1000] }).toBe(true)
  const latest = query(`SELECT wind_code, measure, max(trade_date) FROM guoyuan.daily FINAL
    GROUP BY wind_code, measure FORMAT TSV`).split('\n')
  await expect.poll(() => latest.every(key => arrivals.has(key)), { timeout: 15_000 }).toBe(true)
  const clockAfter = measureClock()
  const writtenDelays: number[] = []
  const snapshotDelays: number[] = []
  const postWriteDelays: number[] = []
  let earliest = Infinity
  let lastProduced = 0
  let lastWritten = 0
  const clock = (clockBefore.hostMinusDockerMs + clockAfter.hostMinusDockerMs) / 2
  const lines = query(`SELECT wind_code, measure, trade_date, producer_ms, toUnixTimestamp64Milli(written_at)
    FROM guoyuan.daily FINAL FORMAT TSV`).split('\n')
  for (const line of lines) {
    const [symbol, measure, day, producer, written] = line.split('\t')
    if (!(Number(producer) > 0)) throw new Error('Start the replay with PROFILE_FEATURES=true')
    earliest = Math.min(earliest, Number(producer))
    lastProduced = Math.max(lastProduced, Number(producer))
    lastWritten = Math.max(lastWritten, Number(written))
    writtenDelays.push(Number(written) - Number(producer))
    const arrival = arrivals.get(`${symbol}\t${measure}\t${day}`)
    if (arrival !== undefined) {
      snapshotDelays.push(arrival - clock - Number(producer))
      postWriteDelays.push(arrival - clock - Number(written))
    }
  }
  expect(lastWritten).toBeGreaterThan(earliest)
  const featureTimings = JSON.parse(query(`SELECT
    round(quantileExact(0.95)(feature_calc_ns) / 1000, 1) AS featureP95Us,
    round(quantileExact(0.95)(state_inference_ns) / 1000, 1) AS inferenceP95Us
    FROM guoyuan.daily FINAL FORMAT JSONEachRow`))
  console.log(JSON.stringify({
    ...featureTimings,
    producerRowsPerSecond: Math.round(lines.length * 1000 / (lastProduced - earliest)),
    observations: lines.length, frames, rowsPerSecond: Math.round(lines.length * 1000 / (lastWritten - earliest)),
    startToFirstFrameMs: firstSnapshot - started, startToVisibleRowMs: firstRow - started,
    kafkaToWrite: summary(writtenDelays), kafkaToBrowserSnapshot: summary(snapshotDelays),
    writeToBrowserSnapshot: summary(postWriteDelays), clockBefore, clockAfter,
  }))
})
