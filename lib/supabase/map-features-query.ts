import type { SupabaseClient } from '@supabase/supabase-js'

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

export type GeoJSONMultiPolygon = {
  type: 'MultiPolygon'
  coordinates: [number, number][][][]
}

export type MapFeatureGeometry =
  | GeoJSONPoint
  | GeoJSONLineString
  | GeoJSONPolygon
  | GeoJSONMultiPolygon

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

// Shared by the browser map and the server-side routing engine so both read
// the same stairs, slopes, parking, and Lime no-go-zone records.
export async function fetchMapFeatures(supabase: SupabaseClient): Promise<MapFeature[]> {
  const [existingResult, stairsResult, slopesResult] = await Promise.all([
    supabase.from('map_features_geojson').select('*'),
    supabase.from('campus_stairs_geojson').select('*'),
    supabase.from('campus_steep_slopes_geojson').select('*'),
  ])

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

  return [
    ...(existingResult.data ?? []),
    ...(stairsResult.data ?? []),
    ...(slopesResult.data ?? []),
  ] as MapFeature[]
}
