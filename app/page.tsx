'use client'

import { useEffect, useRef, useState } from 'react'
import useSWR from 'swr'
import { Bike, Crosshair, Filter, Footprints, Heart, Menu, Navigation, Map as MapIcon, Home as HomeIcon, X, Pencil } from 'lucide-react'
import { CampusMap } from '@/components/campus-map'
import { MapLegend } from '@/components/map-legend'
import { getMapFeatures, type MapFeature } from '@/lib/supabase/map-features'
import {
  getCampusBuildings,
  type Building,
} from '@/lib/supabase/campus-buildings'

type Layer = 'no-go' | 'lime-parking' | 'stairs' | 'slopes' | 'parking'
type MapAction = { type: 'zoom-in' | 'zoom-out' | 'locate'; id: number }
type RouteMode = 'walking' | 'lime-device'
type RouteLocation = Building & { locationType?: 'lime-parking' | 'parking' }
type RouteSegment = { mode: RouteMode; geometry: [number, number][]; distanceMeters?: number; durationSeconds?: number }
type Route = { id: string; name: string; mode: RouteMode; layers: Layer[]; accessibleOnly: boolean; saved: boolean; openedAt: number; start?: RouteLocation; destination?: RouteLocation; geometry?: [number, number][]; segments?: RouteSegment[]; limeParking?: RouteLocation }
const ROUTES_STORAGE_KEY = 'lastmile-routes-v1'

const filters: {
  id: Layer
  label: string
  description: string
  tone: string
}[] = [
  {
    id: 'no-go',
    label: 'Lime no-go zones',
    description: "Show zones where Lime bikes and scooters won't work and cannot be parked in",
    tone: 'coral',
  },
  {
    id: 'lime-parking',
    label: 'Lime parking areas',
    description: 'Show zones where Lime bikes and scooters can be parked',
    tone: 'green',
  },
  {
    id: 'stairs',
    label: 'Stairs',
    description: 'Show staircases and their recorded step counts',
    tone: 'amber',
  },
  {
    id: 'slopes',
    label: 'Slopes',
    description: 'Show steep pathways and their recorded inclines',
    tone: 'purple',
  },
  {
    id: 'parking',
    label: 'Parking areas',
    description: 'Show car parking areas',
    tone: 'blue',
  },
]

function routeName(layers: Layer[], accessibleOnly: boolean) {
  if (accessibleOnly) return 'Accessible campus route'
  const selected = filters.filter((filter) => layers.includes(filter.id)).map((filter) => filter.label)
  return selected.length ? `${selected[0]} route` : 'Campus route'
}

