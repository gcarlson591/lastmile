const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
const stairs = await (await fetch(`${url}/rest/v1/campus_stairs_geojson?select=*`, { headers: { apikey: key, Authorization: `Bearer ${key}` } })).json()
const types = {}; for (const f of stairs) types[f.geometry.type] = (types[f.geometry.type] ?? 0) + 1
console.log('stairs features', stairs.length, types, 'sample metadata', JSON.stringify(stairs[0].metadata), stairs[0].geometry.coordinates.length)
const R = 6371000, k = Math.cos(47.655 * Math.PI / 180)
const proj = ([lat, lon]) => [lon * Math.PI / 180 * R * k, lat * Math.PI / 180 * R]
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const segDist = (p, a, b) => { const dx = b[0]-a[0], dy = b[1]-a[1], l = dx*dx+dy*dy; const t = l ? Math.max(0, Math.min(1, ((p[0]-a[0])*dx+(p[1]-a[1])*dy)/l)) : 0; return { d: dist(p, [a[0]+t*dx, a[1]+t*dy]), t } }
const lines = stairs.map(f => ({ name: f.name, id: f.id, pts: (f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates).map(([lo, la]) => proj([la, lo])) }))
const cases = [[[47.659755,-122.309428],[47.649047,-122.308395]],[[47.653273,-122.30298],[47.651671,-122.308605]],[[47.655405,-122.309119],[47.651379,-122.308644]]]
for (const [start, destination] of cases) {
  const r = await (await fetch('http://localhost:3000/api/route', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'walking', start, destination, avoidStairs: true, avoidSlopes: true }) })).json()
  const pts = r.segments[0].geometry.map(proj)
  for (const line of lines) {
    const hits = line.pts.map((s, si) => ({ si, d: Math.min(...pts.slice(1).map((p, i) => segDist(s, pts[i], p).d)) })).filter(h => h.d <= 1.5)
    if (!hits.length) continue
    // how many route samples run along the stair line interior
    let along = 0
    for (let i = 1; i < pts.length; i++) { const n = Math.max(1, Math.ceil(dist(pts[i-1], pts[i]))); for (let s = 0; s <= n; s++) { const t = s/n; const p = [pts[i-1][0]+(pts[i][0]-pts[i-1][0])*t, pts[i-1][1]+(pts[i][1]-pts[i-1][1])*t]; if (line.pts.slice(1).some((q, j) => { const x = segDist(p, line.pts[j], q); return x.d <= 1.5 && x.t > 0.05 && x.t < 0.95 })) along++ } }
    console.log(line.name, 'pts', line.pts.length, 'len', line.pts.slice(1).reduce((a, p, i) => a + dist(line.pts[i], p), 0).toFixed(1), 'hitIdx', hits.map(h => `${h.si}:${h.d.toFixed(2)}`).join(','), 'metresAlong', along)
  }
}
