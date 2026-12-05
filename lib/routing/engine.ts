import { distance, pointSegmentProjection, segmentsIntersect, type LatLng, type Vec } from './geo'
import {
  FLAG_BIKE,
  FLAG_BIKE_ON_FOOTWAY,
  FLAG_BUSY_ROAD,
  FLAG_WALK,
  RESTRICT_NO_GO,
  RESTRICT_SLOPE,
  RESTRICT_STAIRS,
  connectorTouchesRestriction,
  getRoutingGraph,
  nodesNear,
  type RoutingGraph,
} from './graph'
import {
  pointInNoGo,
  projectLatLng,
  segmentInNoGo,
  type LimeParkingSpot,
  type RestrictionData,
} from './restrictions'

export const WALKING_SPEED_MPS = 1.35
export const LIME_SPEED_MPS = 4.17

export type RouteMode = 'walking' | 'lime-device'

export type RoutePlanRequest = {
  mode: RouteMode
  start: LatLng
  destination: LatLng
  avoidStairs: boolean
  avoidSlopes: boolean
}

export type PlannedSegment = {
  mode: RouteMode
  geometry: LatLng[]
  distanceMeters: number
  durationSeconds: number
}

export type RouteFailureReason =
  | 'start-in-no-go'
  | 'no-start-access'
  | 'no-destination-access'
  | 'no-lime-parking'
  | 'no-route'

export type RoutePlanResult =
  | { ok: true; segments: PlannedSegment[]; limeParking: LimeParkingSpot | null; limeParkingStart?: LimeParkingSpot | null }
  | { ok: false; reason: RouteFailureReason; message: string }

type EdgeCost = (edge: number) => number

const ACCESS_RADIUS_METERS = 400
const ACCESS_SLACK_METERS = 40
const PARKING_RADIUS_METERS = 150
const PARKING_SLACK_METERS = 25
const MAX_ACCESS_CANDIDATES = 40

function walkingCost(graph: RoutingGraph, avoidStairs: boolean, avoidSlopes: boolean): EdgeCost {
  return (edge) => {
    const flags = graph.edgeFlags[edge]
    const restrictions = graph.edgeRestrictions[edge]
    if (!(flags & FLAG_WALK)) return Infinity
    if (avoidStairs && restrictions & RESTRICT_STAIRS) return Infinity
    if (avoidSlopes && restrictions & RESTRICT_SLOPE) return Infinity
    return graph.edgeLength[edge] * (flags & FLAG_BUSY_ROAD ? 1.4 : 1)
  }
}

// Lime devices can never use stairs or enter a no-go zone, regardless of
// which map layers are visible.
function limeCost(graph: RoutingGraph): EdgeCost {
  return (edge) => {
    const flags = graph.edgeFlags[edge]
    const restrictions = graph.edgeRestrictions[edge]
    if (!(flags & FLAG_BIKE)) return Infinity
    if (restrictions & (RESTRICT_STAIRS | RESTRICT_NO_GO)) return Infinity
    let multiplier = 1
    if (flags & FLAG_BIKE_ON_FOOTWAY) multiplier = 1.3
    else if (flags & FLAG_BUSY_ROAD) multiplier = 1.1
    return graph.edgeLength[edge] * multiplier
  }
}

function hasUsableEdge(graph: RoutingGraph, node: number, cost: EdgeCost) {
  for (let i = graph.adjacencyOffsets[node]; i < graph.adjacencyOffsets[node + 1]; i++) {
    if (Number.isFinite(cost(graph.adjacencyEdges[i]))) return true
  }
  return false
}

type AccessCandidate = { node: number; cost: number }

const MAPPED_STAIR_CLEARANCE_METERS = 1.5
const MAPPED_SLOPE_CLEARANCE_METERS = 3

function segmentDistance(a: Vec, b: Vec, c: Vec, d: Vec) {
  if (segmentsIntersect(a, b, c, d)) return 0
  return Math.min(
    pointSegmentProjection(a, c, d).distance,
    pointSegmentProjection(b, c, d).distance,
    pointSegmentProjection(c, a, b).distance,
    pointSegmentProjection(d, a, b).distance,
  )
}

