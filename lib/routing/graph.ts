import network from '@/data/campus-path-network.json'
import { directionAlignment, distance, pointSegmentProjection, project, type Vec } from './geo'
import { segmentInNoGo, type RestrictionData } from './restrictions'

// Way flags written by scripts/build-path-network.mjs.
export const FLAG_WALK = 1
export const FLAG_BIKE = 2
export const FLAG_STEPS = 4
export const FLAG_BUSY_ROAD = 8
export const FLAG_BIKE_ON_FOOTWAY = 16

// Per-edge restriction bits derived from the Supabase map features.
export const RESTRICT_STAIRS = 1
export const RESTRICT_SLOPE = 2
export const RESTRICT_NO_GO = 4

const GRID_CELL_METERS = 25
const STAIR_MATCH_METERS = 1.5
const STAIR_SAMPLE_SPACING_METERS = 1
const SLOPE_MATCH_METERS = 3
const SLOPE_SAMPLE_SPACING_METERS = 2
const SLOPE_MIN_ALIGNMENT = Math.cos((30 * Math.PI) / 180)

export type BaseGraph = {
  nodeCount: number
  lat: Float64Array
  lon: Float64Array
  xy: Vec[]
  edgeA: Int32Array
  edgeB: Int32Array
  edgeLength: Float64Array
  edgeFlags: Uint8Array
  adjacencyOffsets: Int32Array
  adjacencyEdges: Int32Array
  edgeGrid: Map<string, number[]>
  nodeGrid: Map<string, number[]>
}

export type RoutingGraph = BaseGraph & {
  edgeRestrictions: Uint8Array
  restrictions: RestrictionData
}

const cellKey = (cx: number, cy: number) => `${cx},${cy}`
const cellOf = (value: number) => Math.floor(value / GRID_CELL_METERS)

function addToGrid(grid: Map<string, number[]>, key: string, value: number) {
  const bucket = grid.get(key)
  if (bucket) bucket.push(value)
  else grid.set(key, [value])
}

let baseGraph: BaseGraph | null = null

export function getBaseGraph(): BaseGraph {
  if (baseGraph) return baseGraph

  const { nodes, ways, coordinateScale } = network as {
    nodes: number[]
    ways: number[][]
    coordinateScale: number
  }

  const nodeCount = nodes.length / 2
  const lat = new Float64Array(nodeCount)
  const lon = new Float64Array(nodeCount)
  const xy: Vec[] = new Array(nodeCount)
  for (let i = 0; i < nodeCount; i++) {
    lat[i] = nodes[i * 2] / coordinateScale
    lon[i] = nodes[i * 2 + 1] / coordinateScale
    xy[i] = project(lat[i], lon[i])
  }

  const edgeKeys = new Set<string>()
  const a: number[] = []
  const b: number[] = []
  const flags: number[] = []
  for (const [wayFlags, ...wayNodes] of ways) {
    for (let i = 1; i < wayNodes.length; i++) {
      const from = wayNodes[i - 1]
      const to = wayNodes[i]
      if (from === to) continue
      const key = from < to ? `${from}-${to}-${wayFlags}` : `${to}-${from}-${wayFlags}`
      if (edgeKeys.has(key)) continue
      edgeKeys.add(key)
      a.push(from)
      b.push(to)
      flags.push(wayFlags)
    }
  }

  const edgeCount = a.length
  const edgeA = Int32Array.from(a)
  const edgeB = Int32Array.from(b)
  const edgeFlags = Uint8Array.from(flags)
  const edgeLength = new Float64Array(edgeCount)
  const degree = new Int32Array(nodeCount + 1)
  const edgeGrid = new Map<string, number[]>()

  for (let edge = 0; edge < edgeCount; edge++) {
    const p = xy[edgeA[edge]]
    const q = xy[edgeB[edge]]
    edgeLength[edge] = distance(p, q)
    degree[edgeA[edge] + 1]++
    degree[edgeB[edge] + 1]++

    const minX = cellOf(Math.min(p[0], q[0]))
    const maxX = cellOf(Math.max(p[0], q[0]))
    const minY = cellOf(Math.min(p[1], q[1]))
    const maxY = cellOf(Math.max(p[1], q[1]))
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cy = minY; cy <= maxY; cy++) addToGrid(edgeGrid, cellKey(cx, cy), edge)
    }
  }

  const adjacencyOffsets = new Int32Array(nodeCount + 1)
  for (let i = 1; i <= nodeCount; i++) adjacencyOffsets[i] = adjacencyOffsets[i - 1] + degree[i]
  const cursor = adjacencyOffsets.slice(0, nodeCount)
  const adjacencyEdges = new Int32Array(edgeCount * 2)
  for (let edge = 0; edge < edgeCount; edge++) {
    adjacencyEdges[cursor[edgeA[edge]]++] = edge
    adjacencyEdges[cursor[edgeB[edge]]++] = edge
  }

  const nodeGrid = new Map<string, number[]>()
  for (let node = 0; node < nodeCount; node++) {
    if (adjacencyOffsets[node + 1] === adjacencyOffsets[node]) continue
    addToGrid(nodeGrid, cellKey(cellOf(xy[node][0]), cellOf(xy[node][1])), node)
  }

  baseGraph = {
    nodeCount,
    lat,
    lon,
    xy,
    edgeA,
    edgeB,
    edgeLength,
    edgeFlags,
    adjacencyOffsets,
    adjacencyEdges,
    edgeGrid,
    nodeGrid,
  }
  return baseGraph
}

