import { NextResponse } from 'next/server'
import { planRoute, type RoutePlanRequest } from '@/lib/routing/engine'
import { buildRestrictionData, type RestrictionData } from '@/lib/routing/restrictions'
import type { LatLng } from '@/lib/routing/geo'
import { fetchMapFeatures } from '@/lib/supabase/map-features-query'
import { getServerSupabaseClient } from '@/lib/supabase/server'

const FEATURE_CACHE_MS = 5 * 60 * 1000
const CAMPUS_BOUNDS = { south: 47.64, north: 47.675, west: -122.33, east: -122.275 }

let cachedRestrictions: { data: RestrictionData; loadedAt: number } | null = null

async function loadRestrictions(): Promise<RestrictionData> {
  if (cachedRestrictions && Date.now() - cachedRestrictions.loadedAt < FEATURE_CACHE_MS) {
    return cachedRestrictions.data
  }
  const supabase = getServerSupabaseClient()
  if (!supabase) throw new Error('Supabase is not configured.')
  const data = buildRestrictionData(await fetchMapFeatures(supabase))
  cachedRestrictions = { data, loadedAt: Date.now() }
  return data
}

function parseCoordinates(value: unknown): LatLng | null {
  if (!Array.isArray(value) || value.length !== 2) return null
  const [lat, lon] = value
  if (typeof lat !== 'number' || typeof lon !== 'number') return null
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (lat < CAMPUS_BOUNDS.south || lat > CAMPUS_BOUNDS.north) return null
  if (lon < CAMPUS_BOUNDS.west || lon > CAMPUS_BOUNDS.east) return null
  return [lat, lon]
}

function parseRequest(body: unknown): RoutePlanRequest | null {
  if (!body || typeof body !== 'object') return null
  const input = body as Record<string, unknown>
  const start = parseCoordinates(input.start)
  const destination = parseCoordinates(input.destination)
  if (!start || !destination) return null
  if (input.mode !== 'walking' && input.mode !== 'lime-device') return null
  return {
    mode: input.mode,
    start,
    destination,
    avoidStairs: input.avoidStairs === true,
    avoidSlopes: input.avoidSlopes === true,
  }
}

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    body = null
  }

  const routeRequest = parseRequest(body)
  if (!routeRequest) {
    return NextResponse.json(
      { ok: false, reason: 'invalid-request', message: 'Choose a start and destination on campus.' },
      { status: 400 },
    )
  }

  let restrictions: RestrictionData
  try {
    restrictions = await loadRestrictions()
  } catch (error) {
    console.error('Failed to load routing restrictions:', error)
    return NextResponse.json(
      {
        ok: false,
        reason: 'restrictions-unavailable',
        message:
          'Accessibility data could not be loaded, so a route that respects stairs, slopes, and no-go zones cannot be guaranteed. Please try again.',
      },
      { status: 503 },
    )
  }

  return NextResponse.json(planRoute(restrictions, routeRequest))
}
