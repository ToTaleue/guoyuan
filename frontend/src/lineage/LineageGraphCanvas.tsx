import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { computeLayout, edgeKey, NODE_HEIGHT, NODE_WIDTH } from './layout'
import { serviceLabel, shortEdgeLabel, type LineageEdge, type LineageGraph, type LineageNode } from './types'

type Camera = { kind: 'root' } | { kind: 'fit' } | { kind: 'point'; x: number; y: number }

type Props = {
  heading: ReactNode
  graph: LineageGraph
  selectedNodeId?: string
  selectedEdgeKey?: string
  onSelectNode: (node: LineageNode) => void
  onSelectEdge: (edge: LineageEdge) => void
}

export function LineageGraphCanvas({
  heading,
  graph,
  selectedNodeId,
  selectedEdgeKey,
  onSelectNode,
  onSelectEdge,
}: Props) {
  const [zoom, setZoom] = useState(1)
  const [hoveredNodeId, setHoveredNodeId] = useState<string>()
  const [isPanning, setIsPanning] = useState(false)
  const [canvasWidth, setCanvasWidth] = useState(0)
  const canvasRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const pendingCamera = useRef<Camera>()
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number }>()
  const layout = useMemo(() => computeLayout(graph), [graph])
  const root = layout.nodes.find(node => node.isRoot)
  const manuallyPositioned = useRef(false)

  useLayoutEffect(() => {
    const canvas = canvasRef.current!
    const measure = () => setCanvasWidth(canvas.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])

  function applyCamera(nextZoom: number) {
    const canvas = canvasRef.current
    const stage = stageRef.current
    const camera = pendingCamera.current
    if (!canvas || !stage || !camera) return
    pendingCamera.current = undefined
    if (camera.kind === 'fit') {
      canvas.scrollTo(0, 0)
      return
    }
    const point = camera.kind === 'point' ? camera : root && { x: root.x + NODE_WIDTH / 2, y: root.y + NODE_HEIGHT / 2 }
    if (!point) return
    canvas.scrollTo(
      stage.offsetLeft + point.x * nextZoom - canvas.clientWidth / 2,
      stage.offsetTop + point.y * nextZoom - canvas.clientHeight / 2,
    )
  }

  function setCamera(nextZoom: number, camera: Camera) {
    pendingCamera.current = camera
    if (nextZoom === zoom) applyCamera(zoom)
    else setZoom(nextZoom)
  }

  useLayoutEffect(() => applyCamera(zoom), [zoom])

  // Reframe whenever the table changes (the canvas is keyed by table) or the
  // available width changes. Resizes keep the current zoom after manual navigation.
  useLayoutEffect(() => {
    if (canvasWidth === 0) return
    if (manuallyPositioned.current) {
      setCamera(zoom, { kind: 'root' })
      return
    }
    const fitZoom = (canvasWidth - 24) / layout.width
    // Four-column histories fit as an overview on desktop, even when the
    // global navigation leaves slightly less room than the readability cutoff.
    if (fitZoom >= 0.72 || (canvasWidth >= 800 && layout.layerCount <= 4)) {
      setCamera(fitCanvasZoom(canvasWidth, layout.width), { kind: 'fit' })
    } else {
      setCamera(canvasWidth >= 800 ? 0.85 : 0.8, { kind: 'root' })
    }
  }, [canvasWidth, layout.width, layout.layerCount])

  function changeZoom(step: number) {
    const canvas = canvasRef.current!
    const stage = stageRef.current!
    manuallyPositioned.current = true
    setCamera(clampZoom(zoom + step), {
      kind: 'point',
      x: (canvas.scrollLeft + canvas.clientWidth / 2 - stage.offsetLeft) / zoom,
      y: (canvas.scrollTop + canvas.clientHeight / 2 - stage.offsetTop) / zoom,
    })
  }

  function startPan(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary || (event.target as Element).closest('button, .lineage-edge-hit')) return
    const canvas = event.currentTarget
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: canvas.scrollLeft, top: canvas.scrollTop }
    canvas.setPointerCapture(event.pointerId)
    setIsPanning(true)
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (start?.id !== event.pointerId) return
    manuallyPositioned.current = true
    event.currentTarget.scrollTo(start.left + start.x - event.clientX, start.top + start.y - event.clientY)
  }

  function endPan(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return
    drag.current = undefined
    setIsPanning(false)
  }

  const selectedEdge = graph.edges.find(edge => edgeKey(edge) === selectedEdgeKey)
  const focus = selectedEdge ? undefined : hoveredNodeId ?? selectedNodeId
  const activeEdgeKeys = new Set(graph.edges.filter(edge => selectedEdge ? edge === selectedEdge : (
    edge.fromEntity === focus || edge.toEntity === focus
  )).map(edgeKey))
  const dimUnrelated = Boolean(selectedEdge || hoveredNodeId)
  const connectedNodeIds = new Set([selectedEdge?.fromEntity, selectedEdge?.toEntity, focus])
  for (const edge of graph.edges) {
    if (!activeEdgeKeys.has(edgeKey(edge))) continue
    connectedNodeIds.add(edge.fromEntity)
    connectedNodeIds.add(edge.toEntity)
  }

  return <>
    <div className="lineage-stage-bar has-tools">
      {heading}
      <div className="lineage-stage-tools">
        <span className="lineage-status-badge">{graph.nodes.length} 节点 · {graph.edges.length} 关系</span>
        <div className="lineage-zoom-group" role="group" aria-label="画布缩放">
          <button type="button" onClick={() => changeZoom(-0.15)} aria-label="缩小" disabled={zoom <= 0.4}>−</button>
          <span>{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => changeZoom(0.15)} aria-label="放大" disabled={zoom >= 1.5}>+</button>
        </div>
        <button type="button" className="lineage-action" onClick={() => {
          manuallyPositioned.current = true
          setCamera(fitCanvasZoom(canvasWidth, layout.width), { kind: 'fit' })
        }}>适应画布</button>
        <button type="button" className="lineage-action" onClick={() => {
          manuallyPositioned.current = true
          setCamera(zoom, { kind: 'root' })
        }}>定位当前表</button>
      </div>
    </div>
    <div
      className={`lineage-canvas-scroll${isPanning ? ' is-panning' : ''}`}
      ref={canvasRef}
      onPointerDown={startPan}
      onPointerMove={movePan}
      onPointerUp={endPan}
      onLostPointerCapture={endPan}>
      <div className="lineage-canvas-viewport">
        <div className="lineage-canvas-stage" ref={stageRef} style={{ width: layout.width * zoom, height: layout.height * zoom }}>
          <div className="lineage-canvas-graph" style={{ width: layout.width, height: layout.height, transform: `scale(${zoom})` }}>
            <svg
              className="lineage-svg"
              width={layout.width}
              height={layout.height}
              viewBox={`0 0 ${layout.width} ${layout.height}`}>
              <defs>
                <marker id="lineage-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--muted)" fillOpacity="0.65"/>
                </marker>
                <marker id="lineage-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)"/>
                </marker>
              </defs>
              {layout.edges.map(({ edge, key, path }) => {
                const isHighlighted = activeEdgeKeys.has(key)
                const isDimmed = dimUnrelated && !isHighlighted
                return <g key={key}>
                  <path
                    d={path}
                    className={`lineage-edge-path ${isHighlighted ? 'is-active' : ''} ${isDimmed ? 'is-dimmed' : ''}`}
                    markerEnd={isHighlighted ? 'url(#lineage-arrow-active)' : 'url(#lineage-arrow)'}/>
                  <path
                    d={path}
                    className="lineage-edge-hit"
                    onClick={() => onSelectEdge(edge)}>
                    <title>{edge.pipeline?.displayName || edge.description || '点击查看边详情'}</title>
                  </path>
                </g>
              })}
            </svg>

            {layout.edges.map(({ edge, key, labelX, labelY }) => {
              const isActive = activeEdgeKeys.has(key)
              return <button
                key={`pill-${key}`}
                type="button"
                className={`lineage-edge-pill ${isActive ? 'is-active' : ''}`}
                style={{ left: labelX, top: labelY }}
                title={[edge.pipeline?.name, edge.description || edge.pipeline?.description || edge.pipeline?.displayName, `${edge.columnsLineage.length} 字段`].filter(Boolean).join(' · ')}
                onClick={() => onSelectEdge(edge)}>
                {shortEdgeLabel(edge)}
              </button>
            })}

            {layout.nodes.map(({ node, x, y, isRoot }) => {
              const isSelected = node.id === selectedNodeId
              const isDimmed = dimUnrelated && !connectedNodeIds.has(node.id)
              const isMysql = node.service === 'guoyuan_mysql'
              return <button
                key={node.id}
                type="button"
                className={[
                  'lineage-card',
                  `type-${node.type}`,
                  isMysql ? 'is-mysql' : '',
                  isRoot ? 'is-root' : '',
                  isSelected ? 'is-selected' : '',
                  isDimmed ? 'is-dimmed' : '',
                ].filter(Boolean).join(' ')}
                style={{ left: x, top: y, width: NODE_WIDTH, height: NODE_HEIGHT }}
                onMouseEnter={() => setHoveredNodeId(node.id)}
                onMouseLeave={() => setHoveredNodeId(undefined)}
                onClick={() => onSelectNode(node)}>
                <div className="lineage-card-top">
                  <span className="lineage-kind-tag">{serviceLabel(node)}</span>
                  {isRoot
                    ? <span className="lineage-root-badge">当前表</span>
                    : node.rowCount != null && <span className="lineage-row-count">{node.rowCount.toLocaleString('zh-CN')} 行</span>}
                </div>
                <div className="lineage-card-name" title={node.displayName}>{node.displayName}</div>
                <div className="lineage-card-sub" title={node.fullyQualifiedName}>{node.name}</div>
              </button>
            })}
          </div>
        </div>
      </div>
    </div>

    <div className="lineage-legend">
      <span className="lineage-legend-item"><i className="lineage-swatch" style={{ background: '#b88416' }}/>ODS / Parquet / CSV / 模型</span>
      <span className="lineage-legend-item"><i className="lineage-swatch" style={{ background: '#1e8e7a' }}/>MySQL 字典 / 预警表</span>
      <span className="lineage-legend-item"><i className="lineage-swatch" style={{ background: '#1677b8' }}/>ClickHouse 明细 / 特征表</span>
      <span className="lineage-legend-item"><i className="lineage-swatch" style={{ background: '#7c58b3' }}/>Kafka Topic</span>
    </div>
  </>
}

function clampZoom(zoom: number) {
  return Math.max(0.4, Math.min(1.5, Number(zoom.toFixed(2))))
}

function fitCanvasZoom(canvasWidth: number, layoutWidth: number) {
  return Math.min(1, clampZoom(Math.floor((canvasWidth - 24) / layoutWidth * 100) / 100))
}
