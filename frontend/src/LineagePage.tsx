import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router'
import { ApiError, request } from './api'
import { LoadingText } from './Loading'
import { Icon } from './WorkspaceIcon'
import { LineageGraphCanvas } from './lineage/LineageGraphCanvas'
import { LineageInspector } from './lineage/LineageInspector'
import { edgeKey } from './lineage/layout'
import {
  ALL_LINEAGE_TABLES,
  FEATURE_TABLES,
  HISTORY_TABLES,
  isCatalogTable,
  lineagePath,
  type LineageCatalogItem,
  type LineageEdge,
  type LineageGraph,
  type LineageNode,
  type LineageStatus,
} from './lineage/types'
import './lineage/lineage.css'

const featuresEnabled = import.meta.env.VITE_FEATURES_ENABLED === 'true'

export function lineageUrl(table: string) {
  return lineagePath(table)
}

type Props = {
  token: string
  onSessionExpired: () => void
}

function StaticFlowFallback({ item }: { item: LineageCatalogItem }) {
  if (item.group === 'history') {
    return <div className="lineage-asset">
      <div className="lineage-flow">
        <div className="lineage-node"><span>ODS · SeaweedFS</span><strong>{item.source}</strong></div>
        <div className="lineage-branch">
          <div className="lineage-node"><span>Python 清洗 · SeaweedFS</span><strong>明细 Parquet / 字典 CSV</strong></div>
          <div className="lineage-node"><span>历史导入 · MySQL 字典</span><strong className="lineage-code">{item.dimension}</strong></div>
        </div>
        <div className="lineage-node lineage-target"><span>DWD · ClickHouse</span><strong className="lineage-code">{item.table}</strong></div>
      </div>
    </div>
  }
  return <div className="lineage-asset">
    <div className="lineage-flow">
      <div className="lineage-node"><span>输入</span><strong>{item.source}</strong></div>
      <div className="lineage-node"><strong>Flink</strong></div>
      <div className="lineage-node lineage-target"><span>ClickHouse</span><strong className="lineage-code">{item.table}</strong></div>
    </div>
  </div>
}

