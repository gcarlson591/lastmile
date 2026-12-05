
'use client'

import { useEffect, useRef, useState } from 'react'
import type L from 'leaflet'
import 'leaflet/dist/leaflet.css'

import {
  getMapSymbol,
  symbolBadgeHtml,
  type MapLayer,
  type MapSymbol,
  type MapSymbolId,
} from '@/lib/map-symbols'

import {
  getFeatureLayer,
  getFeatureSymbol,
  getFeatureTooltip,
  toLeafletCoordinates,
} from '@/lib/map-feature-utils'

import type { MapFeature } from '@/lib/supabase/map-features'

import type { Building } from '@/lib/supabase/campus-buildings'

type MapAction = {
  type: 'zoom-in' | 'zoom-out' | 'locate'
  id: number
}

type Route = {
  mode?: 'walking' | 'lime-device'
  layers: MapLayer[]
  accessibleOnly: boolean
  start?: Building
  destination?: Building
  geometry?: [number, number][]
  segments?: { mode: 'walking' | 'lime-device'; geometry: [number, number][] }[]
  limeParking?: Building
  limeParkingStart?: Building
}

type CampusMapProps = {
  activeLayers: MapLayer[]
  action?: MapAction
  onLocationError?: (message: string | null) => void
  route?: Route | null
  destination?: Building | null
  mapFeatures: MapFeature[]
  buildings: Building[]
}

type FeatureLayer = MapLayer | 'buildings' | 'destination' | 'route-start' | 'route-segment' | 'route-transition'

type FocusableFeatureMarker = {
  marker: L.Marker
  bounds: L.LatLngBounds
  anchor: L.LatLng
  layer: FeatureLayer
}