function connectorAllowed(
  graph: RoutingGraph,
  start: Vec,
  end: Vec,
  options: { avoidStairs?: boolean; avoidSlopes?: boolean; avoidNoGo?: boolean },
) {
  const restrictions = graph.restrictions
  if (options.avoidNoGo && segmentInNoGo(start, end, restrictions.noGoZones)) return false
  if (options.avoidStairs && connectorTouchesRestriction(graph, start, end, RESTRICT_STAIRS, MAPPED_STAIR_CLEARANCE_METERS)) return false
  if (options.avoidSlopes && connectorTouchesRestriction(graph, start, end, RESTRICT_SLOPE, MAPPED_SLOPE_CLEARANCE_METERS)) return false

  if (options.avoidStairs) {
    if (restrictions.stairPoints.some((point) => pointSegmentProjection(point, start, end).distance <= MAPPED_STAIR_CLEARANCE_METERS)) return false
    if (restrictions.stairLines.some((line) => line.some((point, index) => index > 0 && segmentDistance(start, end, line[index - 1], point) <= MAPPED_STAIR_CLEARANCE_METERS))) return false
  }

  if (options.avoidSlopes) {
    if (restrictions.slopeLines.some((line) => line.some((point, index) => index > 0 && segmentDistance(start, end, line[index - 1], point) <= MAPPED_SLOPE_CLEARANCE_METERS))) return false
  }

  return true
}

// Network nodes a location can connect to. Several nearby nodes are kept so a
// location beside a restricted path can still join an accessible one.
function accessCandidates(
  graph: RoutingGraph,
  point: LatLng,
  cost: EdgeCost,
  options: { radius: number; slack: number; avoidNoGo?: boolean; avoidStairs?: boolean; avoidSlopes?: boolean },
): AccessCandidate[] {
  const origin = projectLatLng(point)
  const zones = graph.restrictions.noGoZones
  const usable = nodesNear(graph, origin, options.radius).filter(({ node }) => {
    if (!hasUsableEdge(graph, node, cost)) return false
    const position = graph.xy[node]
    if (options.avoidNoGo && (pointInNoGo(position, zones) || segmentInNoGo(origin, position, zones))) return false
    return connectorAllowed(graph, origin, position, options)
  })
  if (!usable.length) return []

  const limit = usable[0].distance + options.slack
  return usable
    .filter((candidate) => candidate.distance <= limit)
    .slice(0, MAX_ACCESS_CANDIDATES)
    .map(({ node, distance: connector }) => ({ node, cost: connector }))
}

class MinHeap {
  private nodes: number[] = []
  private costs: number[] = []

  get size() {
    return this.nodes.length
  }

  push(node: number, cost: number) {
    this.nodes.push(node)
    this.costs.push(cost)
    let index = this.nodes.length - 1
    while (index > 0) {
      const parent = (index - 1) >> 1
      if (this.costs[parent] <= this.costs[index]) break
      this.swap(index, parent)
      index = parent
    }
  }

  pop(): { node: number; cost: number } {
    const top = { node: this.nodes[0], cost: this.costs[0] }
    const lastNode = this.nodes.pop()!
    const lastCost = this.costs.pop()!
    if (this.nodes.length) {
      this.nodes[0] = lastNode
      this.costs[0] = lastCost
      let index = 0
      for (;;) {
        const left = index * 2 + 1
        const right = left + 1
        let smallest = index
        if (left < this.nodes.length && this.costs[left] < this.costs[smallest]) smallest = left
        if (right < this.nodes.length && this.costs[right] < this.costs[smallest]) smallest = right
        if (smallest === index) break
        this.swap(index, smallest)
        index = smallest
      }
    }
    return top
  }

  private swap(i: number, j: number) {
    ;[this.nodes[i], this.nodes[j]] = [this.nodes[j], this.nodes[i]]
    ;[this.costs[i], this.costs[j]] = [this.costs[j], this.costs[i]]
  }
}

type SearchTree = { dist: Float64Array; prevEdge: Int32Array }

