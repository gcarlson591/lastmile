'use client'

import { useEffect, useRef, useState } from 'react'
import useSWR from 'swr'
import { Crosshair, Filter, Heart, Menu, Navigation, Map as MapIcon, Home as HomeIcon, X, Pencil } from 'lucide-react'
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
type Route = { id: string; name: string; mode: RouteMode; layers: Layer[]; accessibleOnly: boolean; saved: boolean; openedAt: number; start?: Building; destination?: Building; geometry?: [number, number][] }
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

  const matchingBuildings = (value: string) => value.trim()
    ? campusBuildings.filter((building) => building.name.toLowerCase().includes(value.trim().toLowerCase()))
    : []
  const handleSuggestionKeyDown = (event: React.KeyboardEvent<HTMLInputElement>, suggestions: Building[], highlight: number, setHighlight: (index: number) => void, select: (building: Building) => void, close: () => void) => {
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
  const generateRoute = async (event: React.FormEvent<HTMLFormElement>) => {
    if (buildingsError) {
      setRouteError('Could not load UW buildings. Please refresh and try again.')
      return
    }

    if (campusBuildings.length === 0) {
      setRouteError('UW buildings are still loading. Please try again shortly.')
      return
    }
    event.preventDefault()
    const start = campusBuildings.find((building) => building.name.toLowerCase() === routeStart.trim().toLowerCase())
    const destination = campusBuildings.find((building) => building.name.toLowerCase() === routeDestination.trim().toLowerCase())
    if (!start || !destination) {
      setRouteError('Choose a starting point and destination from the UW building suggestions.')
      return
    }
    if (start.name === destination.name) {
      setRouteError('Choose two different locations to create a route.')
      return
    }
    setRouteError(`Finding a ${routeMode === 'walking' ? 'walking' : 'Lime device'} route on mapped campus paths…`)
    try {
      const coordinates = `${start.coordinates[1]},${start.coordinates[0]};${destination.coordinates[1]},${destination.coordinates[0]}`
      const profile = routeMode === 'walking' ? 'routed-foot' : 'routed-bike'
      const response = await fetch(`https://routing.openstreetmap.de/${profile}/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false`)
      const result = await response.json() as { code?: string; routes?: { geometry?: { coordinates: [number, number][] } }[] }
      const geometry = result.routes?.[0]?.geometry?.coordinates.map(([longitude, latitude]) => [latitude, longitude] as [number, number])
      if (!response.ok || result.code !== 'Ok' || !geometry?.length) throw new Error('No mapped path was returned.')
      const route: Route = { id: crypto.randomUUID(), name: `${start.name} to ${destination.name}`, mode: routeMode, layers: [...activeLayers], accessibleOnly, saved: false, openedAt: Date.now(), start, destination, geometry }
      setRouteError('')
      setActiveRoute(route)
    } catch {
      setRouteError('Could not find a mapped walking route right now. Please try again later.')
    }
  }
  const openRoute = (route: Route) => {
    setActiveLayers(route.layers)
    setAccessibleOnly(route.accessibleOnly)
    setActiveRoute(route)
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
          <p>{activeTab === 'Routes' ? 'Your saved and recent campus routes' : 'Find the best accessible routes across campus'}</p>
          {activeTab !== 'Routes' && (
            <>
              <details className="create-route-disclosure" open={desktopPanelsOpen}>
                <summary>Create route</summary>
              <form className="create-route-form" onSubmit={generateRoute} aria-label="Create a campus route">
                <div className="route-form-heading"><h2>Create route</h2><select id="route-mode" aria-label="Route type" value={routeMode} onChange={(event) => setRouteMode(event.target.value as RouteMode)}><option value="walking">Walking</option><option value="lime-device">Lime device</option></select></div>
                <label htmlFor="route-start">Starting location</label>
                <div className="route-location-field">
                  <input id="route-start" name="start" autoComplete="off" role="combobox" aria-autocomplete="list" aria-expanded={startSuggestionsOpen && matchingBuildings(routeStart).length > 0} aria-controls="route-start-options" aria-activedescendant={startSuggestionsOpen && matchingBuildings(routeStart)[startHighlight] ? `start-option-${startHighlight}` : undefined} value={routeStart} onKeyDown={(event) => handleSuggestionKeyDown(event, matchingBuildings(routeStart), startHighlight, setStartHighlight, (building) => { setRouteStart(building.name); setStartSuggestionsOpen(false) }, () => setStartSuggestionsOpen(false))} onFocus={() => setStartSuggestionsOpen(true)} onChange={(event) => { setRouteStart(event.target.value); setStartHighlight(-1); setStartSuggestionsOpen(true) }} placeholder="Choose a UW building" required />
                  {startSuggestionsOpen && matchingBuildings(routeStart).length > 0 && <ul className="route-autocomplete" id="route-start-options" role="listbox">{matchingBuildings(routeStart).map((building, index) => <li key={building.name}><button id={`start-option-${index}`} type="button" role="option" aria-selected={index === startHighlight} className={index === startHighlight ? 'highlighted' : undefined} tabIndex={-1} onMouseEnter={() => setStartHighlight(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => { setRouteStart(building.name); setStartSuggestionsOpen(false) }}>{building.name}</button></li>)}</ul>}
                </div>
                <label htmlFor="route-destination">Destination</label>
                <div className="route-location-field">
                  <input id="route-destination" name="destination" autoComplete="off" role="combobox" aria-autocomplete="list" aria-expanded={destinationSuggestionsOpen && matchingBuildings(routeDestination).length > 0} aria-controls="route-destination-options" aria-activedescendant={destinationSuggestionsOpen && matchingBuildings(routeDestination)[destinationHighlight] ? `destination-option-${destinationHighlight}` : undefined} value={routeDestination} onKeyDown={(event) => handleSuggestionKeyDown(event, matchingBuildings(routeDestination), destinationHighlight, setDestinationHighlight, (building) => { setRouteDestination(building.name); setDestinationSuggestionsOpen(false) }, () => setDestinationSuggestionsOpen(false))} onFocus={() => setDestinationSuggestionsOpen(true)} onChange={(event) => { setRouteDestination(event.target.value); setDestinationHighlight(-1); setDestinationSuggestionsOpen(true) }} placeholder="Choose a UW building" required />
                  {destinationSuggestionsOpen && matchingBuildings(routeDestination).length > 0 && <ul className="route-autocomplete" id="route-destination-options" role="listbox">{matchingBuildings(routeDestination).map((building, index) => <li key={building.name}><button id={`destination-option-${index}`} type="button" role="option" aria-selected={index === destinationHighlight} className={index === destinationHighlight ? 'highlighted' : undefined} tabIndex={-1} onMouseEnter={() => setDestinationHighlight(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => { setRouteDestination(building.name); setDestinationSuggestionsOpen(false) }}>{building.name}</button></li>)}</ul>}
                </div>
                {routeError && <p className="route-form-error" role="alert">{routeError}</p>}
                <button type="submit" className="create-route-submit">Generate route</button>
              </form>
              <button className="route-preview" onClick={saveCurrentRoute} disabled={!activeRoute || isAlreadySaved}><span className="route-icon"><Navigation /></span><span><strong>{isAlreadySaved ? 'Route already saved' : activeRoute ? 'Save this route' : 'Create a route to save'}</strong><small>{activeRoute ? `${activeRoute.name} · ${activeRoute.mode === 'lime-device' ? 'Lime device' : 'Walking'} · ` : ''}{activeLayers.length + (accessibleOnly ? 1 : 0)} route filters · saved on this device</small></span><Heart aria-hidden="true" /></button>
              </details>
            </>
          )}
        </section>
        {activeTab === 'Routes' && (
          <details className="prototype-bottom-sheet routes-sheet" aria-label="Saved and recent routes" open={desktopPanelsOpen}>
            <summary className="sheet-heading"><div><p className="section-label">ROUTE LIBRARY</p><h2>Your routes</h2></div></summary>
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
        <CampusMap
          activeLayers={activeLayers}
          action={mapAction}
          onLocationError={setLocationError}
          route={activeRoute}
          mapFeatures={mapFeatures}
          buildings={campusBuildings}
        />
        <div className="map-bottom-stack">
          <MapLegend activeLayers={activeLayers} route={activeRoute} />
          {locationError && <p className="location-status" role="status">{locationError}</p>}
        </div>
        <div className="prototype-zoom-controls" aria-label="Map zoom controls"><button onClick={() => triggerMap('zoom-in')} aria-label="Zoom in">+</button><button onClick={() => triggerMap('zoom-out')} aria-label="Zoom out">−</button><button onClick={() => triggerMap('locate')} aria-label="Find my location"><Crosshair /></button></div>
      </section>

    </main>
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