export function CampusMap({
  activeLayers,
  action,
  onLocationError,
  route,
  destination,
  mapFeatures,
  buildings,
}: CampusMapProps) {
  const mapRef = useRef<HTMLDivElement>(null)
  const leafletRef = useRef<L.Map | null>(null)
  const leafletModuleRef = useRef<typeof import('leaflet') | null>(null)
  const buildingLayerRef = useRef<L.LayerGroup | null>(null)

const overlaysRef = useRef<Record<MapLayer, L.LayerGroup>>({
  'no-go': null as unknown as L.LayerGroup,
  'lime-parking': null as unknown as L.LayerGroup,
  stairs: null as unknown as L.LayerGroup,
  slopes: null as unknown as L.LayerGroup,
  parking: null as unknown as L.LayerGroup,
})

  // Keep track of feature markers and their actual geographic bounds.
  const featureMarkersRef = useRef<FocusableFeatureMarker[]>([])

  const locationMarkerRef = useRef<L.CircleMarker | null>(null)
  const routeLayerRef = useRef<L.LayerGroup | null>(null)
  const transitionMarkerRef = useRef<L.Layer | null>(null)
  const transitionMarkerHiddenRef = useRef(false)
  const destinationMarkerRef = useRef<L.Marker | null>(null)
  const locationWatchRef = useRef<number | null>(null)
  const onLocationErrorRef = useRef(onLocationError)

  const [mapReady, setMapReady] = useState(false)

  onLocationErrorRef.current = onLocationError

  // Update which feature markers can receive keyboard focus.
  const updateFocusableMarkers = () => {
    const map = leafletRef.current
    if (!map) return

    const visibleBounds = map.getBounds()

    featureMarkersRef.current.forEach(({ marker, bounds, anchor, layer }) => {
      const element = marker.getElement()
      if (!element) return

      const layerIsVisible =
        layer === 'buildings'
          ? buildingLayerRef.current !== null && map.hasLayer(buildingLayerRef.current)
          : layer === 'destination'
            ? destinationMarkerRef.current === marker && map.hasLayer(marker)
            : layer === 'route-start' || layer === 'route-segment'
              ? routeLayerRef.current !== null && map.hasLayer(routeLayerRef.current)
              : layer === 'route-transition'
                ? transitionMarkerRef.current !== null && map.hasLayer(transitionMarkerRef.current)
                : map.hasLayer(overlaysRef.current[layer])

      // Check the full feature extent, not just its representative marker.
      // Partially visible lines and areas remain reachable from the keyboard.
      const featureIsVisible = bounds.intersects(visibleBounds)
      const shouldBeFocusable = layerIsVisible && featureIsVisible

      if (shouldBeFocusable && !visibleBounds.contains(anchor)) {
        const featureSouthWest = bounds.getSouthWest()
        const featureNorthEast = bounds.getNorthEast()
        const viewSouthWest = visibleBounds.getSouthWest()
        const viewNorthEast = visibleBounds.getNorthEast()
        const south = Math.max(featureSouthWest.lat, viewSouthWest.lat)
        const west = Math.max(featureSouthWest.lng, viewSouthWest.lng)
        const north = Math.min(featureNorthEast.lat, viewNorthEast.lat)
        const east = Math.min(featureNorthEast.lng, viewNorthEast.lng)
        marker.setLatLng([(south + north) / 2, (west + east) / 2])
      } else if (!shouldBeFocusable || visibleBounds.contains(anchor)) {
        marker.setLatLng(anchor)
      }

      element.setAttribute('tabindex', shouldBeFocusable ? '0' : '-1')

      // If this feature is already focused, leave DOM focus in place while
      // removing it from subsequent Tab sequences. This lets Tab and
      // Shift+Tab continue from the same position without jumping elsewhere.
      // (Changing tabindex does not blur an already-focused element.)
    })
  }

  // Display building footprints from Supabase.
  useEffect(() => {
    const map = leafletRef.current
    const L = leafletModuleRef.current

    if (!mapReady || !map || !L) return

    // Remove the previous building layer.
    buildingLayerRef.current?.removeFrom(map)

    const buildingLayer = L.layerGroup()

    // Keep track of building markers separately while creating the layer.
    const buildingMarkers: FocusableFeatureMarker[] = []

    buildings.forEach((building) => {
      // Draw each polygon belonging to this building.
      const buildingBounds = L.latLngBounds([])

      const buildingPolygons: L.Polygon[] = []

      building.geometry.coordinates.forEach((polygonCoordinates) => {
        const positions = polygonCoordinates.map((ring) =>
          ring.map(toLeafletCoordinates),
        )

        const polygon = L.polygon(positions, {
          color: '#64748b',
          weight: 1,
          opacity: 0.75,
          fillColor: '#94a3b8',
          fillOpacity: 0.12,
          interactive: true,
        }).bindTooltip(building.name)

        // The footprint is visual only for keyboard and screen-reader
        // navigation. The separate marker provides its accessible label.
        polygon.on('add', () => {
          const element = polygon.getElement()

          if (!element) return

          element.setAttribute('aria-hidden', 'true')
          element.setAttribute('tabindex', '-1')
          element.removeAttribute('role')
        })

        polygon.addTo(buildingLayer)
        buildingPolygons.push(polygon)

        // Combine the bounds of all polygons belonging to this building.
        buildingBounds.extend(polygon.getBounds())
      })
      // Create a marker that represents the building for keyboard users.
      const marker = L.marker(buildingBounds.getCenter(), {
        interactive: true,
        keyboard: false,
        icon: L.divIcon({
          className: 'building-focus-icon',
          html: '<span aria-hidden="true"></span>',
          iconSize: [1, 1],
          iconAnchor: [0, 0],
        }),
      }).bindTooltip(building.name)

      // Highlight the entire building when its keyboard marker receives focus.
      const highlightBuilding = () => {
        buildingPolygons.forEach((polygon) => {
          polygon.setStyle({
            color: '#2563eb',
            weight: 3,
            opacity: 1,
            fillOpacity: 0.12,
          })

          polygon.bringToFront()
        })
      }

      // Restore the building's normal appearance when focus leaves.
      const resetBuildingHighlight = () => {
        buildingPolygons.forEach((polygon) => {
          polygon.setStyle({
            color: '#64748b',
            weight: 1,
            opacity: 0.75,
            fillColor: '#94a3b8',
            fillOpacity: 0.12,
          })
        })
      }

      let markerElement: HTMLElement | null = null

      marker.on('add', () => {
        const element = marker.getElement()

        if (!element) return

        markerElement = element

        element.removeAttribute('role')
        element.removeAttribute('aria-roledescription')
        element.setAttribute('aria-label', building.name)
        element.setAttribute('tabindex', '-1')

        element.addEventListener('focus', highlightBuilding)
        element.addEventListener('blur', resetBuildingHighlight)
      })

      marker.on('remove', () => {
        if (!markerElement) return

        markerElement.removeEventListener('focus', highlightBuilding)
        markerElement.removeEventListener('blur', resetBuildingHighlight)

        markerElement = null
        resetBuildingHighlight()
      })

      marker.addTo(buildingLayer)

      // Register this building with the existing focus-management system.
      buildingMarkers.push({
        marker,
        bounds: buildingBounds,
        anchor: marker.getLatLng(),
        layer: 'buildings',
      })
    })
    buildingLayer.addTo(map)
    buildingLayerRef.current = buildingLayer

    // Add the building markers to the shared focus-management list.
    featureMarkersRef.current = [
      ...featureMarkersRef.current.filter(
        (item) => item.layer !== 'buildings' && item.layer !== 'destination' && item.layer !== 'route-start' && item.layer !== 'route-segment' && item.layer !== 'route-transition',
      ),
      ...buildingMarkers,
    ]

    // Update which buildings can receive keyboard focus.
    updateFocusableMarkers()

    return () => {
      buildingLayer.removeFrom(map)

      if (buildingLayerRef.current === buildingLayer) {
        buildingLayerRef.current = null
      }

      featureMarkersRef.current = featureMarkersRef.current.filter(
        (item) => item.layer !== 'buildings',
      )
    }
  }, [mapReady, buildings])

  // Create the Leaflet map and its base tile layer.
  useEffect(() => {
    if (!mapRef.current || leafletRef.current) return

    let map: L.Map | null = null
    let cancelled = false

    const initialize = async () => {
      const L = (await import('leaflet')).default

      if (cancelled || !mapRef.current) return

      map = L.map(mapRef.current, {
        zoomControl: false,
        attributionControl: true,
      }).setView([47.6553, -122.3035], 16)

      L.tileLayer(
        'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
        {
          maxZoom: 19,
          attribution: '&copy; OpenStreetMap contributors',
        },
      ).addTo(map)

      map.getContainer().querySelectorAll('.leaflet-control-attribution a').forEach((link) => {
        link.setAttribute('tabindex', '-1')
      })

      L.control.zoom({ position: 'bottomright' }).addTo(map)

      leafletModuleRef.current = L
      leafletRef.current = map

      // Recalculate keyboard focus after panning or zooming.
      map.on('moveend zoomend', updateFocusableMarkers)
      const hideTransitionMarker = () => {
        transitionMarkerRef.current?.removeFrom(map!)
        transitionMarkerRef.current = null
        transitionMarkerHiddenRef.current = true
      }
      map.on('click dragstart', hideTransitionMarker)
      map.on('zoomstart', (event) => {
        if ((event as L.LeafletEvent & { originalEvent?: Event }).originalEvent) hideTransitionMarker()
      })
      map.getContainer().addEventListener('pointerdown', hideTransitionMarker)
      map.getContainer().addEventListener('touchstart', hideTransitionMarker, { passive: true })
      map.getContainer().addEventListener('wheel', hideTransitionMarker, { passive: true })

      setMapReady(true)
    }

    initialize()

    return () => {
      cancelled = true

      if (locationWatchRef.current !== null) {
        navigator.geolocation.clearWatch(locationWatchRef.current)
      }

      locationWatchRef.current = null

      map?.off('moveend zoomend', updateFocusableMarkers)
      map?.remove()

      leafletRef.current = null
      leafletModuleRef.current = null
      locationMarkerRef.current = null
      routeLayerRef.current = null
      destinationMarkerRef.current = null
      featureMarkersRef.current = []

      setMapReady(false)
    }
  }, [])

  const createSymbolMarker = (
    L: typeof import('leaflet'),
    position: L.LatLngExpression,
    symbol: MapSymbol,
    tooltip: string,
  ) => {
    const marker = L.marker(position, {
      icon: L.divIcon({
        className: 'map-symbol-icon',
        html: `<div aria-hidden="true">${symbolBadgeHtml(symbol)}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      }),
      interactive: true,
      keyboard: false,
    }).bindTooltip(tooltip)

    marker.on('add', () => {
      const element = marker.getElement()

      if (!element) return

      // Remove Leaflet's default accessibility roles.
      element.removeAttribute('role')
      element.removeAttribute('aria-roledescription')

      // The marker itself is the accessible representation.
      element.setAttribute('tabindex', '-1')
      element.setAttribute('aria-label', tooltip)

      // Hide the decorative symbol and its contents.
      element.querySelectorAll('*').forEach((child) => {
        child.setAttribute('aria-hidden', 'true')
        child.removeAttribute('role')
      })
    })

    return marker
  }

  const hideShapeFromScreenReader = (layer: L.Layer) => {
    if (!('getElement' in layer)) return

    const element = (layer as L.Path).getElement()

    if (!element) return

    element.setAttribute('aria-hidden', 'true')
    element.setAttribute('tabindex', '-1')
    element.removeAttribute('role')
  }

  // Build all accessibility feature layers from the Supabase records.
  useEffect(() => {
    const map = leafletRef.current
    const L = leafletModuleRef.current

    if (!mapReady || !map || !L) return

    const areaStyle = (symbol: MapSymbol, fillOpacity: number) => ({
      color: symbol.color,
      fillColor: symbol.fill,
      fillOpacity,
      weight: 2,
      interactive: true,
    })

const layerGroups: Record<MapLayer, L.LayerGroup> = {
  'no-go': L.layerGroup(),
  'lime-parking': L.layerGroup(),
  stairs: L.layerGroup(),
  slopes: L.layerGroup(),
  parking: L.layerGroup(),
}

    const featureMarkers: FocusableFeatureMarker[] = []

    mapFeatures.forEach((feature) => {
      const layerName = getFeatureLayer(feature)
      const symbol = getMapSymbol(getFeatureSymbol(feature))
      const tooltip = getFeatureTooltip(feature)
      const group = layerGroups[layerName]
      const geometry = feature.geometry

      // Helper to create and register a keyboard-accessible marker.
      const addFeatureMarker = (
        position: L.LatLngExpression,
        bounds: L.LatLngBounds,
        keyboardProxyOnly = false,
      ) => {
        const marker = keyboardProxyOnly
          ? L.marker(position, {
              icon: L.divIcon({
                className: 'map-feature-focus-proxy',
                html: '<span aria-hidden="true"></span>',
                iconSize: [1, 1],
                iconAnchor: [0, 0],
              }),
              interactive: true,
              keyboard: false,
            }).bindTooltip(tooltip)
          : createSymbolMarker(L, position, symbol, tooltip)

        marker.addTo(group)

        featureMarkers.push({
          marker,
          bounds,
          anchor: marker.getLatLng(),
          layer: layerName,
        })

        return marker
      }

      if (geometry.type === 'Point') {
        const position = toLeafletCoordinates(geometry.coordinates)

        let featureBounds = L.latLngBounds(position, position)

        // The first Lime no-go feature is stored as a point with
        // a radius in its metadata, so render it as a circle.
        if (
          feature.feature_type === 'restricted_area' &&
          feature.metadata?.shape === 'circle'
        ) {
          const radius = Number(feature.metadata.radius_meters ?? 140)

          const circle = L.circle(position, {
            radius,
            ...areaStyle(symbol, 0.55),
          }).bindTooltip(tooltip).addTo(group)

          hideShapeFromScreenReader(circle)

          const [latitude, longitude] = position

          const latitudeOffset = radius / 111320
          const longitudeOffset =
            radius / (111320 * Math.cos((latitude * Math.PI) / 180))

          featureBounds = L.latLngBounds(
            [
              latitude - latitudeOffset,
              longitude - longitudeOffset,
            ],
            [
              latitude + latitudeOffset,
              longitude + longitudeOffset,
            ],
          )
        }

        addFeatureMarker(position, featureBounds)
      }

      if (geometry.type === 'LineString') {
        const positions = geometry.coordinates.map(toLeafletCoordinates)

        const line = L.polyline(positions, {
          color: symbol.color,
          weight: 7,
          opacity: 0.85,
          interactive: true,
        }).bindTooltip(tooltip).addTo(group)

        hideShapeFromScreenReader(line)

        // Keep the SVG path mouse/touch interactive, but represent it in the
        // keyboard Tab order with a proxy that follows its visible bounds.
        if (positions.length > 0) {
          const middle = positions[Math.floor((positions.length - 1) / 2)]
          const focusProxy = addFeatureMarker(middle, line.getBounds(), true)
          let proxyElement: HTMLElement | null = null
          const highlightLine = () => {
            line.setStyle({ weight: 10, opacity: 1 })
            line.openTooltip()
          }
          const resetLine = () => {
            line.setStyle({ weight: 7, opacity: 0.85 })
            line.closeTooltip()
          }
          focusProxy.on('add', () => {
            proxyElement = focusProxy.getElement()
            if (!proxyElement) return
            proxyElement.setAttribute('aria-label', tooltip)
            proxyElement.setAttribute('tabindex', '-1')
            proxyElement.removeAttribute('role')
            proxyElement.addEventListener('focus', highlightLine)
            proxyElement.addEventListener('blur', resetLine)
          })
          focusProxy.on('remove', () => {
            proxyElement?.removeEventListener('focus', highlightLine)
            proxyElement?.removeEventListener('blur', resetLine)
            proxyElement = null
            resetLine()
          })
        }
      }

      if (geometry.type === 'Polygon') {
        const outerRing = geometry.coordinates[0]

        if (!outerRing?.length) return

        const positions = outerRing.map(toLeafletCoordinates)

        const polygon = L.polygon(
          positions,
          areaStyle(
            symbol,
            feature.feature_type === 'restricted_area' ? 0.65 : 0.7,
          ),
        ).bindTooltip(tooltip).addTo(group)

        hideShapeFromScreenReader(polygon)

        addFeatureMarker(
          polygon.getBounds().getCenter(),
          polygon.getBounds(),
        )
      }
    })

    // Remove the previous accessibility feature overlays.
    Object.values(overlaysRef.current).forEach((layer) => {
      layer?.removeFrom(map)
    })

    // Replace the accessibility feature layers.
    overlaysRef.current = layerGroups

    // Preserve the building markers when accessibility features reload.
    const buildingMarkers = featureMarkersRef.current.filter(
      (item) => item.layer === 'buildings' || item.layer === 'destination' || item.layer === 'route-start' || item.layer === 'route-segment' || item.layer === 'route-transition',
    )

    featureMarkersRef.current = [
      ...featureMarkers,
      ...buildingMarkers,
    ]

    // Only display the accessibility layers selected by the user.
    Object.entries(layerGroups).forEach(([key, layer]) => {
      if (activeLayers.includes(key as MapLayer)) {
        layer.addTo(map)
      }
    })

    // Set the initial Tab order after adding the visible layers.
    updateFocusableMarkers()
  }, [mapReady, mapFeatures, activeLayers])

  // Display the selected destination.
  useEffect(() => {
    const map = leafletRef.current
    const L = leafletModuleRef.current

    if (!mapReady || !map || !L) return

    destinationMarkerRef.current?.removeFrom(map)
    destinationMarkerRef.current = null
    featureMarkersRef.current = featureMarkersRef.current.filter((item) => item.layer !== 'destination')

    if (destination) {
      map.flyTo(
        destination.coordinates,
        Math.max(map.getZoom(), 17),
        { duration: 0.8 },
      )

      const destinationMarker = L.marker(destination.coordinates, {
        keyboard: false,
        icon: L.divIcon({
          className: 'destination-marker-icon',
          html: '<span aria-hidden="true"></span>',
          iconSize: [36, 42],
          iconAnchor: [18, 38],
        }),
      }).bindTooltip(destination.name, {
        permanent: false,
        direction: 'top',
      })

      destinationMarker.addTo(map)
      const markerElement = destinationMarker.getElement()

      if (markerElement) {
        markerElement.removeAttribute('role')
        markerElement.removeAttribute('aria-roledescription')
        markerElement.setAttribute('aria-label', `Destination: ${destination.name}`)
        markerElement.setAttribute('tabindex', '-1')
      }

      destinationMarkerRef.current = destinationMarker
      featureMarkersRef.current.push({
        marker: destinationMarker,
        bounds: L.latLngBounds(destination.coordinates, destination.coordinates),
        anchor: destinationMarker.getLatLng(),
        layer: 'destination',
      })
      updateFocusableMarkers()
    }
  }, [mapReady, destination])

  // Display the selected route.
  useEffect(() => {
    const map = leafletRef.current
    const L = leafletModuleRef.current

    if (!mapReady || !map || !L) return

    routeLayerRef.current?.removeFrom(map)
    routeLayerRef.current = null
    featureMarkersRef.current = featureMarkersRef.current.filter((item) => item.layer !== 'route-start' && item.layer !== 'route-segment' && item.layer !== 'route-transition')
    transitionMarkerRef.current?.removeFrom(map)
    transitionMarkerRef.current = null
    transitionMarkerHiddenRef.current = false

    if (route?.geometry?.length && route.start && route.destination) {
      const routeLayers: L.Layer[] = []
      const routeFocusableMarkers: FocusableFeatureMarker[] = []
      const transitionFocusableMarkers: FocusableFeatureMarker[] = []
      const addRouteFocusProxy = (
        position: L.LatLngExpression,
        bounds: L.LatLngBounds,
        label: string,
        layer: 'route-start' | 'route-segment' | 'route-transition',
        targetLayers: L.Layer[],
        onFocus?: () => void,
        onBlur?: () => void,
      ) => {
        const proxy = L.marker(position, {
          icon: L.divIcon({
            className: 'map-feature-focus-proxy',
            html: '<span aria-hidden="true"></span>',
            iconSize: [1, 1],
            iconAnchor: [0, 0],
          }),
          interactive: true,
          keyboard: false,
        }).bindTooltip(label)
        let element: HTMLElement | null = null
        proxy.on('add', () => {
          element = proxy.getElement()
          if (!element) return
          element.setAttribute('aria-label', label)
          element.setAttribute('tabindex', '-1')
          element.removeAttribute('role')
          if (onFocus) element.addEventListener('focus', onFocus)
          if (onBlur) element.addEventListener('blur', onBlur)
        })
        proxy.on('remove', () => {
          if (onFocus) element?.removeEventListener('focus', onFocus)
          if (onBlur) element?.removeEventListener('blur', onBlur)
          element = null
          onBlur?.()
        })
        targetLayers.push(proxy)
        const entry = { marker: proxy, bounds, anchor: proxy.getLatLng(), layer }
        if (layer === 'route-transition') transitionFocusableMarkers.push(entry)
        else routeFocusableMarkers.push(entry)
        return proxy
      }
      const segments = route.segments ?? [{ mode: route.mode ?? 'walking', geometry: route.geometry }]
      const walkingSegmentCount = segments.filter((segment) => segment.mode === 'walking').length
      let walkingSegmentIndex = 0
      segments.forEach((segment) => {
        const isLimeRoute = segment.mode === 'lime-device'
        const tooltip = isLimeRoute
          ? 'Lime device route on mapped bike paths'
          : walkingSegmentCount > 1
            ? walkingSegmentIndex++ === 0
              ? 'Initial walking route to Lime parking'
              : 'Final walking route from Lime parking to destination'
            : route.limeParking
              ? 'Walking route from Lime parking to destination'
              : 'Walking route to destination'
        const lineStyle = isLimeRoute ? {} : { dashArray: '12 10' }

        routeLayers.push(L.polyline(segment.geometry, {
          color: '#ffffff',
          weight: 10,
          opacity: 0.95,
          lineCap: 'round',
          lineJoin: 'round',
          ...lineStyle,
        }))
        const routeLine = L.polyline(segment.geometry, {
          color: '#000000',
          weight: 5,
          opacity: 1,
          lineCap: 'round',
          lineJoin: 'round',
          ...lineStyle,
        }).bindTooltip(tooltip, { sticky: true })
        routeLayers.push(routeLine)
        if (segment.geometry.length > 0) {
          const middle = segment.geometry[Math.floor((segment.geometry.length - 1) / 2)]
          addRouteFocusProxy(
            middle,
            routeLine.getBounds(),
            tooltip,
            'route-segment',
            routeLayers,
            () => { routeLine.setStyle({ weight: 8, opacity: 1 }); routeLine.openTooltip() },
            () => { routeLine.setStyle({ weight: 5, opacity: 1 }); routeLine.closeTooltip() },
          )
        }
      })
      routeLayers.push(
        L.circleMarker(route.start.coordinates, { radius: 8, color: '#000', weight: 3, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(`Route start: ${route.start.name}`),
        L.circleMarker(route.destination.coordinates, { radius: 8, color: '#000', weight: 3, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(`Destination: ${route.destination.name}`),
      )
      const routeStartCircle = routeLayers[routeLayers.length - 2] as L.CircleMarker
      addRouteFocusProxy(
        route.start.coordinates,
        L.latLngBounds(route.start.coordinates, route.start.coordinates),
        `Route start: ${route.start.name}`,
        'route-start',
        routeLayers,
        () => routeStartCircle.openTooltip(),
        () => routeStartCircle.closeTooltip(),
      )
      const transitionMarkers: L.Layer[] = []
      if (route.limeParkingStart) {
        const label = `Initial Lime parking area and route transition: ${route.limeParkingStart.name}`
        const circle = L.circleMarker(route.limeParkingStart.coordinates, { radius: 9, color: '#000', weight: 3, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(label)
        transitionMarkers.push(circle)
        addRouteFocusProxy(
          route.limeParkingStart.coordinates,
          L.latLngBounds(route.limeParkingStart.coordinates, route.limeParkingStart.coordinates),
          label,
          'route-transition',
          transitionMarkers,
          () => circle.openTooltip(),
          () => circle.closeTooltip(),
        )
      }
      if (route.limeParking) {
        const label = `Destination-side Lime parking area and route transition: ${route.limeParking.name}`
        const circle = L.circleMarker(route.limeParking.coordinates, { radius: 9, color: '#000', weight: 3, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(label)
        transitionMarkers.push(circle)
        addRouteFocusProxy(
          route.limeParking.coordinates,
          L.latLngBounds(route.limeParking.coordinates, route.limeParking.coordinates),
          label,
          'route-transition',
          transitionMarkers,
          () => circle.openTooltip(),
          () => circle.closeTooltip(),
        )
      }
      if (transitionMarkers.length) {
        transitionMarkerRef.current = L.layerGroup(transitionMarkers)
        if (!transitionMarkerHiddenRef.current) transitionMarkerRef.current.addTo(map)
      }
      routeLayerRef.current = L.layerGroup(routeLayers).addTo(map)
      featureMarkersRef.current.push(...routeFocusableMarkers)
      if (transitionMarkerRef.current && map.hasLayer(transitionMarkerRef.current)) {
        featureMarkersRef.current.push(...transitionFocusableMarkers)
      }
      updateFocusableMarkers()
      map.fitBounds(L.latLngBounds(route.geometry).pad(0.22), { maxZoom: 17 })
    } else {
      updateFocusableMarkers()
    }
  }, [mapReady, route])

  // Handle zoom and current-location controls.
  useEffect(() => {
    const map = leafletRef.current

    if (!mapReady || !map || !action) return

    if (action.type === 'zoom-in' || action.type === 'zoom-out') {
      transitionMarkerRef.current?.removeFrom(map)
      transitionMarkerRef.current = null
      transitionMarkerHiddenRef.current = true
      if (action.type === 'zoom-in') map.zoomIn()
      else map.zoomOut()
    }

    if (action.type === 'locate') {
      if (!navigator.geolocation) {
        onLocationErrorRef.current?.(
          'Location is not available in this browser.',
        )
        return
      }

      onLocationErrorRef.current?.(null)

      if (locationWatchRef.current !== null) {
        navigator.geolocation.clearWatch(locationWatchRef.current)
      }

      let isFirstPosition = true

      locationWatchRef.current = navigator.geolocation.watchPosition(
        ({ coords }) => {
          onLocationErrorRef.current?.(null)

          const position: L.LatLngExpression = [
            coords.latitude,
            coords.longitude,
          ]

          if (locationMarkerRef.current) {
            locationMarkerRef.current.setLatLng(position)
          } else {
            locationMarkerRef.current =
              leafletModuleRef.current?.circleMarker(position, {
                radius: 9,
                color: '#ffffff',
                weight: 3,
                fillColor: '#1178b5',
                fillOpacity: 1,
              }) ?? null

            locationMarkerRef.current
              ?.bindTooltip('Your current location')
              .addTo(map)
          }

          if (isFirstPosition) {
            map.setView(position, Math.max(map.getZoom(), 17))
            isFirstPosition = false
          }
        },
        (error) => {
          const message =
            error.code === error.PERMISSION_DENIED
              ? 'Allow location access in your browser to show your position.'
              : error.code === error.TIMEOUT
                ? 'Could not get your location yet. Please try again.'
                : 'Your location is unavailable right now.'

          onLocationErrorRef.current?.(message)
        },
        {
          enableHighAccuracy: true,
          maximumAge: 5000,
          timeout: 15000,
        },
      )
    }
  }, [mapReady, action])

  return (
    <div
      ref={mapRef}
      className="campus-map"
      aria-label="Interactive map of the University of Washington Seattle campus"
      role="application"
    />
  )
}
