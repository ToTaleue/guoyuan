export type LineageNode = {
  id: string
  type: 'table' | 'container' | 'topic' | 'pipeline' | string
  name: string
  displayName: string
  fullyQualifiedName: string
  service: string
  description?: string | null
  rowCount?: number | null
}

export type PipelineRun = {
  executionId: string
  status: string
  startedAt?: string | null
  finishedAt?: string | null
  rowsProcessed?: number | null
}

export type PipelineRef = {
  id: string
  name: string
  displayName: string
  fullyQualifiedName: string
  description?: string | null
  lastRun?: PipelineRun | null
}

export type ColumnMapping = {
  fromColumns: string[]
  toColumn: string
  function?: string | null
}

export type LineageEdge = {
  fromEntity: string
  toEntity: string
  description?: string | null
  source?: string | null
  pipeline?: PipelineRef | null
  columnsLineage: ColumnMapping[]
}

export type LineageGraph = {
  table: string
  rootId: string
  nodes: LineageNode[]
  edges: LineageEdge[]
}

export type ColumnInfo = {
  name: string
  dataType?: string | null
  dataTypeDisplay?: string | null
  description?: string | null
}

export type EntityDetail = {
  id: string
  type: string
  name: string
  displayName: string
  fullyQualifiedName: string
  serviceType?: string | null
  description?: string | null
  fullPath?: string | null
  sizeBytes?: number | null
  numberOfObjects?: number | null
  fileFormats: string[]
  partitions?: number | null
  rowCount?: number | null
  columns: ColumnInfo[]
}

export type LineageStatus = {
  connected: boolean
  source?: string | null
  historyDatasetsReady?: number
  featuresReady?: boolean
  reason?: string | null
}

export type LineageCatalogItem = {
  group: 'history' | 'features'
  title: string
  table: string
  source: string
  dimension?: string
  summary: string
}

export const HISTORY_TABLES: LineageCatalogItem[] = [
  {
    group: 'history',
    title: '日行情',
    table: 'dwd_asset_daily',
    source: '行情 CSV 与代码对照',
    dimension: 'dim_asset',
    summary: 'ODS 原件经 Python 清洗生成 Parquet / 字典 CSV，再写入 MySQL 字典与 ClickHouse 明细。',
  },
  {
    group: 'history',
    title: '指标观测',
    table: 'dwd_indicator_value',
    source: '指标工作簿',
    dimension: 'dim_indicator',
    summary: '宏观与市场指标观测值，按指标代码映射 MySQL 字典并保留源工作簿行列定位。',
  },
  {
    group: 'history',
    title: '经济日历',
    table: 'dwd_calendar_release',
    source: '经济日历工作簿',
    dimension: 'dim_indicator_definition',
    summary: '经济日历发布记录，按指标定义映射并支持回查原始工作簿行号。',
  },
]

export const FEATURE_TABLES: LineageCatalogItem[] = [
  {
    group: 'features',
    title: '单资产日频特征',
    table: 'dws_asset_daily_feature',
    source: '行情 Parquet、资产目录',
    summary: 'Flink 消费回放主题，按资产计算日频及滚动窗口特征，并下游驱动状态与预警。',
  },
  {
    group: 'features',
    title: '跨资产日频特征',
    table: 'dws_market_daily_feature',
    source: '行情与指标观测 Parquet',
    summary: '对齐多指数与国债曲线，结合商品成交额计算流动性与跨资产特征。',
  },
  {
    group: 'features',
    title: '市场状态',
    table: 'ads_asset_daily_regime',
    source: '单资产日频特征、冻结模型',
    summary: '基于单资产日频特征与冻结标准化/PCA/聚类模型推断市场状态。',
  },
  {
    group: 'features',
    title: '模式事件',
    table: 'ads_asset_pattern_event',
    source: '单资产日频特征、市场状态',
    summary: '结合指标交叉、标准分数和连续状态切换识别模式事件。',
  },
  {
    group: 'features',
    title: '模式匹配证据',
    table: 'ads_asset_pattern_evidence',
    source: '模式事件、Flink CEP',
    summary: 'Flink CEP 将匹配到的模式证据关联到已识别事件。',
  },
  {
    group: 'features',
    title: '迟到观测审计',
    table: 'audit_flink_late_observation',
    source: '回放 Kafka Topic',
    summary: '留存日终封口之后到达的迟到行情/指标观测记录。',
  },
]

