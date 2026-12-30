import { Icon } from './WorkspaceIcon'

const baseUrl = (import.meta.env.VITE_OPENMETADATA_URL || '/openmetadata').replace(/\/+$/, '')
const featuresEnabled = import.meta.env.VITE_FEATURES_ENABLED === 'true'
const features = [
  { title: '单资产日频特征', table: 'dws_asset_daily_feature', source: '行情 Parquet、资产目录' },
  { title: '跨资产日频特征', table: 'dws_market_daily_feature', source: '行情与指标观测 Parquet' },
  { title: '市场状态', table: 'ads_asset_daily_regime', source: '单资产日频特征、冻结模型' },
  { title: '模式事件', table: 'ads_asset_pattern_event', source: '单资产日频特征、市场状态' },
  { title: '模式匹配证据', table: 'ads_asset_pattern_evidence', source: '模式事件、Flink CEP' },
]
const datasets = [
  { title: '日行情', source: '行情 CSV 与代码对照', dimension: 'dim_asset', table: 'dwd_asset_daily' },
  { title: '指标观测', source: '指标工作簿', dimension: 'dim_indicator', table: 'dwd_indicator_value' },
  { title: '经济日历', source: '经济日历工作簿', dimension: 'dim_indicator_definition', table: 'dwd_calendar_release' },
]

export function lineageUrl(table: string) {
  return `${baseUrl}/table/guoyuan_clickhouse.default.guoyuan_data.${table}/lineage`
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
      {featuresEnabled && <div id="flink-features">
        <h2>Flink 特征</h2>
        {features.map(feature => <section className="market-panel lineage-asset" key={feature.table}>
          <div className="lineage-asset-heading">
            <div><h3>{feature.title}</h3><span className="lineage-code">{feature.table}</span></div>
            <a className="lineage-action" href={lineageUrl(feature.table)} target="_blank" rel="noreferrer">查看血缘 <Icon name="arrow" size={13}/></a>
          </div>
          <div className="lineage-flow">
            <div className="lineage-node"><span>输入</span><strong>{feature.source}</strong></div>
            <div className="lineage-node"><strong>Flink</strong></div>
            <div className="lineage-node lineage-target"><span>ClickHouse</span><strong className="lineage-code">{feature.table}</strong></div>
          </div>
        </section>)}
      </div>}
    </div>
  </div>
}