export default function Page() {
  const [mapFeatures, setMapFeatures] = useState<MapFeature[]>([])
  const [activeTab, setActiveTab] = useState('Home')
  const [activeLayers, setActiveLayers] = useState<Layer[]>([])
  const [showFilters, setShowFilters] = useState(false)
  const filterButtonRef = useRef<HTMLButtonElement>(null)
  const closeFilters = () => {
    setShowFilters(false)
    filterButtonRef.current?.focus()
  }
  const [accessibleOnly, setAccessibleOnly] = useState(false)
  const [mapAction, setMapAction] = useState<MapAction | undefined>()
  const [locationError, setLocationError] = useState<string | null>(null)
  const [routes, setRoutes] = useState<Route[]>([])
  const [routesLoaded, setRoutesLoaded] = useState(false)
  const [activeRoute, setActiveRoute] = useState<Route | null>(null)
  const [routeStart, setRouteStart] = useState('')
  const [routeDestination, setRouteDestination] = useState('')
  const [routeMode, setRouteMode] = useState<RouteMode>('walking')
  const [routeError, setRouteError] = useState('')
  const [startSuggestionsOpen, setStartSuggestionsOpen] = useState(false)
  const [destinationSuggestionsOpen, setDestinationSuggestionsOpen] = useState(false)
  const [startHighlight, setStartHighlight] = useState(-1)
  const [destinationHighlight, setDestinationHighlight] = useState(-1)
  const [desktopPanelsOpen, setDesktopPanelsOpen] = useState(true)

  useEffect(() => {
    const desktopQuery = window.matchMedia('(min-width: 760px)')
    const updateDesktopPanels = () => setDesktopPanelsOpen(desktopQuery.matches)

    updateDesktopPanels()
    desktopQuery.addEventListener('change', updateDesktopPanels)
    return () => desktopQuery.removeEventListener('change', updateDesktopPanels)
  }, [])

  const {
    data: campusBuildings = [],
    error: buildingsError,
  } = useSWR('campus-buildings', getCampusBuildings, {
    revalidateOnFocus: false,
  })

  const parkingLocations: RouteLocation[] = mapFeatures.flatMap((feature) => {
    if (feature.feature_type !== 'parking') return []
    const lime = feature.metadata?.parking_type === 'lime'
    let coordinates: [number, number]
    if (feature.geometry.type === 'Point') {
      coordinates = [feature.geometry.coordinates[1], feature.geometry.coordinates[0]]
    } else if (feature.geometry.type === 'Polygon') {
      const ring = feature.geometry.coordinates[0]
      if (!ring?.length) return []
      const points = ring.slice(0, -1)
      coordinates = [
        points.reduce((sum, point) => sum + point[1], 0) / points.length,
        points.reduce((sum, point) => sum + point[0], 0) / points.length,
      ]
    } else return []
    return [{
      id: feature.id,
      name: feature.name,
      address: feature.description,
      site: null,
      coordinates,
      geometry: { type: 'MultiPolygon', coordinates: [] },
      locationType: lime ? 'lime-parking' : 'parking',
    }]
  })
  const locations: RouteLocation[] = [...campusBuildings, ...parkingLocations]
  const matchingLocations = (value: string) => value.trim()
    ? locations.filter((location) => location.name.toLowerCase().includes(value.trim().toLowerCase()))
    : []
  const handleSuggestionKeyDown = (event: React.KeyboardEvent<HTMLInputElement>, suggestions: RouteLocation[], highlight: number, setHighlight: (index: number) => void, select: (location: RouteLocation) => void, close: () => void) => {
    if (event.key === 'ArrowDown' && suggestions.length) {
      event.preventDefault()
      setHighlight((highlight + 1) % suggestions.length)
    } else if (event.key === 'ArrowUp' && suggestions.length) {
      event.preventDefault()
      setHighlight((highlight - 1 + suggestions.length) % suggestions.length)
    } else if (event.key === 'Enter' && suggestions.length && (event.currentTarget.getAttribute('aria-expanded') === 'true')) {
      event.preventDefault()
      select(suggestions[highlight] ?? suggestions[0])
    } else if (event.key === 'Escape') {
      close()
    }
  }

  useEffect(() => {
    async function loadFeatures() {
      try {
        const features = await getMapFeatures()
        setMapFeatures(features)
      } catch (error) {
        console.error('Could not load features:', error)
      }
    }

    loadFeatures()
  }, [])

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(ROUTES_STORAGE_KEY)
      if (stored) setRoutes(JSON.parse(stored) as Route[])
    } catch {
      setRoutes([])
    } finally {
      setRoutesLoaded(true)
    }
  }, [])

  useEffect(() => {
    if (routesLoaded) window.localStorage.setItem(ROUTES_STORAGE_KEY, JSON.stringify(routes))
  }, [routes, routesLoaded])

  const triggerMap = (type: MapAction['type']) => setMapAction({ type, id: Date.now() })
  const toggleLayer = (layer: Layer) => setActiveLayers((current) => current.includes(layer) ? current.filter((item) => item !== layer) : [...current, layer])
  const addRecent = (route: Route) => setRoutes((current) => [route, ...current.filter((item) => item.id !== route.id)].slice(0, 20))
  const routeKey = (route: Route) => route.start && route.destination
    ? `${route.start.name.toLowerCase()}|${route.destination.name.toLowerCase()}|${route.mode ?? 'walking'}|${[...route.layers].sort().join(',')}|${route.accessibleOnly}`
    : `${route.name.toLowerCase()}|${route.mode ?? 'walking'}|${[...route.layers].sort().join(',')}|${route.accessibleOnly}`
  const isAlreadySaved = Boolean(activeRoute && routes.some((route) => route.saved && routeKey(route) === routeKey(activeRoute)))
  const saveCurrentRoute = () => {
    if (!activeRoute || isAlreadySaved) return
    const route: Route = { ...activeRoute, id: crypto.randomUUID(), saved: true, openedAt: Date.now() }
    setRoutes((current) => [route, ...current])
    setActiveRoute(route)
  }
  const clearCurrentRoute = () => {
    setActiveRoute(null)
    setRouteStart('')
    setRouteDestination('')
    setRouteMode('walking')
    setAccessibleOnly(false)
    setRouteError('')
    setStartSuggestionsOpen(false)
    setDestinationSuggestionsOpen(false)
    setStartHighlight(-1)
    setDestinationHighlight(-1)
  }
  const generateRoute = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (buildingsError || campusBuildings.length === 0) {
      setRouteError(buildingsError ? 'Could not load UW buildings. Please refresh and try again.' : 'UW buildings are still loading. Please try again shortly.')
      return
    }
    const start = locations.find((location) => location.name.toLowerCase() === routeStart.trim().toLowerCase())
    const destination = locations.find((location) => location.name.toLowerCase() === routeDestination.trim().toLowerCase())
    if (!start || !destination) {
      setRouteError('Choose a starting point and destination from the suggestions.')
      return
    }
    if (start.id === destination.id) {
      setRouteError('Choose two different locations to create a route.')
      return
    }

    const requestRoute = async (from: RouteLocation, to: RouteLocation, mode: RouteMode) => {
      const coordinates = `${from.coordinates[1]},${from.coordinates[0]};${to.coordinates[1]},${to.coordinates[0]}`
      const profile = mode === 'walking' ? 'routed-foot' : 'routed-bike'
      const response = await fetch(`https://routing.openstreetmap.de/${profile}/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false`)
      const result = await response.json() as { code?: string; routes?: { distance?: number; duration?: number; geometry?: { coordinates: [number, number][] } }[] }
      const first = result.routes?.[0]
      const geometry = first?.geometry?.coordinates.map(([longitude, latitude]) => [latitude, longitude] as [number, number])
      if (!response.ok || result.code !== 'Ok' || !first || !geometry?.length) throw new Error('No mapped path was returned.')
      const distance = first.distance ?? Number.POSITIVE_INFINITY
      const speedMetersPerSecond = mode === 'walking' ? 1.35 : 4.17
      return { geometry, distance, duration: first.duration ?? distance / speedMetersPerSecond }
    }
    const distanceBetweenCoordinates = (a: [number, number], b: [number, number]) => {
      const radians = (value: number) => value * Math.PI / 180
      const [lat1, lon1] = a
      const [lat2, lon2] = b
      const dLat = radians(lat2 - lat1)
      const dLon = radians(lon2 - lon1)
      const value = Math.sin(dLat / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLon / 2) ** 2
      return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value))
    }
    const inRestrictedArea = (coordinates: [number, number]) => mapFeatures.some((feature) => {
      if (feature.feature_type !== 'restricted_area') return false
      if (feature.geometry.type === 'Point' && feature.metadata?.shape === 'circle') {
        const center: [number, number] = [feature.geometry.coordinates[1], feature.geometry.coordinates[0]]
        const radius = Number(feature.metadata.radius_meters ?? 140)
        return distanceBetweenCoordinates(coordinates, center) <= radius
      }
      if (feature.geometry.type !== 'Polygon') return false
      const [lat, lon] = coordinates
      const ring = feature.geometry.coordinates[0]
      let inside = false
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]
        const [xj, yj] = ring[j]
        if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
      }
      return inside
    })
    const crossesRestrictedArea = (path: [number, number][]) => path.some((point, index) => {
      if (inRestrictedArea(point)) return true
      const previous = path[index - 1]
      if (!previous) return false
      const segmentLength = distanceBetweenCoordinates(previous, point)
      const samples = Math.ceil(segmentLength / 10)
      return Array.from({ length: Math.max(0, samples - 1) }, (_, sample) => {
        const fraction = (sample + 1) / samples
        return inRestrictedArea([
          previous[0] + (point[0] - previous[0]) * fraction,
          previous[1] + (point[1] - previous[1]) * fraction,
        ])
      }).some(Boolean)
    })
    const haversine = (a: RouteLocation, b: RouteLocation) => {
      const radians = (value: number) => value * Math.PI / 180
      const [lat1, lon1] = a.coordinates
      const [lat2, lon2] = b.coordinates
      const dLat = radians(lat2 - lat1)
      const dLon = radians(lon2 - lon1)
      const value = Math.sin(dLat / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLon / 2) ** 2
      return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value))
    }

    setRouteError(`Finding a ${routeMode === 'walking' ? 'walking' : 'Lime device'} route on mapped campus paths…`)
    try {
      let geometry: [number, number][]
      let segments: RouteSegment[] | undefined
      let limeParking: RouteLocation | undefined
      if (routeMode === 'lime-device' && destination.locationType !== 'lime-parking') {
        const candidates = parkingLocations.filter((location) => location.locationType === 'lime-parking' && !inRestrictedArea(location.coordinates))
          .sort((a, b) => (haversine(start, a) + haversine(a, destination)) - (haversine(start, b) + haversine(b, destination)))
          .slice(0, 6)
        const routes = await Promise.all(candidates.map(async (parking) => {
          try {
            const [device, walk] = await Promise.all([requestRoute(start, parking, 'lime-device'), requestRoute(parking, destination, 'walking')])
            if (crossesRestrictedArea(device.geometry)) return null
            return { parking, device, walk, total: device.distance + walk.distance }
          } catch { return null }
        }))
        const selected = routes.filter((route): route is NonNullable<typeof route> => route !== null).sort((a, b) => a.total - b.total)[0]
        if (!selected) throw new Error('No suitable Lime parking handoff with valid routes was found.')
        limeParking = selected.parking
        geometry = [...selected.device.geometry, ...selected.walk.geometry.slice(1)]
        segments = [
          { mode: 'lime-device', geometry: selected.device.geometry, distanceMeters: selected.device.distance, durationSeconds: selected.device.duration },
          { mode: 'walking', geometry: selected.walk.geometry, distanceMeters: selected.walk.distance, durationSeconds: selected.walk.duration },
        ]
      } else {
        const direct = await requestRoute(start, destination, routeMode)
        geometry = direct.geometry
        segments = [{ mode: routeMode, geometry, distanceMeters: direct.distance, durationSeconds: direct.duration }]
      }
      const route: Route = { id: crypto.randomUUID(), name: `${start.name} to ${destination.name}`, mode: routeMode, layers: [...activeLayers], accessibleOnly, saved: false, openedAt: Date.now(), start, destination, geometry, segments, limeParking }
      setRouteError('')
      setActiveRoute(route)
    } catch (error) {
      setRouteError(error instanceof Error && error.message.includes('handoff')
        ? 'No suitable Lime parking area with a valid device and walking path was found. Try a nearby destination or walking mode.'
        : 'Could not find a mapped route right now. Please try again later.')
    }
  }
  const openRoute = (route: Route) => {
    const restoredStart = route.start && locations.find((location) => location.id === route.start?.id && location.name === route.start.name)
    const restoredDestination = route.destination && locations.find((location) => location.id === route.destination?.id && location.name === route.destination.name)
    setActiveLayers(route.layers)
    setAccessibleOnly(route.accessibleOnly)
    setActiveRoute(route)
    setRouteStart(restoredStart?.name ?? '')
    setRouteDestination(restoredDestination?.name ?? '')
    setRouteMode(route.mode ?? 'walking')
    setRouteError('')
    setStartSuggestionsOpen(false)
    setDestinationSuggestionsOpen(false)
    setStartHighlight(-1)
    setDestinationHighlight(-1)
    setActiveTab('Home')
    setShowFilters(false)
    setLocationError(null)
    addRecent({ ...route, openedAt: Date.now() })
  }
  const toggleSaved = (route: Route) => setRoutes((current) => current.map((item) => item.id === route.id ? { ...item, saved: !item.saved } : item))
  const renameRoute = (route: Route, name: string) => setRoutes((current) => current.map((item) => item.id === route.id ? { ...item, name } : item))
  const deleteRoute = (route: Route) => {
    if (window.confirm(`Delete “${route.name}” from your route library?`)) {
      setRoutes((current) => current.filter((item) => item.id !== route.id))
    }
  }
  const savedRoutes = routes.filter((route) => route.saved)
  const recentRoutes = [...routes].sort((a, b) => b.openedAt - a.openedAt).slice(0, 8)

  return (
    <main className="prototype-shell">
      <header className="prototype-header">
        <h1 className="mobile-brand">Last Mile Navigator</h1>
        <nav className="prototype-nav" aria-label="Primary navigation">
          {[
            { label: 'Home', icon: HomeIcon },
            { label: 'Routes', icon: MapIcon },
          ].map(({ label, icon: Icon }) => (
            <button key={label} className={activeTab === label ? 'nav-pill active' : 'nav-pill'} onClick={() => setActiveTab(label)} aria-current={activeTab === label ? 'page' : undefined}>
              <Icon aria-hidden="true" /> {label}
            </button>
          ))}
        </nav>
        <div className="prototype-map-controls">
          <button ref={filterButtonRef} className="filter-pill" onClick={() => setShowFilters((current) => !current)} aria-expanded={showFilters} aria-controls="map-filter-panel"><Filter aria-hidden="true" /> Filter{activeLayers.length > 0 ? ` · ${activeLayers.length}` : ''}</button>
        </div>
        <section id="map-filter-panel" className="prototype-filter-panel" aria-label="Map filters" hidden={!showFilters} onKeyDown={(event) => { if (event.key === 'Escape') closeFilters() }}>
          <div className="filter-panel-heading"><div><h2>MAP FILTERS</h2></div><button className="close-filter" onClick={closeFilters} aria-label="Close filters"><X /></button></div>
          <p className="filter-help">Toggle layers to highlight accessibility details on the map.</p>
          {filters.map((filter) => <button key={filter.id} className={activeLayers.includes(filter.id) ? `filter-option active ${filter.tone}` : `filter-option ${filter.tone}`} onClick={() => toggleLayer(filter.id)} aria-pressed={activeLayers.includes(filter.id)}><span className={`filter-swatch ${filter.tone}`} /><span className="filter-copy"><span className="filter-label">{filter.label}</span><span className="filter-description">{filter.description}</span></span><span className={activeLayers.includes(filter.id) ? 'filter-check checked' : 'filter-check'} aria-hidden="true">{activeLayers.includes(filter.id) ? '✓' : ''}</span></button>)}
        </section>
        <button className="mobile-icon-button" aria-label="Open menu"><Menu /></button>
      </header>

      <aside className="prototype-sidebar">
        <section className={`prototype-intro ${activeTab === 'Routes' ? 'routes-intro' : ''}`}>
          <h1>Last Mile Navigator</h1>
          {activeTab === 'Routes' ? <p>Your saved and recent campus routes</p> : <p className="intro-subtitle">Find the best accessible routes across campus</p>}
          {activeTab !== 'Routes' && (
            <>
              <details className="create-route-disclosure" open={desktopPanelsOpen}>
                <summary>Create route</summary>
              <form className="create-route-form" onSubmit={generateRoute} aria-label="Create a campus route">
                <div className="route-form-heading"><h2>Create route</h2><select id="route-mode" aria-label="Route type" value={routeMode} onChange={(event) => setRouteMode(event.target.value as RouteMode)}><option value="walking">Walking</option><option value="lime-device">Lime device</option></select></div>
                <label htmlFor="route-start">Starting location</label>
                <div className="route-location-field">
                  <input id="route-start" name="start" autoComplete="off" role="combobox" aria-autocomplete="list" aria-expanded={startSuggestionsOpen && matchingLocations(routeStart).length > 0} aria-controls="route-start-options" aria-activedescendant={startSuggestionsOpen && matchingLocations(routeStart)[startHighlight] ? `start-option-${startHighlight}` : undefined} value={routeStart} onKeyDown={(event) => handleSuggestionKeyDown(event, matchingLocations(routeStart), startHighlight, setStartHighlight, (location) => { setRouteStart(location.name); setStartSuggestionsOpen(false) }, () => setStartSuggestionsOpen(false))} onFocus={() => setStartSuggestionsOpen(true)} onBlur={() => setStartSuggestionsOpen(false)} onChange={(event) => { setRouteStart(event.target.value); setStartHighlight(-1); setStartSuggestionsOpen(true) }} placeholder="Choose a building or parking area" required />
                  {startSuggestionsOpen && matchingLocations(routeStart).length > 0 && <ul className="route-autocomplete" id="route-start-options" role="listbox">{matchingLocations(routeStart).map((location, index) => <li key={location.id}><button id={`start-option-${index}`} type="button" role="option" aria-selected={index === startHighlight} className={index === startHighlight ? 'highlighted' : undefined} tabIndex={-1} onMouseEnter={() => setStartHighlight(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => { setRouteStart(location.name); setStartSuggestionsOpen(false) }}><span>{location.name}</span>{location.locationType && <small>{location.locationType === 'lime-parking' ? 'Lime parking area' : 'Car parking area'}</small>}</button></li>)}</ul>}
                </div>
                <label htmlFor="route-destination">Destination</label>
                <div className="route-location-field">
                  <input id="route-destination" name="destination" autoComplete="off" role="combobox" aria-autocomplete="list" aria-expanded={destinationSuggestionsOpen && matchingLocations(routeDestination).length > 0} aria-controls="route-destination-options" aria-activedescendant={destinationSuggestionsOpen && matchingLocations(routeDestination)[destinationHighlight] ? `destination-option-${destinationHighlight}` : undefined} value={routeDestination} onKeyDown={(event) => handleSuggestionKeyDown(event, matchingLocations(routeDestination), destinationHighlight, setDestinationHighlight, (location) => { setRouteDestination(location.name); setDestinationSuggestionsOpen(false) }, () => setDestinationSuggestionsOpen(false))} onFocus={() => setDestinationSuggestionsOpen(true)} onBlur={() => setDestinationSuggestionsOpen(false)} onChange={(event) => { setRouteDestination(event.target.value); setDestinationHighlight(-1); setDestinationSuggestionsOpen(true) }} placeholder="Choose a building or parking area" required />
                  {destinationSuggestionsOpen && matchingLocations(routeDestination).length > 0 && <ul className="route-autocomplete" id="route-destination-options" role="listbox">{matchingLocations(routeDestination).map((location, index) => <li key={location.id}><button id={`destination-option-${index}`} type="button" role="option" aria-selected={index === destinationHighlight} className={index === destinationHighlight ? 'highlighted' : undefined} tabIndex={-1} onMouseEnter={() => setDestinationHighlight(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => { setRouteDestination(location.name); setDestinationSuggestionsOpen(false) }}><span>{location.name}</span>{location.locationType && <small>{location.locationType === 'lime-parking' ? 'Lime parking area' : 'Car parking area'}</small>}</button></li>)}</ul>}
                </div>
                {routeError && <p className="route-form-error" role="alert">{routeError}</p>}
                <button type="submit" className="create-route-submit">Generate route</button>
              </form>
              {activeRoute && <RouteEstimate route={activeRoute} />}
              <button className="route-preview mobile-save-route" onClick={saveCurrentRoute} disabled={!activeRoute || isAlreadySaved}><span className="route-icon"><Navigation /></span><span><strong>{isAlreadySaved ? 'Route already saved' : activeRoute ? 'Save this route' : 'Create a route to save'}</strong><small>{activeRoute ? `${activeRoute.name} · ${activeRoute.mode === 'lime-device' ? 'Lime device' : 'Walking'} · ` : ''}{activeLayers.length + (accessibleOnly ? 1 : 0)} route filters · saved on this device</small></span><Heart aria-hidden="true" /></button>
                <button className="filter-pill route-clear-panel mobile-route-clear" type="button" onClick={clearCurrentRoute}><X aria-hidden="true" />Clear route</button>
              </details>
              <details className="save-route-disclosure desktop-save-route" open={desktopPanelsOpen}>
                <summary>Save route</summary>
                  <div className="save-route-content">
                  <button className="route-preview" onClick={saveCurrentRoute} disabled={!activeRoute || isAlreadySaved}><span className="route-icon"><Navigation /></span><span><strong>{isAlreadySaved ? 'Route already saved' : activeRoute ? 'Save this route' : 'Create a route to save'}</strong><small>{activeRoute ? `${activeRoute.name} · ${activeRoute.mode === 'lime-device' ? 'Lime device' : 'Walking'} · ` : ''}{activeLayers.length + (accessibleOnly ? 1 : 0)} route filters · saved on this device</small></span><Heart aria-hidden="true" /></button>
                </div>
              </details>
              <button className="filter-pill route-clear-panel desktop-route-clear" type="button" onClick={clearCurrentRoute}><X aria-hidden="true" />Clear route</button>
            </>
          )}
        </section>
        {activeTab === 'Routes' && (
          <details className="create-route-disclosure prototype-bottom-sheet routes-sheet" aria-label="Saved and recent routes" open={desktopPanelsOpen}>
            <summary>Route library</summary>
            <div className="route-list-scroll">
              <div className="route-group">
                <h3 className="route-group-title">Saved <span>{savedRoutes.length}</span></h3>
                {savedRoutes.length ? savedRoutes.map((route) => <RouteCard key={`saved-${route.id}`} route={route} onOpen={openRoute} onToggleSaved={toggleSaved} onRename={renameRoute} onDelete={deleteRoute} />) : <p className="route-empty">Save a route from Home to find it here.</p>}
              </div>
              <div className="route-group">
                <h3 className="route-group-title recent-title">Recent <span>{recentRoutes.length}</span></h3>
                {recentRoutes.length ? recentRoutes.map((route) => <RouteCard key={`recent-${route.id}`} route={route} onOpen={openRoute} onToggleSaved={toggleSaved} onRename={renameRoute} onDelete={deleteRoute} />) : <p className="route-empty">Routes you open will appear here.</p>}
              </div>
            </div>
          </details>
        )}
      </aside>

      <section className="prototype-map-section" aria-label="UW Seattle campus map">
        <div className="map-bottom-stack">
          <MapLegend activeLayers={activeLayers} route={activeRoute} />
          {locationError && <p className="location-status" role="status">{locationError}</p>}
        </div>
        <div className="prototype-zoom-controls" aria-label="Map zoom controls"><button onClick={() => triggerMap('zoom-in')} aria-label="Zoom in">+</button><button onClick={() => triggerMap('zoom-out')} aria-label="Zoom out">−</button><button onClick={() => triggerMap('locate')} aria-label="Find my location"><Crosshair /></button></div>
        <CampusMap
          activeLayers={activeLayers}
          action={mapAction}
          onLocationError={setLocationError}
          route={activeRoute}
          mapFeatures={mapFeatures}
          buildings={campusBuildings}
        />
      </section>

    </main>
  )
}

function RouteEstimate({ route }: { route: Route }) {
  const segments = route.segments ?? []
  if (!segments.length) return null
  const distanceFor = (segment: RouteSegment) => segment.distanceMeters ?? segment.geometry.slice(1).reduce((total, point, index) => {
    const previous = segment.geometry[index]
    const radians = (value: number) => value * Math.PI / 180
    const lat1 = radians(previous[0])
    const lat2 = radians(point[0])
    const deltaLat = lat2 - lat1
    const deltaLon = radians(point[1] - previous[1])
    const value = Math.sin(deltaLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2
    return total + 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value))
  }, 0)
  const metersFor = (segment: RouteSegment) => distanceFor(segment)
  const secondsFor = (segment: RouteSegment) => segment.durationSeconds ?? metersFor(segment) / (segment.mode === 'walking' ? 1.35 : 4.17)
  const totalMeters = segments.reduce((total, segment) => total + metersFor(segment), 0)
  const totalSeconds = segments.reduce((total, segment) => total + secondsFor(segment), 0)
  const formatDistance = (meters: number) => `${(meters / 1609.344).toFixed(1)} mi`
  const formatTime = (seconds: number) => `${Math.max(1, Math.round(seconds / 60))} min`
  return (
    <section className="route-estimate" aria-label="Estimated route time and distance" role="region" tabIndex={0}>
      <div className="route-estimate-total"><span>Total estimated time</span><strong>{formatTime(totalSeconds)}</strong><span>Total distance</span><strong>{formatDistance(totalMeters)}</strong><small>Travel time is an estimate</small></div>
      {segments.length > 1 && <div className="route-estimate-breakdown">{segments.map((segment, index) => {
        const Icon = segment.mode === 'walking' ? Footprints : Bike
        return <div className="route-estimate-segment" key={`${segment.mode}-${index}`}><Icon aria-hidden="true" /><span>{segment.mode === 'walking' ? 'Walking' : 'Lime/device'}</span><strong>{formatTime(secondsFor(segment))} · {formatDistance(metersFor(segment))}</strong></div>
      })}</div>}
    </section>
  )
}

