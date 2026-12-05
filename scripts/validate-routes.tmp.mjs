import fs from 'node:fs'

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
const headers = { apikey: key, Authorization: `Bearer ${key}` }
const get = async (view) => (await fetch(`${url}/rest/v1/${view}?select=*`, { headers })).json()
const [base, stairs, slopes] = await Promise.all([
  get('map_features_geojson'),
  get('campus_stairs_geojson'),
  get('campus_steep_slopes_geojson'),
])

const R = 6371000
const k = Math.cos((47.655 * Math.PI) / 180)
const proj = ([lat, lon]) => [((lon * Math.PI) / 180) * R * k, ((lat * Math.PI) / 180) * R]
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const segDist = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const l = dx * dx + dy * dy
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0
  return { d: dist(p, [a[0] + t * dx, a[1] + t * dy]), t }
}
const inRing = (p, ring) => {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

const zones = base.filter((f) => f.feature_type === 'restricted_area').map((f) => {
  if (f.geometry.type === 'Point') return { c: proj([f.geometry.coordinates[1], f.geometry.coordinates[0]]), r: Number(f.metadata?.radius_meters ?? 50), name: f.name }
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates
  return { polys: polys.map((rings) => rings.map((ring) => ring.map(([lon, lat]) => proj([lat, lon])))), name: f.name }
})
const inZone = (p) => zones.find((z) => z.c ? dist(p, z.c) <= z.r : z.polys.some(([outer, ...holes]) => inRing(p, outer) && !holes.some((h) => inRing(p, h))))

const stairPts = stairs.flatMap((f) => f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.type === 'LineString' ? f.geometry.coordinates : [])
  .map(([lon, lat]) => proj([lat, lon]))
const slopeSegs = slopes.filter((f) => f.geometry.type === 'LineString').flatMap((f) => {
  const pts = f.geometry.coordinates.map(([lon, lat]) => proj([lat, lon]))
  return pts.slice(1).map((p, i) => [pts[i], p])
})

function samples(geometry) {
  const pts = geometry.map(proj)
  const out = []
  for (let i = 1; i < pts.length; i++) {
    const n = Math.max(1, Math.ceil(dist(pts[i - 1], pts[i])))
    for (let s = 0; s <= n; s++) {
      const t = s / n
      out.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t])
    }
  }
  return out
}
const touchesStairs = (geometry) => {
  const pts = geometry.map(proj)
  return stairPts.some((s) => pts.slice(1).some((p, i) => segDist(s, pts[i], p).d <= 1.5))
}
const followsSlope = (geometry) => {
  let run = 0
  for (const p of samples(geometry)) {
    const on = slopeSegs.some(([a, b]) => { const { d, t } = segDist(p, a, b); return d <= 1.5 && t > 0 && t < 1 })
    run = on ? run + 1 : 0
    if (run >= 8) return true
  }
  return false
}

const net = JSON.parse(fs.readFileSync('data/campus-path-network.json', 'utf8'))
let seed = 7
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
const randomNode = () => {
  const i = Math.floor(rand() * (net.nodes.length / 2))
  return [net.nodes[i * 2] / net.coordinateScale, net.nodes[i * 2 + 1] / net.coordinateScale]
}
const inCampus = ([lat, lon]) => lat > 47.648 && lat < 47.662 && lon > -122.315 && lon < -122.296
const pair = () => {
  for (;;) {
    const a = randomNode(), b = randomNode()
    if (inCampus(a) && inCampus(b) && dist(proj(a), proj(b)) > 300) return [a, b]
  }
}

const call = async (body) => (await fetch('http://localhost:3000/api/route', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})).json()

const stats = { stairsOffTouch: 0, stairsOnTouch: 0, slopeOffFollow: 0, slopeOnFollow: 0, limeOk: 0, limeNoGo: 0, limeStairs: 0, limeWalkStairs: 0, fails: {} }
const N = Number(process.argv[2] ?? 40)
const t0 = Date.now()
for (let i = 0; i < N; i++) {
  const [start, destination] = pair()
  const off = await call({ mode: 'walking', start, destination, avoidStairs: false, avoidSlopes: false })
  const on = await call({ mode: 'walking', start, destination, avoidStairs: true, avoidSlopes: true })
  const lime = await call({ mode: 'lime-device', start, destination, avoidStairs: true, avoidSlopes: true })
  for (const [label, r] of [['off', off], ['on', on], ['lime', lime]]) if (!r.ok) stats.fails[`${label}:${r.reason}`] = (stats.fails[`${label}:${r.reason}`] ?? 0) + 1
  if (off.ok) {
    if (touchesStairs(off.segments[0].geometry)) stats.stairsOffTouch++
    if (followsSlope(off.segments[0].geometry)) stats.slopeOffFollow++
  }
  if (on.ok) {
    if (touchesStairs(on.segments[0].geometry)) { stats.stairsOnTouch++; console.log('stairs violation', JSON.stringify({ start, destination })) }
    if (followsSlope(on.segments[0].geometry)) { stats.slopeOnFollow++; console.log('slope violation', JSON.stringify({ start, destination })) }
  }
  if (lime.ok) {
    stats.limeOk++
    const ride = lime.segments.find((s) => s.mode === 'lime-device')
    const hit = samples(ride.geometry).map(inZone).find(Boolean)
    if (hit) { stats.limeNoGo++; console.log('no-go violation', hit.name, JSON.stringify({ start, destination })) }
    if (touchesStairs(ride.geometry)) stats.limeStairs++
    for (const s of lime.segments.filter((s) => s.mode === 'walking')) if (touchesStairs(s.geometry)) stats.limeWalkStairs++
  }
}
console.log(`features: ${zones.length} no-go, ${stairPts.length} stair points, ${slopeSegs.length} slope segments`)
console.log(`${N} pairs (${N * 3} requests) in ${((Date.now() - t0) / 1000).toFixed(1)}s`, stats)
