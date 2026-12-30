import { useState } from 'react'
import { dateAfter, fmt, pct, useQuery, type FeatureRow, type Group, type Num, type Reader } from './data'

const indexNames: Record<string, string> = {
  '000300.SH': '沪深300', '000905.SH': '中证500', '000852.SH': '中证1000', '399006.SZ': '创业板指',
}

type Member = {
  windCode: string; value?: string; macdDif?: Num; ema50?: Num; referenceVote: Num
  stateName?: string | null; modelVersion?: string | null
  momentum20?: Num; rsi14?: Num
}
const reasons = {
  risk_on: '一票进攻、无防御票，宽度达标，六组平均相关性至少 0.70，风险偏好非负。',
  two_votes: '两票进攻、无防御票，两项宽度均达到 3 个指数。',
  unchanged: '沿用原始投票结果。',
  incomplete: '确认所需的同日指标不完整，沿用原始投票结果。',
}
type Comparison = {
  referenceLabel: string | null; modelLabel: string | null; members: Member[]
  positiveMomentumCount?: Num; strongRsiCount?: Num; contextLabel?: string
  contextVersion?: string; contextReason?: keyof typeof reasons
}
type VotedDay = { tradeDate: string; equityVotes: Comparison }

function Votes({ day, batch, read }: { day: string; batch: string; read: Reader }) {
  const params = new URLSearchParams({ batchId: batch, before: dateAfter(day), limit: '1', votes: 'true' })
  const { data, error, reload } = useQuery<VotedDay[]>(read, 'groups?' + params)
  if (error) return <p className="fh-note">投票查询失败 <button onClick={reload}>重试</button></p>
  if (!data) return <p className="fh-note">正在查询四指数状态…</p>
  const votes = data[0]?.tradeDate === day && data[0].equityVotes
  if (!votes) return <p className="fh-note">此日没有状态对照。</p>
  const direction = (v: Num) => v == null ? '—' : v > 0 ? '偏多' : v < 0 ? '偏空' : '中性'
  return <>
    <div className="fh-line fh-vote-labels">
      <b>聚类投票 · {votes.modelLabel ?? '未齐备'}</b>
      {votes.contextLabel && <b title={votes.contextVersion}>跨资产确认 · {votes.contextLabel}</b>}
      <b>技术规则 · {votes.referenceLabel ?? '未齐备'}</b>
    </div>
    {votes.positiveMomentumCount !== undefined && <p className="fh-note">
      四指数宽度 · 20 期正动量 {votes.positiveMomentumCount ?? '—'}/4 · RSI14 高于 50 的有 {votes.strongRsiCount ?? '—'}/4。
      {votes.contextReason && (reasons[votes.contextReason] ?? '')}
    </p>}
    <div className="fh-votes">
      {votes.members.map(item => <div key={item.windCode}>
        <b>{indexNames[item.windCode] ?? item.windCode}</b>
        <span title={item.modelVersion ?? undefined}>聚类 {item.stateName ?? '—'}</span>
        <span>规则 {direction(item.referenceVote)}</span>
        <small>收盘 {item.value == null ? '—' : fmt(Number(item.value))} · EMA50 {fmt(item.ema50)} · DIF {fmt(item.macdDif, 3)}</small>
        {item.rsi14 != null && <small>20 期动量 {pct(item.momentum20)} · RSI14 {fmt(item.rsi14)}</small>}
      </div>)}
    </div>
    <p className="fh-note">聚类以进攻和防御票决定方向，用于配置回测。技术规则以 DIF 为正且收盘高于 EMA50 为偏多，两者反向为偏空。
      原始投票须四票齐备，至少三票同向才判偏多或偏空，其余为震荡／分化。
      {votes.contextLabel && '跨资产确认仅补充无防御票的分化日。宽度衡量四个指数，未统计个股。'}</p>
  </>
}

function Matrix({ day }: { day: Group }) {
  const [cov, setCov] = useState(false)
  const entries = cov ? day.covariance60 : day.correlation60
  const scale = cov ? Math.max(1e-16, ...entries.map(v => Math.abs(v ?? 0))) : 1
  const labels = day.equityCodes.map(code => indexNames[code] ?? code)
  return <div>
    <div className="fh-line">
      <strong>宽基指数 · 60 期</strong>
      <div className="fh-pick">
        <button aria-pressed={!cov} onClick={() => setCov(false)}>相关性</button>
        <button aria-pressed={cov} onClick={() => setCov(true)}>协方差</button>
      </div>
    </div>
    <div className="fh-matrix" aria-label={cov ? '协方差矩阵' : '相关矩阵'}>
      <span/>{labels.map(name => <span key={name}>{name}</span>)}
      {labels.map((name, i) => <div key={name}>
        <span>{name}</span>{labels.map((other, j) => {
          const value = entries[i * 4 + j]
          const color = (value ?? 0) >= 0 ? 'var(--fh-accent)' : '#d58430'
          const alpha = Math.round(Math.abs(value ?? 0) / scale * 48 + 4)
          return <b key={other} style={{ background: 'color-mix(in srgb, ' + color + ' ' + alpha + '%, transparent)' }}
            title={name + ' × ' + other + '  ' + (value ?? '暂无')}>
            {value == null ? '—' : fmt(value * (cov ? 10000 : 1), cov ? 3 : 2)}
          </b>
        })}
      </div>)}
    </div>
    <div className="fh-caption">{cov ? '样本协方差 × 10⁴（%²）' : 'Pearson 系数 · 蓝绿为正，橙色为负'}
      <span>{day.sampleCount}/60 组同区间收益</span></div>
  </div>
}

