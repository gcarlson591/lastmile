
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
