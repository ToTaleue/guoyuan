import { useState } from 'react'
import { Link } from 'react-router'
import { StateHeatmap } from './features/StateHeatmap'
import { ShockPanel, phase, verifiedReport, type Report } from './features/ShockPanel'
import { Groups } from './features/Groups'
import { PanelRevision, dateAfter, fmt, pct, pillStyle, stateColor, useQuery, useReader, useRefresh, type AuthProps, type Snapshot, type Group } from './features/data'

export default function RegimePage(props: AuthProps & { isAdmin: boolean }) {
  const read = useReader(props)
  const { tick, refresh } = useRefresh()
  const [date, setDate] = useState('')
  const [period, setPeriod] = useState(20)
  const snapshot = useQuery<Snapshot>(read, 'latest', tick)
  const assets = snapshot.data?.assets ?? []
  const latest = assets.reduce((max, row) => row.tradeDate > max ? row.tradeDate : max, '')
  const to = date || latest
  const batchId = snapshot.data?.batchId ?? ''
  const valid = to >= '1900-01-01' && to <= latest && Boolean(batchId)
  const from = valid ? new Date(Date.parse(to) - (period - 1) * 86400000).toISOString().slice(0,10) : ''
  const shocks = useQuery<Report>(read, valid ? 'shocks?' + new URLSearchParams({ batchId, from: from < '1900-01-01' ? '1900-01-01' : from, to }) : '', tick)
  const groups = useQuery<Group[]>(read, valid ? 'groups?' + new URLSearchParams({ batchId, before: dateAfter(to), limit: '1' }) : '', tick)
  const shock = verifiedReport(shocks.data, batchId)?.days.reduce<Report['days'][number] | undefined>((last, d) => !last || last.tradeDate < d.tradeDate ? d : last, undefined)
  const group = groups.data?.[0]
  const observed = assets.filter(row => row.qualityStatus === 'ok')
  const close = assets.filter(row => row.tradeDate === latest)
  return <div className="feature-page fh regime-page">
    <header className="fh-line"><h1>市场态势</h1>
      <div className="fh-tools"><label>截至 <input type="date" min="1900-01-01" max={latest} value={to} onChange={e => setDate(e.target.value)}/></label>
        <div className="seg-tabs">{[10,20,30,60].map(n => <button key={n} aria-pressed={n === period} onClick={() => setPeriod(n)}>{n} 自然日</button>)}</div>
        <button onClick={refresh}>刷新</button>{props.isAdmin && <Link to="/lineage#flink-features">数据血缘 →</Link>}
      </div>
    </header>
    {snapshot.error ? <p role="alert">市场快照加载失败 <button onClick={snapshot.reload}>重试</button></p>
      : !assets.length ? <p className="fh-placeholder">{snapshot.data ? '暂无交易观测' : '正在加载市场快照…'}</p>
      : !valid ? <p role="status">请选择有效的截止日期</p>
      : <PanelRevision.Provider value={tick}>
        <div className="kpi-ribbon">
          <div><small>有效观测资产 · 最新快照</small><b>{observed.length}</b> / {assets.length}</div>
          <div><small>市场状态 · {latest}</small>
            <div className="regime-counts">{['进攻','震荡','防御','利率'].map(name => <span key={name} style={{ color: name === '震荡' ? 'var(--state-osc-text)' : name === '利率' ? 'var(--state-rate-down)' : stateColor(name) }}>
              {name} <b>{close.filter(row => name === '利率' ? row.measure === 'yield' && row.stateName : row.measure !== 'yield' && row.stateName === name).length}</b> </span>)}</div>
          </div>
          <div><small>跨市场冲击 · {shock?.tradeDate ?? '越线 / 有效'}</small>
            {shock ? <><b>{shock.shocks} / {shock.active}</b> <span className={`status-pill${shock.systemic ? ' is-alert' : ''}`} style={pillStyle(shock.systemic ? 'var(--risk-high)' : 'var(--muted)')}>{shock.systemic && '▲ '}{phase(shock)}</span></>
              : shocks.error || shocks.data && !verifiedReport(shocks.data,batchId) ? <button onClick={shocks.reload}>无法核对 · 重试</button> : shocks.data ? '区间暂无观测' : '正在读取…'}</div>
          <div><small>跨资产结构 · {group?.tradeDate ?? '最新可用日'}</small>
            {group ? <><b>{fmt(group.meanCorrelation60)}</b> 60 期平均相关<div>风险偏好 {pct(group.riskAppetite20)} · 10Y−1Y {fmt(group.spread10y1yBp,1,' bp')}</div></>
              : groups.error ? <button onClick={groups.reload}>读取失败 · 重试</button> : groups.data ? '暂无观测' : '正在读取…'}</div>
        </div>
        <section className="terminal-panel"><StateHeatmap key={batchId} assets={assets} read={read} batchId={batchId} period={period} asOf={to}/></section>
        <div className="regime-grid">
          <section className="terminal-panel"><ShockPanel key={batchId + to + period} assets={assets} read={read} batchId={batchId} period={period} initialDate={to}/></section>
          <section className="terminal-panel"><Groups key={batchId + to} read={read} selected={{ ...assets[0], batchId, tradeDate: to }}/></section>
        </div>
      </PanelRevision.Provider>}
  </div>
}