function Spark({ values }: { values: Num[] }) {
  const defined = values.filter((v): v is number => v != null)
  if (defined.length < 2) return null
  const min = Math.min(...defined), max = Math.max(...defined)
  const path = values.map((v, i) => v == null ? '' : (values[i - 1] == null ? 'M' : 'L') +
    (1 + 92 * i / (values.length - 1)).toFixed(1) + ' ' +
    (max === min ? 12 : 22 - 20 * (v - min) / (max - min)).toFixed(1)).join(' ')
  return <svg className="fh-spark" viewBox="0 0 94 24" aria-hidden="true">
    <path d={path} fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round"/>
  </svg>
}

const basis = (v: Num) => fmt(v, 2, ' bp')
const metrics = [
  ['meanCorrelation60', '六组平均相关性', (v: Num) => fmt(v, 3)],
  ['riskAppetite20', '风险偏好 · 中证1000 − 沪深300', pct],
  ['spread10y1yBp', '国债利差 · 10 年 − 1 年', basis],
  ['spread5y1yBp', '国债利差 · 5 年 − 1 年', basis],
  ['spread30y10yBp', '国债利差 · 30 年 − 10 年', basis],
  ['turnoverTrillion', '商品期货成交额', (v: Num) => fmt(v, 2, ' 万亿元')],
  ['liquidity20', '流动性 · 相对前 20 期均值', pct],
] as const

export function Groups({ selected, read }: { selected: FeatureRow; read: Reader }) {
  const [chosen, setChosen] = useState('')
  const [expanded, setExpanded] = useState(false)
  const query = new URLSearchParams({ batchId: selected.batchId, limit: '120', before: dateAfter(selected.tradeDate) })
  const { data, error, reload } = useQuery<Group[]>(read, 'groups?' + query, selected.writtenAt)
  if (error) return <p className="fh-placeholder">跨资产查询失败 <button onClick={reload}>重试</button></p>
  if (!data) return <p className="fh-placeholder">正在查询跨资产特征…</p>
  if (!data.length) return <p className="fh-placeholder">截至 {selected.tradeDate}，本批次尚无宽基、国债或商品成交额数据。</p>
  const day = data.find(d => d.tradeDate === chosen) ?? data[0]
  const history = data.slice(data.indexOf(day), data.indexOf(day) + 40).reverse()
  return <>
    <div className="fh-line fh-lead">
      <div><strong>跨资产结构</strong> <small>全市场 · 同批次</small></div>
      <select value={day.tradeDate} aria-label="跨资产交易日" onChange={e => setChosen(e.target.value)}>
        {data.map(d => <option value={d.tradeDate} key={d.tradeDate}>{d.tradeDate}</option>)}
      </select>
    </div>
    <div className="fh-grid">
      <Matrix day={day}/>
      <div className="fh-stat-list">{metrics.map(([field, name, format]) =>
        <div key={field}><span>{name}</span><Spark values={history.map(d => d[field])}/><b>{format(day[field])}</b></div>)}
      </div>
    </div>
    <p className="fh-caption">
      <span>当日宽基 {day.equityCount}/4 · 国债 {day.curveCount}/4 · 成交额基准 {day.liquiditySamples == null ? '缺失' : day.liquiditySamples + '/20'}</span>
      <span>{day.groupVersion}</span>
    </p>
    <p className="fh-note">{!day.aligned && '四只指数的收益区间未对齐，当日矩阵留空。'}
      风险偏好取 20 个共同交易日的收益差。折线截至所选日期，最多 40 期。缺数和预热均以 — 标示。</p>
    {!selected.simulated && <details className="fh-comparison" onToggle={e => setExpanded(e.currentTarget.open)}>
      <summary>四指数状态对照 · {day.tradeDate}</summary>
      {expanded && <Votes read={read} day={day.tradeDate} batch={selected.batchId}/>}
    </details>}
  </>
}
