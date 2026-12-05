export type LatLng = [number, number]
export type Vec = [number, number]

const EARTH_RADIUS_METERS = 6371000
const METERS_PER_DEGREE = 111320
const ORIGIN_LATITUDE = 47.656
const METERS_PER_DEGREE_LON =
  METERS_PER_DEGREE * Math.cos((ORIGIN_LATITUDE * Math.PI) / 180)

export function haversineMeters(a: LatLng, b: LatLng): number {
  const radians = (value: number) => (value * Math.PI) / 180
  const dLat = radians(b[0] - a[0])
  const dLon = radians(b[1] - a[1])
  const value =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a[0])) * Math.cos(radians(b[0])) * Math.sin(dLon / 2) ** 2
  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value))
}

// Local equirectangular projection in meters. Accurate to well under a
// meter across the few kilometers covered by the campus.
export function project(lat: number, lon: number): Vec {
  return [lon * METERS_PER_DEGREE_LON, lat * METERS_PER_DEGREE]
}

export function projectLngLat([lon, lat]: [number, number]): Vec {
  return project(lat, lon)
}

export function distance(a: Vec, b: Vec): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1])
}

// Returns the distance from p to segment ab and the position of p's
// projection along the segment (0 = a, 1 = b, before clamping).
export function pointSegmentProjection(p: Vec, a: Vec, b: Vec) {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared : 0
  const clamped = Math.max(0, Math.min(1, t))
  const distanceToSegment = Math.hypot(p[0] - a[0] - clamped * dx, p[1] - a[1] - clamped * dy)
  return { distance: distanceToSegment, t }
}

function orientation(a: Vec, b: Vec, c: Vec) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

function onSegment(a: Vec, b: Vec, p: Vec) {
  return (
    Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) &&
    Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1])
  )
}

export function segmentsIntersect(a: Vec, b: Vec, c: Vec, d: Vec): boolean {
  const o1 = orientation(a, b, c)
  const o2 = orientation(a, b, d)
  const o3 = orientation(c, d, a)
  const o4 = orientation(c, d, b)
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return true
  }
  return (
    (o1 === 0 && onSegment(a, b, c)) ||
    (o2 === 0 && onSegment(a, b, d)) ||
    (o3 === 0 && onSegment(c, d, a)) ||
    (o4 === 0 && onSegment(c, d, b))
  )
}

export function pointInRing(p: Vec, ring: Vec[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside
    }
  }
  return inside
}

// Returns the cosine of the angle between two segment directions, ignoring
// which way each segment points (1 = parallel, 0 = perpendicular).
export function directionAlignment(a1: Vec, a2: Vec, b1: Vec, b2: Vec): number {
  const ax = a2[0] - a1[0]
  const ay = a2[1] - a1[1]
  const bx = b2[0] - b1[0]
  const by = b2[1] - b1[1]
  const lengths = Math.hypot(ax, ay) * Math.hypot(bx, by)
  if (!lengths) return 0
  return Math.abs((ax * bx + ay * by) / lengths)
}
