import { useState } from 'react'
import { Link } from 'react-router'
import { fmt, pct, type FeatureRow, type Reader } from './features/data'
import { DayEvents } from './features/Events'
import { Explanation } from './features/Explanation'
import { Plot } from './features/Plot'

const statePalette = ['#237a72', '#987446', '#8464a7', '#526d91']

export function Timeline({ rows, selected, read, onSource }: {
  rows: FeatureRow[]; selected: FeatureRow; read: Reader; onSource: (day: FeatureRow) => void
}) {
  const [date, setDate] = useState('')
  const index = rows.findIndex(row => row.tradeDate === date)
  const cursor = index < 0 ? rows.length - 1 : index
  const day = rows[cursor] ?? selected
  const bond = day.measure === 'yield'
  const delta = bond ? (n: number | null) => fmt(n, 2, ' bp') : pct
  const names = [...new Set(rows.flatMap(row => row.stateName ? [row.stateName] : []))].sort()
  const stateColors = new Map(names.map((name, i) => [name, statePalette[i % statePalette.length]]))
  if (rows.some(row => !row.stateName)) stateColors.set('未推断', '#aeb9c1')
  const move = (i: number) => setDate(rows[i].tradeDate)
  return <>
    <div className="fh-line fh-timeline-heading">
      <div><h2>{day.displayName}</h2><small>{day.windCode}</small></div>
      <small>{rows.length > 0 && `${rows[0].tradeDate} 至 ${rows.at(-1)?.tradeDate} · ${rows.length.toLocaleString('zh-CN')} 个交易日`}</small>
    </div>
    {rows.length > 0 && <>
      <Plot rows={rows} lines={[{ name: bond ? '收益率 (%)' : '收盘价', color: 'var(--fh-accent)', field: 'value' }]}
        label="行情与事件时间轴" cursor={cursor} move={move} stateColors={stateColors} clickToSelect/>
      <div className="fh-legend fh-state-legend">
        {[...stateColors].map(([name, color]) => <span key={name}><i style={{ backgroundColor: color }}/>{name}</span>)}
        <span><i style={{ backgroundColor: 'var(--fh-up)' }}/>模式事件</span>
      </div>
      <Plot rows={rows} lines={[
        { name: bond ? '20 日波动 (bp)' : '20 日波动', color: 'var(--fh-accent)', field: 'volatility20' },
        { name: bond ? '20 日动量 (bp)' : '20 日动量', color: '#987446', field: 'momentum20', dashed: true },
      ]} label="特征时间轴" cursor={cursor} move={move} clickToSelect/>
    </>}
    <section className="fh-day" aria-label="交易日快照">
      <div className="fh-line">
        <h3>交易日快照 <time>{day.tradeDate}</time></h3>
        <div className="fh-tools">
          <button onClick={() => move(cursor - 1)} disabled={cursor < 1}>前一交易日</button>
          <button onClick={() => move(cursor + 1)} disabled={cursor >= rows.length - 1}>后一交易日</button>
        </div>
      </div>
      <div className="fh-values fh-reading">
        <div><small>{bond ? '收益率' : '收盘价'}</small><b>{fmt(Number(day.value), bond ? 4 : 2, bond ? '%' : '')}</b></div>
        <div><small>20 日波动</small><b>{delta(day.volatility20)}</b></div>
        <div><small>20 日动量</small><b>{delta(day.momentum20)}</b></div>
        <div><small>市场状态</small><b>{day.stateName ?? '未推断'}</b></div>
      </div>
      <p className="fh-note">模型窗口 · 有效变动 {day.sampleCount} / 20 · {day.qualityStatus === 'ok'
        ? '质量正常' : day.qualityStatus === 'warmup' ? '预热中' : '价格窗口无效'} · 可用时间 {day.availableAt ?? '未提供'}</p>
      <div className="fh-line fh-day-source">
        <small>{day.assetId && <>资产 ID {day.assetId} · </>}<span title={day.batchId}>行情批次 {day.batchId.slice(0, 10)}</span>
          {' · '}{day.featureVersion}{day.modelVersion && <span title={day.modelVersion}> · 模型 {day.modelVersion.slice(0, 10)}</span>}</small>
        <div className="fh-tools">
          {day.sourceFileId && day.sourceLine > 0 && <button onClick={() => onSource(day)}>行情来源 · 第 {day.sourceLine} 行</button>}
          <Link to="/lineage#flink-features">特征血缘</Link>
        </div>
      </div>
      <h3>当日事件</h3>
      <DayEvents read={read} row={day}/>
      <details className="fh-day-model">
        <summary>模型解释</summary>
        <Explanation read={read} row={day}/>
      </details>
    </section>
  </>
}
