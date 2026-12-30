import { Fragment, useEffect, useMemo, useState, type RefObject } from 'react'
import { ApiError, request } from '../api'
import { LoadingText } from '../Loading'
import {
  formatBytes,
  formatTimestamp,
  isCatalogTable,
  parseDescription,
  serviceLabel,
  shortColumnName,
  type EntityDetail,
  type LineageEdge,
  type LineageNode,
} from './types'

type Props = {
  inspectorRef: RefObject<HTMLElement>
  rootTable: string
  node?: LineageNode
  edge?: LineageEdge
  edges: LineageEdge[]
  nodesById: Map<string, LineageNode>
  token: string
  onSessionExpired: () => void
  onSelectEdge: (edge: LineageEdge) => void
  onFocusTable: (table: string) => void
}

export function LineageInspector({
  inspectorRef,
  rootTable,
  node,
  edge,
  edges,
  nodesById,
  token,
  onSessionExpired,
  onSelectEdge,
  onFocusTable,
}: Props) {
  const [detail, setDetail] = useState<EntityDetail>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!node) {
      setDetail(undefined)
      setError('')
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setDetail(undefined)
    const params = new URLSearchParams({ type: node.type, fqn: node.fullyQualifiedName })
    request<EntityDetail>(`/api/data/lineage/entity?${params}`, { signal: controller.signal }, token)
      .then(data => {
        if (!controller.signal.aborted) setDetail(data)
      })
      .catch(err => {
        if (controller.signal.aborted) return
        if (err instanceof ApiError && err.status === 401) onSessionExpired()
        else setError(err instanceof Error ? err.message : '详情加载失败')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [node, token, onSessionExpired])

  const relatedEdges = useMemo(() => {
    if (!node) return { upstream: [] as LineageEdge[], downstream: [] as LineageEdge[] }
    return {
      upstream: edges.filter(item => item.toEntity === node.id),
      downstream: edges.filter(item => item.fromEntity === node.id),
    }
  }, [edges, node])

  if (edge) {
    const from = nodesById.get(edge.fromEntity)
    const to = nodesById.get(edge.toEntity)
    const pipelineDesc = parseDescription(edge.pipeline?.description)
    const run = edge.pipeline?.lastRun
    const batchId = run?.executionId || pipelineDesc.batchId
    return <section ref={inspectorRef} className="market-panel lineage-inspector" aria-label="血缘关系详情">
      <div className="lineage-inspector-head">
        <div>
          <h3>{from?.displayName ?? edge.fromEntity} → {to?.displayName ?? edge.toEntity}</h3>
          <div className="table-secondary">{edge.description || '数据血缘边'}</div>
        </div>
        {edge.pipeline && <span className="lineage-status-badge">{edge.pipeline.displayName}</span>}
      </div>

      <div className="lineage-meta-grid lineage-edge-meta">
        <div className="lineage-meta-card">
          <small>上游资产</small>
          <strong className="lineage-code"><Identifier value={from?.name ?? edge.fromEntity}/></strong>
        </div>
        <div className="lineage-meta-card">
          <small>下游资产</small>
          <strong className="lineage-code"><Identifier value={to?.name ?? edge.toEntity}/></strong>
        </div>
        {edge.pipeline && <div className="lineage-meta-card is-wide">
          <small>关联作业</small>
          <code className="lineage-code"><Identifier value={edge.pipeline.fullyQualifiedName}/></code>
        </div>}
        {run && <div className="lineage-meta-card">
          <small>最近执行状态</small>
          <strong className={run.status === 'Successful' ? 'lineage-run-ok' : undefined}>{run.status === 'Successful' ? '成功（Successful）' : run.status}</strong>
        </div>}
        {batchId && <div className="lineage-meta-card is-wide">
          <small>执行批次</small>
          <code className="lineage-code"><Identifier value={batchId}/></code>
        </div>}
        {run?.rowsProcessed != null && <div className="lineage-meta-card">
          <small>处理记录数</small>
          <strong>{run.rowsProcessed.toLocaleString('zh-CN')} 条</strong>
        </div>}
        {run?.startedAt && <div className="lineage-meta-card is-wide">
          <small>执行时间</small>
          <strong>{formatTimestamp(run.startedAt)}{run.finishedAt && run.finishedAt !== run.startedAt ? ` → ${formatTimestamp(run.finishedAt)}` : ''}</strong>
        </div>}
      </div>

      <div className="lineage-field-mappings">
        <div className="lineage-group-title" style={{ paddingLeft: 0 }}>
          字段级血缘映射（{edge.columnsLineage.length}）
        </div>
        {edge.columnsLineage.length > 0 ? <div className="lineage-table-scroll" tabIndex={0} aria-label="字段级血缘映射">
          <table className="lineage-mapping-table lineage-edge-table">
            <thead>
              <tr><th>上游字段</th><th>下游字段</th><th>转换说明</th></tr>
            </thead>
            <tbody>
              {edge.columnsLineage.map((mapping, index) => <tr key={`${mapping.toColumn}-${index}`}>
                <td><code className="lineage-code">{mapping.fromColumns.map(shortColumnName).join(', ') || '—'}</code></td>
                <td><code className="lineage-code">{shortColumnName(mapping.toColumn)}</code></td>
                <td>{mapping.function || '—'}</td>
              </tr>)}
            </tbody>
          </table>
        </div> : <div className="table-secondary">该关系为表 / 对象级血缘，未登记单独的字段映射。</div>}
      </div>
      {pipelineDesc.plain.length > 0 && <div className="table-secondary">{pipelineDesc.plain.join(' · ')}</div>}
    </section>
  }

  if (!node) {
    return null
  }

  const parsed = parseDescription(detail?.description ?? node.description)
  const canFocus = node.type === 'table' && node.name !== rootTable && isCatalogTable(node.name)
  const rowCount = detail?.rowCount ?? node.rowCount

  return <section ref={inspectorRef} className="market-panel lineage-inspector" aria-label="节点详情">
    <div className="lineage-inspector-head">
      <div>
        <h3>{node.displayName}</h3>
        <code className="lineage-code lineage-inspector-fqn" title={node.fullyQualifiedName}><Identifier value={node.fullyQualifiedName}/></code>
      </div>
      <div className="lineage-stage-tools">
        {canFocus && <button type="button" className="lineage-action" onClick={() => onFocusTable(node.name)}>以此表为中心查看血缘</button>}
        <span className="lineage-status-badge">{detail?.serviceType || serviceLabel(node)}</span>
      </div>
    </div>

    <div className="lineage-meta-grid">
      <div className="lineage-meta-card">
        <small>实体类型</small>
        <strong>{node.type === 'table' ? '数据表' : node.type === 'container' ? '对象集合 / 文件' : node.type === 'topic' ? 'Kafka 主题' : node.type}</strong>
      </div>
      {rowCount != null && <div className="lineage-meta-card">
        <small>已入库行数</small>
        <strong>{rowCount.toLocaleString('zh-CN')}</strong>
      </div>}
      {parsed.batchId && <div className="lineage-meta-card is-wide">
        <small>批次标识</small>
        <code className="lineage-code"><Identifier value={parsed.batchId}/></code>
      </div>}
      {detail?.numberOfObjects != null && <div className="lineage-meta-card">
        <small>对象数量</small>
        <strong>{detail.numberOfObjects.toLocaleString('zh-CN')}</strong>
      </div>}
      {detail?.sizeBytes != null && <div className="lineage-meta-card">
        <small>文件大小</small>
        <strong>{formatBytes(detail.sizeBytes)}</strong>
      </div>}
      {detail?.fileFormats && detail.fileFormats.length > 0 && <div className="lineage-meta-card">
        <small>文件格式</small>
        <strong>{detail.fileFormats.join(', ').toUpperCase()}</strong>
      </div>}
      {detail?.partitions != null && <div className="lineage-meta-card">
        <small>Topic 分区数</small>
        <strong>{detail.partitions}</strong>
      </div>}
      {detail?.fullPath && <div className="lineage-meta-card is-wide is-path">
        <small>存储路径</small>
        <code className="lineage-code"><Identifier value={detail.fullPath}/></code>
      </div>}
    </div>

    {parsed.manifest && <div className="table-secondary">批次清单：<code className="lineage-code"><Identifier value={parsed.manifest}/></code></div>}
    {parsed.plain.length > 0 && <div className="table-secondary">{parsed.plain.join(' · ')}</div>}

    {(relatedEdges.upstream.length > 0 || relatedEdges.downstream.length > 0) && <div className="lineage-relations">
      {relatedEdges.upstream.length > 0 && <div>
        <div className="lineage-group-title" style={{ paddingLeft: 0 }}>上游输入（{relatedEdges.upstream.length}）</div>
        <div className="lineage-rel-pills">
          {relatedEdges.upstream.map(item => {
            const src = nodesById.get(item.fromEntity)
            return <button key={`${item.fromEntity}->${item.toEntity}`} type="button" className="lineage-rel-pill" onClick={() => onSelectEdge(item)}>
              <span>{src?.displayName ?? item.fromEntity}</span>
              {item.columnsLineage.length > 0 && <small>{item.columnsLineage.length} 字段</small>}
            </button>
          })}
        </div>
      </div>}
      {relatedEdges.downstream.length > 0 && <div>
        <div className="lineage-group-title" style={{ paddingLeft: 0 }}>下游输出（{relatedEdges.downstream.length}）</div>
        <div className="lineage-rel-pills">
          {relatedEdges.downstream.map(item => {
            const dst = nodesById.get(item.toEntity)
            return <button key={`${item.fromEntity}->${item.toEntity}`} type="button" className="lineage-rel-pill" onClick={() => onSelectEdge(item)}>
              <span>{dst?.displayName ?? item.toEntity}</span>
              {item.columnsLineage.length > 0 && <small>{item.columnsLineage.length} 字段</small>}
            </button>
          })}
        </div>
      </div>}
    </div>}

    {parsed.keys.length > 0 && <details>
      <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--accent)' }}>ODS 原件对象键（{parsed.keys.length}）</summary>
      <ul className="lineage-key-list">
        {parsed.keys.map(key => <li key={key}>{key}</li>)}
      </ul>
    </details>}

    {loading && <div className="event-empty" style={{ padding: 12 }}><LoadingText>正在读取字段结构…</LoadingText></div>}
    {error && <div className="table-secondary" role="alert">节点详情读取失败：{error}</div>}
    {detail && detail.columns.length > 0 && <div>
      <div className="lineage-group-title" style={{ paddingLeft: 0 }}>
        字段结构（{detail.columns.length}）
      </div>
      <div className="lineage-table-scroll" tabIndex={0} aria-label="字段结构">
        <table className="lineage-mapping-table lineage-schema-table">
          <thead>
            <tr><th>字段名</th><th>逻辑类型</th><th>物理类型</th></tr>
          </thead>
          <tbody>
            {detail.columns.map(col => <tr key={col.name}>
              <td><code className="lineage-code">{col.name}</code></td>
              <td>{col.dataType || '—'}</td>
              <td><code className="lineage-code">{col.dataTypeDisplay || '—'}</code></td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </div>}
  </section>
}

function Identifier({ value }: { value: string }) {
  // Prefer meaningful breaks. Long hashes can also break into readable chunks.
  const parts = value.split(/(?<=[._/])(?=[^/])/).flatMap(part => {
    if (!/^[a-f0-9]{48,}\/?$/i.test(part)) return [part]
    return [part.slice(0, 32), part.slice(32)]
  })
  return parts.map((part, index) => <Fragment key={index}>
    {index > 0 && <wbr/>}{part}
  </Fragment>)
}
