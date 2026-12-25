import { useState } from 'react'
import { fmt, pct, useQuery, type Reader } from './data'

type Performance = {
  netReturn: number; annualVolatility: number; maxDrawdown: number; turnover: number
  start: string; end: string; days: number
}
type Score = { eligible: number; outcomes: number; signals: number; hits: number; falsePositives: number
  precision: number; recall: number; f1: number }
type Report = { available: false } | {
  available: true; version: string; checksum: string
  allocation: { results: Record<string, Record<string, Record<string, Performance>>> }
  alerts: { scoreDesign?: string; selected: { threshold: number; gap: number } | null; candidateCount: number; calibrationEnd: string
    test: { first: string; lastEligible: string; balanced: Score; proposed: Score; legacy: Score
      monthBlockBootstrap: { delta95: { precision: number[]; recall: number[]; f1: number[] } } | null } }
}
const strategies = [['equal', '等权'], ['inverse', '逆波动'], ['regime', '逆波动 + 状态'], ['context', '逆波动 + 跨资产确认']] as const
const profiles = [['legacy', '原始上穿'], ['balanced', '现行平衡'], ['proposed', '候选补发']] as const

export function Research({ batch, read }: { batch: string; read: Reader }) {
  const { data, error, reload } = useQuery<Report>(read, 'research?batchId=' + batch)
  const [fee, setFee] = useState('5')
  const [split, setSplit] = useState('test')
  if (error) return <p className="fh-placeholder">研究文件暂不可用 <button onClick={reload}>重试</button></p>
  if (!data) return <p className="fh-placeholder">正在读取回测结果…</p>
  if (!data.available) return <p className="fh-placeholder">本批次未挂载离线研究结果。</p>
  const period = data.allocation.results.equal[fee][split]
  const { selected, test } = data.alerts
  const interval = test.monthBlockBootstrap?.delta95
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
    <div className="fh-line fh-research-title">
      <strong>高波动预警回测</strong>
      <small>{test.first} 至 {test.lastEligible} · 仅测试期</small>
    </div>
    <p className="fh-note">可评估 {test.balanced.eligible.toLocaleString()} 个资产日，其中 {test.balanced.outcomes.toLocaleString()} 个未来 5 期波动率超过训练期阈值。
      {data.alerts.scoreDesign === 'excess-v1' && '增强评分还会计算 7 个波动与冲击指标超出该资产训练期阈值的幅度。'}</p>
    <div className="fh-results fh-backtest">
      <div><b>规则</b><b>提醒</b><b>命中</b><b>误报</b><b>精确率</b><b>召回率</b><b>F1</b></div>
      {profiles.map(([key, label]) => {
        const metrics = test[key]
        return <div key={key}><span>{label}</span>
          <span>{metrics.signals}</span><span>{metrics.hits}</span><span>{metrics.falsePositives}</span>
          <span>{pct(metrics.precision)}</span><span>{pct(metrics.recall)}</span><span>{fmt(metrics.f1, 3)}</span>
        </div>
      })}
    </div>
    <p className="fh-note">{selected ? <>开发期截至 {data.alerts.calibrationEnd}，从 {data.alerts.candidateCount} 组参数中选择。
      连续两期分数达到 {pct(selected.threshold)} 时可补发，距上次提醒至少 {selected.gap} 期。现行通知全部保留。</> :
      '没有候选规则通过开发期约束，维持现行规则。'} 候选仅供离线评估。</p>
    {interval && <p className="fh-note">按月分组重采样的精确率变化 95% 区间为
      {fmt(100 * interval.precision[0])} 至 {fmt(100 * interval.precision[1])} 个百分点。
      {interval.precision[0] <= 0 && interval.precision[1] >= 0 && '区间包含零，精确率改善仍有不确定性。'}</p>}
    <details className="fh-source"><summary>研究范围和版本</summary>
      源文件未提供实际发布时间。历史模拟仅用于赛题研究，不构成投资建议。<br/>{data.version} · {data.checksum}</details>
  </>
}