function shortestPaths(graph: RoutingGraph, sources: AccessCandidate[], cost: EdgeCost): SearchTree {
  const dist = new Float64Array(graph.nodeCount).fill(Infinity)
  const prevEdge = new Int32Array(graph.nodeCount).fill(-1)
  const heap = new MinHeap()

  for (const source of sources) {
    if (source.cost < dist[source.node]) {
      dist[source.node] = source.cost
      heap.push(source.node, source.cost)
    }
  }

  while (heap.size) {
    const { node, cost: nodeCost } = heap.pop()
    if (nodeCost > dist[node]) continue
    for (let i = graph.adjacencyOffsets[node]; i < graph.adjacencyOffsets[node + 1]; i++) {
      const edge = graph.adjacencyEdges[i]
      const edgeCost = cost(edge)
      if (!Number.isFinite(edgeCost)) continue
      const next = graph.edgeA[edge] === node ? graph.edgeB[edge] : graph.edgeA[edge]
      const nextCost = nodeCost + edgeCost
      if (nextCost < dist[next]) {
        dist[next] = nextCost
        prevEdge[next] = edge
        heap.push(next, nextCost)
      }
    }
  }

  return { dist, prevEdge }
}

// Walks back up the search tree from `node`, returning nodes ordered from
// `node` toward the search source.
function traceToSource(graph: RoutingGraph, tree: SearchTree, node: number): number[] {
  const path = [node]
  let current = node
  while (tree.prevEdge[current] !== -1) {
    const edge = tree.prevEdge[current]
    current = graph.edgeA[edge] === current ? graph.edgeB[edge] : graph.edgeA[edge]
    path.push(current)
  }
  return path
}

function bestReached(candidates: AccessCandidate[], tree: SearchTree) {
  let best: { node: number; total: number } | null = null
  for (const candidate of candidates) {
    const total = tree.dist[candidate.node] + candidate.cost
    if (Number.isFinite(total) && (!best || total < best.total)) {
      best = { node: candidate.node, total }
    }
  }
  return best
}

function toSegment(
  graph: RoutingGraph,
  nodes: number[],
  mode: RouteMode,
  start?: LatLng,
  end?: LatLng,
): PlannedSegment {
  // Access candidates are selected using these exact connector distances.
  // Include the same connectors in the rendered geometry so the route starts
  // and ends at the selected locations instead of silently stopping at a node.
  const geometry: LatLng[] = []
  const append = (point: LatLng, exactEndpoint = false) => {
    const previous = geometry[geometry.length - 1]
    if (exactEndpoint || !previous || distance(projectLatLng(previous), projectLatLng(point)) > 0.25) {
      geometry.push(point)
    }
  }
  if (start) append(start, true)
  for (const node of nodes) append([graph.lat[node], graph.lon[node]])
  if (end) append(end, true)
  if (!geometry.length) return { mode, geometry: [], distanceMeters: 0, durationSeconds: 0 }

  let distanceMeters = 0
  for (let i = 1; i < geometry.length; i++) {
    distanceMeters += distance(projectLatLng(geometry[i - 1]), projectLatLng(geometry[i]))
  }
  if (geometry.length === 1) geometry.push(geometry[0])
  const speed = mode === 'walking' ? WALKING_SPEED_MPS : LIME_SPEED_MPS
  return { mode, geometry, distanceMeters, durationSeconds: distanceMeters / speed }
}

// Defense in depth: independently re-checks finished geometry against the
// no-go zones so a classification bug can never surface an invalid route.
function limeSegmentEntersNoGo(graph: RoutingGraph, nodes: number[]) {
  const zones = graph.restrictions.noGoZones
  return nodes.some(
    (node, index) =>
      pointInNoGo(graph.xy[node], zones) ||
      (index > 0 && segmentInNoGo(graph.xy[nodes[index - 1]], graph.xy[node], zones)),
  )
}

function limeSegmentUsesStairs(graph: RoutingGraph, nodes: number[]) {
  for (let index = 1; index < nodes.length; index++) {
    const from = nodes[index - 1]
    const to = nodes[index]
    for (let i = graph.adjacencyOffsets[from]; i < graph.adjacencyOffsets[from + 1]; i++) {
      const edge = graph.adjacencyEdges[i]
      const other = graph.edgeA[edge] === from ? graph.edgeB[edge] : graph.edgeA[edge]
      if (other === to && graph.edgeRestrictions[edge] & RESTRICT_STAIRS) return true
    }
  }
  return false
}

function walkingRestrictionText(avoidStairs: boolean, avoidSlopes: boolean) {
  if (avoidStairs && avoidSlopes) return 'stairs and steep slopes'
  if (avoidStairs) return 'stairs'
  if (avoidSlopes) return 'steep slopes'
  return null
}

function fail(reason: RouteFailureReason, message: string): RoutePlanResult {
  return { ok: false, reason, message }
}

