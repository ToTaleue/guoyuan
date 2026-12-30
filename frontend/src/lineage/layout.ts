import type { LineageEdge, LineageGraph, LineageNode } from './types'

export const NODE_WIDTH = 216
export const NODE_HEIGHT = 74
const DUMMY_HEIGHT = 26
const COL_GAP = 132
const ROW_GAP = 26
const PAD_X = 32
const PAD_Y = 28
const PORT_INSET = 18

export type PositionedNode = {
  node: LineageNode
  x: number
  y: number
  isRoot: boolean
}

type PositionedEdge = {
  edge: LineageEdge
  key: string
  path: string
  labelX: number
  labelY: number
}

export type GraphLayout = {
  width: number
  height: number
  layerCount: number
  nodes: PositionedNode[]
  edges: PositionedEdge[]
}

type LayerItem = { layer: number; x: number; y: number; incoming: LayerItem[]; outgoing: LayerItem[] } & (
  { isDummy: true } | { isDummy: false; node: LineageNode }
)

type Point = { x: number; y: number }

type Route = {
  edge: LineageEdge
  key: string
  from: LayerItem
  to: LayerItem
  waypoints: LayerItem[]
  startY: number
  endY: number
}

export function edgeKey(edge: Pick<LineageEdge, 'fromEntity' | 'toEntity'>) {
  return `${edge.fromEntity}->${edge.toEntity}`
}

