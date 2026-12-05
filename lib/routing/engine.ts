import { distance, type LatLng } from './geo'
import {
  FLAG_BIKE,
  FLAG_BIKE_ON_FOOTWAY,
  FLAG_BUSY_ROAD,
  FLAG_WALK,
  RESTRICT_NO_GO,
  RESTRICT_SLOPE,
  RESTRICT_STAIRS,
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
  | { ok: true; segments: PlannedSegment[]; limeParking: LimeParkingSpot | null }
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

// Network nodes a location can connect to. Several nearby nodes are kept so a
// location beside a restricted path can still join an accessible one.
function accessCandidates(
  graph: RoutingGraph,
  point: LatLng,
  cost: EdgeCost,
  options: { radius: number; slack: number; avoidNoGo?: boolean },
): AccessCandidate[] {
  const origin = projectLatLng(point)
  const zones = graph.restrictions.noGoZones
  const usable = nodesNear(graph, origin, options.radius).filter(({ node }) => {
    if (!hasUsableEdge(graph, node, cost)) return false
    if (!options.avoidNoGo) return true
    const position = graph.xy[node]
    return !pointInNoGo(position, zones) && !segmentInNoGo(origin, position, zones)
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

function toSegment(graph: RoutingGraph, nodes: number[], mode: RouteMode): PlannedSegment {
  const geometry: LatLng[] = nodes.map((node) => [graph.lat[node], graph.lon[node]])
  let distanceMeters = 0
  for (let i = 1; i < nodes.length; i++) {
    distanceMeters += distance(graph.xy[nodes[i - 1]], graph.xy[nodes[i]])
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
  const access = { radius: ACCESS_RADIUS_METERS, slack: ACCESS_SLACK_METERS }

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
  return { ok: true, segments: [toSegment(graph, nodes, 'walking')], limeParking: null }
}

function planLime(graph: RoutingGraph, request: RoutePlanRequest): RoutePlanResult {
  const zones = graph.restrictions.noGoZones
  if (pointInNoGo(projectLatLng(request.start), zones)) {
    return fail(
      'start-in-no-go',
      'Your starting location is inside a Lime no-go zone, so a Lime device cannot be ridden from there. Choose a start outside the zone or switch to walking.',
    )
  }

  const rideCost = limeCost(graph)
  const walkCost = walkingCost(graph, request.avoidStairs, request.avoidSlopes)
  const avoided = walkingRestrictionText(request.avoidStairs, request.avoidSlopes)

  const rideSources = accessCandidates(graph, request.start, rideCost, {
    radius: ACCESS_RADIUS_METERS,
    slack: ACCESS_SLACK_METERS,
    avoidNoGo: true,
  })
  if (!rideSources.length) {
    return fail(
      'no-start-access',
      'There is no Lime-rideable path near the starting location outside the no-go zones.',
    )
  }

  const walkTargets = accessCandidates(graph, request.destination, walkCost, {
    radius: ACCESS_RADIUS_METERS,
    slack: ACCESS_SLACK_METERS,
  })
  if (!walkTargets.length) {
    return fail(
      'no-destination-access',
      avoided
        ? `Every path near the destination uses ${avoided}. Turn off a filter or choose a different destination.`
        : 'There is no walkable path near the destination.',
    )
  }

  const rideTree = shortestPaths(graph, rideSources, rideCost)
  const walkTree = shortestPaths(graph, walkTargets, walkCost)
  const parkingAccess = { radius: PARKING_RADIUS_METERS, slack: PARKING_SLACK_METERS }

  let anyParkingReachable = false
  let best: { spot: LimeParkingSpot; rideNode: number; walkNode: number; time: number } | null = null

  for (const spot of graph.restrictions.limeParking) {
    const ride = bestReached(
      accessCandidates(graph, spot.coordinates, rideCost, { ...parkingAccess, avoidNoGo: true }),
      rideTree,
    )
    if (!ride) continue
    anyParkingReachable = true

    const walk = bestReached(accessCandidates(graph, spot.coordinates, walkCost, parkingAccess), walkTree)
    if (!walk) continue

    const time = ride.total / LIME_SPEED_MPS + walk.total / WALKING_SPEED_MPS
    if (!best || time < best.time) {
      best = { spot, rideNode: ride.node, walkNode: walk.node, time }
    }
  }

  if (!best) {
    return anyParkingReachable
      ? fail(
          'no-route',
          avoided
            ? `No walking route from a reachable Lime parking area to the destination avoids ${avoided}. Turn off a filter or choose a different destination.`
            : 'No walking route could be found from a reachable Lime parking area to the destination.',
        )
      : fail(
          'no-lime-parking',
          'No Lime parking area can be reached from the start without riding through a no-go zone or over stairs.',
        )
  }

  const rideNodes = traceToSource(graph, rideTree, best.rideNode).reverse()
  if (limeSegmentEntersNoGo(graph, rideNodes)) {
    return fail('no-route', 'No Lime route could be found that stays outside every no-go zone.')
  }

  const walkNodes = traceToSource(graph, walkTree, best.walkNode)
  const segments = [toSegment(graph, rideNodes, 'lime-device')]
  const walkSegment = toSegment(graph, walkNodes, 'walking')
  if (walkSegment.distanceMeters >= 1) segments.push(walkSegment)

  return { ok: true, segments, limeParking: best.spot }
}

export function planRoute(restrictions: RestrictionData, request: RoutePlanRequest): RoutePlanResult {
  const graph = getRoutingGraph(restrictions)
  return request.mode === 'walking' ? planWalking(graph, request) : planLime(graph, request)
}