function planWalking(graph: RoutingGraph, request: RoutePlanRequest): RoutePlanResult {
  const cost = walkingCost(graph, request.avoidStairs, request.avoidSlopes)
  const avoided = walkingRestrictionText(request.avoidStairs, request.avoidSlopes)
  const access = { radius: ACCESS_RADIUS_METERS, slack: ACCESS_SLACK_METERS, avoidStairs: request.avoidStairs, avoidSlopes: request.avoidSlopes }

  const sources = accessCandidates(graph, request.start, cost, access)
  if (!sources.length) {
    return fail(
      'no-start-access',
      avoided
        ? `Every path near the starting location uses ${avoided}. Turn off a filter or choose a different start.`
        : 'There is no walkable path near the starting location.',
    )
  }

  const targets = accessCandidates(graph, request.destination, cost, access)
  if (!targets.length) {
    return fail(
      'no-destination-access',
      avoided
        ? `Every path near the destination uses ${avoided}. Turn off a filter or choose a different destination.`
        : 'There is no walkable path near the destination.',
    )
  }

  const tree = shortestPaths(graph, sources, cost)
  const best = bestReached(targets, tree)
  if (!best) {
    return fail(
      'no-route',
      avoided
        ? `No walking route between these locations avoids ${avoided}. Turn off a filter or choose different locations.`
        : 'No walking route could be found between these locations.',
    )
  }

  const nodes = traceToSource(graph, tree, best.node).reverse()
  return { ok: true, segments: [toSegment(graph, nodes, 'walking', request.start, request.destination)], limeParking: null }
}

