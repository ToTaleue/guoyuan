import { useState } from 'react'
import { CalmReview, type CalmStudy } from './CalmReview'
import { fmt, pct, useQuery, type Reader } from './data'

type Performance = {
  netReturn: number; annualVolatility: number; maxDrawdown: number; turnover: number
  start: string; end: string; days: number
}
type Score = { eligible: number; outcomes: number; signals: number; hits: number; falsePositives: number
  precision: number; recall: number; f1: number }
type Discovery = {
  threshold: number; gap: number; quiet: number; episodes: number; covered: number; added: number
  earlier: number; neverWatched: number; before: number; freshBefore: number; calmBefore: number
  firstDay: number; firstDayBase: number; freshBase: number; freshCombined: number
  missed: { belowThreshold: number; quiet: number; cooldown: number; unavailable: number }
  combined: Score; extra: Score; matchedControl: { combined: Score; freshBefore: number; covered: number }
}
type Coverage = {
  episodes: number; before: number; after: number; newEpisodes: number; earlierEpisodes: number
  observationsGained: number; extraSignals: number; extraHits: number
}
type Diagnostics = {
  missed: { belowWatch: number; ongoingWatch: number; watchEntry: number }
  timing: { before: number; on: number; after: number; noShock: number }
  balancedBefore: number; beforeWithPrior: number; priorUnknown: number; gate: number; gap: number
}
type Concentration = {
  groups: number; peak: string | null; peakExtraHits: number
  deltaRange: { precision: number[] | null; recall: number[] | null; f1: number[] | null }
  withoutPeak: { beforeHits: number; beforeSignals: number; afterHits: number; afterSignals: number }
}
type Report = { available: false } | {
  available: true; version: string; checksum: string
  allocation: { results: Record<string, Record<string, Record<string, Performance>>> }
  alerts: { scoreDesign?: string; watch?: number; persistentEnabled?: boolean; selected: { threshold: number; gap: number } | null; candidateCount: number; calibrationEnd: string
    test: { first: string; lastEligible: string; balanced: Score; proposed: Score; legacy: Score
      onsetStudy?: Discovery
      calmReview?: CalmStudy
      coverageStudy?: { reminders: Coverage; watchEntries: Coverage; byMonth?: Concentration; byAsset?: Concentration; diagnostics?: Diagnostics | null }
      monthBlockBootstrap: { delta95: { precision: number[]; recall: number[]; f1: number[] } } | null } }
}
const strategies = [['equal', '等权'], ['inverse', '逆波动'], ['regime', '逆波动 + 状态'], ['context', '逆波动 + 跨资产确认']] as const
function FirstAlerts({ study: s }: { study: Discovery }) {
  const control = s.matchedControl
  return <section className="fh-coverage" aria-label="首发增强回测">
    <strong>首发增强 · 覆盖 {s.covered} / {s.episodes} 段</strong>
    <p>同一资产连续高波动正例合为一段。相对持续提醒，多发 {s.extra.signals} 次，命中 {s.extra.hits} 次，
      误报 {s.extra.falsePositives} 次。另有 {s.earlier} 个原本已覆盖的风险段更早收到通知。</p>
    <div className="fh-onset-metrics">
      <span>新增覆盖<b>{s.added} 段</b></span>
      <span>其中早于冲击<b>{s.before} 段</b></span>
      <span>且前 {s.quiet} 期无通知<b>{s.freshBefore} 段</b></span>
      <span>且段首及此前无冲击<b>{s.calmBefore} 段</b></span>
    </div>
    <p>段首当天命中由 {s.firstDayBase} 段增至 {s.firstDay} 段。仍有 {s.episodes - s.covered} 段漏报。</p>
    <details>
      <summary>漏报发生在哪一步</summary>
      <p>按每段达到的最远一步归类。{s.missed.unavailable} 段没有可用首发分，
        {s.missed.belowThreshold} 段始终未超过触发线，{s.missed.quiet} 段超过触发线但未满足静默条件，
        {s.missed.cooldown} 段满足上述条件时仍在首发冷却期。</p>
    </details>
    <details>
      <summary>查看首发条件和原风险分对照</summary>
      <p>当期和前 {s.quiet} 期均无原规则通知，首发分超过 {pct(s.threshold)} 才可提醒，两次首发至少间隔 {s.gap} 期。
        新覆盖中有 {s.neverWatched} 段从未上穿关注线且全程不在关注清单。</p>
      <p>事后取段首后 5 期内首次达到训练期阈值的单期绝对变动为冲击。统计全部风险段时，
        前 {s.quiet} 期无通知且首次通知早于冲击的段数由 {s.freshBase} 增至 {s.freshCombined}。
        最严格一项还要求段首及前 {s.quiet} 期均无冲击。</p>
      <p>用原风险分事后匹配通知量，{control.combined.signals} 次通知覆盖 {control.covered} 段，
        召回率 {pct(control.combined.recall)}，精确率 {pct(control.combined.precision)}。
        新增覆盖中，前 {s.quiet} 期无通知且早于冲击的有 {control.freshBefore} 段。该对照只用于历史比较。</p>
    </details>
  </section>
}

