import type { MapFeature } from '@/lib/supabase/map-features-query'
import { getParkingPoint, isLimeParking } from '@/lib/map-feature-utils'
import {
  distance,
  pointInRing,
  projectLngLat,
  pointSegmentProjection,
  segmentsIntersect,
  type LatLng,
  type Vec,
} from './geo'

type Bounds = { minX: number; minY: number; maxX: number; maxY: number }

export type NoGoZone =
  | { kind: 'polygon'; id: string; name: string; polygons: Vec[][][]; bounds: Bounds }
  | { kind: 'circle'; id: string; name: string; center: Vec; radius: number; bounds: Bounds }

export type LimeParkingSpot = { id: string; name: string; coordinates: LatLng }

export type RestrictionData = {
  noGoZones: NoGoZone[]
  stairPoints: Vec[]
  stairLines: Vec[][]
  slopeLines: Vec[][]
  limeParking: LimeParkingSpot[]
  signature: string
}

function boundsOf(points: Vec[], padding = 0): Bounds {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of points) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return { minX: minX - padding, minY: minY - padding, maxX: maxX + padding, maxY: maxY + padding }
}

function toNoGoZone(feature: MapFeature): NoGoZone | null {
  const { geometry } = feature

  if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') {
    const rawPolygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
    const polygons = rawPolygons.map((rings) => rings.map((ring) => ring.map(projectLngLat)))
    return {
      kind: 'polygon',
      id: feature.id,
      name: feature.name,
      polygons,
      bounds: boundsOf(polygons.flatMap((rings) => rings[0] ?? [])),
    }
  }

  if (geometry.type === 'Point') {
    const radius = Number(feature.metadata?.radius_meters ?? 140)
    const center = projectLngLat(geometry.coordinates)
    return {
      kind: 'circle',
      id: feature.id,
      name: feature.name,
      center,
      radius,
      bounds: boundsOf([center], radius),
    }
  }

  return null
}

export function buildRestrictionData(features: MapFeature[]): RestrictionData {
  const noGoZones: NoGoZone[] = []
  const stairPoints: Vec[] = []
  const stairLines: Vec[][] = []
  const slopeLines: Vec[][] = []
  const limeCandidates: LimeParkingSpot[] = []

  for (const feature of features) {
    if (feature.feature_type === 'restricted_area') {
      const zone = toNoGoZone(feature)
      if (zone) noGoZones.push(zone)
    } else if (feature.feature_type === 'stairs') {
      if (feature.geometry.type === 'Point') {
        stairPoints.push(projectLngLat(feature.geometry.coordinates))
      } else if (feature.geometry.type === 'LineString') {
        stairLines.push(feature.geometry.coordinates.map(projectLngLat))
      }
    } else if (feature.feature_type === 'slope' && feature.geometry.type === 'LineString') {
      slopeLines.push(feature.geometry.coordinates.map(projectLngLat))
    } else if (isLimeParking(feature)) {
      const coordinates = getParkingPoint(feature)
      if (coordinates) limeCandidates.push({ id: feature.id, name: feature.name, coordinates })
    }
  }

  const limeParking = limeCandidates.filter(
    (spot) => !pointInNoGo(projectLatLng(spot.coordinates), noGoZones),
  )

  const signature = features
    .map((feature) => `${feature.id}:${feature.updated_at ?? ''}`)
    .sort()
    .join('|')

  return { noGoZones, stairPoints, stairLines, slopeLines, limeParking, signature }
}

export function projectLatLng([lat, lon]: LatLng): Vec {
  return projectLngLat([lon, lat])
}

function withinBounds(point: Vec, bounds: Bounds) {
  return (
    point[0] >= bounds.minX && point[0] <= bounds.maxX &&
    point[1] >= bounds.minY && point[1] <= bounds.maxY
  )
}

function pointInPolygon(point: Vec, rings: Vec[][]) {
  const [outer, ...holes] = rings
  if (!outer || !pointInRing(point, outer)) return false
  return !holes.some((hole) => pointInRing(point, hole))
}

export function pointInNoGo(point: Vec, zones: NoGoZone[]): boolean {
  return zones.some((zone) => {
    if (!withinBounds(point, zone.bounds)) return false
    if (zone.kind === 'circle') return distance(point, zone.center) <= zone.radius
    return zone.polygons.some((rings) => pointInPolygon(point, rings))
  })
}

function segmentBoundsOverlap(a: Vec, b: Vec, bounds: Bounds) {
  return !(
    Math.max(a[0], b[0]) < bounds.minX || Math.min(a[0], b[0]) > bounds.maxX ||
    Math.max(a[1], b[1]) < bounds.minY || Math.min(a[1], b[1]) > bounds.maxY
  )
}

// True when any part of segment ab is inside or touches a no-go zone.
export function segmentInNoGo(a: Vec, b: Vec, zones: NoGoZone[]): boolean {
  return zones.some((zone) => {
    if (!segmentBoundsOverlap(a, b, zone.bounds)) return false

    if (zone.kind === 'circle') {
      return pointSegmentProjection(zone.center, a, b).distance <= zone.radius
    }

    return zone.polygons.some((rings) => {
      if (pointInPolygon(a, rings) || pointInPolygon(b, rings)) return true
      return rings.some((ring) =>
        ring.some((vertex, index) => {
          const next = ring[(index + 1) % ring.length]
          return segmentsIntersect(a, b, vertex, next)
        }),
      )
    })
  })
}