function planLime(graph: RoutingGraph, request: RoutePlanRequest): RoutePlanResult {
  const zones = graph.restrictions.noGoZones
  const startIsNoGo = pointInNoGo(projectLatLng(request.start), zones)
  const rideCost = limeCost(graph)
  const walkCost = walkingCost(graph, request.avoidStairs, request.avoidSlopes)
  const avoided = walkingRestrictionText(request.avoidStairs, request.avoidSlopes)
  const parkingAccess = { radius: PARKING_RADIUS_METERS, slack: PARKING_SLACK_METERS, avoidStairs: request.avoidStairs, avoidSlopes: request.avoidSlopes }
  const access = { radius: ACCESS_RADIUS_METERS, slack: ACCESS_SLACK_METERS, avoidStairs: request.avoidStairs, avoidSlopes: request.avoidSlopes }
  const rideAccess = { radius: ACCESS_RADIUS_METERS, slack: ACCESS_SLACK_METERS, avoidStairs: true, avoidNoGo: true }
  const rideParkingAccess = { radius: PARKING_RADIUS_METERS, slack: PARKING_SLACK_METERS, avoidStairs: true, avoidNoGo: true }

  const walkTargets = accessCandidates(graph, request.destination, walkCost, access)
  if (!walkTargets.length) {
    return fail(
      'no-destination-access',
      avoided
        ? `Every path near the destination uses ${avoided}. Turn off a filter or choose a different destination.`
        : 'There is no walkable path near the destination.',
    )
  }
  const destinationWalkTree = shortestPaths(graph, walkTargets, walkCost)

  // Outside a no-go zone, preserve the original direct-to-network Lime start.
  // Inside one, first walk to a legal parking area; walking is intentionally
  // evaluated without the Lime no-go restriction.
  const startOptions: {
    spot: LimeParkingSpot | null
    rideSources: AccessCandidate[]
    walkNodes?: number[]
    walkDistance?: number
  }[] = []

  if (!startIsNoGo) {
    const rideSources = accessCandidates(graph, request.start, rideCost, rideAccess)
    if (rideSources.length) startOptions.push({ spot: null, rideSources })
  } else {
    const startWalkSources = accessCandidates(graph, request.start, walkCost, access)
    if (startWalkSources.length) {
      const startWalkTree = shortestPaths(graph, startWalkSources, walkCost)
      for (const spot of graph.restrictions.limeParking) {
        const reached = bestReached(
          accessCandidates(graph, spot.coordinates, walkCost, parkingAccess),
          startWalkTree,
        )
        if (!reached) continue
        const nodes = traceToSource(graph, startWalkTree, reached.node).reverse()
        const walkSegment = toSegment(graph, nodes, 'walking', request.start, spot.coordinates)
        startOptions.push({
          spot,
          rideSources: accessCandidates(graph, spot.coordinates, rideCost, rideParkingAccess),
          walkNodes: nodes,
          walkDistance: walkSegment.distanceMeters,
        })
      }
    }
  }

  if (!startOptions.some((option) => option.rideSources.length)) {
    return startIsNoGo
      ? fail(
          'no-lime-parking',
          avoided
            ? `No Lime parking area can be reached on foot while avoiding ${avoided}. Turn off a filter or choose a different start.`
            : 'No suitable Lime parking area can be reached on foot from this starting location.',
        )
      : fail(
          'no-start-access',
          'There is no Lime-rideable path near the starting location outside the no-go zones.',
        )
  }

  let best: {
    startSpot: LimeParkingSpot | null
    endSpot: LimeParkingSpot
    startWalkNodes?: number[]
    rideNodes: number[]
    finalWalkNodes: number[]
    time: number
  } | null = null
  let anyRideReachable = false

  for (const option of startOptions) {
    if (!option.rideSources.length) continue
    const rideTree = shortestPaths(graph, option.rideSources, rideCost)

    for (const endSpot of graph.restrictions.limeParking) {
      const rideReached = bestReached(
        accessCandidates(graph, endSpot.coordinates, rideCost, rideParkingAccess),
        rideTree,
      )
      if (!rideReached) continue
      anyRideReachable = true

      const finalWalkReached = bestReached(
        accessCandidates(graph, endSpot.coordinates, walkCost, parkingAccess),
        destinationWalkTree,
      )
      if (!finalWalkReached) continue

      const rideNodes = traceToSource(graph, rideTree, rideReached.node).reverse()
      if (limeSegmentEntersNoGo(graph, rideNodes) || limeSegmentUsesStairs(graph, rideNodes)) continue
      const finalWalkNodes = traceToSource(graph, destinationWalkTree, finalWalkReached.node)
      const rideSegment = toSegment(graph, rideNodes, 'lime-device', option.spot?.coordinates ?? request.start, endSpot.coordinates)
      // A Lime itinerary must contain an actual device leg, not just two
      // walking connections to the same parking point.
      if (rideSegment.distanceMeters < 1) continue
      const finalWalkSegment = toSegment(graph, finalWalkNodes, 'walking', endSpot.coordinates, request.destination)
      const time =
        (option.walkDistance ?? 0) / WALKING_SPEED_MPS +
        rideSegment.distanceMeters / LIME_SPEED_MPS +
        finalWalkSegment.distanceMeters / WALKING_SPEED_MPS

      if (!best || time < best.time) {
        best = {
          startSpot: option.spot,
          endSpot,
          startWalkNodes: option.walkNodes,
          rideNodes,
          finalWalkNodes,
          time,
        }
      }
    }
  }

  if (!best) {
    return anyRideReachable
      ? fail(
          'no-route',
          avoided
            ? `No walking route from a reachable Lime parking area to the destination avoids ${avoided}. Turn off a filter or choose a different destination.`
            : 'No complete Lime and walking route could be found between these locations.',
        )
      : fail(
          'no-lime-parking',
          'No Lime parking area can be reached from the start and connected to a valid Lime route without entering a no-go zone or using stairs.',
        )
  }

  const segments: PlannedSegment[] = []
  if (best.startSpot) {
    const initialWalk = toSegment(
      graph,
      best.startWalkNodes ?? [],
      'walking',
      request.start,
      best.startSpot.coordinates,
    )
    if (initialWalk.distanceMeters >= 1) segments.push(initialWalk)
  }

  const rideSegment = toSegment(
    graph,
    best.rideNodes,
    'lime-device',
    best.startSpot?.coordinates ?? request.start,
    best.endSpot.coordinates,
  )
  if (rideSegment.distanceMeters >= 1) segments.push(rideSegment)

  const finalWalk = toSegment(
    graph,
    best.finalWalkNodes,
    'walking',
    best.endSpot.coordinates,
    request.destination,
  )
  if (finalWalk.distanceMeters >= 1) segments.push(finalWalk)

  return {
    ok: true,
    segments,
    limeParking: best.endSpot,
    limeParkingStart: best.startSpot,
  }
}

export function planRoute(restrictions: RestrictionData, request: RoutePlanRequest): RoutePlanResult {
  const graph = getRoutingGraph(restrictions)
  return request.mode === 'walking' ? planWalking(graph, request) : planLime(graph, request)
}
