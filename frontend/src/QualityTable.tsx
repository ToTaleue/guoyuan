import { useState } from 'react'
import { qualityAdvice, type SourceQuality, type Dimension, type Status } from './quality-advice'
import './catalog.css'

export type QualityReport = { checkedAt: string; sources: SourceQuality[] }

const sourceNames: Record<string, string> = {
  dwd_asset_daily: '日行情', dwd_indicator_value: '指标观测', dwd_calendar_release: '经济日历',
  news: '金融新闻', x_post: '科技帖', wechat: '公众号', research_report: '研报',
}
const checkNames: Record<string, string> = {
  warehouse_rows: '入库记录', import_result_rows: '导入登记记录', duplicate_keys: '重复业务键',
  missing_source_locator: '缺来源定位', unmapped_series: '未匹配指标', calendar_review: '待复核发布',
  search_rows: '搜索索引记录', coverage_age_days: '末条距今（天）', missing_available_at: '缺可用时间', missing_published_at: '缺发布时间',
  input: '原始记录', input_cells: '原始单元格', blank: '空白单元格', merged: '合并', rejected: '拒收', conflict: '冲突',
}
const statusLabels: Record<Status, string> = { PASS: '通过', REVIEW: '待核查', UNVERIFIED: '未核验', OBSERVED: '记录' }
const filters = {
  '全部来源': () => true,
  '待核查': (source: SourceQuality) => source.available && source.checks.some(check => check.status === 'REVIEW'),
  '未核验': (source: SourceQuality) => source.available && source.checks.some(check => check.status === 'UNVERIFIED'),
  '不可用': (source: SourceQuality) => !source.available,
}
const count = (value: number | null) => value == null ? '—' : value.toLocaleString('zh-CN')

function CheckList({ source, dimension }: { source: SourceQuality; dimension: Dimension }) {
  const checks = source.checks.filter(check => check.dimension === dimension)
  if (checks.length === 0) return null
  return <ul className="quality-checks">{checks.map(check => <li key={check.name}>
    <span>{checkNames[check.name] ?? check.name}</span>
    <span>{count(check.observed)}{check.expected != null && <small> / {count(check.expected)}</small>}</span>
    {check.status !== 'OBSERVED' && <span data-status={check.status} className={`ready-status${check.status === 'PASS' ? ' is-ready' : ''}`}>
      {statusLabels[check.status]}
    </span>}
  </li>)}</ul>
}

export function QualityTable({ report }: { report: QualityReport }) {
  const [filter, setFilter] = useState('全部来源')
  const groups = Object.entries(filters).map(([name, matches]) => ({ name, sources: report.sources.filter(matches) }))
  const visible = groups.find(group => group.name === filter)?.sources ?? report.sources
  return <>
    <div className="quality-filters" role="group" aria-label="按核查状态筛选来源">
      {groups.map(({ name, sources }) => <button type="button" key={name} aria-pressed={name === filter}
        onClick={() => setFilter(name)}>{name} <span>{sources.length}</span></button>)}
    </div>
    {visible.length ? <div className="catalog-scroll catalog-long" key={filter}>
      <table className="catalog-table quality-source-table" aria-label="来源质量核查">
        <thead><tr><th>来源</th><th>完整性（实测 / 基准）</th><th>一致性（实测 / 基准）</th><th>时效性</th><th>核查与修复建议</th></tr></thead>
        <tbody>{visible.map(source => <tr key={source.source}>
          <td><strong>{sourceNames[source.source] ?? source.source}</strong>
            {source.batchId && <details><summary>批次标识</summary><code className="batch-code">{source.batchId}</code></details>}
          </td>
          {source.available ? <>
            <td data-label="完整性（实测 / 基准）"><CheckList source={source} dimension="COMPLETENESS"/></td>
            <td data-label="一致性（实测 / 基准）"><CheckList source={source} dimension="CONSISTENCY"/></td>
            <td data-label="时效性"><div>{source.firstDate && source.lastDate ? `${source.firstDate} 至 ${source.lastDate}` : '无观测日期'}</div>
              {source.readyAt && <small>批次就绪 {new Date(source.readyAt).toLocaleString('zh-CN')}</small>}
              <CheckList source={source} dimension="TIMELINESS"/>
            </td>
          </> : <td colSpan={3}>数据暂不可用</td>}
          <td className="quality-advice" data-label="核查与修复建议"><ul>{qualityAdvice(source).map(advice => <li key={advice}>{advice}</li>)}</ul></td>
        </tr>)}</tbody>
      </table>
    </div> : <div className="event-empty" role="status">暂无符合条件的来源</div>}
  </>
}