export function AllocationResearch({ batch, read }: { batch: string; read: Reader }) {
  const { data, error, reload } = useQuery<Report>(read, 'research?batchId=' + batch)
  const [fee, setFee] = useState('5')
  const [split, setSplit] = useState('test')
  if (error) return <p className="fh-placeholder">研究文件暂不可用 <button onClick={reload}>重试</button></p>
  if (!data) return <p className="fh-placeholder">正在读取回测结果…</p>
  if (!data.available) return <p className="fh-placeholder">本批次未挂载离线研究结果。</p>
  const period = data.allocation.results.equal[fee][split]
  return <>
    <div className="fh-line">
      <strong>四指数配置模拟</strong>
      <div className="fh-tools">
        <select aria-label="回测区间" value={split} onChange={e => setSplit(e.target.value)}>
          <option value="test">测试期</option><option value="validation">验证期</option>
        </select>
        <select aria-label="交易成本" value={fee} onChange={e => setFee(e.target.value)}>
          {['0', '5', '10'].map(n => <option key={n} value={n}>单边 {n} bp</option>)}
        </select>
      </div>
    </div>
    <p className="fh-note">{period.start} 至 {period.end} · {period.days} 个共同交易日 · 每 5 期调仓，信号生成后下一期收盘执行</p>
    <div className="fh-results fh-portfolios">
      <div><b>策略</b><b>累计净收益</b><b>年化波动</b><b>最大回撤</b><b>总交易额 / 净值</b></div>
      {strategies.filter(([key]) => data.allocation.results[key]).map(([key, label]) => {
        const result = data.allocation.results[key][fee][split]
        return <div key={key}>
          <span>{label}</span>
          <span>{pct(result.netReturn)}</span>
          <span>{pct(result.annualVolatility)}</span>
          <span>{pct(result.maxDrawdown)}</span>
          <span>{fmt(result.turnover)} 倍</span>
        </div>
      })}
    </div>
    <p className="fh-note">沪深300、中证500、中证1000、创业板指。逆波动按 60 期协方差矩阵的对角线计算，单指数上限 45%。
      四指数聚类投票偏多、震荡／分化、偏空时，风险资产分别占 100%、80%、50%，其余现金收益设为零。可在跨资产页查看投票。收益使用指数点位，未计跟踪误差和滑点。</p>
    <details className="fh-source"><summary>研究范围和版本</summary>
      源文件未提供实际发布时间。历史模拟仅用于赛题研究，不构成投资建议。<br/>{data.version} · {data.checksum}</details>
  </>
}

