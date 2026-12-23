import { useState } from 'react'
import { fmt, pct, type FeatureRow } from './data'
import { Plot, type Trace } from './Plot'

const price: Trace = { name: '收盘价', color: 'var(--fh-accent)', field: 'value' }
const ema: Trace[] = [price,
  { name: 'EMA12', color: '#c0801d', field: 'ema12' },
  { name: 'EMA26', color: '#8774c9', field: 'ema26' },
  { name: 'EMA50', color: '#7794aa', field: 'ema50', dashed: true },
]
const macd: Trace[] = [
  { name: 'DIF', color: 'var(--fh-accent)', field: 'macdDif' },
  { name: 'DEA', color: '#c0801d', field: 'macdDea' },
]
const bands: Trace[] = [price,
  { name: '上轨', color: '#c0801d', field: 'bollingerUpper20' },
  { name: '中轨', color: '#8774c9', field: 'bollingerMid20', dashed: true },
  { name: '下轨', color: '#7794aa', field: 'bollingerLower20' },
]
const yieldLevel: Trace[] = [{ name: '到期收益率 (%)', field: 'value', color: 'var(--fh-accent)' }]
const volatility: Trace[] = [
  { name: '波动率 (bp)', field: 'volatility20', color: 'var(--fh-accent)' },
  { name: '下行波动率 (bp)', field: 'downsideVolatility20', color: '#c0801d' },
]

export function Technicals({ rows, selected }: { rows: FeatureRow[]; selected: FeatureRow }) {
  const [date, setDate] = useState('')
  const [showBands, setBands] = useState(false)
  const i = rows.findIndex(r => r.tradeDate === date)
  const cursor = i < 0 ? rows.length - 1 : i
  const move = (j: number) => setDate(rows[j].tradeDate)
  const day = rows[cursor]
  if (!day) return <p className="fh-placeholder">等待历史特征</p>
  const crossings = rows.filter(r => r.macdCross).reverse()
  const bond = selected.measure === 'yield'
  const vol = bond ? (value: number | null | undefined) => fmt(value, 2, ' bp') : pct
  return <>
    <div className="fh-line fh-lead">
      <strong>{selected.displayName} · {day.tradeDate}</strong>
      <button onClick={() => setDate('')} disabled={!date}>回到最新</button>
    </div>
    <div className="fh-values fh-reading">
      <div><small>20 日波动</small><b>{vol(day.volatility20)}</b></div>
      <div><small>下行波动 · 20 期</small><b>{vol(day.downsideVolatility20)}</b></div>
      <div><small>波动率分位 · 252 期</small><b>{pct(day.volatilityPercentile252)}</b></div>
      {!bond && <div><small>RSI14</small><b>{fmt(day.rsi14)}</b></div>}
    </div>
    {bond
      ? <>
        <Plot rows={rows} lines={yieldLevel} cursor={cursor} move={move} label="国债收益率"/>
        <Plot rows={rows} lines={volatility} cursor={cursor} move={move} label="收益率波动"/>
        <p className="fh-note">下行波动仅反映利率下降的幅度，不能用作债券价格损失。此序列不计算价格 EMA、MACD 和 RSI。</p>
      </>
      : <>
        <div className="fh-line">
          <div className="fh-pick">
            <button aria-pressed={!showBands} onClick={() => setBands(false)}>EMA</button>
            <button aria-pressed={showBands} onClick={() => setBands(true)}>布林带</button>
          </div>
          {showBands && <small>20 期均值 ± 2 倍总体标准差</small>}
        </div>
        <Plot rows={rows} lines={showBands ? bands : ema} cursor={cursor} move={move}
          label={showBands ? '价格与布林带' : '价格与指数均线'}/>
        <Plot rows={rows} lines={macd} cursor={cursor} move={move} label="MACD" histogram/>
        <div className="fh-line fh-cross">
          <span>窗口内 {crossings.length} 次交叉</span>
          {crossings.slice(0, 5).map(r => <button key={r.tradeDate} onClick={() => setDate(r.tradeDate)}
            aria-pressed={r.tradeDate === day.tradeDate}>
            {r.tradeDate.slice(5)} <b style={{ color: r.macdCross === 1 ? 'var(--fh-up)' : 'var(--fh-down)' }}>
              {r.macdCross === 1 ? '▲ 金叉' : '▼ 死叉'}</b>
          </button>)}
        </div>
        <p className="fh-note">DIF = EMA12 − EMA26，DEA = DIF 的 9 期 EMA，柱值 = 2 × (DIF − DEA)。第 35 条观测起判断交叉。</p>
      </>}
    <p className="fh-caption"><span>{rows.length} 期 · 滑动或用方向键查看</span><span>{day.indicatorVersion}</span></p>
  </>
}
