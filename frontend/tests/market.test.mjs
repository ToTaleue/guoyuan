import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { atDate, delta, equityVotes, price, quote, shiftDate, signals, variation } from '../src/market.ts'

function asset(values, measure = 'close') {
  const series = values.map((v, i) => [shiftDate('2026-01-01', i), v])
  return { measure, series }
}

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 0.000001, `${actual} ≠ ${expected}`)
}

test('日收益、动量和反转按百分比计算，20 日样本波动需 21 个收盘价', () => {
  const a = asset([...Array(20).fill(100), 110])
  assert.ok(Number.isNaN(quote(a, '2026-01-20').vol))
  const q = quote(a, '2026-01-21')
  near(q.change, 10)
  near(q.momentum, 10)
  near(q.reversal, -10)
  near(q.mean, 100.5)
  near(q.vol, 10 / Math.sqrt(20))
  assert.ok(Number.isNaN(variation(a, 110, 0)))
  assert.ok(Number.isNaN(variation(a, -1, 100)))
})

test('国债报价保留百分数原值，变动以基点显示', () => {
  const a = asset([1.7444, 1.7473], 'yield')
  const q = quote(a, '2026-01-02')
  assert.equal(price(a, q.value), '1.7473%')
  assert.equal(delta(a, q.change), '+0.29 bp')
  near(variation(a, -0.1, 0), -10)
})

test('跨月按月末截断，非交易日只回看最近一笔历史观测', () => {
  assert.equal(shiftDate('2024-03-31', 0, -1), '2024-02-29')
  assert.equal(shiftDate('2025-12-31', 1), '2026-01-01')
  const a = {
    measure: 'close',
    series: [
      ['2026-04-24', 100],
      ['2026-04-27', 103],
    ],
  }
  assert.equal(atDate(a, '2026-04-23'), -1)
  assert.equal(quote(a, '2026-04-26').date, '2026-04-24')
  assert.equal(atDate(a, '2026-04-27'), 1)
})

test('状态规则区分预热期、上涨、下跌与横盘', () => {
  const trend = (step) => signals(asset(Array.from({ length: 50 }, (_, i) => 100 + step * i)))
  assert.equal(trend(1)[48], '样本不足')
  assert.equal(trend(1)[49], '偏多')
  assert.equal(trend(-1)[49], '偏空')
  assert.equal(trend(0)[49], '震荡')
  assert.equal(signals(asset([150, ...Array(48).fill(100), 105]))[49], '偏多')
})

test('四指数日频状态要求完整同日样本，至少三票定向', () => {
  const codes = ['000300.SH', '000905.SH', '000852.SH', '399006.SZ']
  const group = (steps, day = '2026-02-22') =>
    steps.map((step, i) =>
      quote({ ...asset(Array.from({ length: 51 }, (_, j) => 100 + j * step)), code: codes[i] }, day),
    )
  const quotes = group([1, 1, 1, 0])
  const result = equityVotes(quotes)
  assert.equal(result.day, '2026-02-20')
  assert.equal(result.state, '偏多')
  near(quotes[0].dif, 7)
  near(quotes[0].ema50, 125.5)
  assert.equal(equityVotes(group([1, -1, -1, -1])).state, '偏空')
  assert.equal(equityVotes(group([-1, -1, 1, 1])).state, '震荡／分化')
  assert.equal(equityVotes(quotes.slice(0, 3)).state, null)
  assert.equal(equityVotes(group([1, 1, 1, 1], '2026-02-18')).state, null)
  quotes[3] = quote(quotes[3].a, '2026-02-19')
  assert.equal(equityVotes(quotes).state, null)
})

const snapshot = new URL('../public/data/market.json', import.meta.url)
test('A 股市场状态与 docs/05 的两个样例一致', { skip: !existsSync(snapshot) }, () => {
  const { assets } = JSON.parse(readFileSync(snapshot, 'utf8'))
  const check = (day) => {
    const { up, down, state } = equityVotes(assets.map((a) => quote(a, day)))
    return [up, down, state]
  }
  assert.deepEqual(check('2024-09-30'), [4, 0, '偏多'])
  assert.deepEqual(check('2026-04-14'), [1, 0, '震荡／分化'])
})
test('沪深 300 与 docs/05 的 2026-04-30 样例一致', { skip: !existsSync(snapshot) }, () => {
  const { assets } = JSON.parse(readFileSync(snapshot, 'utf8'))
  const q = quote(
    assets.find((a) => a.code === '000300.SH'),
    '2026-04-30',
  )
  assert.equal(q.date, '2026-04-30')
  near(q.value, 4807.3069)
  near(q.change, -0.063195)
  near(q.vol, 1.02643)
  near(q.momentum, 6.213786)
  near(q.reversal, -0.438324)
  near(q.deviation, 2.627912)
})
