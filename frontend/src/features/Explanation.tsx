import { fmt, pct, useQuery, type FeatureRow, type Reader } from './data'
import type { Entry } from './Catalog'

export function Explanation({ row, read }: { row: FeatureRow; read: Reader }) {
  const catalog = useQuery<Entry[]>(read, 'catalog')
  if (!row.featureContributions?.length || !row.modelFeatures?.length || row.distanceMarginSq == null) {
    return <p className="fh-placeholder">{row.simulated ? '模拟状态按动量分档，无聚类模型解释。' :
      '此日暂无模型解释，请检查训练截止日、窗口完整度与模型版本。'}</p>
  }
  const labels = new Map(catalog.data?.filter(item => item.versionId === row.featureVersion)
    .map(item => [item.definition.key, item.definition.label]))
  const values = row.featureContributions
  const strongest = Math.max(...values.map(Math.abs), 1e-15)
  const items = row.modelFeatures.map((field, i) => ({ field, value: values[i] }))
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
  return <>
    <div className="fh-line">
      <strong>{row.displayName} · {row.stateName}</strong>
      <small>{row.tradeDate} · 次选 {row.runnerUpName} · 分离度 {pct(row.separation)}</small>
    </div>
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
            [value < 0 ? 'right' : 'left']: '50%', background: value < 0 ? '#c0801d' : 'var(--fh-accent)' }}/></div>
          <b>{value > 0 ? '+' : ''}{fmt(value, 4)}</b>
        </div>)}
    </div>
    <p className="fh-note">按对本次聚类判别的贡献绝对值排序。各项相加等于次选与当前中心的平方距离差。
      分离度衡量两个中心的相对距离，不能当作概率或因果效应。</p>
    <div className="fh-caption"><span>训练截止 {row.modelTrainEnd}</span><span>{row.featureVersion}</span></div>
    <details className="fh-source"><summary>冻结模型版本</summary><code>{row.modelVersion}</code></details>
  </>
}