export function LineagePage({ token, onSessionExpired }: Props) {
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()
  const visibleTables = useMemo(
    () => (featuresEnabled ? ALL_LINEAGE_TABLES : HISTORY_TABLES),
    [],
  )

  const paramTable = searchParams.get('table')
  const defaultTable = location.hash === '#flink-features' && featuresEnabled
    ? 'dws_asset_daily_feature'
    : 'dwd_asset_daily'
  const selectedTable = paramTable && isCatalogTable(paramTable) && (featuresEnabled || HISTORY_TABLES.some(item => item.table === paramTable))
    ? paramTable
    : defaultTable

  const activeItem = useMemo(
    () => visibleTables.find(item => item.table === selectedTable) ?? HISTORY_TABLES[0],
    [selectedTable, visibleTables],
  )

  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<LineageStatus>()
  const [graph, setGraph] = useState<LineageGraph>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)
  const [selectedNodeId, setSelectedNodeId] = useState<string>()
  const [selectedEdgeKey, setSelectedEdgeKey] = useState<string>()
  const [inspectionRequest, setInspectionRequest] = useState(0)
  const inspectorRef = useRef<HTMLElement>(null)
  const catalogRef = useRef<HTMLDivElement>(null)

  const selectTable = useCallback((table: string) => {
    setSearchParams({ table }, { replace: false })
  }, [setSearchParams])

  useEffect(() => {
    const controller = new AbortController()
    request<LineageStatus>('/api/data/lineage/status', { signal: controller.signal }, token)
      .then(data => {
        if (!controller.signal.aborted) setStatus(data)
      })
      .catch(err => {
        if (controller.signal.aborted) return
        if (err instanceof ApiError && err.status === 401) onSessionExpired()
      })
    return () => controller.abort()
  }, [token, onSessionExpired, refreshTick])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    const refresh = refreshTick > 0 ? '?refresh=true' : ''
    request<LineageGraph>(`/api/data/lineage/tables/${encodeURIComponent(selectedTable)}${refresh}`, { signal: controller.signal }, token)
      .then(data => {
        if (controller.signal.aborted) return
        setGraph(data)
        setSelectedNodeId(data.rootId)
        setSelectedEdgeKey(undefined)
      })
      .catch(err => {
        if (controller.signal.aborted) return
        if (err instanceof ApiError && err.status === 401) onSessionExpired()
        else {
          setGraph(undefined)
          setError(err instanceof Error ? err.message : '血缘数据加载失败')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [selectedTable, token, onSessionExpired, refreshTick])

  const nodesById = useMemo(() => {
    const map = new Map<string, LineageNode>()
    for (const node of graph?.nodes ?? []) {
      map.set(node.id, node)
    }
    return map
  }, [graph])

  const selectedNode = selectedNodeId ? nodesById.get(selectedNodeId) : undefined
  const selectedEdge = useMemo(
    () => (selectedEdgeKey ? graph?.edges.find(edge => edgeKey(edge) === selectedEdgeKey) : undefined),
    [graph, selectedEdgeKey],
  )

  const filterItem = (item: LineageCatalogItem) => {
    const term = query.trim().toLowerCase()
    if (!term) return true
    return `${item.title} ${item.table} ${item.source} ${item.dimension ?? ''}`.toLowerCase().includes(term)
  }

  const filteredHistory = HISTORY_TABLES.filter(filterItem)
  const filteredFeatures = featuresEnabled ? FEATURE_TABLES.filter(filterItem) : []

  useLayoutEffect(() => {
    const strip = catalogRef.current
    const item = strip?.querySelector('.lineage-table-item.is-active')
    if (!strip || !item || strip.scrollWidth <= strip.clientWidth) return
    const bounds = strip.getBoundingClientRect()
    const active = item.getBoundingClientRect()
    if (active.left < bounds.left || active.right > bounds.right) {
      strip.scrollLeft += (active.left + active.right - bounds.left - bounds.right) / 2
    }
  }, [selectedTable, query])

  useLayoutEffect(() => {
    const inspector = inspectorRef.current
    if (!inspectionRequest || !inspector) return
    const scrollport = inspector.closest('.workspace-content')
    const bottom = Math.min(scrollport?.getBoundingClientRect().bottom ?? window.innerHeight, window.innerHeight)
    const mapping = inspector.querySelector('.lineage-field-mappings') ?? inspector
    const headingBelowFold = inspector.getBoundingClientRect().top > bottom - 180
    const mappingsBelowFold = mapping !== inspector && mapping.getBoundingClientRect().bottom > bottom - 12
    if (headingBelowFold || mappingsBelowFold) {
      // When an expanded inspector is taller than the viewport, reveal the
      // mapping itself. Nearest alignment on the whole panel can leave it hidden.
      const target = inspector.getBoundingClientRect().height > bottom ? mapping : inspector
      if (window.matchMedia('(min-width:1200px)').matches) { target.scrollTop = 0; return }
      target.scrollIntoView({
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        block: 'nearest',
      })
    }
  }, [inspectionRequest])

  const handleSelectNode = useCallback((node: LineageNode) => {
    setSelectedNodeId(node.id)
    setSelectedEdgeKey(undefined)
    setInspectionRequest(value => value + 1)
  }, [])

  const handleSelectEdge = useCallback((edge: LineageEdge) => {
    setSelectedEdgeKey(edgeKey(edge))
    setSelectedNodeId(undefined)
    setInspectionRequest(value => value + 1)
  }, [])

  const stageHeading = <>
    <h2>{activeItem.title} <span className="lineage-code">{activeItem.table}</span></h2>
    <p className="lineage-stage-subtitle">{activeItem.summary}</p>
  </>

  return <div className="market-page lineage-page">
    <header className="market-page-heading">
      <h1>数据血缘</h1>
      <div className="lineage-header-meta">
        <span className={`lineage-status-badge ${error ? 'is-fallback' : status?.connected ? 'is-live' : ''}`}>
          <i className="lineage-dot"/>
          {error ? '静态链路视图' : status?.connected ? '数仓元数据 · 实时' : '正在连接元数据…'}
        </span>
        <button type="button" className="lineage-action" onClick={() => setRefreshTick(value => value + 1)}>
          刷新血缘
        </button>
      </div>
    </header>

    <div className="lineage-shell">
      <aside className="market-panel lineage-catalog-sidebar" aria-label="血缘资产列表">
        <label className="lineage-sidebar-search">
          <Icon name="search" size={14}/>
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            aria-label="筛选数据表"
            placeholder="筛选数据表或主题"/>
        </label>

        <div className="lineage-catalog-list" ref={catalogRef}>
          {[
            { title: '历史数仓（ODS → DWD）', compact: '历史数仓', items: filteredHistory },
            { title: 'Flink 特征与预警（DWS / ADS）', compact: 'Flink', items: filteredFeatures, id: 'flink-features' },
          ].filter(group => group.items.length > 0).map(group => <div className="lineage-catalog-group" key={group.title} id={group.id}>
            <div className="lineage-group-title" title={group.title}>
              <span className="lineage-group-full">{group.title}</span>
              <span className="lineage-group-compact">{group.compact}</span>
            </div>
            <div className="lineage-table-list">
              {group.items.map(item => <button
                key={item.table}
                type="button"
                className={`lineage-table-item ${item.table === selectedTable ? 'is-active' : ''}`}
                aria-current={item.table === selectedTable ? 'true' : undefined}
                onClick={() => selectTable(item.table)}>
                <strong>{item.title}</strong>
                <code title={item.table}>{item.table}</code>
              </button>)}
            </div>
          </div>)}
          {filteredHistory.length === 0 && filteredFeatures.length === 0 && (
            <div className="table-secondary" style={{ padding: '4px 8px' }}>未找到匹配的数据表</div>
          )}
        </div>
      </aside>

      <div className="lineage-main">
        <section className="market-panel">
          {loading || error || !graph ? <>
            <div className="lineage-stage-bar">{stageHeading}</div>
            {loading ? <div className="event-empty" style={{ padding: 48 }}><LoadingText>正在构建数据血缘图…</LoadingText></div> : <>
              <div className="lineage-fallback-banner" style={{ margin: 16 }}>
                <span>实时元数据暂不可用（{error || '未知错误'}），当前显示静态处理链路。</span>
                <button type="button" className="retry-button" style={{ margin: 0 }} onClick={() => setRefreshTick(v => v + 1)}>重试</button>
              </div>
              <StaticFlowFallback item={activeItem}/>
            </>}
          </> : <LineageGraphCanvas
              key={`${graph.table}:${graph.rootId}`}
              heading={stageHeading}
              graph={graph}
              selectedNodeId={selectedNodeId}
              selectedEdgeKey={selectedEdgeKey}
              onSelectNode={handleSelectNode}
              onSelectEdge={handleSelectEdge}/>}
        </section>

      </div>
        {graph && (selectedNode || selectedEdge) && (
          <LineageInspector
            inspectorRef={inspectorRef}
            rootTable={selectedTable}
            node={selectedNode}
            edge={selectedEdge}
            edges={graph.edges}
            nodesById={nodesById}
            token={token}
            onSessionExpired={onSessionExpired}
            onSelectEdge={handleSelectEdge}
            onFocusTable={selectTable}/>
        )}
    </div>
  </div>
}
