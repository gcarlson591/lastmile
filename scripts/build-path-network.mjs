// Builds data/campus-path-network.json, the pedestrian and bike path graph
// used by the routing engine. Path geometry comes from OpenStreetMap; the
// accessibility restrictions (stairs, slopes, Lime no-go zones) are NOT baked
// in here. They are applied at request time from the Supabase map features.
//
// Usage:
//   node scripts/build-path-network.mjs            # fetch from Overpass
//   node scripts/build-path-network.mjs osm.json   # reuse a saved Overpass response

import fs from 'node:fs/promises'
import path from 'node:path'

// UW Seattle campus extent (buildings + mapped features) padded by ~250 m.
const BBOX = { south: 47.645, west: -122.325, north: 47.67, east: -122.282 }

const OVERPASS_ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
]

const EXCLUDED_HIGHWAYS = new Set([
  'motorway', 'motorway_link', 'trunk', 'trunk_link', 'construction', 'proposed',
  'planned', 'platform', 'bus_stop', 'busway', 'elevator', 'corridor', 'raceway',
  'abandoned', 'razed', 'bus_guideway', 'escape', 'rest_area', 'services',
])
const BUSY_ROADS = new Set(['primary', 'primary_link', 'secondary', 'secondary_link'])
const PEDESTRIAN_WAYS = new Set(['footway', 'pedestrian', 'steps'])
const ALLOWED_VALUES = new Set(['yes', 'designated', 'permissive', 'destination'])
const DENIED_ACCESS = new Set(['no', 'private'])

export const FLAG_WALK = 1
export const FLAG_BIKE = 2
export const FLAG_STEPS = 4
export const FLAG_BUSY_ROAD = 8
export const FLAG_BIKE_ON_FOOTWAY = 16

function classifyWay(tags) {
  const highway = tags.highway
  if (!highway || EXCLUDED_HIGHWAYS.has(highway)) return 0

  const accessDenied = DENIED_ACCESS.has(tags.access)
  const steps = highway === 'steps'

  const walk =
    tags.foot !== 'no' && (!accessDenied || ALLOWED_VALUES.has(tags.foot))

  const bike =
    !steps &&
    tags.bicycle !== 'no' &&
    tags.bicycle !== 'dismount' &&
    tags.bicycle !== 'use_sidepath' &&
    (!accessDenied || ALLOWED_VALUES.has(tags.bicycle))

  let flags = 0
  if (walk) flags |= FLAG_WALK
  if (bike) flags |= FLAG_BIKE
  if (steps) flags |= FLAG_STEPS
  if (BUSY_ROADS.has(highway)) flags |= FLAG_BUSY_ROAD
  if (bike && PEDESTRIAN_WAYS.has(highway) && !ALLOWED_VALUES.has(tags.bicycle)) {
    flags |= FLAG_BIKE_ON_FOOTWAY
  }
  return flags
}

async function fetchOverpass() {
  const query = `[out:json][timeout:120];way["highway"](${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east});out body geom qt;`
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      console.log(`Fetching path network from ${endpoint}`)
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'lastmile-campus-router/1.0',
        },
        body: new URLSearchParams({ data: query }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    } catch (error) {
      console.warn(`  failed: ${error.message}`)
    }
  }
  throw new Error('All Overpass endpoints failed.')
}

async function main() {
  const inputPath = process.argv[2]
  const osm = inputPath
    ? JSON.parse(await fs.readFile(inputPath, 'utf8'))
    : await fetchOverpass()

  const nodeIndex = new Map()
  const nodes = []
  const ways = []

  for (const element of osm.elements) {
    if (element.type !== 'way' || !element.geometry) continue
    const flags = classifyWay(element.tags ?? {})
    if (!(flags & (FLAG_WALK | FLAG_BIKE))) continue

    const indices = element.nodes.map((osmNodeId, position) => {
      let index = nodeIndex.get(osmNodeId)
      if (index === undefined) {
        const { lat, lon } = element.geometry[position]
        index = nodes.length / 2
        nodes.push(Math.round(lat * 1e6), Math.round(lon * 1e6))
        nodeIndex.set(osmNodeId, index)
      }
      return index
    })

    if (indices.length >= 2) ways.push([flags, ...indices])
  }

  const network = {
    version: 1,
    attribution: '© OpenStreetMap contributors (ODbL)',
    generatedAt: new Date().toISOString(),
    osmTimestamp: osm.osm3s?.timestamp_osm_base ?? null,
    bbox: BBOX,
    coordinateScale: 1e6,
    nodes,
    ways,
  }

  const outputPath = path.join(process.cwd(), 'data', 'campus-path-network.json')
  await fs.mkdir(path.dirname(outputPath), { recursive: true })
  await fs.writeFile(outputPath, JSON.stringify(network))
  const { size } = await fs.stat(outputPath)
  console.log(
    `Wrote ${outputPath}: ${nodes.length / 2} nodes, ${ways.length} ways, ${(size / 1024).toFixed(0)} KB`,
  )
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
