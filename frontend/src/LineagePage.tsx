import { Icon } from './WorkspaceIcon'
import './history/market.css'

const baseUrl = import.meta.env.VITE_OPENMETADATA_URL || 'http://127.0.0.1:8585'
const datasets = [
  { title: '日行情', source: '行情 CSV 与代码对照', dimension: 'dim_asset', table: 'dwd_asset_daily' },
  { title: '指标观测', source: '指标工作簿', dimension: 'dim_indicator', table: 'dwd_indicator_value' },
  { title: '经济日历', source: '经济日历工作簿', dimension: 'dim_indicator_definition', table: 'dwd_calendar_release' },
]

function lineageUrl(table: string) {
  return new URL(`/table/guoyuan_clickhouse.default.guoyuan_data.${table}/lineage`, baseUrl).href
}

export function LineagePage() {
  return <div className="market-page lineage-page">
    <header className="market-page-heading">
      <h1>数据血缘</h1>
      <a className="metadata-link" href={baseUrl} target="_blank" rel="noreferrer">打开 OpenMetadata <Icon name="arrow" size={14}/></a>
    </header>
    <div className="lineage-list">
      {datasets.map(dataset => <section className="market-panel lineage-asset" key={dataset.table}>
        <div className="lineage-asset-heading">
          <div><h2>{dataset.title}</h2><span className="lineage-code">{dataset.table}</span></div>
          <a className="lineage-action" href={lineageUrl(dataset.table)} target="_blank" rel="noreferrer">查看血缘 <Icon name="arrow" size={13}/></a>
        </div>
        <div className="lineage-flow">
          <div className="lineage-node"><span>ODS · SeaweedFS</span><strong>{dataset.source}</strong></div>
          <div className="lineage-branch"><div className="lineage-node"><span>Python 清洗 · SeaweedFS</span><strong>明细 Parquet / 字典 CSV</strong></div><div className="lineage-node"><span>历史导入 · MySQL 字典</span><strong className="lineage-code">{dataset.dimension}</strong></div></div>
          <div className="lineage-node lineage-target"><span>DWD · ClickHouse</span><strong className="lineage-code">{dataset.table}</strong></div>
        </div>
      </section>)}
    </div>
  </div>
}