export function computeLayout(graph: LineageGraph): GraphLayout {
  const nodeIds = new Set(graph.nodes.map(node => node.id))
  const validEdges = graph.edges.filter(edge => nodeIds.has(edge.fromEntity) && nodeIds.has(edge.toEntity))
  const incoming = new Map(graph.nodes.map(node => [node.id, [] as string[]]))
  const outgoing = new Map(graph.nodes.map(node => [node.id, [] as string[]]))
  for (const edge of validEdges) {
    incoming.get(edge.toEntity)!.push(edge.fromEntity)
    outgoing.get(edge.fromEntity)!.push(edge.toEntity)
  }

  // Rank the graph by longest upstream/downstream distance from the selected table.
  const ranks = new Map<string, number>([[graph.rootId, 0]])
  const assignRanks = (neighbors: Map<string, string[]>, direction: -1 | 1) => {
    const queue = [{ id: graph.rootId, depth: 0 }]
    for (let index = 0; index < queue.length; index++) {
      const { id, depth } = queue[index]
      if (depth >= graph.nodes.length - 1) continue
      for (const next of neighbors.get(id) ?? []) {
        if (next === graph.rootId) continue
        const nextDepth = depth + 1
        if ((ranks.get(next) ?? 0) * direction >= nextDepth) continue
        ranks.set(next, nextDepth * direction)
        queue.push({ id: next, depth: nextDepth })
      }
    }
  }
  assignRanks(incoming, -1)
  assignRanks(outgoing, 1)

  const rankValues = [...new Set(graph.nodes.map(node => ranks.get(node.id) ?? 0))].sort((a, b) => a - b)
  const layers: LayerItem[][] = rankValues.map(() => [])
  const items = new Map<string, LayerItem>()
  for (const node of [...graph.nodes].sort((a, b) => a.displayName.localeCompare(b.displayName, 'zh-CN'))) {
    const layer = rankValues.indexOf(ranks.get(node.id) ?? 0)
    const item: LayerItem = { node, layer, isDummy: false, x: 0, y: 0, incoming: [], outgoing: [] }
    layers[layer].push(item)
    items.set(node.id, item)
  }

  const routes: Route[] = validEdges.map(edge => {
    const from = items.get(edge.fromEntity)!
    const to = items.get(edge.toEntity)!
    const waypoints: LayerItem[] = []
    for (let layer = from.layer + 1; layer < to.layer; layer++) {
      const dummy: LayerItem = { layer, isDummy: true, x: 0, y: 0, incoming: [], outgoing: [] }
      layers[layer].push(dummy)
      waypoints.push(dummy)
    }
    const chain = [from, ...waypoints, to]
    for (let index = 1; index < chain.length; index++) {
      chain[index - 1].outgoing.push(chain[index])
      chain[index].incoming.push(chain[index - 1])
    }
    return { edge, key: edgeKey(edge), from, to, waypoints, startY: 0, endY: 0 }
  })

  const order = new Map<LayerItem, number>()
  const indexLayer = (layer: LayerItem[]) => layer.forEach((item, index) => order.set(item, index))
  const barycenter = (item: LayerItem, direction: 'incoming' | 'outgoing') => {
    const neighbors = item[direction]
    if (neighbors.length === 0) return order.get(item)!
    return neighbors.reduce((sum, neighbor) => sum + order.get(neighbor)!, 0) / neighbors.length
  }
  const sortLayer = (layer: LayerItem[], direction: 'incoming' | 'outgoing') => {
    layer.sort((a, b) => barycenter(a, direction) - barycenter(b, direction))
    indexLayer(layer)
  }
  layers.forEach(indexLayer)
  for (let pass = 0; pass < 2; pass++) {
    for (let layer = 1; layer < layers.length; layer++) sortLayer(layers[layer], 'incoming')
    for (let layer = layers.length - 2; layer >= 0; layer--) sortLayer(layers[layer], 'outgoing')
  }

  const overheadRoutes = routes.filter(route => route.to.layer <= route.from.layer)
  const overheadHeight = overheadRoutes.length * ROW_GAP
  const layerHeights = layers.map(layer => layer.reduce((height, item) => height + itemHeight(item), 0) + (layer.length - 1) * ROW_GAP)
  const innerHeight = Math.max(0, ...layerHeights)
  const nodes: PositionedNode[] = []
  layers.forEach((layer, index) => {
    let y = PAD_Y + overheadHeight + (innerHeight - layerHeights[index]) / 2
    for (const item of layer) {
      item.x = PAD_X + index * (NODE_WIDTH + COL_GAP)
      item.y = y
      y += itemHeight(item) + ROW_GAP
      if (!item.isDummy) nodes.push({ node: item.node, x: item.x, y: item.y, isRoot: item.node.id === graph.rootId })
    }
  })

  for (const node of items.values()) {
    const sources = routes.filter(route => route.to === node).sort((a, b) => (
      centerY(a.waypoints.at(-1) ?? a.from) - centerY(b.waypoints.at(-1) ?? b.from)
    ))
    const targets = routes.filter(route => route.from === node).sort((a, b) => (
      centerY(a.waypoints[0] ?? a.to) - centerY(b.waypoints[0] ?? b.to)
    ))
    sources.forEach((route, index) => { route.endY = portY(node, index, sources.length) })
    targets.forEach((route, index) => { route.startY = portY(node, index, targets.length) })
  }

  const edges = routes.map(({ edge, key, from, to, waypoints, startY, endY }) => {
    const start = { x: from.x + NODE_WIDTH, y: startY }
    const end = { x: to.x, y: endY }
    if (to.layer <= from.layer) {
      const lane = PAD_Y + overheadRoutes.findIndex(route => route.key === key) * ROW_GAP
      const right = start.x + PAD_X / 2
      const left = end.x - PAD_X / 2
      const path = `M ${start.x} ${start.y} H ${right} V ${lane} H ${left} V ${end.y} H ${end.x}`
      return { edge, key, path, labelX: (left + right) / 2, labelY: lane }
    }

    // The curves stay in the gutters. Across a dummy column the horizontal segment
    // passes through its center, keeping the whole route clear of adjacent cards.
    let path = `M ${start.x} ${start.y}`
    let previous = start
    for (const item of waypoints) {
      const y = centerY(item)
      path += `${gutterCurve(previous, { x: item.x, y })} H ${item.x + NODE_WIDTH}`
      previous = { x: item.x + NODE_WIDTH, y }
    }
    path += gutterCurve(previous, end)
    const firstDummy = waypoints[0]
    const labelAtSource = firstDummy && !from.isDummy && from.node.id === graph.rootId
    const labelStart = labelAtSource ? start : previous
    const labelEnd = labelAtSource ? { x: firstDummy.x, y: centerY(firstDummy) } : end
    return { edge, key, path, labelX: (labelStart.x + labelEnd.x) / 2, labelY: (labelStart.y + labelEnd.y) / 2 }
  })

  return {
    width: PAD_X * 2 + layers.length * NODE_WIDTH + Math.max(0, layers.length - 1) * COL_GAP,
    height: PAD_Y * 2 + overheadHeight + innerHeight,
    layerCount: layers.length,
    nodes,
    edges,
  }
}

function itemHeight(item: LayerItem) {
  return item.isDummy ? DUMMY_HEIGHT : NODE_HEIGHT
}

function centerY(item: LayerItem) {
  return item.y + itemHeight(item) / 2
}

function portY(node: LayerItem, index: number, count: number) {
  return count === 1 ? centerY(node) : node.y + PORT_INSET + index * (NODE_HEIGHT - PORT_INSET * 2) / (count - 1)
}

function gutterCurve(start: Point, end: Point) {
  const x = (start.x + end.x) / 2
  return ` C ${x} ${start.y}, ${x} ${end.y}, ${end.x} ${end.y}`
}