function RouteCard({ route, onOpen, onToggleSaved, onRename, onDelete }: { route: Route; onOpen: (route: Route) => void; onToggleSaved: (route: Route) => void; onRename: (route: Route, name: string) => void; onDelete: (route: Route) => void }) {
  const filterLabels = filters.filter((filter) => route.layers.includes(filter.id)).map((filter) => filter.label)
  if (route.accessibleOnly) filterLabels.unshift('Accessible only')
  return (
    <article className="route-card">
      <button className="route-card-open" onClick={() => onOpen(route)} aria-label={`Open ${route.name} on map`}>
        <span className="route-card-icon"><Navigation aria-hidden="true" /></span>
        <span className="route-card-copy"><strong>{route.name}</strong><small>{filterLabels.length ? filterLabels.join(' · ') : 'No extra filters'}</small></span>
      </button>
      {route.saved && <button className="route-rename" onClick={() => { const name = window.prompt('Rename saved route', route.name)?.trim(); if (name) onRename(route, name) }} aria-label={`Rename ${route.name}`}><Pencil aria-hidden="true" /></button>}
      <button className="route-delete" onClick={() => onDelete(route)} aria-label={`Delete ${route.name} from route library`}><X aria-hidden="true" /></button>
      <button className={route.saved ? 'route-favorite is-saved' : 'route-favorite'} onClick={() => onToggleSaved(route)} aria-label={route.saved ? `Remove ${route.name} from saved routes` : `Save ${route.name}`} aria-pressed={route.saved}><Heart aria-hidden="true" fill={route.saved ? 'currentColor' : 'none'} /></button>
    </article>
  )
}
