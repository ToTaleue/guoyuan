import { stateColor } from './data'
import { useState } from 'react'
import { fmt, pct, useQuery, type FeatureRow, type Reader } from './data'
import type { Entry } from './Catalog'

type Importance = {
  featureVersion: string; featureKey: string; firstTradeDate: string; lastTradeDate: string
  assetCount: number; modelCount: number; sampleCount: number; importanceShare: number
}

function GlobalImportance({ read, row, labels }: { read: Reader; row: FeatureRow; labels: Map<string, string> }) {
  const query = new URLSearchParams({ batchId: row.batchId, asOf: row.tradeDate })
  const { data, error, reload } = useQuery<Importance[]>(read, 'importance?' + query)
  if (error) return <p className="fh-placeholder">读取全局重要性失败 <button onClick={reload}>重试</button></p>
  if (!data) return <p className="fh-placeholder">正在汇总各资产的模型判别…</p>
  const rows = data.filter(item => item.featureVersion === row.featureVersion)
  const head = rows[0]
  if (!head) return <p className="fh-placeholder">截至 {row.tradeDate}，该版本尚无有效的历史聚类判别。</p>
  return <section className="fh-global" aria-label="全局重要性排名">
    <div className="fh-line">
      <strong>全部资产 · 平均贡献占比</strong>
      <small>{head.firstTradeDate} 至 {head.lastTradeDate}</small>
    </div>
    <div className="fh-caption">
      <span>{head.assetCount} 个资产 · {head.modelCount} 个模型 · {head.sampleCount.toLocaleString('zh-CN')} 次判别</span>
      <span>{head.featureVersion}</span>
    </div>
    <ol>{rows.map(item => <li key={item.featureKey}>
      <span title={item.featureKey}>{labels.get(item.featureKey) || item.featureKey}</span>
      <span className="fh-bar"><i style={{ width: item.importanceShare / head.importanceShare * 100 + '%' }}/></span>
      <b>{pct(item.importanceShare)}</b>
    </li>)}</ol>
    <p className="fh-note">每次判别按贡献绝对值计算占比，再对每个资产的历史判别取均值，最后等权汇总资产。
      某个模型未使用的特征按零计。条长以首项为基准，百分比表示对状态区分的贡献，不代表未来收益。</p>
  </section>
}

export function Explanation({ row, read }: { row: FeatureRow; read: Reader }) {
  const catalog = useQuery<Entry[]>(read, 'catalog')
  const [global, setGlobal] = useState(false)
  const labels = new Map(catalog.data?.filter(item => item.versionId === row.featureVersion
    || item.versionId === (row.indicatorVersion ?? 'guoyuan-indicators-v1') || item.versionId === 'guoyuan-equity-inputs-v1')
    .map(item => [item.definition.key, item.definition.label]))
  return <>
    <div className="fh-tools fh-explain-options">
      <div className="fh-pick">
        <button aria-pressed={!global} onClick={() => setGlobal(false)}>单次判别</button>
        <button aria-pressed={global} onClick={() => setGlobal(true)}>全局重要性</button>
      </div>
      <small>截至 {row.tradeDate}</small>
    </div>
    {global ? <GlobalImportance read={read} row={row} labels={labels}/> : <LocalExplanation row={row} labels={labels}/>}
  </>
}

function LocalExplanation({ row, labels }: { row: FeatureRow; labels: Map<string, string> }) {
  if (!row.featureContributions?.length || !row.modelFeatures?.length || row.distanceMarginSq == null) {
    return <p className="fh-placeholder">{row.simulated ? '模拟状态按动量分档，无聚类模型解释。' :
      '此日暂无模型解释，请检查训练截止日、窗口完整度与模型版本。'}</p>
  }
  const values = row.featureContributions
  const strongest = Math.max(...values.map(Math.abs), 1e-15)
  const items = row.modelFeatures.map((field, i) => ({ field, value: values[i] }))
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
  const total = values.reduce((sum, v) => sum + Math.abs(v), 0)
  const lead = items[0]
  const scaled = row.modelFeatures.includes('momentum_scaled_20')
  return <>
    <div className="fh-line">
      <strong>{row.displayName} · {row.stateName}</strong>
      <small>{row.tradeDate} · 次选 {row.runnerUpName} · 分离度 {pct(row.separation)}</small>
    </div>
    {total > 0 && <p className="fh-note">本次判别中，{labels.get(lead.field) || lead.field}的绝对贡献占
      {pct(Math.abs(lead.value) / total)}，支持{lead.value > 0 ? row.stateName : row.runnerUpName}。
      {scaled && '动量、下行波动与相对价格的 DIF 均按 20 期波动率调整。聚类描述当期状态。'}</p>}
    <div className="fh-caption">
      <span>← 支持{row.runnerUpName}</span>
      <span>平方距离差 {fmt(row.distanceMarginSq, 4)}</span>
      <span>支持{row.stateName} →</span>
    </div>
    <div className="fh-contrib">
      {items.map(({ field, value }) =>
        <div key={field}>
          <span title={field}>{labels.get(field) || field}</span>
          <div><i style={{ width: (50 * Math.abs(value) / strongest) + '%',
            [value < 0 ? 'right' : 'left']: '50%', background: stateColor(value < 0 ? row.runnerUpName : row.stateName) }}/></div>
          <b>{value > 0 ? '+' : ''}{fmt(value, 4)}</b>
        </div>)}
    </div>
    <p className="fh-note">按对本次聚类判别的贡献绝对值排序。各项相加等于次选与当前中心的平方距离差。
      分离度衡量两个中心的相对距离，不能当作概率或因果效应。</p>
    <div className="fh-caption"><span>训练截止 {row.modelTrainEnd}</span><span>{row.featureVersion}</span></div>
    <details className="fh-source"><summary>冻结模型版本</summary><code>{row.modelVersion}</code></details>
  </>
}
