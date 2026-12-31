import { Icon } from './WorkspaceIcon'
import { useState } from 'react'
import { Link } from 'react-router'
import { pillStyle, stateColor, fmt, pct, type FeatureRow, type Reader } from './features/data'
import { DayEvents } from './features/Events'
import { Explanation } from './features/Explanation'
import { Plot, type Trace } from './features/Plot'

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

export function Timeline({ rows, selected, read, onSource }: {
  rows: FeatureRow[]; selected: FeatureRow; read: Reader; onSource?: (day: FeatureRow) => void
}) {
  const [date, setDate] = useState('')
  const [overlay, setOverlay] = useState('EMA')
  const [showMacd, setMacd] = useState(false)
  const crosses = rows.filter(row => row.macdCross).reverse()
  const index = rows.findIndex(row => row.tradeDate === date)
  const cursor = index < 0 ? rows.length - 1 : index
  const day = rows[cursor] ?? selected
  const bond = day.measure === 'yield'
  const delta = bond ? (n: number | null) => fmt(n, 2, ' bp') : pct
  const names = [...new Set(rows.flatMap(row => row.stateName ? [row.stateName] : []))].sort()
  const stateColors = new Map(names.map(name => [name, stateColor(name)]))
  if (rows.some(row => !row.stateName)) stateColors.set('未推断', 'var(--border-strong)')
  const move = (i: number) => setDate(rows[i].tradeDate)
  const momentum: Trace[] = [
    { name: bond ? '20 日波动 (bp)' : '20 日波动', color: 'var(--accent)', field: 'volatility20' },
    { name: bond ? '20 日动量 (bp)' : '20 日动量', color: 'var(--gold-text)', field: 'momentum20' },
    ...volatility.slice(1).map(line => ({ ...line, name: bond ? '下行波动 (bp)' : '下行波动' })),
  ]
  return <div className="analysis-grid"><section className="terminal-panel">
    <section className="fh-day" aria-label="交易日快照">
      <div className="fh-line fh-timeline-heading">
        <div><h2>{day.displayName}</h2><small>{day.windCode}</small></div>
        <div className="fh-day-picker">
          <button aria-label="前一交易日" title="前一交易日" onClick={() => move(cursor - 1)} disabled={cursor < 1}><Icon name="left" size={16}/></button>
          <time dateTime={day.tradeDate}>{day.tradeDate}</time>
          <button aria-label="后一交易日" title="后一交易日" onClick={() => move(cursor + 1)} disabled={cursor >= rows.length - 1}><Icon name="right" size={16}/></button>
        </div>
      </div>
      <div className="fh-values fh-reading">
        <div><small>{bond ? '收益率' : '收盘价'}</small><b>{fmt(Number(day.value), bond ? 4 : 2, bond ? '%' : '')}</b></div>
        <div><small>20 日波动</small><b>{delta(day.volatility20)}</b></div>
        <div><small>20 日动量</small><b>{delta(day.momentum20)}</b></div>
        <div><small>市场状态</small><b className="status-pill" style={pillStyle(stateColor(day.stateName ?? '未推断'))}>{day.stateName ?? '未推断'}</b></div>
      </div>
    </section>
    {rows.length > 0 && <>
      {!bond && <div className="seg-tabs">{['收盘价','EMA','布林带'].map(name => <button key={name} aria-pressed={overlay === name} onClick={() => setOverlay(name)}>{name}</button>)}</div>}
      <Plot rows={rows} lines={bond ? yieldLevel : overlay === 'EMA' ? ema : overlay === '布林带' ? bands : [price]}
        label="行情与事件时间轴" cursor={cursor} move={move} stateColors={stateColors} clickToSelect/>
      <div className="fh-legend fh-state-legend">
        {[...stateColors].map(([name, color]) => <span key={name}><i style={{ background: color }}/>{name}</span>)}
        <span><i style={{ backgroundColor: 'var(--fh-up)' }}/>模式事件</span>
      </div>
      {bond ? <p className="fh-note">收益率变动以基点计，下行波动衡量利率下降幅度。</p> : <div className="seg-tabs">
        <button aria-pressed={!showMacd} onClick={() => setMacd(false)}>波动与动量</button>
        <button aria-pressed={showMacd} onClick={() => setMacd(true)}>MACD</button></div>}
      <Plot rows={rows} lines={showMacd ? macd : momentum} formatValue={bond || showMacd ? undefined : pct} histogram={showMacd} label={showMacd ? 'MACD' : '波动与动量'} cursor={cursor} move={move} clickToSelect/>
      {showMacd && <div className="fh-line fh-cross">窗口内 {crosses.length} 次交叉
        {crosses.slice(0,5).map(row => <button key={row.tradeDate} onClick={() => setDate(row.tradeDate)}>{row.tradeDate} {row.macdCross === 1 ? '金叉' : '死叉'}</button>)}
      </div>}
    </>}
    <footer className="snapshot-footer">
      <div className="fh-caption"><span>波动分位（252 期） {pct(day.volatilityPercentile252)}</span>{!bond && <span>RSI14 {fmt(day.rsi14)}</span>}<span>{day.indicatorVersion}</span></div>
      <p className="fh-note">模型窗口 · 有效变动 {day.sampleCount} / 20 · {day.qualityStatus === 'ok'
        ? '质量正常' : day.qualityStatus === 'warmup' ? '预热中' : '价格窗口无效'} · 可用时间 {day.availableAt ?? '未提供'}</p>
      <div className="fh-line fh-day-source">
        <small>{day.assetId && <>资产 ID {day.assetId} · </>}<span title={day.batchId}>行情批次 {day.batchId.slice(0, 10)}</span>
          {' · '}{day.featureVersion}{day.modelVersion && <span title={day.modelVersion}> · 模型 {day.modelVersion.slice(0, 10)}</span>}</small>
        <div className="fh-tools">
          {onSource && day.sourceFileId && day.sourceLine > 0 && <button onClick={() => onSource(day)}>行情来源 · 第 {day.sourceLine} 行</button>}
          {onSource && <Link to="/lineage#flink-features">特征血缘</Link>}
        </div>
      </div>
    </footer>
    </section>
    <aside className="terminal-panel evidence-pane">
      <h2>单日模型解释</h2>
      <Explanation read={read} row={day}/>
      <h3>当日事件</h3>
      <DayEvents read={read} row={day}/>
    </aside>
  </div>
}
