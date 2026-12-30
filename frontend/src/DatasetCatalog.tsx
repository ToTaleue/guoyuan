import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ApiError } from './api'
import { calendarQualityPath, datasetPath, loadPageData, readPageData } from './page-data'
import { Icon } from './WorkspaceIcon'
import { LoadingText } from './Loading'
import { SourceDetails } from './SourceDetails'
import { SourceFileCatalog, type SourceFile } from './SourceFileCatalog'
import { QualityTable, type QualityReport } from './QualityTable'
import { lineagePath } from './lineage/types'

type Target = { table: string; rowCount: number; status: string }
type Dataset = { name: string; batchId: string; targets: Target[]; lineageUrl: string }
type Quality = { rows: number; matched: number; unmatched: number; former: Record<string, number>; forecast: Record<string, number>; actual: Record<string, number> }
type Props = { token: string; onSessionExpired: () => void }
const datasetNames: Record<string, string> = { dwd_asset_daily: '日行情', dwd_indicator_value: '指标观测', dwd_calendar_release: '经济日历' }
const dimensionNames: Record<string, string> = { dim_asset: '资产', dim_indicator: '指标序列', dim_indicator_definition: '日历指标定义' }
const labels: Record<string, string> = { number: '单值', range: '区间', votes: '票数', blank: '空白', unpublished: '未公布', placeholder: '占位值', not_applicable: '不适用', review: '待核查' }
const count = (value: number) => value.toLocaleString('zh-CN')
function useData<T>(path: string | undefined, { token, onSessionExpired }: Props) {
  const [data, setData] = useState(() => path ? readPageData<T>(path, token) : undefined)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(data === undefined)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!path) return
    const cached = readPageData<T>(path, token)
    setError('')
    setData(cached)
    setLoading(cached === undefined)
    if (cached !== undefined) return
    const controller = new AbortController()
    loadPageData<T>(path, token).then(result => { if (!controller.signal.aborted) setData(result) }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onSessionExpired()
      else setError(error instanceof Error ? error.message : '查询失败')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [path, token, onSessionExpired, attempt])
  return { data, error, loading, retry: () => setAttempt(value => value + 1) }
}
function ResultsState({ loading, error, retry }: { loading: boolean; error: string; retry: () => void }) {
  if (error) return <div className="event-empty">{error}<button className="retry-button" onClick={retry}>重试</button></div>
  return loading ? <div className="event-empty"><LoadingText>正在读取数据…</LoadingText></div> : null
}
export function HomePage(props: Props) {
  const result = useData<Dataset[]>(datasetPath, props)
  return <div className="market-page">
    <header className="market-page-heading"><h1>主页</h1></header>
    <div className="home-topics">
      {result.data?.map(dataset => <section className="market-panel home-summary" key={dataset.name}>
        <header><span className="topic-icon"><Icon name={dataset.name === 'dwd_calendar_release' ? 'calendar' : dataset.name === 'dwd_indicator_value' ? 'heart' : 'chart'}/></span><div><h2>{datasetNames[dataset.name]}</h2><small>{dataset.name}</small></div></header>
        <div className="home-counts">{dataset.targets.filter(target => target.table !== 'source_file').map(target => <div key={target.table}><strong>{count(target.rowCount)}</strong><small>{dimensionNames[target.table] ?? '历史观测'}</small></div>)}</div>
        <footer><Link to={dataset.name === 'dwd_asset_daily' ? '/history' : `/history?tab=${dataset.name === 'dwd_indicator_value' ? 'indicators' : 'calendar'}`}>查看数据 <Icon name="right" size={14}/></Link></footer>
      </section>)}
      <section className="market-panel home-summary"><header><span className="topic-icon"><Icon name="lineage"/></span><div><h2>数据治理</h2><small>数据目录 · 数据血缘</small></div></header><div className="home-counts"><Link to="/catalog">数据目录与质量</Link><Link to="/lineage">数据血缘</Link></div><footer><Link to="/catalog">查看数据集 <Icon name="right" size={14}/></Link></footer></section>
    </div>
    <ResultsState {...result}/>
  </div>
}
function CalendarQuality(props: Props) {
  const result = useData<Quality>(calendarQualityPath, props)
  const data = result.data
  return <section className="market-panel quality-panel"><div className="panel-heading"><strong>经济日历数据质量</strong><span>当前已导入批次</span></div>
    {data && <><div className="quality-stats"><div><small>已匹配指标</small><strong>{count(data.matched)}</strong></div><div><small>未匹配指标</small><strong>{count(data.unmatched)}</strong></div><div><small>发布记录</small><strong>{count(data.rows)}</strong></div></div>
      <div className="quality-bar" aria-label={`已匹配 ${data.matched}，未匹配 ${data.unmatched}`}><span style={{ width: `${data.rows ? data.matched / data.rows * 100 : 0}%` }}/></div>
      <div className="catalog-scroll"><table className="catalog-table"><thead><tr><th>值状态</th><th>前值</th><th>预测值</th><th>实际值</th></tr></thead><tbody>{Object.keys(labels).map(status => <tr key={status}><td>{labels[status]}</td><td>{count(data.former[status] ?? 0)}</td><td>{count(data.forecast[status] ?? 0)}</td><td>{count(data.actual[status] ?? 0)}</td></tr>)}</tbody></table></div></>}
    <ResultsState {...result}/>
  </section>
}
function SourceLookup({ sourceId, ...props }: Props & { sourceId: string }) {
  const [params] = useSearchParams()
  return <section className="market-panel source-panel"><div className="panel-heading"><strong>原始文件定位</strong><Link to="/catalog">关闭</Link></div>
    <SourceDetails location={{ sourceId, row: Number(params.get('row') ?? 1), sheet: params.get('sheet') ?? undefined, column: params.get('column') ?? undefined }} {...props}/>
  </section>
}
export function DatasetCatalog(props: Props) {
  const result = useData<Dataset[]>(datasetPath, props)
  const files = useData<SourceFile[]>('/api/data/sources', props)
  // The file catalog and quality report both aggregate the content warehouse.
  const quality = useData<QualityReport>(files.loading ? undefined : '/api/data/quality', props)
  const [params] = useSearchParams()
  const [query, setQuery] = useState('')
  const source = params.get('source')
  const shown = result.data?.filter(item => `${datasetNames[item.name]} ${item.name} ${item.targets.map(target => target.table).join(' ')}`.toLowerCase().includes(query.toLowerCase())) ?? []
  return <div className="market-page">
    <header className="market-page-heading"><h1>数据目录</h1><Link className="metadata-link" to="/lineage">数据血缘 <Icon name="right" size={15}/></Link></header>
    {source && <SourceLookup sourceId={source} {...props}/>}
    <section className="market-panel catalog-panel">
      <div className="dataset-filters"><label className="search-field"><Icon name="search" size={15}/><input value={query} onChange={event => setQuery(event.target.value)} aria-label="搜索数据集" placeholder="搜索数据集或表名"/></label><span className="data-status">{shown.length} 个数据集</span></div>
      <div className="catalog-scroll"><table className="catalog-table"><thead><tr><th>数据集</th><th>已入库记录</th><th>字典条数</th><th>源文件</th><th>状态</th><th>血缘</th></tr></thead><tbody>{shown.map(dataset => {
        const fact = dataset.targets.find(target => target.table === dataset.name)
        const dim = dataset.targets.find(target => target.table.startsWith('dim_'))
        const files = dataset.targets.find(target => target.table === 'source_file')
        return <tr key={dataset.name}><td><strong>{datasetNames[dataset.name]}</strong><div className="table-secondary">{dataset.name}</div><details><summary>批次标识</summary><code className="batch-code">{dataset.batchId}</code></details></td><td>{fact ? count(fact.rowCount) : '—'}</td><td>{dim ? count(dim.rowCount) : '—'}<div className="table-secondary">{dim?.table}</div></td><td>{files ? count(files.rowCount) : '—'}</td><td><span className={`ready-status ${fact?.status === 'ready' ? 'is-ready' : ''}`}>{fact?.status === 'ready' ? <><Icon name="check" size={12}/>已就绪</> : fact?.status ?? '未知'}</span></td><td><Link to={lineagePath(dataset.name)}>查看 <Icon name="right" size={13}/></Link></td></tr>
      })}</tbody></table></div>
      <ResultsState {...result}/>{!result.loading && !result.error && shown.length === 0 && <div className="event-empty">暂无符合条件的数据集</div>}
    </section>
    <section className="market-panel catalog-panel" aria-labelledby="quality-heading">
      <div className="panel-heading"><strong id="quality-heading">数据质量监控</strong>
        {quality.data && <span>检查于 {new Date(quality.data.checkedAt).toLocaleString('zh-CN')}</span>}
      </div>
      {quality.data && <QualityTable report={quality.data}/>}
      <ResultsState {...quality}/>
    </section>
    <section className="market-panel catalog-panel">
      <div className="panel-heading"><strong>逐文件核对</strong></div>
      {files.data && <SourceFileCatalog files={files.data} {...props}/>}
      <ResultsState {...files}/>
    </section>
    <CalendarQuality {...props}/>
  </div>
}
