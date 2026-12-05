
import type { MapFeature } from '@/lib/supabase/map-features'
import type { MapLayer, MapSymbolId } from '@/lib/map-symbols'

// Convert GeoJSON [longitude, latitude] into Leaflet [latitude, longitude].
export function toLeafletCoordinates(
  coordinates: [number, number],
): [number, number] {
  return [coordinates[1], coordinates[0]]
}

// Decide which map layer should contain a feature.
export function getFeatureLayer(feature: MapFeature): MapLayer {
  if (feature.feature_type === 'restricted_area') return 'no-go'
  if (feature.feature_type === 'stairs') return 'stairs'
  if (feature.feature_type === 'slope') return 'slopes'

  if (feature.feature_type === 'parking') {
    return feature.metadata?.parking_type === 'lime'
      ? 'lime-parking'
      : 'parking'
  }

  return 'parking'
}

// Representative [latitude, longitude] for a parking feature, used both as a
// selectable route location and as a Lime handoff point in the router.
export function getParkingPoint(feature: MapFeature): [number, number] | null {
  if (feature.geometry.type === 'Point') {
    return toLeafletCoordinates(feature.geometry.coordinates)
  }

  if (feature.geometry.type === 'Polygon') {
    const ring = feature.geometry.coordinates[0]
    if (!ring?.length) return null
    const points = ring.slice(0, -1)
    return [
      points.reduce((sum, point) => sum + point[1], 0) / points.length,
      points.reduce((sum, point) => sum + point[0], 0) / points.length,
    ]
  }

  return null
}

export function isLimeParking(feature: MapFeature): boolean {
  return feature.feature_type === 'parking' && feature.metadata?.parking_type === 'lime'
}

// Decide which symbol should represent a feature.
export function getFeatureSymbol(feature: MapFeature): MapSymbolId {
  if (feature.feature_type === 'restricted_area') {
    return 'no-go'
  }

  if (feature.feature_type === 'stairs') {
    return 'stairs'
  }

  if (feature.feature_type === 'slope') {
    return 'slope'
  }

  if (feature.metadata?.parking_type === 'lime') {
    return 'lime-parking'
  }

  return 'parking'
}

// Create the text used for a feature's accessible label and tooltip.
export function getFeatureTooltip(feature: MapFeature): string {
  return feature.description
    ? `${feature.name} · ${feature.description}`
    : feature.name
}
