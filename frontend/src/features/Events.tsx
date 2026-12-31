import { pillStyle } from './data'
import { Link } from 'react-router'
import { useState } from 'react'
import { dateAfter, fmt, pct, useQuery, type FeatureRow, type Reader } from './data'

const names: Record<string, string> = {
  macd_bullish: '金叉', macd_bearish: '死叉', shock_up: '向上异常', shock_down: '向下异常',
  regime_switch: '状态切换', shock_then_switch: '异常后切换 · CEP',
}
const eventColors: Record<string,string> = {
  shock_then_switch: 'var(--risk-high)', regime_switch: 'var(--accent)',
  macd_bullish: 'var(--market-up)', shock_up: 'var(--market-up)',
  macd_bearish: 'var(--market-down)', shock_down: 'var(--market-down)',
}
function signalTags(item: Signal) {
  return item.eventTypes.map(kind => <span className="status-pill" key={kind} style={pillStyle(eventColors[kind] ?? 'var(--muted)')}>{names[kind] ?? kind}</span>)
}
type Signal = {
  eventId: string; eventTypes: string[]; displayName: string; windCode: string; tradeDate: string
  eventVersion: string; eventRuleId: string; eventZ: number; eventHorizon: number; eventConfirm: number
  anomalyZ20: number | null; previousStateName: string | null; stateName: string | null
  switchStart: string | null; cepStart: string | null; cepStartZ: number | null
  cepVerified: boolean | null; cepGap: number | null
  sourceLine: number; sourceFileId: string; macdDif: number | null; macdDea: number | null
}
type Onset = {
  onsetAlert?: boolean; onsetScore?: number | null; onsetThreshold?: number
  onsetQuiet?: number; onsetGap?: number; onsetRemaining?: number; onsetReady?: boolean
}
type RiskHistory = {
  status: {
    profile: string; ruleVersion?: string; disabled: string | null; example?: boolean; consuming: boolean; publishing?: boolean
    totals?: { decisions?: number; events?: number; pending?: number }
  }
  history: { latest?: (Onset & { tradeDate: string; score: number; previousScore?: number; watch: boolean
    watchThreshold: number; watchEntry?: boolean; cooldownRemaining?: number })[]
    events: (Onset & { tradeDate: string; score: number; crossing: boolean; newShock: boolean; eventId: string
    persistentReminder?: boolean; reminderThreshold?: number; reminderGap?: number })[] }
}

const onsetPct = (n: number | null | undefined) => n == null ? '—' : fmt(100 * n, 3, '%')
const profiles: Record<string, string> = { balanced: '均衡档', precise: '严格档', sensitive: '敏感档', persistent: '持续提醒', discovery: '首发增强', off: '已关闭' }

function RiskStatus({ status }: { status: RiskHistory['status'] }) {
  const { profile, example, consuming, publishing, totals, ruleVersion } = status
  return <div className="fh-note">
    <div>规则档位 {profiles[profile] ?? (profile || '未知')}{example && ' · 示例规则'}</div>
    <div>消费 {consuming ? '运行中' : '已暂停'} · 发布 {publishing == null ? '未知' : publishing ? '运行中' : '已暂停'}</div>
    {totals && <div>台账统计 · 判断 {fmt(totals.decisions, 0)} 条 · 触发 {fmt(totals.events, 0)} 条 · 待发 {fmt(totals.pending, 0)} 条</div>}
    {ruleVersion && <details><summary>规则版本</summary><code style={{ overflowWrap: 'anywhere' }}>{ruleVersion}</code></details>}
  </div>
}

export function SignalDetail({ item, expanded }: { item: Signal; expanded?: boolean }) {
  const event = (kind: string) => item.eventTypes.includes(kind)
  return <details className="fh-signal" open={expanded}>
    <summary>
      <time>{item.tradeDate}</time>
      <b>{item.displayName}</b>
      <span>{signalTags(item)}</span>
    </summary>
    {(event('macd_bullish') || event('macd_bearish')) && <p>DIF {fmt(item.macdDif, 5)} · DEA {fmt(item.macdDea, 5)}</p>}
    {(event('shock_up') || event('shock_down')) &&
      <p>当日变化相对于前 20 期的标准分数为 {fmt(item.anomalyZ20)}，阈值 ±{item.eventZ}。</p>}
    {item.switchStart && <p>{item.previousStateName} → {item.stateName} · 从 {item.switchStart} 起连续 {item.eventConfirm} 期确认。</p>}
    {item.cepStart && <p>{item.cepStart} 出现异常（{fmt(item.cepStartZ)}σ），随后 {item.eventHorizon} 期内确认状态切换。</p>}
    {item.cepStart && <p className="fh-evidence">{item.cepVerified
      ? 'Flink CEP 已核对 · 间隔 ' + item.cepGap + ' 个有效观测'
      : 'Flink CEP 尚未核对，请检查回放进度或匹配记录。'}</p>}
    <p>{item.windCode} · 源行 {item.sourceLine}</p>
    <details className="signal-ids"><summary>追踪标识与规则版本</summary>
      <p>源文件 {item.sourceFileId}</p><p>规则版本 {item.eventVersion}</p>
      <p>规则 {item.eventRuleId}</p><p>事件 {item.eventId}</p>
    </details>
  </details>
}