export function AlertBacktestResearch({ batch, read }: { batch: string; read: Reader }) {
  const { data, error, reload } = useQuery<Report>(read, 'research?batchId=' + batch)
  if (error) return <p className="fh-placeholder">研究文件暂不可用 <button onClick={reload}>重试</button></p>
  if (!data) return <p className="fh-placeholder">正在读取回测结果…</p>
  if (!data.available) return <p className="fh-placeholder">本批次未挂载离线研究结果。</p>
  const { selected, test, persistentEnabled } = data.alerts
  const study = test.onsetStudy
  const profiles: [string, Score][] = [['原始上穿', test.legacy], ['均衡档', test.balanced]]
  if (selected) profiles.push(['持续提醒', test.proposed])
  if (study) profiles.push(['首发增强', study.combined])
  const interval = test.monthBlockBootstrap?.delta95
  const reminders = test.coverageStudy?.reminders
  const entries = test.coverageStudy?.watchEntries
  const diagnostic = test.coverageStudy?.diagnostics
  const months = test.coverageStudy?.byMonth
  const assets = test.coverageStudy?.byAsset
  return <>
    <div className="fh-line fh-research-title">
      <strong>高波动预警回测</strong>
      <small>{test.first} 至 {test.lastEligible} · 仅测试期</small>
    </div>
    <p className="fh-note">可评估 {test.balanced.eligible.toLocaleString()} 个资产日，其中 {test.balanced.outcomes.toLocaleString()} 个未来 5 期波动率超过训练期阈值。
      {data.alerts.scoreDesign === 'excess-v1' && '增强评分还会计算 7 个波动与冲击指标超出该资产训练期阈值的幅度。'}</p>
    <div className="fh-results fh-backtest">
      <div><b>规则</b><b>提醒</b><b>命中</b><b>误报</b><b>精确率</b><b>召回率</b><b>F1</b></div>
      {profiles.map(([label, metrics]) =>
        <div key={label}><span>{label}</span>
          <span>{metrics.signals}</span><span>{metrics.hits}</span><span>{metrics.falsePositives}</span>
          <span>{pct(metrics.precision)}</span><span>{pct(metrics.recall)}</span><span>{fmt(metrics.f1, 3)}</span>
        </div>
      )}
    </div>
    {study && <FirstAlerts study={study}/>}
    {study && test.calmReview && <CalmReview study={test.calmReview} limit={study.threshold}/>}
    <p className="fh-note">{selected ? <>开发期截至 {data.alerts.calibrationEnd}，从 {data.alerts.candidateCount} 组参数中选择。
      连续两期分数达到 {pct(selected.threshold)} 时可补发，距上次均衡档通知或补发至少 {selected.gap} 期。均衡档通知全部保留。
      {persistentEnabled ? '本批次规则已包含持续提醒，实际触发记录见事件页。' : '本批次仅离线评估补发。'}</> :
      '没有候选规则通过开发期约束，维持均衡档。'}</p>
    {selected && interval?.precision && <p className="fh-note">持续提醒相对均衡档的精确率变化，按月分组重采样的 95% 区间为
      {fmt(100 * interval.precision[0])} 至 {fmt(100 * interval.precision[1])} 个百分点。
      {interval.precision[0] <= 0 && interval.precision[1] >= 0 && '区间包含零，精确率改善仍有不确定性。'}</p>}
    {selected && reminders && entries && <div className="fh-coverage">
      <strong>{study ? '持续提醒覆盖' : '独立风险段覆盖'} · {reminders.after} / {reminders.episodes}</strong>
      <p>同一资产的连续正例合为一段。补发 {reminders.extraSignals} 次，命中 {reminders.extraHits} 次。
        相比均衡档的 {reminders.before} 段，新增覆盖 {reminders.newEpisodes} 段，
        另有 {reminders.earlierEpisodes} 段首次命中提前，合计提前 {reminders.observationsGained} 个观测期。</p>
      <p>风险分首次上穿关注线{data.alerts.watch != null && `（${pct(data.alerts.watch)}）`}只在清单标记。
        扣除同日已有通知后，{entries.extraSignals} 次标记中有 {entries.extraHits} 次命中，
        可额外覆盖 {entries.newEpisodes} 段。标记不计入通知精确率。</p>
      {diagnostic && <details>
        <summary>漏报 {reminders.episodes - reminders.after} 段 · 查看原因和首次通知时间</summary>
        <p>未覆盖的风险段中，{diagnostic.missed.belowWatch} 段的风险分始终未超过关注线，
          {diagnostic.missed.ongoingWatch} 段在清单内但没有新进标记，{diagnostic.missed.watchEntry} 段出现过新进标记。</p>
        <p>以段首日后 5 期内单日绝对变动首次达到训练期波动阈值的 {diagnostic.gate} 倍为冲击，仅作事后对照。
          首次通知早于冲击 {diagnostic.timing.before} 段（均衡档 {diagnostic.balancedBefore} 段），
          同日 {diagnostic.timing.on} 段，晚于冲击 {diagnostic.timing.after} 段，窗口内没有冲击 {diagnostic.timing.noShock} 段。
          早于冲击的区段中，{diagnostic.beforeWithPrior} 段在段首前 {diagnostic.gap} 期已有通知。
          {diagnostic.priorUnknown > 0 && <>另有 {diagnostic.priorUnknown} 段前序记录不全。</>}</p>
      </details>}
      {months?.peak && <details>
        <summary>补发命中是否集中在少数月份或资产</summary>
        <p>{months.peak} 贡献了 {months.peakExtraHits} / {reminders.extraHits} 次额外命中。
          剔除该月后，均衡档命中 {months.withoutPeak.beforeHits} / {months.withoutPeak.beforeSignals}，
          持续提醒命中 {months.withoutPeak.afterHits} / {months.withoutPeak.afterSignals}。</p>
        {months.deltaRange.precision && assets?.deltaRange.precision && <p>保持规则和冷却记录不变，每次剔除一个月，
          精确率差值为 {fmt(months.deltaRange.precision[0] * 100)} 至 {fmt(months.deltaRange.precision[1] * 100)} 个百分点。
          每次剔除一个资产，差值为 {fmt(assets.deltaRange.precision[0] * 100)} 至 {fmt(assets.deltaRange.precision[1] * 100)} 个百分点。</p>}
      </details>}
    </div>}
    <details className="fh-source"><summary>研究范围和版本</summary>
      源文件未提供实际发布时间。历史模拟仅用于赛题研究，不构成投资建议。<br/>{data.version} · {data.checksum}</details>
  </>
}
