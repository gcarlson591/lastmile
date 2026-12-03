import { getSupabaseClient } from './client'

export type GeoJSONPoint = {
  type: 'Point'
  coordinates: [number, number]
}

export type GeoJSONLineString = {
  type: 'LineString'
  coordinates: [number, number][]
}

export type GeoJSONPolygon = {
  type: 'Polygon'
  coordinates: [number, number][][]
}

export type MapFeatureGeometry =
  | GeoJSONPoint
  | GeoJSONLineString
  | GeoJSONPolygon

export type MapFeature = {
  id: string
  name: string
  description: string | null
  feature_type: string
  source: string
  metadata: Record<string, unknown> | null
  geometry: MapFeatureGeometry
  created_at?: string
  updated_at?: string
}


export async function getMapFeatures(): Promise<MapFeature[]> {
  const supabase = getSupabaseClient()

  if (!supabase) {
    console.warn(
      'Map features are unavailable because Supabase is not configured.',
    )
    return []
  }

  // Fetch all three sources at the same time.
  const [existingResult, stairsResult, slopesResult] =
    await Promise.all([
      supabase.from('map_features_geojson').select('*'),
      supabase.from('campus_stairs_geojson').select('*'),
      supabase.from('campus_steep_slopes_geojson').select('*'),
    ])

  // Check each result for errors.
  if (existingResult.error) {
    console.error('Error fetching existing map features:', existingResult.error)
    throw existingResult.error
  }

  if (stairsResult.error) {
    console.error('Error fetching stairs:', stairsResult.error)
    throw stairsResult.error
  }

  if (slopesResult.error) {
    console.error('Error fetching steep slopes:', slopesResult.error)
    throw slopesResult.error
  }

  // Combine all features into one array for CampusMap.
  return [
    ...(existingResult.data ?? []),
    ...(stairsResult.data ?? []),
    ...(slopesResult.data ?? []),
  ] as MapFeature[]
}

