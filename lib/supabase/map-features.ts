import { getSupabaseClient } from './client'
import { fetchMapFeatures, type MapFeature } from './map-features-query'

export type {
  GeoJSONLineString,
  GeoJSONMultiPolygon,
  GeoJSONPoint,
  GeoJSONPolygon,
  MapFeature,
  MapFeatureGeometry,
} from './map-features-query'

export async function getMapFeatures(): Promise<MapFeature[]> {
  const supabase = getSupabaseClient()

  if (!supabase) {
    console.warn(
      'Map features are unavailable because Supabase is not configured.',
    )
    return []
  }

  return fetchMapFeatures(supabase)
}