export const ALL_LINEAGE_TABLES: LineageCatalogItem[] = [...HISTORY_TABLES, ...FEATURE_TABLES]

const CATALOG_TABLE_SET = new Set(ALL_LINEAGE_TABLES.map(item => item.table))

export function isCatalogTable(table: string) {
  return CATALOG_TABLE_SET.has(table)
}

export function lineagePath(table: string) {
  return `/lineage?table=${encodeURIComponent(table)}`
}

export function extractLineageTable(url?: string | null) {
  if (!url) return undefined
  const queryMatch = url.match(/[?&]table=([a-z0-9_]+)/i)
  if (queryMatch) return queryMatch[1]
  const pathMatch = url.match(/\.([a-z0-9_]+)\/lineage(?:[?#]|$)/i)
  return pathMatch?.[1]
}

export function shortEdgeLabel(edge: LineageEdge) {
  const name = edge.pipeline?.name
  const displayName = edge.pipeline?.displayName ?? ''
  const count = edge.columnsLineage.length
  let verb: string
  if (name?.startsWith('clean_')) verb = '清洗'
  else if (name?.startsWith('import_')) verb = '导入'
  else if (name === 'prepare_replay') verb = '回放准备'
  else if (name === 'daily_features') verb = '特征计算'
  else if (name === 'alert_scoring') verb = '预警评分'
  else verb = displayName && displayName.length <= 6 ? displayName : '详情'

  if (count === 0) return verb
  return verb.length > 4 ? `${count} 字段` : `${verb} · ${count} 字段`
}

export function shortColumnName(fqn: string) {
  const parts = fqn.split('.')
  return parts[parts.length - 1] || fqn
}

export function serviceLabel(node: Pick<LineageNode, 'type' | 'service' | 'fullyQualifiedName'>) {
  const service = node.service || node.fullyQualifiedName.split('.')[0] || ''
  switch (service) {
    case 'guoyuan_clickhouse':
      return 'ClickHouse'
    case 'guoyuan_mysql':
      return node.fullyQualifiedName.includes('.guoyuan_alerts.') ? 'MySQL · 预警' : 'MySQL'
    case 'guoyuan_seaweedfs':
      return 'SeaweedFS'
    case 'guoyuan_kafka':
      return 'Kafka Topic'
    default:
      if (node.type === 'topic') return 'Kafka Topic'
      if (node.type === 'container') return '存储对象'
      return '数据表'
  }
}

export function formatBytes(bytes?: number | null) {
  if (bytes == null || Number.isNaN(bytes)) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatTimestamp(value?: string | null) {
  if (!value) return '—'
  const normalized = value.includes('T') ? value : value.replace(' ', 'T') + 'Z'
  const parsed = new Date(normalized)
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString('zh-CN')
}

export function parseDescription(text?: string | null): {
  batchId?: string
  manifest?: string
  keys: string[]
  plain: string[]
} {
  if (!text) return { keys: [], plain: [] }
  const keys: string[] = []
  const plain: string[] = []
  let batchId: string | undefined
  let manifest: string | undefined
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('- `') && line.endsWith('`')) {
      keys.push(line.slice(3, -1))
      continue
    }
    const batchMatch = line.match(/(?:批次|结果批次)\s*`([^`]+)`/)
    if (batchMatch && !batchId) {
      batchId = batchMatch[1]
    }
    const manifestMatch = line.match(/(?:批次清单|清单)\s*`([^`]+)`/)
    if (manifestMatch && !manifest) {
      manifest = manifestMatch[1]
    }
    if (line === 'ODS 原件对象键') continue
    const cleaned = line
      .replace(/(?:批次|结果批次)\s*`[^`]+`/g, '')
      .replace(/(?:批次清单|清单)\s*`[^`]+`/g, '')
      .split('·')
      .map(part => part.replace(/`/g, '').trim())
      .filter(Boolean)
    if (cleaned.length > 0) {
      plain.push(cleaned.join(' · '))
    }
  }
  return { batchId, manifest, keys, plain }
}
