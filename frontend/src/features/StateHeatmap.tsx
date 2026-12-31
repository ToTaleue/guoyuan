import { Link } from 'react-router'
import { pillStyle, stateColor } from './data'
import { useState, type CSSProperties } from 'react'
import { Explanation } from './Explanation'
import { fmt, pct, useQuery, type FeatureRow, type Reader } from './data'
import './state-heatmap.css'

type Asset = Pick<FeatureRow, 'displayName' | 'windCode' | 'tradeDate' | 'measure'> & { assetId: string }
type StatePoint = { assetId: string; tradeDate: string; measure: FeatureRow['measure']; stateName: string | null }

const legend = [
  { name: '进攻', color: stateColor('进攻') }, { name: '震荡', color: stateColor('震荡') }, { name: '防御', color: stateColor('防御') },
  { name: '利率上行', color: stateColor('利率上行') }, { name: '区间震荡', color: stateColor('区间震荡') }, { name: '利率下行', color: stateColor('利率下行') },
  { name: '未推断', color: stateColor('未推断') }, { name: '无观测', color: stateColor('无观测') },
]

const firstDate = '1900-01-01'

function shiftDate(day: string, days: number) {
  const utc = new Date(day)
  utc.setUTCDate(utc.getUTCDate() + days)
  return utc.toISOString().slice(0, 10)
}

export function DayDetail({ point, batchId, read, label = '热力图交易日详情' }: {
  point: Omit<StatePoint, 'stateName'> & { modelVersion?: string }; batchId: string; read: Reader; label?: string
}) {
  const query = new URLSearchParams({ batchId, assetId: point.assetId, measure: point.measure, tradeDate: point.tradeDate })
  const { data, error, reload } = useQuery<FeatureRow[]>(read, 'history?' + query)
  const row = data?.[0]
  if (error) return <p className="fh-placeholder" role="alert">交易日详情读取失败 <button onClick={reload}>重试</button></p>
  if (!data) return <p className="fh-placeholder" role="status">正在载入交易日详情…</p>
  if (!row) return <p className="fh-placeholder">所选日期无交易观测。</p>
  if (data.length !== 1 || row.batchId !== batchId || row.tradeDate !== point.tradeDate
    || row.assetId !== point.assetId || row.measure !== point.measure
    || (point.modelVersion && point.modelVersion !== row.modelVersion)) {
    return <p className="fh-placeholder" role="alert">交易日详情与所选观测不符，请刷新后重试。</p>
  }
  const bond = row.measure === 'yield'
  const change = (value: number | null) => bond ? fmt(value, 2, ' bp') : pct(value)
  return <section className="fh-day" aria-label={label}>
    <h3>{row.displayName} <time dateTime={row.tradeDate}>{row.tradeDate}</time></h3>
    <div className="fh-values fh-reading">
      <div><small>{bond ? '收益率' : '收盘价'}</small><b>{fmt(Number(row.value), bond ? 4 : 2, bond ? '%' : '')}</b></div>
      <div><small>20 日波动</small><b>{change(row.volatility20)}</b></div>
      <div><small>20 日动量</small><b>{change(row.momentum20)}</b></div>
      <div><small>市场状态</small><b>{row.stateName ?? '未推断'}</b></div>
    </div>
    <div className="fh-tools">{['features','history'].map(path => <Link key={path} to={`/${path}?${new URLSearchParams({ asset: row.windCode, date: row.tradeDate })}`}>
      {path === 'features' ? '单资产特征与归因' : '历史行情'} →</Link>)}</div>
    <details className="fh-day-model"><summary>模型解释</summary><Explanation row={row} read={read}/></details>
  </section>
}

export function StateHeatmap({ assets, batchId, read, asOf, period }: {
  assets: Asset[]; batchId: string; read: Reader; asOf: string; period: number
}) {
  const [selected, setSelected] = useState('')
  const latest = assets.reduce((max, asset) => asset.tradeDate > max ? asset.tradeDate : max, '')
  const to = asOf || latest
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(to) && to >= firstDate && to <= latest
  const start = valid ? shiftDate(to, 1 - period) : ''
  const from = start < firstDate ? firstDate : start
  const query = valid ? 'states?' + new URLSearchParams({ batchId, from, to }) : ''
  const { data, error, reload } = useQuery<StatePoint[]>(read, query)
  const dates = valid ? Array.from({ length: period }, (_, i) => shiftDate(to, 1 - period + i))
    .filter(day => day >= from) : []
  const points = new Map(data?.map(point => [`${point.assetId}/${point.tradeDate}`, point]))
  const detail = points.get(selected)
  const lastStates = new Map<string, StatePoint>()
  for (const point of data ?? []) {
    if (point.tradeDate <= to && point.tradeDate > (lastStates.get(point.assetId)?.tradeDate ?? '')) lastStates.set(point.assetId, point)
  }
  const ranked = [...assets].sort((a,b) => a.measure.localeCompare(b.measure))

  return <section aria-label="跨资产市场状态热力图">
    <div className="fh-line fh-timeline-heading">
      <h2>跨资产市场状态热力图</h2>
    </div>
    <div className="fh-legend fh-heatmap-legend">
      {legend.map(({ name, color }) => <span key={name}><i style={{ background: color }}/>{name}</span>)}
    </div>
    {!valid ? <p className="fh-placeholder" role="status">请选择有效的截止日期。</p>
      : error ? <p className="fh-placeholder" role="alert">市场状态读取失败 <button onClick={reload}>重试</button></p>
      : !data ? <p className="fh-placeholder" role="status">正在载入市场状态…</p>
      : data.length === 0 ? <p className="fh-placeholder" role="status">此区间暂无交易观测。</p>
      : <div className="fh-heatmap-scroll" role="region" aria-label="资产与日期矩阵" tabIndex={0}>
        <table className="fh-heatmap">
          <thead><tr><th scope="col">资产</th>{dates.map(day => <th key={day} scope="col">
            <time dateTime={day} title={day}>{day.slice(5)}</time>
          </th>)}<th>期末状态</th></tr></thead>
          <tbody>{ranked.map(asset => <tr key={asset.assetId}>
            <th scope="row">{asset.displayName}<small>{asset.measure === 'yield' ? '债券' : '价格'} · {asset.windCode}</small></th>
            {dates.map(day => {
              const key = `${asset.assetId}/${day}`
              const point = points.get(key)
              const state = point ? (point.stateName ?? '未推断') : '无观测'
              const label = `${asset.displayName} · ${day} · ${state}`
              const style = { '--state-color': stateColor(state) } as CSSProperties
              return <td key={day}>{point
                ? <button className="fh-heatmap-cell" style={style} title={label} aria-label={label}
                  aria-pressed={selected === key} onClick={() => setSelected(selected === key ? '' : key)}/>
                : <span className="fh-heatmap-gap" title={label} aria-label="无观测"/>}</td>
            })}
            <td><span title={lastStates.get(asset.assetId)?.tradeDate} className="status-pill" style={pillStyle(stateColor(lastStates.get(asset.assetId)?.stateName ?? '未推断'))}>
              {lastStates.get(asset.assetId)?.stateName ?? (lastStates.has(asset.assetId) ? '未推断' : '无观测')}</span></td>
          </tr>)}</tbody>
        </table>
      </div>}
    {detail && <DayDetail key={selected} point={detail} batchId={batchId} read={read}/>}
  </section>
}