function forEachInRadius(
  grid: Map<string, number[]>,
  point: Vec,
  radius: number,
  visit: (id: number) => void,
) {
  const seen = new Set<number>()
  for (let cx = cellOf(point[0] - radius); cx <= cellOf(point[0] + radius); cx++) {
    for (let cy = cellOf(point[1] - radius); cy <= cellOf(point[1] + radius); cy++) {
      for (const id of grid.get(cellKey(cx, cy)) ?? []) {
        if (seen.has(id)) continue
        seen.add(id)
        visit(id)
      }
    }
  }
}

export function nodesNear(graph: BaseGraph, point: Vec, radius: number) {
  const found: { node: number; distance: number }[] = []
  forEachInRadius(graph.nodeGrid, point, radius, (node) => {
    const d = distance(point, graph.xy[node])
    if (d <= radius) found.push({ node, distance: d })
  })
  return found.sort((left, right) => left.distance - right.distance)
}

function classifyEdges(graph: BaseGraph, restrictions: RestrictionData): Uint8Array {
  const edgeCount = graph.edgeA.length
  const result = new Uint8Array(edgeCount)
  const endpoints = (edge: number): [Vec, Vec] => [graph.xy[graph.edgeA[edge]], graph.xy[graph.edgeB[edge]]]

  for (let edge = 0; edge < edgeCount; edge++) {
    if (graph.edgeFlags[edge] & FLAG_STEPS) result[edge] |= RESTRICT_STAIRS
  }

  // Match the complete mapped stair geometry against the path network.
  // Older logic reduced stair LineStrings to their vertices and, when it found
  // any nearby OSM steps edge, skipped the remaining nearby edges. That left
  // gaps where a stair connection was not itself tagged highway=steps.
  for (const stair of restrictions.stairPoints) {
    forEachInRadius(graph.edgeGrid, stair, STAIR_MATCH_METERS, (edge) => {
      const [p, q] = endpoints(edge)
      if (pointSegmentProjection(stair, p, q).distance <= STAIR_MATCH_METERS) {
        result[edge] |= RESTRICT_STAIRS
      }
    })
  }

  for (const line of restrictions.stairLines) {
    for (let i = 1; i < line.length; i++) {
      const start = line[i - 1]
      const end = line[i]
      const length = distance(start, end)
      const samples = Math.max(1, Math.ceil(length / STAIR_SAMPLE_SPACING_METERS))
      for (let sampleIndex = 0; sampleIndex <= samples; sampleIndex++) {
        const t = sampleIndex / samples
        const sample: Vec = [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t]
        forEachInRadius(graph.edgeGrid, sample, STAIR_MATCH_METERS, (edge) => {
          const [p, q] = endpoints(edge)
          const projection = pointSegmentProjection(sample, p, q)
          if (projection.distance <= STAIR_MATCH_METERS && projection.t >= 0 && projection.t <= 1) {
            result[edge] |= RESTRICT_STAIRS
          }
        })
      }
    }
  }

  // A path segment is a steep slope when a mapped slope line runs alongside
  // it. Samples must project inside the segment so that paths merely touching
  // a slope's endpoint are not flagged.
  for (const line of restrictions.slopeLines) {
    for (let i = 1; i < line.length; i++) {
      const start = line[i - 1]
      const end = line[i]
      const length = distance(start, end)
      const samples = Math.max(1, Math.ceil(length / SLOPE_SAMPLE_SPACING_METERS))
      for (let s = 0; s < samples; s++) {
        const t = (s + 0.5) / samples
        const sample: Vec = [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t]
        forEachInRadius(graph.edgeGrid, sample, SLOPE_MATCH_METERS, (edge) => {
          if (result[edge] & RESTRICT_SLOPE) return
          const [p, q] = endpoints(edge)
          const projection = pointSegmentProjection(sample, p, q)
          if (projection.distance > SLOPE_MATCH_METERS) return
          if (projection.t <= 0 || projection.t >= 1) return
          if (directionAlignment(p, q, start, end) < SLOPE_MIN_ALIGNMENT) return
          result[edge] |= RESTRICT_SLOPE
        })
      }
    }
  }

  if (restrictions.noGoZones.length) {
    for (let edge = 0; edge < edgeCount; edge++) {
      const [p, q] = endpoints(edge)
      if (segmentInNoGo(p, q, restrictions.noGoZones)) result[edge] |= RESTRICT_NO_GO
    }
  }

  return result
}

let routingGraph: RoutingGraph | null = null

export function getRoutingGraph(restrictions: RestrictionData): RoutingGraph {
  if (routingGraph?.restrictions.signature === restrictions.signature) return routingGraph
  const base = getBaseGraph()
  routingGraph = { ...base, restrictions, edgeRestrictions: classifyEdges(base, restrictions) }
  return routingGraph
}

// Access connectors are drawn as straight segments from the requested point
// to the selected graph node. Check them against the already-classified path
// edges too, so an OSM `steps` edge cannot be bypassed by a short connector.
export function connectorTouchesRestriction(
  graph: RoutingGraph,
  start: Vec,
  end: Vec,
  restrictionMask: number,
  clearanceMeters = 3,
) {
  const length = distance(start, end)
  const samples = Math.max(1, Math.ceil(length / 1))
  for (let sampleIndex = 0; sampleIndex <= samples; sampleIndex++) {
    const t = sampleIndex / samples
    const sample: Vec = [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t]
    let found = false
    forEachInRadius(graph.edgeGrid, sample, clearanceMeters, (edge) => {
      if (found || !(graph.edgeRestrictions[edge] & restrictionMask)) return
      const a = graph.xy[graph.edgeA[edge]]
      const b = graph.xy[graph.edgeB[edge]]
      if (pointSegmentProjection(sample, a, b).distance <= clearanceMeters) found = true
    })
    if (found) return true
  }
  return false
}
