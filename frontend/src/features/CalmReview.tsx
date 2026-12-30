import { useState } from 'react'
import { fmt, pct } from './data'

const views = [['queues', '平静期复核'], ['low', '低分排序'], ['calm', '平静子集排序']] as const
const scores = [['onset', '首发分'], ['risk', '风险分'], ['joint', '联合分']] as const
const columns = [['reviewed', '可评分'], ['hits', '命中'], ['nonHits', '未命中'],
  ['pending', '待评'], ['missedSegmentsFound', '找回段数'], ['calmBefore', '平静期提前']] as const
type View = typeof views[number][0]
type Score = typeof scores[number][0]
type Ranking = { eligible: number; outcomes: number; topSize: number }
  & Record<Score, { averagePrecision: number | null; topHits: number }>
type Queue = {
  threshold: number; reviewed: number; hits: number; nonHits: number; pending: number
  missedSegmentsFound: number; freshBefore: number; calmBefore: number; neverWatched: number
  peakMonthNonHits: number; peakAssetNonHits: number
}
export type CalmStudy = {
  version: string; dailyLimit: number; gap: number; quiet: number
  low: Ranking; calm: Ranking; queues: Record<Score, Queue>
}

export function CalmReview({ study, limit }: { study: CalmStudy; limit: number }) {
  const [view, setView] = useState<View>('queues')
  const ranking = view === 'queues' ? null : study[view]
  return <section className="fh-calm" aria-label="低分样本复核">
    <div className="fh-line">
      <strong>低分样本复核 <small>离线研究 · 不发通知</small></strong>
      <div className="fh-pick" role="group" aria-label="复核指标">
        {views.map(([key, label]) => <button key={key} type="button" aria-pressed={view === key}
          onClick={() => setView(key)}>{label}</button>)}
      </div>
    </div>
    {ranking ? <>
      <p className="fh-note">同一组 {ranking.eligible.toLocaleString()} 个可评分资产日，其中 {ranking.outcomes.toLocaleString()} 个正例。
        平均精确率（AP）衡量正例在整组样本中的排序。前 {ranking.topSize} 条按全期得分事后排序。</p>
      <table aria-label="低分排序比较">
        <thead><tr><th>指标</th><th>平均精确率</th><th>前 {ranking.topSize} 条命中</th></tr></thead>
        <tbody>{scores.map(([key, label]) => {
          const item = ranking[key]
          return <tr key={key}><th scope="row">{label}</th><td>{pct(item.averagePrecision)}</td>
            <td>{item.topHits} / {ranking.topSize}</td></tr>
        })}</tbody>
      </table>
    </> : <>
      <p className="fh-note">三个清单独立回放，结果可能重叠。每个清单每天最多 {study.dailyLimit} 条，同资产至少间隔 {study.gap} 期。
        找回段数只统计原通知整段漏掉、复核清单命中的风险段。</p>
      <div className="fh-calm-table">
        <table aria-label="平静期复核清单比较">
          <thead><tr><th>清单</th>{columns.map(([field, title]) => <th key={field}>{title}</th>)}</tr></thead>
          <tbody>{scores.map(([key, label]) => {
            const queue = study.queues[key]
            return <tr key={key}><th scope="row">{label}</th>
              {columns.map(([field, title]) => <td key={field} data-label={title}>{queue[field]}</td>)}</tr>
          })}</tbody>
        </table>
      </div>
      <details>
        <summary>查看入选门槛与未命中分布</summary>
        <p>各分数须严格超过对应门槛。若同一天有多个候选，按分数从高到低取首位。待评记录缺少完整的未来 5 期标签。</p>
        {scores.map(([key, label]) => {
          const item = study.queues[key]
          return <p key={key}>{label} &gt; {fmt(item.threshold, 4)}，找回的风险段中有 {item.freshBefore} 段在此前无通知时早于冲击，
            {item.neverWatched} 段的风险分始终未超过关注线。
            未命中数的单月最高值为 {item.peakMonthNonHits} 条，单资产最高值为 {item.peakAssetNonHits} 条。</p>
        })}
      </details>
    </>}
    <details>
      <summary>低分、平静和提前发现如何界定</summary>
      <p>低分要求当期及前 {study.quiet} 期观测有效，均无均衡档通知和持续补发，首发分 ≤ {fmt(limit, 3)}（{pct(limit)}）。
        平静子集还要求这几期的单期绝对变动均低于训练期波动阈值。复核清单还排除最近 {study.gap - 1} 期收到任何正式通知的资产。</p>
      <p>平静期提前发现要求风险段起点可确认，段首符合平静条件，段首前 {study.quiet} 期无通知或同清单记录，
        且首条复核记录早于段首后 5 期内首次冲击。按业务日期回放，未核实数据实际可用时间。</p>
      <p>联合分综合原首发、跨资产压力和长短期波动信息，仅用于排序。复核命中不计入正式预警召回率。{study.version}</p>
    </details>
  </section>
}