export function DayEvents({ row, read }: { row: FeatureRow; read: Reader }) {
  const query = new URLSearchParams({ batchId: row.batchId, windCode: row.windCode, tradeDate: row.tradeDate })
  const events = useQuery<Signal[]>(read, row.eventTypes?.length ? 'events?' + query : '')
  if (!row.eventTypes?.length) return <p className="fh-note">当日无模式事件</p>
  if (events.error) return <p className="fh-note">事件查询失败 <button onClick={events.reload}>重试</button></p>
  if (!events.data) return <p className="fh-note">正在读取事件…</p>
  return <>{events.data.map(item => <SignalDetail key={item.eventId} item={item}/>)}</>
}

export function Events({ selected, read, latestDate }: { selected: FeatureRow; read: Reader; latestDate: string }) {
  const [scope, setScope] = useState('batch')
  const [pages, setPages] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [picked, pick] = useState('')
  const before = pages.at(-1) ?? dateAfter(scope === 'batch' ? latestDate : selected.tradeDate)
  const params = { batchId: selected.batchId, windCode: selected.windCode, measure: selected.measure }
  const query = new URLSearchParams({ batchId: params.batchId, before, limit: '20' })
  if (scope === 'asset') query.set('windCode', params.windCode)
  if (filter) query.set('eventType', filter)
  const signals = useQuery<Signal[]>(read, 'events?' + query, selected.writtenAt)
  const risks = useQuery<RiskHistory>(read, 'alerts?' + new URLSearchParams({ ...params,
    before: dateAfter(selected.tradeDate), limit: '5' }), selected.writtenAt)
  const list = signals.data ?? []
  const current = risks.data?.history.latest?.find(item => item.tradeDate === selected.tradeDate)
  const days = new Set(signals.data?.map(item => item.tradeDate)).size
  const focus = list.find(item => item.eventId === picked) ?? list[0]
  const cep = focus?.cepStart ? focus : list.find(item => item.cepStart)
  const status = risks.data?.status
  const totals = status?.totals
  const url = focus && new URLSearchParams({ asset: focus.windCode, date: focus.tradeDate })
  return <>
    <div className="kpi-ribbon">
      <div><small>规则档位 · 消费状态</small><b>{status ? <>{profiles[status.profile] ?? status.profile} · {status.disabled ? '关闭' : status.consuming ? '运行中' : '暂停'}</> : '—'}</b></div>
      <div><small>台账 · 判断 / 触发 / 待发</small><b>{fmt(totals?.decisions,0)} / {fmt(totals?.events,0)} / {fmt(totals?.pending,0)}</b></div>
      <div><small>查询窗口 · 事件 / CEP 已核对</small><b>{signals.data ? `${list.length} / ${list.filter(item => item.cepVerified).length}` : '—'}</b></div>
      <div><small>{selected.displayName} · 风险关注</small><b>{status?.disabled ? '已关闭' : current ? <span style={{ color: current.watch ? 'var(--risk-high)' : 'var(--health-ok)' }}>{current.watch ? '▲ 关注' : '低于关注线'} {pct(current.score)}</span> : '—'}</b></div>
    </div>
    {cep && <button className="cep-track" onClick={() => pick(cep.eventId)}>
      <span>{cep.displayName} · 异常起始 {cep.cepStart}　{(cep.cepStartZ ?? 0) > 0 && '+'}{fmt(cep.cepStartZ)}σ</span>
      <span>间隔 {cep.cepGap ?? '—'} 期 · CEP {cep.cepVerified ? '已核对' : '待核对'} ──▶</span>
      <span>{cep.tradeDate}　{cep.previousStateName} → {cep.stateName}</span>
    </button>}
    <div className="alerts-grid"><section className="terminal-panel">
    <div className="fh-line">
      <div className="fh-pick">{[['asset', '本资产'], ['batch', '全市场']].map(([key, label]) =>
        <button key={key} aria-pressed={scope === key} onClick={() => { setScope(key); setPages([]) }}>{label}</button>)}</div>
      <select aria-label="按事件类型筛选" value={filter} onChange={e => { setFilter(e.target.value); setPages([]) }}>
        <option value="">全部事件</option>
        {Object.entries(names).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </select>
    </div>
    <p className="fh-note">截至 {scope === 'batch' ? latestDate : selected.tradeDate} · 每页最多 20 个事件日</p>
    {signals.error ? <p className="fh-placeholder">事件查询失败 <button onClick={signals.reload}>重试</button></p> :
      !signals.data ? <p className="fh-placeholder">正在查询事件…</p> :
      <div className="fh-signals">
        {list.length > 0 && <div className="signal-row"><span>日期</span><span>资产</span><span>事件类型</span><span>强度 / 状态</span></div>}
        {list.map(item => <button className="signal-row" key={item.eventId} aria-pressed={item === focus} onClick={() => pick(item.eventId)}>
          <time>{item.tradeDate}</time><b>{item.displayName}</b><span>{signalTags(item)}</span>
          <span>{item.anomalyZ20 != null ? `${fmt(item.anomalyZ20)}σ` : item.stateName ?? '—'}</span>
        </button>)}
        {!list.length && <p className="fh-placeholder">本页暂无匹配事件</p>}
      </div>}
    <div className="fh-line fh-pager">
      <button disabled={!pages.length} onClick={() => setPages(p => p.slice(0, -1))}>较新事件</button>
      <small>第 {pages.length + 1} 页 · {list.length} 条</small>
      <button disabled={days < 20} onClick={() => {
        const day = signals.data?.at(-1)?.tradeDate
        if (day) setPages(p => [...p, day])
      }}>更早事件</button>
    </div>
    <div className="fh-line">
      <strong>{selected.displayName} · 高波动预警</strong><small>独立规则 · 最近 5 次</small>
    </div>
    {risks.data && <RiskStatus status={risks.data.status}/>}
    {risks.data?.status.consuming && current && <p className="fh-note">
      {current.tradeDate} · {current.watchEntry ? '新进关注' : current.watch ? '持续关注' : '低于关注线'} · 风险分
      {current.previousScore != null && ` ${pct(current.previousScore)} →`} {pct(current.score)}，关注线 {pct(current.watchThreshold)}。
      {current.watchEntry && '上穿关注线仅作提示。'}
      {!!current.cooldownRemaining && `未来 ${current.cooldownRemaining} 期暂停补发，波动上穿与冲击照常通知。`}
      {current.onsetThreshold != null && <>首发分 {onsetPct(current.onsetScore)}，触发线 {onsetPct(current.onsetThreshold)}。
        {current.onsetAlert ? '本期已发首发提醒。' : current.onsetReady === false && '未满足连续静默条件。'}
        {!!current.onsetRemaining && `接下来 ${current.onsetRemaining} 期暂停首发，不影响原有提醒。`}</>}
    </p>}
    {risks.error ? <p className="fh-note">预警服务不可用 <button onClick={risks.reload}>重试</button></p> :
      !risks.data ? <p className="fh-note">正在获取预警…</p> :
      risks.data.status.disabled ? <p className="fh-note">预警规则未启用</p> :
      !risks.data.status.consuming ? <p className="fh-note">实时预警消费已暂停</p> :
      !risks.data.history.events.length ? <p className="fh-note">暂无高波动预警</p> :
      risks.data.history.events.map(item => <div key={item.eventId} className="fh-caption">
        <span>{item.tradeDate} · {item.onsetAlert
          ? `首发提醒 · 首发分 ${onsetPct(item.onsetScore)}，触发线 ${onsetPct(item.onsetThreshold)}${item.onsetQuiet != null ? `，前 ${item.onsetQuiet} 期无原规则通知` : ''}`
          : item.persistentReminder
          ? `持续风险补发${item.reminderThreshold != null ? ` · 连续两期 ≥ ${pct(item.reminderThreshold)}` : ''}${item.reminderGap != null ? `，间隔至少 ${item.reminderGap} 期` : ''}`
          : [item.crossing && '波动上穿', item.newShock && '冲击触发'].filter(Boolean).join(' / ') || '高波动触发'}</span>
        <span>风险分数 {pct(item.score)}</span>
      </div>)}
    </section>
    <aside className="terminal-panel evidence-pane"><h2>触发证据</h2>
      {focus ? <><SignalDetail key={focus.eventId} item={focus} expanded/>
        <div className="fh-tools signal-links"><Link to={`/features?${url}`}>特征与模型 →</Link><Link to={`/history?${url}`}>历史行情 →</Link></div>
      </> : <p className="fh-note">等待事件选择</p>}
    </aside></div>
  </>
}
