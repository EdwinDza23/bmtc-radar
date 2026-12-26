import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  ArrowRightLeft,
  BusFront,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock3,
  LocateFixed,
  MapPin,
  Monitor,
  Moon,
  Pause,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Route as RouteIcon,
  Search,
  Sun,
  TrainFront,
  X,
} from 'lucide-react'
import { RidePanel, type RideCamera, type RideLightingMode, type WindowSide } from './RidePanel'
import { closestPattern, nextStopAlongRoute } from './routeProgress'
import { fetchVehicles } from './realtime'
import type { Pattern, Route, Stop, Vehicle } from './types'
import { serviceTypeFor, serviceTypes, type ServiceType } from './vehicleMarkers'
import { ago, formatIstDate, formatIstTime, istDayStart } from './core/time'
import {
  DEFAULT_TRANSPORT_MODE,
  isModeResponseCurrent,
  isTransportMode,
  type TransportMode,
} from './core/transport-mode'
import {
  commonBmtcRouteIds,
  distanceMeters,
  filterBmtcRoutes,
  filterBmtcStops,
  matchDirectBmtcJourneys,
  matchNearbyBmtcJourneys,
  matchOneChangeBmtcJourneys,
  routeDirection,
  vehiclesAtTime,
  walkableStops,
  type JourneyOption,
  type VehicleSnapshot,
  type StopPlace,
} from './features/bmtc/bmtc-helpers'
import type { BusPose } from './features/bmtc/bus-motion'
import {
  loadBusRoutes,
  loadBusStops,
  type BusRoutes,
  type BusStops,
} from './features/bmtc/bus-network'
import { loadRouteShapes } from './features/bmtc/bus-roads'
import {
  DEFAULT_METRO_FILTERS,
  buildMetroDisplayLines,
  loadMetroInfrastructure,
  loadMetroNetwork,
  loadMetroPlannedNetwork,
  loadMetroSchedules,
  loadMetroShapes,
} from './features/metro/metro-network'
import type { MetroInfrastructureSnapshot } from './features/metro/metro-infrastructure.types'
import {
  clearMetroFareCache,
  loadMetroFareCatalog,
  loadMetroFareMetadata,
  loadMetroGtfsFares,
} from './features/metro/metro-fares'
import type {
  FareCatalogMetadata,
  GtfsFaresSnapshot,
  MetroFareCatalog,
} from './features/metro/metro-fare.types'
import {
  formatSecondsOfDay,
  getIstDateAndTimeSec,
  type MetroJourneyOption,
} from './features/metro/metro-routing'
import {
  createMetroPositionEstimator,
  createMetroTimeline,
  getMetroTimelineSeconds,
  pauseMetroTimeline,
  resumeMetroTimeline,
  seekMetroTimeline,
  setMetroTimelineSpeed,
  type MetroTimelineState,
  type MetroTrackingState,
} from './features/metro/metro-tracking'
import { isWebGLAvailable } from './core/tracking'
import { warmMapShaders } from './map-shaders'
import type {
  MetroNetworkFilterCategory,
  MetroNetworkSnapshot,
  MetroPlannedNetworkSnapshot,
  MetroScheduleSnapshot,
  MetroShapesMap,
} from './features/metro/metro.types'
import {
  createMetroLiveFleet,
  type MetroLiveFleet,
  type MetroLiveFleetSnapshot,
  type MetroLiveTrainRecord,
  type MetroTrainFeedProvider,
  type MetroTrainFeedResult,
} from './features/metro/metro-live'
import { buildMetroNetworkTrackGeometries } from './features/metro/metro-fleet-motion'
import { loadMetroScheduleProvider } from './features/metro/metro-schedule-provider'
import { MetroFleetTrainCard } from './features/metro/components/metro-fleet-panel'
import { MetroNetworkFilters } from './features/metro/components/metro-network-filters'
import { MetroSidebar } from './features/metro/components/metro-sidebar'
import {
  resolveInitialChristmasMode,
  saveChristmasMode,
} from './features/christmas/christmas-config'
import { ChristmasControls } from './features/christmas/christmas-controls'
import { useChristmasSound } from './features/christmas/christmas-sound'
import { decodePolyline } from './core/polyline'
import type { MapBounds } from './MapCanvas'
import { Button } from './components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './components/ui/dialog'
import { Slider } from './components/ui/slider'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'

// The map library is by far the largest script, so the panel does not wait for it
const mapCanvasModule = Promise.all([import('./MapCanvas'), warmMapShaders()]).then(
  ([module]) => module,
  (error: unknown) => {
    console.error('The map could not be loaded:', error)
    return { default: MapUnavailable }
  },
)
const MapCanvas = lazy(() => mapCanvasModule)

// Loaded on first use, so Motion costs nothing while Christmas Mode stays off
const ChristmasGreeting = lazy(() => import('./features/christmas/christmas-greeting'))

type ThemeMode = 'light' | 'dark' | 'system'

function MapUnavailable() {
  return (
    <div className="map-canvas">
      <div className="ride-model-status" role="status">
        The map could not load. Reload the page to try again.
      </div>
    </div>
  )
}

const NO_ROUTES: Route[] = []
const NO_STOPS: BusStops = {
  stops: [],
  stopMap: new Map(),
  places: [],
  placeByStopId: new Map(),
}
const LANDING_ROUTE_ROWS = 7

function formatMetroServiceEndLabel(secondsOfDay: number): string {
  return secondsOfDay >= 86_400
    ? `${formatSecondsOfDay(secondsOfDay)} next day`
    : formatSecondsOfDay(secondsOfDay)
}

function RouteBadge({ route }: { route: Route }) {
  const color = `#${route.color || '158263'}`
  return (
    <span
      className="route-badge"
      title={route.number}
      style={{ '--route-color': color } as CSSProperties}
    >
      {route.number}
    </span>
  )
}

const NO_JOURNEY_MESSAGE =
  'No bus trip was found between these stops, even with a short walk and one change of bus.'

function liveBusLabel(count: number): string {
  return `${count} live ${count === 1 ? 'bus' : 'buses'}`
}

function RouteRow({
  route,
  liveCount,
  onClick,
}: {
  route: Route
  /** Left out until the live feed has connected. */
  liveCount?: number
  onClick: () => void
}) {
  return (
    <button className="result-row route-result" onClick={onClick}>
      <RouteBadge route={route} />
      <span className="result-copy">
        <strong>{route.name || 'BMTC route'}</strong>
        {liveCount ? (
          <small className="live-count">
            <span className="live-dot" /> {liveBusLabel(liveCount)}
          </small>
        ) : (
          <small>{liveCount === 0 ? 'No live bus right now' : 'BMTC route'}</small>
        )}
      </span>
      <ArrowUpRight size={16} />
    </button>
  )
}

/** Holds the place of a route row until the route list has loaded. */
function RouteRowPlaceholder() {
  return (
    <div className="result-row route-result is-loading" aria-hidden="true">
      <span className="route-badge" />
      <span className="result-copy">
        <strong>&nbsp;</strong>
        <small>&nbsp;</small>
      </span>
    </div>
  )
}

function stopPlaceDetail(place: StopPlace): string {
  const routes = `${place.routes.length} ${place.routes.length === 1 ? 'route' : 'routes'}`
  return place.near ? `${routes} · near ${place.near}` : routes
}

function StopRow({ stop, onClick }: { stop: StopPlace; onClick: () => void }) {
  return (
    <button className="result-row stop-result" onClick={onClick}>
      <span className="stop-row-icon">
        <MapPin size={17} />
      </span>
      <span className="result-copy">
        <strong>{stop.name}</strong>
        <small>{stopPlaceDetail(stop)}</small>
      </span>
      <ArrowUpRight size={16} />
    </button>
  )
}

function formatWalk(meters: number): string {
  return meters < 25 ? '' : ` (about ${Math.max(50, Math.round(meters / 50) * 50)} m away)`
}

function JourneyTrip({
  legs,
  stopMap,
  liveBusCounts,
  onOpenRoute,
}: {
  legs: JourneyOption[]
  stopMap: Map<string, Stop>
  liveBusCounts: Map<string, number>
  onOpenRoute: (route: Route, patternId: string) => void
}) {
  const buses = legs.map(({ route, pattern, stopCount, walk }) => (
    <button key={pattern.id} type="button" onClick={() => onOpenRoute(route, pattern.id)}>
      <RouteBadge route={route} />
      <span>
        <strong>{route.name || `Route ${route.number}`}</strong>
        <small>
          {stopCount} {stopCount === 1 ? 'stop' : 'stops'} · {routeDirection(pattern, stopMap)}
        </small>
        {Boolean(liveBusCounts.get(route.id)) && (
          <small className="live-count">
            <span className="live-dot" /> {liveBusLabel(liveBusCounts.get(route.id)!)} on this route
          </small>
        )}
        {walk && (
          <small className="journey-walk">
            Board at {stopMap.get(walk.boardStopId)?.name}
            {formatWalk(walk.boardMeters)}. Get off at {stopMap.get(walk.alightStopId)?.name}
            {formatWalk(walk.alightMeters)}.
          </small>
        )}
      </span>
      <ArrowUpRight size={15} />
    </button>
  ))
  const changeStopId = legs[1]?.walk?.boardStopId
  if (!changeStopId) return buses
  const title = `Change at ${stopMap.get(changeStopId)?.name}`
  return (
    <div className="journey-trip" role="group" aria-label={title}>
      <p>
        {title} · {legs.reduce((total, leg) => total + leg.stopCount, 0)} stops in total
      </p>
      {buses}
    </div>
  )
}

function StopPicker({
  label,
  placeholder,
  value,
  suggestions,
  loading,
  open,
  onFocus,
  onBlurOutside,
  onChange,
  onSelect,
  onClear,
}: {
  label: string
  placeholder: string
  value: string
  suggestions: StopPlace[]
  /** The stop list is still on its way. */
  loading: boolean
  open: boolean
  onFocus: () => void
  onBlurOutside: () => void
  onChange: (value: string) => void
  onSelect: (stop: StopPlace) => void
  onClear: () => void
}) {
  const inputId = useId()
  const listboxId = useId()
  const wrapRef = useRef<HTMLDivElement>(null)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const showDropdown = Boolean(open && value.trim())

  useEffect(() => {
    setHighlightedIndex(0)
  }, [value, open])

  useEffect(() => {
    if (!showDropdown) return
    const handlePointer = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        onBlurOutside()
      }
    }
    window.addEventListener('pointerdown', handlePointer)
    return () => window.removeEventListener('pointerdown', handlePointer)
  }, [onBlurOutside, showDropdown])

  return (
    <div ref={wrapRef} className="journey-field">
      <label htmlFor={inputId}>{label}</label>
      <span className="journey-input-wrap">
        <MapPin size={16} aria-hidden="true" />
        <input
          id={inputId}
          role="combobox"
          aria-expanded={showDropdown}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            showDropdown && suggestions[highlightedIndex]
              ? `${listboxId}-opt-${highlightedIndex}`
              : undefined
          }
          value={value}
          placeholder={placeholder}
          onFocus={onFocus}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (!showDropdown) return
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setHighlightedIndex((idx) => Math.min(suggestions.length - 1, idx + 1))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setHighlightedIndex((idx) => Math.max(0, idx - 1))
            } else if (event.key === 'Enter' && suggestions[highlightedIndex]) {
              event.preventDefault()
              onSelect(suggestions[highlightedIndex]!)
            } else if (event.key === 'Escape') {
              onBlurOutside()
            }
          }}
          autoComplete="off"
        />
        {value && (
          <button
            type="button"
            className="metro-field-clear"
            onClick={onClear}
            aria-label={`Clear ${label} stop`}
          >
            <X size={14} />
          </button>
        )}
      </span>
      {showDropdown && (
        <span id={listboxId} role="listbox" className="journey-suggestions">
          {suggestions.map((stop, idx) => (
            <button
              key={stop.id}
              id={`${listboxId}-opt-${idx}`}
              type="button"
              role="option"
              aria-selected={idx === highlightedIndex}
              className={idx === highlightedIndex ? 'is-highlighted' : ''}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSelect(stop)}
            >
              <MapPin size={14} aria-hidden="true" />
              <span>
                <strong>{stop.name}</strong>
                <small>{stopPlaceDetail(stop)}</small>
              </span>
            </button>
          ))}
          {!suggestions.length && (
            <small className="journey-no-results">
              {loading ? 'Loading stops…' : 'No matching stops'}
            </small>
          )}
        </span>
      )}
    </div>
  )
}

function App() {
  const [transportMode, setTransportMode] = useState<TransportMode>(DEFAULT_TRANSPORT_MODE)
  const [christmasMode, setChristmasMode] = useState<boolean>(() => resolveInitialChristmasMode())
  const christmasSound = useChristmasSound(christmasMode)
  // Keeps the greeting mounted after the mode turns off, so it can animate out
  const christmasSeenRef = useRef(false)
  christmasSeenRef.current ||= christmasMode
  const themeControlsRef = useRef<HTMLDivElement>(null)
  const activeModeRef = useRef<TransportMode>(DEFAULT_TRANSPORT_MODE)
  const modeEpochRef = useRef(0)
  const bmtcAsyncAbortRef = useRef<AbortController | undefined>(undefined)
  const metroAbortRef = useRef<AbortController | undefined>(undefined)
  const [metroNetwork, setMetroNetwork] = useState<MetroNetworkSnapshot>()
  const [metroPlanned, setMetroPlanned] = useState<MetroPlannedNetworkSnapshot>()
  const [metroInfrastructure, setMetroInfrastructure] = useState<MetroInfrastructureSnapshot>()
  const [metroShapes, setMetroShapes] = useState<MetroShapesMap>({})
  const [metroSchedules, setMetroSchedules] = useState<MetroScheduleSnapshot>()
  const [metroSchedulesLoading, setMetroSchedulesLoading] = useState(false)
  const [metroSchedulesError, setMetroSchedulesError] = useState('')
  const [metroSchedulesRetryCount, setMetroSchedulesRetryCount] = useState(0)
  const [metroFareCatalog, setMetroFareCatalog] = useState<MetroFareCatalog>()
  const [metroGtfsFares, setMetroGtfsFares] = useState<GtfsFaresSnapshot>()
  const [metroFareMetadata, setMetroFareMetadata] = useState<FareCatalogMetadata>()
  const [metroFaresLoading, setMetroFaresLoading] = useState(false)
  const [metroFaresError, setMetroFaresError] = useState('')
  const [metroFaresRetryCount, setMetroFaresRetryCount] = useState(0)
  const [metroLoading, setMetroLoading] = useState(false)
  const [metroError, setMetroError] = useState('')
  const [metroRetryCount, setMetroRetryCount] = useState(0)
  const [metroQuery, setMetroQuery] = useState('')
  const [metroSearchTab, setMetroSearchTab] = useState<'lines' | 'stations'>('lines')
  const [metroShowResults, setMetroShowResults] = useState(false)
  const [selectedMetroLineId, setSelectedMetroLineId] = useState('')
  const [selectedMetroDirection, setSelectedMetroDirection] = useState('')
  const [selectedMetroStationId, setSelectedMetroStationId] = useState('')
  const [metroOriginStationId, setMetroOriginStationId] = useState('')
  const [metroDestinationStationId, setMetroDestinationStationId] = useState('')
  const [metroSelectedJourney, setMetroSelectedJourney] = useState<MetroJourneyOption | undefined>()
  const [metroDepartureTimeSec, setMetroDepartureTimeSec] = useState<number | null>(null)
  const [metroFareCategory, setMetroFareCategory] = useState('SMART_CARD')
  const [metroPassengerCount, setMetroPassengerCount] = useState(25)
  const [metroFilters, setMetroFilters] =
    useState<MetroNetworkFilterCategory[]>(DEFAULT_METRO_FILTERS)
  const [metroFollowActive, setMetroFollowActive] = useState(false)
  const [metroRideActive, setMetroRideActive] = useState(false)
  const [metroRideCamera, setMetroRideCamera] = useState<RideCamera>('chase')
  const [metroRideControlsVisible, setMetroRideControlsVisible] = useState(true)
  const [metroPlaybackPaused, setMetroPlaybackPaused] = useState(false)
  const [metroPlaybackSpeed, setMetroPlaybackSpeed] = useState<1 | 2 | 4>(1)
  const [metroWebglFallbackNotice, setMetroWebglFallbackNotice] = useState('')
  const [metroTrackingSnapshot, setMetroTrackingSnapshot] = useState<MetroTrackingState>()
  const metroTimelineRef = useRef<MetroTimelineState | undefined>(undefined)
  const metroFleetRef = useRef<MetroLiveFleet | undefined>(undefined)
  const metroFleetProviderRef = useRef<MetroTrainFeedProvider | undefined>(undefined)
  const [metroFleetSnapshot, setMetroFleetSnapshot] = useState<MetroLiveFleetSnapshot>()
  const [liveSelectedMetroTrain, setLiveSelectedMetroTrain] = useState<MetroLiveTrainRecord>()
  const [metroFleetLoading, setMetroFleetLoading] = useState(false)
  const [metroFleetError, setMetroFleetError] = useState('')
  const [metroFleetRetryCount, setMetroFleetRetryCount] = useState(0)
  const [selectedMetroTrainId, setSelectedMetroTrainId] = useState('')
  const [followMetroTrainId, setFollowMetroTrainId] = useState('')
  const [metroFleetRideActive, setMetroFleetRideActive] = useState(false)
  const [metroCameraResetCount, setMetroCameraResetCount] = useState(0)
  const [metroFleetWebglNotice, setMetroFleetWebglNotice] = useState('')
  const [metroFleetStale, setMetroFleetStale] = useState(false)

  const [busRoutes, setBusRoutes] = useState<BusRoutes>()
  const [busStops, setBusStops] = useState<BusStops>()
  const [networkError, setNetworkError] = useState('')
  const [patternShards, setPatternShards] = useState<Record<number, Pattern[]>>({})
  const [patternErrors, setPatternErrors] = useState<Record<number, string>>({})
  const patternRequests = useRef(new Set<number>())
  const [shapeMap, setShapeMap] = useState<Record<string, string>>()
  const [shapeError, setShapeError] = useState('')
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const historyRef = useRef<VehicleSnapshot[]>([])
  const [feedTimestamp, setFeedTimestamp] = useState(0)
  const [feedError, setFeedError] = useState('')
  // The first refresh starts on mount; beginning with false would render the whole page twice
  const [refreshing, setRefreshing] = useState(DEFAULT_TRANSPORT_MODE === 'bmtc')
  const requestRef = useRef<AbortController | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [searchMode, setSearchMode] = useState<'routes' | 'stops'>('routes')
  const [selectedRouteId, setSelectedRouteId] = useState('')
  const [selectedPatternId, setSelectedPatternId] = useState('')
  const [selectedStopId, setSelectedStopId] = useState('')
  const [selectedVehicleId, setSelectedVehicleId] = useState('')
  const [followVehicleId, setFollowVehicleId] = useState('')
  const [rideVehicleId, setRideVehicleId] = useState('')
  const [rideBusPose, setRideBusPose] = useState<BusPose & { vehicleId: string }>()
  const [rideCamera, setRideCamera] = useState<RideCamera>('chase')
  const [rideWindowSide, setRideWindowSide] = useState<WindowSide>('right')
  const [rideLightingOverride, setRideLightingOverride] = useState<RideLightingMode | undefined>(
    undefined,
  )
  const [rideControlsVisible, setRideControlsVisible] = useState(true)
  const [ridePlaybackSpeed, setRidePlaybackSpeed] = useState<1 | 2 | 4>(1)
  const [location, setLocation] = useState<{ lat: number; lon: number }>()
  const [locationError, setLocationError] = useState('')
  const [showAllStopRoutes, setShowAllStopRoutes] = useState(false)
  const [locateRequest, setLocateRequest] = useState(0)
  const [locating, setLocating] = useState(false)
  const bmtcSearchInputRef = useRef<HTMLInputElement>(null)
  const [clock, setClock] = useState(() => Date.now())
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('bmtcradar-theme')
      return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system'
    } catch {
      return 'system'
    }
  })
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
  )
  const [mapTime, setMapTime] = useState<number | null>(null)
  const [playbackRate, setPlaybackRate] = useState(0)
  const [timeDialogOpen, setTimeDialogOpen] = useState(false)
  const [activeServices, setActiveServices] = useState<ServiceType[]>([])
  const [mapBounds, setMapBounds] = useState<MapBounds | undefined>(undefined)
  const [showResults, setShowResults] = useState(false)
  const bmtcSearchWrapRef = useRef<HTMLDivElement>(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [originQuery, setOriginQuery] = useState('')
  const [destinationQuery, setDestinationQuery] = useState('')
  const [originStopId, setOriginStopId] = useState('')
  const [destinationStopId, setDestinationStopId] = useState('')
  const [activeJourneyField, setActiveJourneyField] = useState<'origin' | 'destination' | ''>('')
  const [journeyResults, setJourneyResults] = useState<JourneyOption[][]>([])
  const [journeyLoading, setJourneyLoading] = useState(false)
  const [journeyError, setJourneyError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    loadBusRoutes(controller.signal)
      .then((routes) => {
        setBusRoutes(routes)
        return loadBusStops(routes, controller.signal)
      })
      .then(setBusStops)
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        setNetworkError(error instanceof Error ? error.message : 'Could not load the BMTC network')
      })
    return () => controller.abort()
  }, [])

  const refresh = useCallback(async () => {
    if (activeModeRef.current !== 'bmtc') return
    requestRef.current?.abort()
    const controller = new AbortController()
    const epoch = modeEpochRef.current
    requestRef.current = controller
    setRefreshing(true)
    setFeedError('')
    try {
      const result = await fetchVehicles(controller.signal)
      if (!isModeResponseCurrent('bmtc', epoch, activeModeRef.current, modeEpochRef.current)) return
      const now = Date.now() / 1000
      const currentVehicles = result.vehicles.filter(
        (vehicle) => now - vehicle.timestamp <= 240 && vehicle.timestamp <= now + 60,
      )
      const timestamp = result.timestamp * 1000
      historyRef.current = [
        ...historyRef.current.filter(
          (snapshot) => snapshot.timestamp > timestamp - 6 * 60 * 60_000,
        ),
        { timestamp, vehicles: currentVehicles },
      ].slice(-1080)
      setVehicles(currentVehicles)
      setFeedTimestamp(result.timestamp)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (!isModeResponseCurrent('bmtc', epoch, activeModeRef.current, modeEpochRef.current)) return
      setFeedError(error instanceof Error ? error.message : 'Live positions are unavailable')
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = undefined
        setRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    if (transportMode !== 'bmtc') {
      requestRef.current?.abort()
      return
    }
    void refresh()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && activeModeRef.current === 'bmtc') void refresh()
    }, 20_000)
    return () => {
      window.clearInterval(timer)
      requestRef.current?.abort()
    }
  }, [refresh, transportMode])

  useEffect(() => {
    if (transportMode !== 'metro') {
      metroAbortRef.current?.abort()
      return
    }
    if (metroNetwork && metroPlanned && Object.keys(metroShapes).length > 0) return
    metroAbortRef.current?.abort()
    const controller = new AbortController()
    const epoch = modeEpochRef.current
    metroAbortRef.current = controller
    setMetroLoading(true)
    setMetroError('')

    Promise.all([
      loadMetroNetwork(controller.signal),
      loadMetroShapes(controller.signal),
      loadMetroPlannedNetwork(controller.signal),
      loadMetroInfrastructure(controller.signal),
    ])
      .then(([loadedNetwork, loadedShapes, loadedPlanned, loadedInfra]) => {
        if (
          controller.signal.aborted ||
          !isModeResponseCurrent('metro', epoch, activeModeRef.current, modeEpochRef.current)
        ) {
          return
        }
        setMetroNetwork(loadedNetwork)
        setMetroShapes(loadedShapes)
        setMetroPlanned(loadedPlanned)
        setMetroInfrastructure(loadedInfra)
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (
          controller.signal.aborted ||
          !isModeResponseCurrent('metro', epoch, activeModeRef.current, modeEpochRef.current)
        ) {
          return
        }
        setMetroError(error instanceof Error ? error.message : 'Could not load the Metro network')
      })
      .finally(() => {
        if (metroAbortRef.current === controller) {
          metroAbortRef.current = undefined
          setMetroLoading(false)
        }
      })

    return () => controller.abort()
  }, [metroNetwork, metroPlanned, metroRetryCount, metroShapes, transportMode])

  useEffect(() => {
    if (transportMode !== 'metro' || metroSchedules) return
    const controller = new AbortController()
    const epoch = modeEpochRef.current
    setMetroSchedulesLoading(true)
    setMetroSchedulesError('')
    loadMetroSchedules(controller.signal)
      .then((loaded) => {
        if (
          controller.signal.aborted ||
          !isModeResponseCurrent('metro', epoch, activeModeRef.current, modeEpochRef.current)
        ) {
          return
        }
        setMetroSchedules(loaded)
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (!isModeResponseCurrent('metro', epoch, activeModeRef.current, modeEpochRef.current)) {
          return
        }
        setMetroSchedulesError(
          error instanceof Error ? error.message : 'Could not load Metro schedules',
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) setMetroSchedulesLoading(false)
      })
    return () => controller.abort()
  }, [metroSchedules, metroSchedulesRetryCount, transportMode])

  useEffect(() => {
    if (transportMode !== 'metro') {
      metroFleetRef.current?.clear()
      metroFleetRef.current = undefined
      metroFleetProviderRef.current = undefined
      setMetroFleetSnapshot(undefined)
      setLiveSelectedMetroTrain(undefined)
      setMetroFleetLoading(false)
      setMetroFleetError('')
      setMetroFleetStale(false)
      setSelectedMetroTrainId('')
      setFollowMetroTrainId('')
      return
    }

    const controller = new AbortController()
    const epoch = modeEpochRef.current
    let timer: number | undefined
    let disposed = false

    const tickFleet = async () => {
      const fleet = metroFleetRef.current
      if (!fleet || disposed || activeModeRef.current !== 'metro') return
      try {
        const snap = await fleet.update(Date.now())
        if (
          disposed ||
          !isModeResponseCurrent('metro', epoch, activeModeRef.current, modeEpochRef.current)
        ) {
          return
        }
        setMetroFleetSnapshot(snap)
        if (snap.status === 'error') {
          setMetroFleetError(snap.errorMessage ?? 'Scheduled Metro trains are unavailable.')
          setMetroFleetStale(true)
        } else {
          setMetroFleetError('')
          setMetroFleetStale(false)
        }
      } catch (err: unknown) {
        if (disposed) return
        setMetroFleetError(
          err instanceof Error ? err.message : 'Scheduled Metro trains are unavailable.',
        )
        setMetroFleetStale(true)
      }
    }

    setMetroFleetLoading(true)
    setMetroFleetError('')
    loadMetroScheduleProvider(controller.signal)
      .then((provider) => {
        if (
          disposed ||
          !isModeResponseCurrent('metro', epoch, activeModeRef.current, modeEpochRef.current)
        ) {
          return
        }
        const fleet = createMetroLiveFleet({ provider })
        metroFleetRef.current = fleet
        metroFleetProviderRef.current = provider
        return tickFleet()
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        if (
          disposed ||
          !isModeResponseCurrent('metro', epoch, activeModeRef.current, modeEpochRef.current)
        ) {
          return
        }
        setMetroFleetError(
          err instanceof Error ? err.message : 'Could not load scheduled Metro trains.',
        )
        setMetroFleetStale(false)
      })
      .finally(() => {
        if (!disposed) setMetroFleetLoading(false)
      })

    timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && activeModeRef.current === 'metro') {
        void tickFleet()
      }
    }, 2000)

    return () => {
      disposed = true
      controller.abort()
      if (timer !== undefined) window.clearInterval(timer)
    }
  }, [metroFleetRetryCount, transportMode])

  const metroFleetEvaluator = useCallback(
    (
      nowMs: number,
    ): {
      status: 'ok' | 'error'
      trains: readonly MetroLiveTrainRecord[]
      evaluatedAtMs: number
    } => {
      const provider = metroFleetProviderRef.current
      if (!provider) return { status: 'error', trains: [], evaluatedAtMs: nowMs }
      const result = provider.getTrainsAt(nowMs) as MetroTrainFeedResult
      if (!result || typeof (result as unknown as Promise<unknown>).then === 'function') {
        return { status: 'error', trains: [], evaluatedAtMs: nowMs }
      }
      return {
        status: result.status,
        trains: result.trains,
        evaluatedAtMs: result.evaluatedAtMs,
      }
    },
    [],
  )

  const handleMetroFleetTelemetry = useCallback((record: MetroLiveTrainRecord) => {
    setLiveSelectedMetroTrain((prev) => {
      if (
        prev &&
        prev.id === record.id &&
        prev.status === record.status &&
        prev.direction === record.direction &&
        prev.reversalPhase === record.reversalPhase &&
        prev.currentStationId === record.currentStationId &&
        prev.nextStationId === record.nextStationId &&
        Math.abs(prev.speedKmh - record.speedKmh) < 0.5 &&
        Math.abs(prev.bearing - record.bearing) < 1 &&
        Math.abs(prev.progressPercentage - record.progressPercentage) < 0.2
      ) {
        return prev
      }
      return record
    })
  }, [])

  const selectedMetroTrain = useMemo(() => {
    if (!selectedMetroTrainId) return undefined
    if (liveSelectedMetroTrain?.id === selectedMetroTrainId) return liveSelectedMetroTrain
    return metroFleetSnapshot?.trainsById.get(selectedMetroTrainId)
  }, [liveSelectedMetroTrain, metroFleetSnapshot, selectedMetroTrainId])

  useEffect(() => {
    if (!selectedMetroTrainId) setLiveSelectedMetroTrain(undefined)
  }, [selectedMetroTrainId])

  const selectedMetroTrainIndex = useMemo(() => {
    if (!selectedMetroTrainId || !metroFleetSnapshot?.trains.length) return 0
    const idx = metroFleetSnapshot.trains.findIndex((t) => t.id === selectedMetroTrainId)
    return idx >= 0 ? idx : 0
  }, [metroFleetSnapshot, selectedMetroTrainId])

  useEffect(() => {
    if (
      selectedMetroTrainId &&
      metroFleetSnapshot &&
      !metroFleetSnapshot.trainsById.has(selectedMetroTrainId)
    ) {
      setSelectedMetroTrainId('')
      setFollowMetroTrainId('')
      setMetroFleetRideActive(false)
    }
  }, [metroFleetSnapshot, selectedMetroTrainId])

  useEffect(() => {
    if (!metroFleetSnapshot || metroFleetSnapshot.status === 'error') return
    if (
      metroFleetSnapshot.evaluatedAtMs > 0 &&
      clock - metroFleetSnapshot.evaluatedAtMs > 120_000
    ) {
      setMetroFleetStale(true)
    }
  }, [clock, metroFleetSnapshot])

  const metroBadge = useMemo(() => {
    if (metroError) return { title: 'Namma Metro', detail: 'Metro data unavailable' }
    if (metroLoading && !metroNetwork) {
      return { title: 'Namma Metro', detail: 'Loading network…' }
    }
    if (!metroNetwork) return { title: 'Namma Metro', detail: 'Metro network' }

    const stations = metroNetwork.counts.stations
    const fleet = metroFleetSnapshot
    if (
      !fleet ||
      fleet.status !== 'ok' ||
      metroFleetError ||
      metroFleetStale ||
      (metroFleetLoading && fleet.trainCount === 0 && fleet.evaluatedAtMs === 0)
    ) {
      return {
        title: 'Namma Metro',
        detail: metroFleetLoading && !fleet ? 'Loading trains…' : `${stations} stations`,
      }
    }

    const running = fleet.trainCount
    const startLabel =
      fleet.serviceStartSec !== undefined ? formatSecondsOfDay(fleet.serviceStartSec) : undefined
    const endLabel =
      fleet.serviceEndSec !== undefined
        ? formatMetroServiceEndLabel(fleet.serviceEndSec)
        : undefined
    const windowLabel = startLabel && endLabel ? `${startLabel}\u2013${endLabel} IST` : undefined

    if (running > 0) {
      return {
        title: 'Namma Metro',
        detail: `${running} scheduled${endLabel ? ` · until ${endLabel} IST` : ''}`,
      }
    }

    if (startLabel && fleet.serviceTimeSec < (fleet.serviceStartSec ?? 0)) {
      return {
        title: 'Namma Metro',
        detail: `Service starts ${startLabel} IST · ${stations} stations`,
      }
    }
    if (endLabel && fleet.serviceTimeSec >= (fleet.serviceEndSec ?? Infinity)) {
      return {
        title: 'Namma Metro',
        detail: `Service ended ${endLabel} IST · ${stations} stations`,
      }
    }
    return {
      title: 'Namma Metro',
      detail: windowLabel ? `No trains running · service ${windowLabel}` : `${stations} stations`,
    }
  }, [
    metroError,
    metroFleetError,
    metroFleetLoading,
    metroFleetSnapshot,
    metroFleetStale,
    metroLoading,
    metroNetwork,
  ])

  const handleSelectMetroTrain = useCallback((trainId: string) => {
    setSelectedMetroTrainId(trainId)
    setMetroFleetWebglNotice('')
    setMetroFollowActive(false)
    setMetroRideActive(false)
    setFollowMetroTrainId((current) => (current ? trainId : ''))
  }, [])

  const handleToggleFollowMetroTrain = useCallback(() => {
    if (!selectedMetroTrainId) return
    setMetroFollowActive(false)
    setMetroRideActive(false)
    setMetroFleetWebglNotice('')
    setFollowMetroTrainId((current) =>
      current === selectedMetroTrainId ? '' : selectedMetroTrainId,
    )
  }, [selectedMetroTrainId])

  const handleSwitchMetroTrain = useCallback(
    (delta: -1 | 1) => {
      const trains = metroFleetSnapshot?.trains ?? []
      if (!trains.length) return
      const currentIdx = trains.findIndex((t) => t.id === selectedMetroTrainId)
      const nextIdx = currentIdx === -1 ? 0 : (currentIdx + delta + trains.length) % trains.length
      const nextTrain = trains[nextIdx]
      if (!nextTrain) return
      setSelectedMetroTrainId(nextTrain.id)
      setMetroFleetWebglNotice('')
      if (followMetroTrainId || metroFleetRideActive) {
        setFollowMetroTrainId(nextTrain.id)
      }
    },
    [followMetroTrainId, metroFleetRideActive, metroFleetSnapshot?.trains, selectedMetroTrainId],
  )

  const handleResetMetroCamera = useCallback(() => {
    setMetroCameraResetCount((count) => count + 1)
  }, [])

  const startMetroFleetRide3D = useCallback(() => {
    if (!selectedMetroTrainId) return
    setMetroFollowActive(false)
    setMetroRideActive(false)
    if (!isWebGLAvailable()) {
      setMetroFleetRideActive(false)
      setFollowMetroTrainId(selectedMetroTrainId)
      setMetroFleetWebglNotice(
        '3D view is unavailable in this browser (WebGL unavailable). Showing 2D train follow.',
      )
      return
    }
    setMetroFleetWebglNotice('')
    setFollowMetroTrainId(selectedMetroTrainId)
    setMetroRideControlsVisible(true)
    setRideLightingOverride(undefined)
    setMetroFleetRideActive(true)
  }, [selectedMetroTrainId])

  const exitMetroFleetRide3D = useCallback(() => {
    setMetroFleetRideActive(false)
    setFollowMetroTrainId('')
  }, [])

  const switchMetroFleetRideToFollow = useCallback(() => {
    setMetroFleetRideActive(false)
    if (selectedMetroTrainId) {
      setFollowMetroTrainId(selectedMetroTrainId)
    }
  }, [selectedMetroTrainId])

  const handleCloseMetroTrain = useCallback(() => {
    setSelectedMetroTrainId('')
    setFollowMetroTrainId('')
    setMetroFleetRideActive(false)
    setMetroFleetWebglNotice('')
  }, [])

  useEffect(() => {
    if (
      transportMode !== 'metro' ||
      (metroFareCatalog && metroGtfsFares && metroFaresRetryCount === 0)
    ) {
      return
    }
    const controller = new AbortController()
    const epoch = modeEpochRef.current
    setMetroFaresLoading(true)
    setMetroFaresError('')
    Promise.all([
      loadMetroFareCatalog(controller.signal),
      loadMetroGtfsFares(controller.signal),
      loadMetroFareMetadata(controller.signal),
    ])
      .then(([catalog, gtfs, metadata]) => {
        if (
          controller.signal.aborted ||
          !isModeResponseCurrent('metro', epoch, activeModeRef.current, modeEpochRef.current)
        ) {
          return
        }
        // Only replace valid in-memory configuration once the new payload passes validation.
        setMetroFareCatalog(catalog)
        setMetroGtfsFares(gtfs)
        if (metadata) setMetroFareMetadata(metadata)
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (!isModeResponseCurrent('metro', epoch, activeModeRef.current, modeEpochRef.current)) {
          return
        }
        setMetroFaresError(error instanceof Error ? error.message : 'Could not load Metro fares')
      })
      .finally(() => {
        if (!controller.signal.aborted) setMetroFaresLoading(false)
      })
    return () => controller.abort()
  }, [metroFareCatalog, metroFaresRetryCount, metroGtfsFares, transportMode])

  useEffect(() => {
    document.title =
      transportMode === 'metro'
        ? 'Namma Radar — Namma Metro · Bengaluru'
        : 'Namma Radar — Your City. Your Movement.'
  }, [transportMode])

  useEffect(() => {
    if (!showResults) return
    const handlePointer = (event: PointerEvent) => {
      if (bmtcSearchWrapRef.current && !bmtcSearchWrapRef.current.contains(event.target as Node)) {
        setShowResults(false)
      }
    }
    window.addEventListener('pointerdown', handlePointer)
    return () => window.removeEventListener('pointerdown', handlePointer)
  }, [showResults])

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const preference = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemDark(preference.matches)
    preference.addEventListener('change', update)
    return () => preference.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    const dark = themeMode === 'dark' || (themeMode === 'system' && systemDark)
    document.documentElement.classList.toggle('dark', dark)
    try {
      localStorage.setItem('bmtcradar-theme', themeMode)
    } catch {
      // Theme still works for this tab if storage is unavailable.
    }
  }, [systemDark, themeMode])

  useEffect(() => {
    if (mapTime === null || playbackRate === 0) return
    const timer = window.setInterval(
      () =>
        setMapTime((time) => {
          if (time === null) return null
          if (!rideVehicleId) return time + playbackRate * 1000
          const latest = historyRef.current.at(-1)?.timestamp ?? time
          return Math.min(latest, time + playbackRate * 1000)
        }),
      1000,
    )
    return () => window.clearInterval(timer)
  }, [mapTime === null, playbackRate, rideVehicleId])

  // Everything people read or tap uses places; stopMap keeps exact positions for route geometry.
  const { stops, stopMap, places: stopPlaces, placeByStopId } = busStops ?? NO_STOPS
  const routes = busRoutes?.routes ?? NO_ROUTES
  const routeMap = useMemo(() => new Map(routes.map((route) => [route.id, route])), [routes])
  const selectedRoute = routeMap.get(selectedRouteId)
  const selectedStop = placeByStopId.get(selectedStopId)
  const resolvedTheme = themeMode === 'system' ? (systemDark ? 'dark' : 'light') : themeMode
  const mapVehicles = useMemo(() => {
    if (mapTime === null) return vehicles
    return vehiclesAtTime(historyRef.current, mapTime)
  }, [mapTime, vehicles])
  const filteredMapVehicles = useMemo(
    () =>
      activeServices.length === 0
        ? mapVehicles
        : mapVehicles.filter((vehicle) =>
            activeServices.includes(serviceTypeFor(vehicle, routeMap.get(vehicle.routeId))),
          ),
    [activeServices, mapVehicles, routeMap],
  )
  const visibleMapVehicles = useMemo(() => {
    if (!mapBounds) return mapVehicles
    return mapVehicles.filter(
      (vehicle) =>
        vehicle.lat >= mapBounds.south &&
        vehicle.lat <= mapBounds.north &&
        vehicle.lon >= mapBounds.west &&
        vehicle.lon <= mapBounds.east,
    )
  }, [mapBounds, mapVehicles])
  const visibleFilteredMapVehicles = useMemo(
    () =>
      activeServices.length === 0
        ? visibleMapVehicles
        : visibleMapVehicles.filter((vehicle) =>
            activeServices.includes(serviceTypeFor(vehicle, routeMap.get(vehicle.routeId))),
          ),
    [activeServices, routeMap, visibleMapVehicles],
  )
  const trackedMapVehicleId = rideVehicleId || followVehicleId || selectedVehicleId
  const vehiclesForMap = useMemo(() => {
    if (filteredMapVehicles.some((vehicle) => vehicle.id === trackedMapVehicleId))
      return filteredMapVehicles
    const tracked = mapVehicles.find((vehicle) => vehicle.id === trackedMapVehicleId)
    return tracked ? [...filteredMapVehicles, tracked] : filteredMapVehicles
  }, [filteredMapVehicles, mapVehicles, trackedMapVehicleId])
  const selectedVehicle = mapVehicles.find((vehicle) => vehicle.id === selectedVehicleId)
  const rideVehicle = mapVehicles.find((vehicle) => vehicle.id === rideVehicleId)
  const rideRoute = routeMap.get(rideVehicle?.routeId ?? selectedRouteId)
  const mapDayStart = istDayStart(mapTime ?? clock)
  const selectedMinute = Math.max(
    0,
    Math.min(1439, Math.floor(((mapTime ?? clock) - mapDayStart) / 60_000)),
  )
  const routePatterns = useMemo(() => {
    if (!selectedRoute) return []
    return (patternShards[selectedRoute.patternBucket] ?? []).filter(
      (pattern) => pattern.routeId === selectedRoute.id,
    )
  }, [patternShards, selectedRoute])
  const selectedPattern = routePatterns.find((pattern) => pattern.id === selectedPatternId)

  useEffect(() => {
    const bucket = selectedRoute?.patternBucket
    if (
      bucket === undefined ||
      patternShards[bucket] ||
      patternRequests.current.has(bucket) ||
      patternErrors[bucket]
    )
      return
    const controller = new AbortController()
    patternRequests.current.add(bucket)
    fetch(`/data/patterns/${String(bucket).padStart(2, '0')}.json`, {
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`Route patterns returned ${response.status}`)
        return response.json() as Promise<Pattern[]>
      })
      .then((data) => setPatternShards((current) => ({ ...current, [bucket]: data })))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        setPatternErrors((current) => ({
          ...current,
          [bucket]: error instanceof Error ? error.message : 'Route details are unavailable',
        }))
      })
      .finally(() => {
        patternRequests.current.delete(bucket)
      })
    return () => controller.abort()
  }, [patternErrors, patternShards, selectedRoute?.patternBucket])

  useEffect(() => {
    if (!routePatterns.length || routePatterns.some((pattern) => pattern.id === selectedPatternId))
      return
    const match = selectedVehicle
      ? closestPattern(routePatterns, stopMap, selectedVehicle)
      : undefined
    setSelectedPatternId(match?.id ?? routePatterns[0]!.id)
  }, [routePatterns, selectedPatternId, selectedVehicle, stopMap])

  // Derived, not state: a loading flag in the effect's own dependencies would re-run it and
  // abort the download it had just started.
  const loadingShapes = Boolean(selectedPattern?.shapeId) && !shapeMap && !shapeError
  useEffect(() => {
    if (!loadingShapes) return
    let active = true
    loadRouteShapes().then(
      (data) => active && setShapeMap(data),
      (error: unknown) =>
        active &&
        setShapeError(error instanceof Error ? error.message : 'Route geometry is unavailable'),
    )
    return () => {
      active = false
    }
  }, [loadingShapes])

  const routeLine = useMemo(() => {
    // Wait for the road geometry instead of flashing straight lines between stops.
    if (!selectedPattern || loadingShapes) return undefined
    const encoded = shapeMap?.[selectedPattern.shapeId]
    if (encoded) return decodePolyline(encoded)
    return selectedPattern.stopIds
      .map((stopId) => stopMap.get(stopId))
      .filter((stop): stop is Stop => Boolean(stop))
      .map((stop) => [stop.lon, stop.lat] as [number, number])
  }, [loadingShapes, selectedPattern, shapeMap, stopMap])

  // The panel describes the bus where it is drawn, so the distance counts down as it drives
  const drawnRideBus = rideBusPose?.vehicleId === rideVehicleId ? rideBusPose : undefined
  const nextRideStop = useMemo(
    () =>
      nextStopAlongRoute(
        selectedPattern,
        routeLine,
        stopMap,
        rideVehicle && drawnRideBus
          ? { ...rideVehicle, lat: drawnRideBus.lat, lon: drawnRideBus.lon }
          : (rideVehicle ?? selectedVehicle),
      ),
    [drawnRideBus, rideVehicle, routeLine, selectedPattern, selectedVehicle, stopMap],
  )
  const handleBusTelemetry = useCallback(
    (vehicleId: string, pose: BusPose, patternId?: string) => {
      if (vehicleId !== rideVehicleId) return
      setRideBusPose({ vehicleId, ...pose })
      // The bus may start its return trip during the ride
      if (patternId) setSelectedPatternId(patternId)
    },
    [rideVehicleId],
  )
  const historyRange = useMemo(() => {
    const first = historyRef.current[0]?.timestamp
    const last = historyRef.current.at(-1)?.timestamp
    return { start: first, end: last }
  }, [feedTimestamp, vehicles])

  useEffect(() => {
    if (!rideVehicleId || mapTime === null || playbackRate === 0) return
    const latest = historyRange.end
    if (latest !== undefined && mapTime >= latest) setPlaybackRate(0)
  }, [historyRange.end, mapTime, playbackRate, rideVehicleId])

  const liveBusCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { routeId } of vehicles) counts.set(routeId, (counts.get(routeId) ?? 0) + 1)
    return counts
  }, [vehicles])
  const busiestLiveRoutes = useMemo(
    () =>
      [...liveBusCounts]
        .sort((a, b) => b[1] - a[1])
        .flatMap(([routeId]) => routeMap.get(routeId) ?? [])
        .slice(0, LANDING_ROUTE_ROWS),
    [liveBusCounts, routeMap],
  )
  const matchedRoutes = useMemo(() => filterBmtcRoutes(routes, query), [query, routes])
  const matchedStops = useMemo(() => filterBmtcStops(stopPlaces, query), [query, stopPlaces])

  const originSuggestions = useMemo(() => {
    if (!originQuery.trim() || originStopId) return []
    return filterBmtcStops(stopPlaces, originQuery, 10)
  }, [originQuery, originStopId, stopPlaces])
  const destinationSuggestions = useMemo(() => {
    if (!destinationQuery.trim() || destinationStopId) return []
    return filterBmtcStops(stopPlaces, destinationQuery, 10)
  }, [destinationQuery, destinationStopId, stopPlaces])

  const clearSelection = useCallback(() => {
    setSelectedRouteId('')
    setSelectedPatternId('')
    setSelectedStopId('')
    setSelectedVehicleId('')
    setFollowVehicleId('')
    setQuery('')
    setShowResults(false)
  }, [])

  const openRoute = useCallback((route: Route, patternId = '') => {
    setSelectedRouteId(route.id)
    setSelectedPatternId(patternId)
    setSelectedStopId('')
    setSelectedVehicleId('')
    setFollowVehicleId('')
    setQuery('')
    setShowResults(false)
  }, [])

  const clearMetroSelection = useCallback(() => {
    setSelectedMetroLineId('')
    setSelectedMetroDirection('')
    setSelectedMetroStationId('')
    setMetroQuery('')
    setMetroShowResults(false)
  }, [])

  const switchTransportMode = useCallback((nextMode: TransportMode) => {
    if (activeModeRef.current === nextMode) return
    activeModeRef.current = nextMode
    modeEpochRef.current += 1
    requestRef.current?.abort()
    bmtcAsyncAbortRef.current?.abort()
    metroAbortRef.current?.abort()
    setRefreshing(false)
    setMetroLoading(false)

    // Clear all BMTC transient selection, search, planner, playback, and tracking state.
    setSelectedRouteId('')
    setSelectedPatternId('')
    setSelectedStopId('')
    setSelectedVehicleId('')
    setFollowVehicleId('')
    setRideVehicleId('')
    setQuery('')
    setShowResults(false)
    setOriginQuery('')
    setDestinationQuery('')
    setOriginStopId('')
    setDestinationStopId('')
    setActiveJourneyField('')
    setJourneyResults([])
    setJourneyError('')
    setJourneyLoading(false)
    setMapTime(null)
    setPlaybackRate(0)
    setTimeDialogOpen(false)

    // Clear all Metro transient selection, search, planner, and tracking state.
    setSelectedMetroLineId('')
    setSelectedMetroDirection('')
    setSelectedMetroStationId('')
    setMetroQuery('')
    setMetroShowResults(false)
    setMetroOriginStationId('')
    setMetroDestinationStationId('')
    setMetroSelectedJourney(undefined)
    setMetroDepartureTimeSec(null)
    setMetroFareCategory('SMART_CARD')
    setMetroPassengerCount(25)
    setMetroFollowActive(false)
    setMetroRideActive(false)
    setMetroRideCamera('chase')
    setMetroRideControlsVisible(true)
    setRideWindowSide('right')
    setRideLightingOverride(undefined)
    setMetroPlaybackPaused(false)
    setMetroPlaybackSpeed(1)
    setMetroWebglFallbackNotice('')
    setMetroTrackingSnapshot(undefined)
    setSelectedMetroTrainId('')
    setFollowMetroTrainId('')
    setMetroFleetRideActive(false)
    setMetroFleetWebglNotice('')
    setMetroCameraResetCount(0)
    metroTimelineRef.current = undefined

    setTransportMode(nextMode)
  }, [])

  const displayMetroLines = useMemo(
    () => (metroNetwork ? buildMetroDisplayLines(metroNetwork, metroPlanned) : []),
    [metroNetwork, metroPlanned],
  )

  const metroLinesById = useMemo(
    () => new Map(displayMetroLines.map((line) => [line.id, line])),
    [displayMetroLines],
  )
  const metroStationsById = useMemo(
    () => new Map((metroNetwork?.stations ?? []).map((station) => [station.id, station])),
    [metroNetwork],
  )

  const metroNetworkTracks = useMemo(
    () =>
      metroNetwork && Object.keys(metroShapes).length > 0
        ? buildMetroNetworkTrackGeometries(metroNetwork, metroShapes, metroInfrastructure)
        : [],
    [metroInfrastructure, metroNetwork, metroShapes],
  )

  const metroEstimator = useMemo(() => {
    if (!metroSelectedJourney || !metroNetwork) return undefined
    const { dateStr } = getIstDateAndTimeSec()
    return createMetroPositionEstimator({
      journey: metroSelectedJourney,
      network: metroNetwork,
      schedules: metroSchedules,
      shapes: metroShapes,
      infrastructure: metroInfrastructure,
      dateStr,
    })
  }, [metroInfrastructure, metroNetwork, metroSchedules, metroSelectedJourney, metroShapes])

  const ensureMetroTimeline = useCallback(
    (forceRestart = false) => {
      if (!metroEstimator || !metroSelectedJourney) return undefined
      if (!forceRestart && metroTimelineRef.current?.journeyId === metroSelectedJourney.id) {
        return metroTimelineRef.current
      }
      const startSec = metroEstimator.journeyStartSec ?? 0
      const endSec = metroEstimator.journeyEndSec ?? 1
      const { timeSec: nowIstSec } = getIstDateAndTimeSec()
      const initialSec =
        !forceRestart &&
        metroDepartureTimeSec === null &&
        nowIstSec > startSec &&
        nowIstSec < endSec
          ? nowIstSec
          : startSec
      const next = createMetroTimeline({
        journeyId: metroSelectedJourney.id,
        startSec,
        endSec,
        initialJourneySec: initialSec,
        speed: metroPlaybackSpeed,
        paused: false,
      })
      metroTimelineRef.current = next
      setMetroPlaybackPaused(false)
      return next
    },
    [metroDepartureTimeSec, metroEstimator, metroPlaybackSpeed, metroSelectedJourney],
  )

  useEffect(() => {
    if (!metroSelectedJourney) {
      setMetroFollowActive(false)
      setMetroRideActive(false)
      setMetroWebglFallbackNotice('')
      setMetroTrackingSnapshot(undefined)
      metroTimelineRef.current = undefined
      return
    }
    if (
      metroTimelineRef.current &&
      metroTimelineRef.current.journeyId !== metroSelectedJourney.id
    ) {
      setMetroFollowActive(false)
      setMetroRideActive(false)
      setMetroWebglFallbackNotice('')
      setMetroTrackingSnapshot(undefined)
      metroTimelineRef.current = undefined
    }
  }, [metroSelectedJourney?.id])

  const handleMetroTelemetrySync = useCallback((nextState: MetroTrackingState) => {
    setMetroTrackingSnapshot(nextState)
    const currentTl = metroTimelineRef.current
    if (nextState.status === 'COMPLETED' && currentTl && !currentTl.paused) {
      metroTimelineRef.current = pauseMetroTimeline(currentTl)
      setMetroPlaybackPaused(true)
    }
  }, [])

  useEffect(() => {
    if (transportMode !== 'metro' || (!metroFollowActive && !metroRideActive) || !metroEstimator) {
      return
    }
    const tl = ensureMetroTimeline(false)
    if (!tl) return
    const syncOnce = () => {
      const currentTl = metroTimelineRef.current
      if (!currentTl) return
      const sec = getMetroTimelineSeconds(currentTl)
      handleMetroTelemetrySync(metroEstimator.estimateAt(sec))
    }
    syncOnce()
    // During active 3D ride, MapCanvas's single rAF loop drives 60fps train motion
    // and emits telemetry (~1Hz / on milestones) without triggering 220ms React renders.
    if (metroPlaybackPaused || metroRideActive) return
    const timer = window.setInterval(syncOnce, 450)
    return () => window.clearInterval(timer)
  }, [
    ensureMetroTimeline,
    handleMetroTelemetrySync,
    metroEstimator,
    metroFollowActive,
    metroPlaybackPaused,
    metroRideActive,
    transportMode,
  ])

  const getMetroLiveTracking = useCallback(
    (nowMs?: number) => {
      const tl = metroTimelineRef.current
      if (!metroEstimator || !tl) return undefined
      const sec = getMetroTimelineSeconds(tl, nowMs)
      return {
        state: metroEstimator.estimateAt(sec),
        cars: metroEstimator.getConsistCarsAt(sec),
      }
    },
    [metroEstimator],
  )

  const toggleMetroFollow = useCallback(() => {
    if (!metroEstimator || !metroSelectedJourney) return
    if (metroFollowActive) {
      setMetroFollowActive(false)
      setMetroWebglFallbackNotice('')
      return
    }
    setFollowMetroTrainId('')
    setMetroFleetRideActive(false)
    const tl = ensureMetroTimeline(false)
    if (tl) {
      setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(tl)))
    }
    setMetroWebglFallbackNotice('')
    setMetroFollowActive(true)
  }, [ensureMetroTimeline, metroEstimator, metroFollowActive, metroSelectedJourney])

  const startMetroRide3D = useCallback(() => {
    if (!metroEstimator || !metroSelectedJourney) return
    setFollowMetroTrainId('')
    setMetroFleetRideActive(false)
    const tl = ensureMetroTimeline(false)
    if (tl) {
      setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(tl)))
    }
    if (!isWebGLAvailable()) {
      setMetroRideActive(false)
      setMetroFollowActive(true)
      setMetroWebglFallbackNotice(
        '3D view is unavailable in this browser (WebGL unavailable). Showing synchronized 2D Metro Follow.',
      )
      return
    }
    setMetroWebglFallbackNotice('')
    setMetroFollowActive(true)
    setMetroRideControlsVisible(true)
    setRideLightingOverride(undefined)
    setMetroRideActive(true)
  }, [ensureMetroTimeline, metroEstimator, metroSelectedJourney])

  const handleMetroWebGLFallback = useCallback(() => {
    if (metroFleetRideActive) {
      setMetroFleetRideActive(false)
      if (selectedMetroTrainId) setFollowMetroTrainId(selectedMetroTrainId)
      setMetroFleetWebglNotice(
        '3D Metro view could not initialize on this device. Showing 2D train follow.',
      )
      return
    }
    setMetroRideActive(false)
    setMetroFollowActive(true)
    setMetroWebglFallbackNotice(
      '3D Metro view could not initialize on this device. Showing synchronized 2D Metro Follow.',
    )
  }, [metroFleetRideActive, selectedMetroTrainId])

  const toggleMetroPlaybackPause = useCallback(() => {
    const tl = metroTimelineRef.current
    if (!tl || !metroEstimator) return
    const next = tl.paused ? resumeMetroTimeline(tl) : pauseMetroTimeline(tl)
    metroTimelineRef.current = next
    setMetroPlaybackPaused(next.paused)
    setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(next)))
  }, [metroEstimator])

  const changeMetroPlaybackSpeed = useCallback(
    (speed: 1 | 2 | 4) => {
      setMetroPlaybackSpeed(speed)
      const tl = metroTimelineRef.current
      if (!tl || !metroEstimator) return
      const next = setMetroTimelineSpeed(tl, speed)
      metroTimelineRef.current = next
      setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(next)))
    },
    [metroEstimator],
  )

  const seekMetroTracking = useCallback(
    (targetSec: number) => {
      const tl = metroTimelineRef.current
      if (!tl || !metroEstimator) return
      const next = seekMetroTimeline(tl, targetSec)
      metroTimelineRef.current = next
      setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(next)))
    },
    [metroEstimator],
  )

  const restartMetroTracking = useCallback(() => {
    if (!metroEstimator) return
    const tl = ensureMetroTimeline(true)
    if (tl) {
      setMetroTrackingSnapshot(metroEstimator.estimateAt(getMetroTimelineSeconds(tl)))
    }
  }, [ensureMetroTimeline, metroEstimator])

  const exitMetroRide3D = useCallback(() => {
    setMetroRideActive(false)
    setMetroFollowActive(false)
  }, [])

  const switchMetroRideToFollow = useCallback(() => {
    setMetroRideActive(false)
    setMetroFollowActive(true)
  }, [])

  const openMetroLine = useCallback((lineId: string) => {
    setSelectedMetroLineId(lineId)
    setSelectedMetroDirection('')
    setSelectedMetroStationId('')
    setMetroQuery('')
    setMetroShowResults(false)
  }, [])

  const openMetroStation = useCallback((stationId: string) => {
    setSelectedMetroStationId(stationId)
    setSelectedMetroLineId('')
    setSelectedMetroDirection('')
    setMetroQuery('')
    setMetroShowResults(false)
  }, [])

  const findJourneys = useCallback(async () => {
    if (!busStops || !originStopId || !destinationStopId || originStopId === destinationStopId)
      return
    const origin = placeByStopId.get(originStopId)
    const destination = placeByStopId.get(destinationStopId)
    if (!origin || !destination) return
    const originPlace = origin.members
    const destinationPlace = destination.members
    bmtcAsyncAbortRef.current?.abort()
    const controller = new AbortController()
    bmtcAsyncAbortRef.current = controller
    const epoch = modeEpochRef.current
    setJourneyLoading(true)
    setJourneyError('')
    setJourneyResults([])
    setActiveJourneyField('')
    try {
      const shards = { ...patternShards }
      const loadPatterns = async (routeIds: Set<string>) => {
        const buckets = new Set(
          [...routeIds].flatMap((routeId) => routeMap.get(routeId)?.patternBucket ?? []),
        )
        await Promise.all(
          [...buckets].map(async (bucket) => {
            if (shards[bucket]) return
            const response = await fetch(`/data/patterns/${String(bucket).padStart(2, '0')}.json`, {
              signal: controller.signal,
            })
            if (!response.ok) throw new Error(`Route patterns returned ${response.status}`)
            shards[bucket] = (await response.json()) as Pattern[]
          }),
        )
        return [...buckets]
          .flatMap((bucket) => shards[bucket] ?? [])
          .filter((pattern) => routeIds.has(pattern.routeId))
      }
      const liveRouteIds = new Set(liveBusCounts.keys())
      const commonRouteIds = commonBmtcRouteIds(originPlace, destinationPlace)
      // Each result lists its buses in order: one for a direct trip, two for one change.
      let trips: JourneyOption[][] = matchDirectBmtcJourneys(
        await loadPatterns(commonRouteIds),
        commonRouteIds,
        new Set(originPlace.map((stop) => stop.id)),
        new Set(destinationPlace.map((stop) => stop.id)),
        routeMap,
        liveRouteIds,
      ).map((option) => [option])
      const isLive = (legs: JourneyOption[]) =>
        legs.every(({ route }) => liveRouteIds.has(route.id))
      // Keep looking while nothing found so far has a live bus; live trips found later go on top.
      const needsMore = () => !trips.length || (liveRouteIds.size > 0 && !trips.some(isLive))
      const addTrips = (found: JourneyOption[][]) => {
        trips = trips.length ? [...found.filter(isLive), ...trips] : found
      }
      if (needsMore()) {
        const originWalks = walkableStops(originPlace, stops)
        const destinationWalks = walkableStops(destinationPlace, stops)
        const nearOrigin = stops.filter((stop) => originWalks.has(stop.id))
        const nearDestination = stops.filter((stop) => destinationWalks.has(stop.id))
        const directMeters = distanceMeters(
          origin.lat,
          origin.lon,
          destination.lat,
          destination.lon,
        )
        addTrips(
          matchNearbyBmtcJourneys(
            await loadPatterns(commonBmtcRouteIds(nearOrigin, nearDestination)),
            originWalks,
            destinationWalks,
            directMeters,
            routeMap,
            liveRouteIds,
          ).map((option) => [option]),
        )
        if (needsMore()) {
          const eitherEndRouteIds = new Set(
            [...nearOrigin, ...nearDestination].flatMap((stop) => stop.routes),
          )
          addTrips(
            matchOneChangeBmtcJourneys(
              await loadPatterns(eitherEndRouteIds),
              originWalks,
              destinationWalks,
              directMeters,
              routeMap,
              stopMap,
              liveRouteIds,
            ),
          )
        }
      }
      if (!isModeResponseCurrent('bmtc', epoch, activeModeRef.current, modeEpochRef.current)) return
      setPatternShards((current) => ({ ...current, ...shards }))
      setJourneyResults(trips)
      if (!trips.length) {
        setJourneyError(NO_JOURNEY_MESSAGE)
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (!isModeResponseCurrent('bmtc', epoch, activeModeRef.current, modeEpochRef.current)) return
      setJourneyError(error instanceof Error ? error.message : 'Journey options are unavailable')
    } finally {
      if (bmtcAsyncAbortRef.current === controller) {
        bmtcAsyncAbortRef.current = undefined
        setJourneyLoading(false)
      }
    }
  }, [
    busStops,
    destinationStopId,
    liveBusCounts,
    originStopId,
    patternShards,
    placeByStopId,
    routeMap,
    stopMap,
    stops,
  ])

  const openStop = useCallback((stop: Stop) => {
    setSelectedStopId(stop.id)
    setShowAllStopRoutes(false)
    setSelectedRouteId('')
    setSelectedPatternId('')
    setSelectedVehicleId('')
    setFollowVehicleId('')
    setQuery('')
    setShowResults(false)
  }, [])

  const handleStopId = useCallback(
    (stopId: string) => {
      const stop = placeByStopId.get(stopId)
      if (stop) openStop(stop)
    },
    [openStop, placeByStopId],
  )

  const handleVehicleId = useCallback(
    (vehicleId: string) => {
      const vehicle = mapVehicles.find((candidate) => candidate.id === vehicleId)
      setSelectedVehicleId(vehicleId)
      setSelectedRouteId(vehicle?.routeId ?? '')
      setSelectedPatternId('')
      setSelectedStopId('')
      setFollowVehicleId('')
      setRideVehicleId((current) => (current ? vehicleId : current))
    },
    [mapVehicles],
  )

  const startRide = () => {
    if (!selectedVehicle) return
    setRideVehicleId(selectedVehicle.id)
    setRideCamera('chase')
    setRideLightingOverride(undefined)
    setRideControlsVisible(true)
    setFollowVehicleId(selectedVehicle.id)
    if (playbackRate !== 0 && ![1, 2, 4].includes(playbackRate)) setPlaybackRate(ridePlaybackSpeed)
  }

  const exitRide = () => {
    setRideVehicleId('')
    setFollowVehicleId('')
    setPlaybackRate(0)
  }

  const toggleRidePlayback = () => {
    if (playbackRate > 0) {
      setPlaybackRate(0)
      return
    }
    if (mapTime === null) {
      setMapTime(historyRange.end ?? clock)
      return
    }
    const end = historyRange.end
    if (end !== undefined && end - mapTime < 2_000 && historyRange.start !== undefined) {
      setMapTime(end - Math.min(120_000, Math.max(0, end - historyRange.start)))
    }
    if (historyRange.start !== undefined && end !== undefined && end > historyRange.start) {
      setPlaybackRate(ridePlaybackSpeed)
      return
    }
  }

  const chooseRidePlaybackSpeed = (speed: 1 | 2 | 4) => {
    setRidePlaybackSpeed(speed)
    if (playbackRate > 0) setPlaybackRate(speed)
  }

  const handleLocate = useCallback(
    (point: { lat: number; lon: number } | undefined, errorMessage?: string) => {
      setLocation(point)
      setLocationError(point ? '' : (errorMessage ?? ''))
      setLocating(false)
    },
    [],
  )

  const handleMapBoundsChange = useCallback((bounds: MapBounds) => {
    setMapBounds((previous) =>
      previous &&
      previous.south === bounds.south &&
      previous.north === bounds.north &&
      previous.west === bounds.west &&
      previous.east === bounds.east
        ? previous
        : bounds,
    )
  }, [])

  const locate = () => {
    setLocationError('')
    setLocating(true)
    setLocateRequest((value) => value + 1)
  }

  const nearbyVehicles = selectedStop
    ? vehicles
        .filter((vehicle) => selectedStop.routes.includes(vehicle.routeId))
        .map((vehicle) => ({
          vehicle,
          distance: distanceMeters(selectedStop.lat, selectedStop.lon, vehicle.lat, vehicle.lon),
        }))
        .filter((item) => item.distance <= 1500)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 6)
    : []
  const routeVehicles = selectedRoute
    ? vehicles.filter((vehicle) => vehicle.routeId === selectedRoute.id)
    : []
  const locationStops = location
    ? stopPlaces
        .map((stop) => ({
          stop,
          distance: distanceMeters(location.lat, location.lon, stop.lat, stop.lon),
        }))
        .filter((item) => item.distance <= 2500)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 6)
    : []
  const locationVehicles = location
    ? vehicles
        .map((vehicle) => ({
          vehicle,
          distance: distanceMeters(location.lat, location.lon, vehicle.lat, vehicle.lon),
        }))
        .filter((item) => item.distance <= 2500)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 5)
    : []
  const secondsOld = feedTimestamp ? Math.max(0, clock / 1000 - feedTimestamp) : undefined

  if (networkError) {
    return (
      <main className="boot-error">
        <div className="brand-mark">
          <Radio size={22} />
        </div>
        <h1>Couldn’t open the BMTC network</h1>
        <p>{networkError}</p>
        <p>
          Build the static data with <code>npm run data:import</code> and reload.
        </p>
      </main>
    )
  }

  const routeCount = busRoutes?.counts.routes.toLocaleString() ?? '…'
  const placeCount = busRoutes?.counts.places.toLocaleString() ?? '…'

  const isAnyRiding = Boolean(
    rideVehicleId || (transportMode === 'metro' && (metroRideActive || metroFleetRideActive)),
  )
  const fleetRideTracking: MetroTrackingState | undefined =
    transportMode === 'metro' && metroFleetRideActive && selectedMetroTrain
      ? {
          mode: 'metro',
          journeyId: selectedMetroTrain.id,
          tripId: selectedMetroTrain.tripId,
          originStationId:
            selectedMetroTrain.previousStationId ?? selectedMetroTrain.currentStationId ?? '',
          destinationStationId: selectedMetroTrain.nextStationId ?? '',
          position: {
            lat: selectedMetroTrain.lat,
            lon: selectedMetroTrain.lon,
            bearing: selectedMetroTrain.bearing,
            speedKmh: selectedMetroTrain.speedKmh,
          },
          currentStopId: selectedMetroTrain.currentStationId,
          currentStationId: selectedMetroTrain.currentStationId,
          previousStationId: selectedMetroTrain.previousStationId,
          nextStopId: selectedMetroTrain.nextStationId,
          nextStationId: selectedMetroTrain.nextStationId,
          nextStopDistanceMeters: selectedMetroTrain.nextStopDistanceMeters,
          completedStationIds: [],
          remainingStationIds: [],
          progressPercentage: selectedMetroTrain.progressPercentage,
          estimatedSpeedKmh: selectedMetroTrain.speedKmh,
          trackingSource: selectedMetroTrain.trackingSource,
          status: selectedMetroTrain.status,
          activeLegIndex: 0,
          activeLineId: selectedMetroTrain.lineId,
          activeLegDistanceMeters: 0,
          isTransferring: false,
          journeyTimeSec: metroFleetSnapshot?.serviceTimeSec ?? selectedMetroTrain.tripStartSec,
          journeyStartSec: selectedMetroTrain.tripStartSec,
          journeyEndSec: selectedMetroTrain.tripEndSec,
          geometrySource: 'shape',
          statusMessage: selectedMetroTrain.sourceLabel,
          updatedAtMs: selectedMetroTrain.observedAtMs,
        }
      : undefined
  const effectiveRideLighting: RideLightingMode =
    rideLightingOverride ?? (resolvedTheme === 'dark' ? 'night' : 'day')
  const cycleRideLighting = () => {
    setRideLightingOverride((current) => {
      const active = current ?? (resolvedTheme === 'dark' ? 'night' : 'day')
      return active === 'day' ? 'sunset' : active === 'sunset' ? 'night' : 'day'
    })
  }
  const shareRide = async () => {
    const title =
      transportMode === 'metro' && metroSelectedJourney
        ? `Namma Metro 3D Ride: ${metroStationsById.get(metroSelectedJourney.originStationId)?.name ?? metroSelectedJourney.originStationId} → ${metroStationsById.get(metroSelectedJourney.destinationStationId)?.name ?? metroSelectedJourney.destinationStationId}`
        : `BMTC 3D Ride: ${rideRoute?.number ?? 'Bus'}`
    const url = window.location.href
    try {
      if (navigator.share) {
        await navigator.share({ title, url })
        return true
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url)
        return true
      }
    } catch {
      // Ignore user-cancelled share sheet or blocked clipboard
    }
    return false
  }

  const toggleChristmasMode = () => {
    // Started inside the click, which is what lets the browser play it
    if (!christmasMode) christmasSound.play()
    setChristmasMode(!christmasMode)
    saveChristmasMode(!christmasMode)
  }
  const rideChristmasControls = (
    <ChristmasControls
      enabled={christmasMode}
      onToggle={toggleChristmasMode}
      sound={christmasSound}
      variant="ghost"
      buttonClassName="ride-top-btn"
    />
  )

  return (
    <main
      className={`app-shell${isAnyRiding ? ' is-riding' : ''}${christmasMode ? ' is-christmas' : ''}`}
    >
      <Suspense fallback={<div className="map-canvas" />}>
        <MapCanvas
          mode={transportMode}
          routes={routes}
          stops={stopPlaces}
          vehicles={vehiclesForMap}
          line={routeLine}
          highlightRouteId={selectedRouteId}
          focusedStop={selectedStop}
          onStop={handleStopId}
          onVehicle={handleVehicleId}
          onBoundsChange={handleMapBoundsChange}
          metro={
            transportMode === 'metro' && metroNetwork
              ? {
                  lines: displayMetroLines,
                  stations: metroNetwork.stations,
                  segments: metroNetwork.segments,
                  shapes: metroShapes,
                  activeFilters: metroFilters,
                  selectedLineId: selectedMetroLineId,
                  selectedStationId: selectedMetroStationId,
                  selectedJourney: metroSelectedJourney,
                  followActive: metroFollowActive,
                  ride:
                    metroRideActive || metroFleetRideActive
                      ? {
                          camera: metroRideCamera,
                          windowSide: rideWindowSide,
                          lighting: effectiveRideLighting,
                        }
                      : undefined,
                  trackingSnapshot: metroTrackingSnapshot,
                  estimatorTracks: metroEstimator?.tracks,
                  networkTracks: metroNetworkTracks,
                  fleetRideActive: metroFleetRideActive,
                  fleetEvaluatedAtMs: metroFleetSnapshot?.evaluatedAtMs,
                  fleetStatus: metroFleetSnapshot?.status,
                  fleetEvaluator:
                    metroFleetProviderRef.current?.id === 'metro-gtfs-schedule'
                      ? metroFleetEvaluator
                      : undefined,
                  cameraResetCount: metroCameraResetCount,
                  getLiveTracking: getMetroLiveTracking,
                  onTrackingTelemetry: handleMetroTelemetrySync,
                  onFleetTrainTelemetry: handleMetroFleetTelemetry,
                  onRideWebGLUnavailable: handleMetroWebGLFallback,
                  onSelectLine: openMetroLine,
                  onSelectStation: openMetroStation,
                  fleetTrains: metroFleetSnapshot?.trains,
                  selectedTrainId: selectedMetroTrainId,
                  followTrainId: followMetroTrainId,
                  onSelectTrain: handleSelectMetroTrain,
                }
              : undefined
          }
          locateRequest={locateRequest}
          location={location}
          onLocate={handleLocate}
          onRequestLocate={locate}
          sidebarCollapsed={sidebarCollapsed}
          mapTheme={resolvedTheme}
          followVehicleId={followVehicleId}
          ride={
            rideVehicleId
              ? {
                  vehicleId: rideVehicleId,
                  camera: rideCamera,
                  windowSide: rideWindowSide,
                  lighting: effectiveRideLighting,
                }
              : undefined
          }
          mapTimestamp={mapTime}
          onBusTelemetry={handleBusTelemetry}
          busStops={stopMap}
          christmasMode={christmasMode}
        />
      </Suspense>

      <aside className={`explorer ${sidebarCollapsed ? 'is-collapsed' : ''}`}>
        <header className="brand-row">
          <button
            className="brand"
            onClick={transportMode === 'metro' ? clearMetroSelection : clearSelection}
            aria-label="Namma Radar home"
          >
            <span className="brand-mark">
              <Radio size={20} strokeWidth={2.25} />
            </span>
            <span className="brand-name">
              Namma<span>Radar</span>
            </span>
          </button>
          <span className="city-tag">BENGALURU</span>
          <button
            className="sidebar-toggle"
            onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
        </header>

        <div className="mode-switcher">
          <ToggleGroup
            type="single"
            value={transportMode}
            onValueChange={(value) => {
              if (isTransportMode(value) && value !== transportMode) {
                switchTransportMode(value)
              }
            }}
            aria-label="Transport mode"
            className="mode-switcher-group"
          >
            <ToggleGroupItem value="bmtc" className="mode-switcher-item">
              <BusFront size={15} />
              <span>BMTC Bus</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="metro" className="mode-switcher-item">
              <TrainFront size={15} />
              <span>Namma Metro</span>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        {christmasSeenRef.current && (
          <Suspense fallback={null}>
            <ChristmasGreeting
              active={christmasMode}
              onDismiss={() =>
                themeControlsRef.current
                  ?.querySelector<HTMLButtonElement>('.christmas-button')
                  ?.focus()
              }
            />
          </Suspense>
        )}

        {transportMode === 'metro' ? (
          <MetroSidebar
            locationError={locationError}
            onDismissLocationError={() => setLocationError('')}
            network={metroNetwork}
            schedules={metroSchedules}
            schedulesLoading={metroSchedulesLoading}
            schedulesError={metroSchedulesError}
            fareCatalog={metroFareCatalog}
            gtfsFares={metroGtfsFares}
            fareMetadata={metroFareMetadata}
            faresLoading={metroFaresLoading}
            faresError={metroFaresError}
            displayLines={displayMetroLines}
            loading={metroLoading}
            error={metroError}
            query={metroQuery}
            searchTab={metroSearchTab}
            showResults={metroShowResults}
            selectedLineId={selectedMetroLineId}
            selectedDirection={selectedMetroDirection}
            selectedStationId={selectedMetroStationId}
            originStationId={metroOriginStationId}
            destinationStationId={metroDestinationStationId}
            selectedJourney={metroSelectedJourney}
            departureTimeSec={metroDepartureTimeSec}
            fareCategory={metroFareCategory}
            passengerCount={metroPassengerCount}
            followActive={metroFollowActive}
            trackingState={metroTrackingSnapshot}
            trackingPaused={metroPlaybackPaused}
            playbackSpeed={metroPlaybackSpeed}
            webglFallbackNotice={metroWebglFallbackNotice}
            activeFilters={metroFilters}
            location={location}
            onQueryChange={setMetroQuery}
            onSearchTabChange={setMetroSearchTab}
            onShowResultsChange={setMetroShowResults}
            onSelectLine={openMetroLine}
            onSelectDirection={setSelectedMetroDirection}
            onSelectStation={openMetroStation}
            onOriginChange={setMetroOriginStationId}
            onDestinationChange={setMetroDestinationStationId}
            onSwapStations={() => {
              setMetroOriginStationId(metroDestinationStationId)
              setMetroDestinationStationId(metroOriginStationId)
            }}
            onSelectJourney={setMetroSelectedJourney}
            onDepartureTimeSecChange={setMetroDepartureTimeSec}
            onFareCategoryChange={setMetroFareCategory}
            onPassengerCountChange={setMetroPassengerCount}
            onToggleFollow={toggleMetroFollow}
            onStartRide3D={startMetroRide3D}
            onTogglePauseFollow={toggleMetroPlaybackPause}
            onPlaybackSpeedChange={changeMetroPlaybackSpeed}
            onSeekTracking={seekMetroTracking}
            onRestartTracking={restartMetroTracking}
            onPlanFromStation={(stationId) => {
              setMetroOriginStationId(stationId)
              if (metroDestinationStationId === stationId) setMetroDestinationStationId('')
              clearMetroSelection()
            }}
            onPlanToStation={(stationId) => {
              setMetroDestinationStationId(stationId)
              if (metroOriginStationId === stationId) setMetroOriginStationId('')
              clearMetroSelection()
            }}
            onClearSelection={clearMetroSelection}
            onResetFilters={() => setMetroFilters(DEFAULT_METRO_FILTERS)}
            onLocate={locate}
            onRetryLoad={() => setMetroRetryCount((count) => count + 1)}
            onRetrySchedules={() => setMetroSchedulesRetryCount((count) => count + 1)}
            onRetryFares={() => {
              clearMetroFareCache()
              setMetroFaresRetryCount((count) => count + 1)
            }}
            fleetSnapshot={metroFleetSnapshot}
            fleetLoading={metroFleetLoading}
            fleetError={metroFleetError}
            fleetStale={metroFleetStale}
            onRetryFleet={() => setMetroFleetRetryCount((count) => count + 1)}
            onSelectFirstTrain={() => {
              const first = metroFleetSnapshot?.trains[0]
              if (first) handleSelectMetroTrain(first.id)
            }}
          />
        ) : (
          <>
            <div ref={bmtcSearchWrapRef} className="search-wrap">
              <Search className="search-icon" size={18} />
              <input
                ref={bmtcSearchInputRef}
                aria-label="Search BMTC bus routes or stops"
                placeholder="Search bus number or stop"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setShowResults(true)
                }}
                onFocus={() => setShowResults(true)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setShowResults(false)
                  if (event.key === 'Enter') {
                    const firstRoute = matchedRoutes[0]
                    if (searchMode === 'routes' && firstRoute) openRoute(firstRoute)
                    if (searchMode === 'stops' && matchedStops[0]) openStop(matchedStops[0])
                  }
                }}
              />
              {query && (
                <button
                  className="search-clear"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                >
                  <X size={15} />
                </button>
              )}
              <button
                className="locate-button"
                onClick={locate}
                title="Use my location"
                aria-label="Use my location"
              >
                <LocateFixed size={17} />
              </button>
              {showResults && (
                <div className="search-popover">
                  <div className="search-tabs">
                    <button
                      className={searchMode === 'routes' ? 'active' : ''}
                      onClick={() => setSearchMode('routes')}
                    >
                      <BusFront size={14} /> Bus number
                    </button>
                    <button
                      className={searchMode === 'stops' ? 'active' : ''}
                      onClick={() => setSearchMode('stops')}
                    >
                      <MapPin size={14} /> Stops
                    </button>
                  </div>
                  <div className="search-results">
                    {searchMode === 'routes'
                      ? matchedRoutes.map((route) => (
                          <RouteRow
                            key={route.id}
                            route={route}
                            liveCount={
                              feedTimestamp ? (liveBusCounts.get(route.id) ?? 0) : undefined
                            }
                            onClick={() => openRoute(route)}
                          />
                        ))
                      : matchedStops.map((stop) => (
                          <StopRow key={stop.id} stop={stop} onClick={() => openStop(stop)} />
                        ))}
                    {((searchMode === 'routes' && matchedRoutes.length === 0) ||
                      (searchMode === 'stops' && matchedStops.length === 0)) && (
                      <p className="empty-results">
                        {searchMode === 'routes'
                          ? busRoutes
                            ? `No bus number found for “${query}”.`
                            : 'Loading routes…'
                          : busStops
                            ? `No stops found for “${query}”.`
                            : 'Loading stops…'}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="feed-strip">
              <span
                className={`feed-indicator ${feedError ? 'offline' : feedTimestamp ? 'on' : 'pending'}`}
              />
              <span className="feed-copy">
                <strong>
                  {feedError
                    ? 'Live feed unavailable'
                    : feedTimestamp
                      ? 'BMTC buses on map'
                      : 'Connecting to live feed'}
                </strong>
                <small>
                  {feedError
                    ? 'Schedule and stops still work'
                    : feedTimestamp
                      ? `${vehicles.length.toLocaleString()} vehicles · ${ago(secondsOld ?? 0)}`
                      : 'Checking current positions'}
                </small>
              </span>
              <button
                className={`refresh-button ${refreshing ? 'spinning' : ''}`}
                onClick={() => void refresh()}
                disabled={refreshing}
                aria-label="Refresh live bus positions"
                title="Refresh live bus positions"
              >
                <RefreshCw size={16} />
              </button>
            </div>

            <div className="panel-scroll">
              {selectedVehicle ? (
                <>
                  <div className="panel-heading">
                    <button className="back-button" onClick={clearSelection}>
                      <ArrowLeft size={17} /> Explore
                    </button>
                    <button
                      className="close-button"
                      onClick={clearSelection}
                      aria-label="Close bus details"
                    >
                      <X size={18} />
                    </button>
                  </div>
                  <section className="vehicle-detail">
                    <span className="eyebrow">
                      <span className="live-dot" /> LIVE VEHICLE
                    </span>
                    <h1>{routeMap.get(selectedVehicle.routeId)?.number ?? 'BMTC bus'}</h1>
                    <p>
                      {routeMap.get(selectedVehicle.routeId)?.name ||
                        'Live position reported by the bus feed'}
                    </p>
                    <div className="fact-row">
                      <span>Last position</span>
                      <strong>{ago(Math.max(0, clock / 1000 - selectedVehicle.timestamp))}</strong>
                    </div>
                    <div className="fact-row">
                      <span>Vehicle ID</span>
                      <strong>{selectedVehicle.id}</strong>
                    </div>
                    <div className="vehicle-actions">
                      <button
                        className={`secondary-button${followVehicleId === selectedVehicle.id ? ' is-active' : ''}`}
                        onClick={() =>
                          setFollowVehicleId((current) =>
                            current === selectedVehicle.id ? '' : selectedVehicle.id,
                          )
                        }
                        aria-pressed={followVehicleId === selectedVehicle.id}
                      >
                        <LocateFixed size={15} />
                        {followVehicleId === selectedVehicle.id ? 'Stop following' : 'Follow bus'}
                      </button>
                      <button className="primary-button" onClick={startRide}>
                        <BusFront size={16} /> Ride in 3D
                      </button>
                    </div>
                    {routeMap.get(selectedVehicle.routeId) && (
                      <button
                        className="primary-button"
                        onClick={() => openRoute(routeMap.get(selectedVehicle.routeId)!)}
                      >
                        <RouteIcon size={16} /> Open route
                      </button>
                    )}
                  </section>
                </>
              ) : selectedRoute ? (
                <>
                  <div className="panel-heading">
                    <button className="back-button" onClick={clearSelection}>
                      <ArrowLeft size={17} /> Explore
                    </button>
                    <button
                      className="close-button"
                      onClick={clearSelection}
                      aria-label="Close route details"
                    >
                      <X size={18} />
                    </button>
                  </div>
                  <section className="route-detail">
                    <div className="route-title">
                      <RouteBadge route={selectedRoute} />
                      <div>
                        <span className="eyebrow">BMTC BUS ROUTE</span>
                        <h1>{selectedRoute.name || 'Bengaluru service'}</h1>
                      </div>
                    </div>
                    {routePatterns.length > 1 && (
                      <label className="direction-select">
                        <span>Direction and stop pattern</span>
                        <span className="select-control">
                          <select
                            value={selectedPattern?.id ?? ''}
                            onChange={(event) => setSelectedPatternId(event.target.value)}
                          >
                            {routePatterns.map((pattern) => (
                              <option key={pattern.id} value={pattern.id}>
                                {routeDirection(pattern, placeByStopId)}
                              </option>
                            ))}
                          </select>
                          <ChevronDown size={16} />
                        </span>
                      </label>
                    )}
                    {!routePatterns.length && (
                      <div className="empty-card pattern-message">
                        {patternErrors[selectedRoute.patternBucket] ? (
                          <>
                            <span>{patternErrors[selectedRoute.patternBucket]}</span>
                            <button
                              className="inline-retry"
                              onClick={() =>
                                setPatternErrors((current) => {
                                  const next = { ...current }
                                  delete next[selectedRoute.patternBucket]
                                  return next
                                })
                              }
                            >
                              Retry
                            </button>
                          </>
                        ) : selectedRoute.patternCount ? (
                          <span>Loading this route’s stop patterns…</span>
                        ) : (
                          <span>No stop pattern is included in this snapshot.</span>
                        )}
                      </div>
                    )}
                    {selectedPattern && (
                      <div className="route-summary">
                        <span>
                          <CircleDot size={15} /> {selectedPattern.stopIds.length} stops
                        </span>
                        <span>
                          <RouteIcon size={15} />{' '}
                          {selectedPattern.headsign ||
                            `Direction ${Number(selectedPattern.direction) + 1}`}
                        </span>
                        {loadingShapes && (
                          <span className="geometry-note">Loading route shape…</span>
                        )}
                        {shapeError && (
                          <>
                            <span className="geometry-note">
                              Road shape unavailable. Showing straight lines between stops.
                            </span>
                            <button
                              type="button"
                              className="inline-retry"
                              onClick={() => setShapeError('')}
                            >
                              Retry
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    <div className="route-live-card">
                      <div className="live-card-icon">
                        <BusFront size={19} />
                      </div>
                      <div>
                        <strong>
                          {routeVehicles.length
                            ? liveBusLabel(routeVehicles.length)
                            : 'No live bus found'}
                        </strong>
                        <small>
                          {routeVehicles.length
                            ? 'Positions refreshed from the feed'
                            : 'This route may not have a current vehicle report'}
                        </small>
                      </div>
                    </div>
                    {selectedPattern && (
                      <>
                        <div className="stops-heading">
                          <span>Stops on this direction</span>
                          <small>Tap a stop to see nearby buses</small>
                        </div>
                        <ol className="stop-timeline">
                          {selectedPattern.stopIds.map((stopId, index) => {
                            const stop = placeByStopId.get(stopId)
                            if (!stop) return null
                            return (
                              <li key={`${stopId}-${index}`}>
                                <button onClick={() => openStop(stop)}>
                                  <span className="timeline-dot">{index + 1}</span>
                                  <span className="timeline-copy">
                                    <strong>{stop.name}</strong>
                                    <small>{stop.routes.length} routes serve this stop</small>
                                  </span>
                                  <ArrowUpRight size={15} />
                                </button>
                              </li>
                            )
                          })}
                        </ol>
                      </>
                    )}
                  </section>
                </>
              ) : selectedStop ? (
                <>
                  <div className="panel-heading">
                    <button className="back-button" onClick={clearSelection}>
                      <ArrowLeft size={17} /> Explore
                    </button>
                    <button
                      className="close-button"
                      onClick={clearSelection}
                      aria-label="Close stop details"
                    >
                      <X size={18} />
                    </button>
                  </div>
                  <section className="stop-detail">
                    <span className="eyebrow">BUS STOP</span>
                    <h1>{selectedStop.name}</h1>
                    <p>
                      {selectedStop.routes.length} BMTC routes serve this stop
                      {selectedStop.members.length > 1 ? ', in all directions' : ''}.
                    </p>
                    {locating && <div className="subtle-note">Finding your location…</div>}
                    {location && (
                      <div className="subtle-note">
                        Your location is shown on the map. Nearby bus distances are approximate.
                      </div>
                    )}
                    <div className="stops-heading">
                      <span>Live buses nearby</span>
                      <small>
                        Within 1.5 km · updated{' '}
                        {secondsOld === undefined ? 'when available' : ago(secondsOld)}
                      </small>
                    </div>
                    {nearbyVehicles.length ? (
                      <div className="nearby-list">
                        {nearbyVehicles.map(({ vehicle, distance }) => {
                          const route = routeMap.get(vehicle.routeId)
                          return (
                            <button
                              key={vehicle.id}
                              className="nearby-bus"
                              onClick={() => handleVehicleId(vehicle.id)}
                            >
                              <RouteBadge
                                route={
                                  route ?? {
                                    id: vehicle.routeId,
                                    number: 'Bus',
                                    name: '',
                                    color: '158263',
                                    patternCount: 0,
                                    patternBucket: 0,
                                  }
                                }
                              />
                              <span>
                                <strong>{route?.name || 'BMTC bus'}</strong>
                                <small>
                                  {Math.round(distance)} m away ·{' '}
                                  {ago(Math.max(0, clock / 1000 - vehicle.timestamp))}
                                </small>
                              </span>
                              <ArrowUpRight size={15} />
                            </button>
                          )
                        })}
                      </div>
                    ) : (
                      <div className="empty-card">
                        <BusFront size={19} />
                        <span>No recent bus positions near this stop.</span>
                      </div>
                    )}
                    <div className="stops-heading route-list-title">
                      <span>Routes at this stop ({selectedStop.routes.length})</span>
                      <small>Choose a route to follow its direction</small>
                    </div>
                    <div className="route-list">
                      {(showAllStopRoutes
                        ? selectedStop.routes
                        : selectedStop.routes.slice(0, 40)
                      ).map((routeId) => {
                        const route = routeMap.get(routeId)
                        return route ? (
                          <RouteRow
                            key={route.id}
                            route={route}
                            liveCount={
                              feedTimestamp ? (liveBusCounts.get(route.id) ?? 0) : undefined
                            }
                            onClick={() => openRoute(route)}
                          />
                        ) : null
                      })}
                    </div>
                    {selectedStop.routes.length > 40 && (
                      <button
                        type="button"
                        className="inline-retry stop-routes-toggle"
                        onClick={() => setShowAllStopRoutes((v) => !v)}
                        aria-expanded={showAllStopRoutes}
                      >
                        {showAllStopRoutes
                          ? 'Show fewer routes'
                          : `Show all ${selectedStop.routes.length} routes`}
                      </button>
                    )}
                  </section>
                </>
              ) : (
                <section className="landing-panel">
                  <span className="eyebrow">THE CITY, IN MOTION</span>
                  <h1>Where’s your bus?</h1>
                  <p>See every live bus in Bengaluru. Tap one to follow it.</p>
                  <section className="journey-planner">
                    <div className="journey-heading">
                      <span>Plan a bus trip</span>
                      <small>Choose your starting and ending stops</small>
                    </div>
                    <div className="journey-fields">
                      <StopPicker
                        label="From"
                        placeholder="Search starting stop"
                        value={originQuery}
                        suggestions={originSuggestions}
                        loading={!busStops}
                        open={activeJourneyField === 'origin'}
                        onFocus={() => setActiveJourneyField('origin')}
                        onBlurOutside={() =>
                          setActiveJourneyField((current) => (current === 'origin' ? '' : current))
                        }
                        onChange={(value) => {
                          setOriginQuery(value)
                          setOriginStopId('')
                          setJourneyResults([])
                          setJourneyError('')
                        }}
                        onSelect={(stop) => {
                          setOriginQuery(stop.name)
                          setOriginStopId(stop.id)
                          setActiveJourneyField('')
                        }}
                        onClear={() => {
                          setOriginQuery('')
                          setOriginStopId('')
                          setJourneyResults([])
                          setJourneyError('')
                        }}
                      />
                      <button
                        className="journey-swap"
                        type="button"
                        onClick={() => {
                          setOriginQuery(destinationQuery)
                          setDestinationQuery(originQuery)
                          setOriginStopId(destinationStopId)
                          setDestinationStopId(originStopId)
                          setJourneyResults([])
                          setJourneyError('')
                        }}
                        aria-label="Swap starting and ending stops"
                        title="Swap stops"
                      >
                        <ArrowRightLeft size={15} />
                      </button>
                      <StopPicker
                        label="To"
                        placeholder="Search destination stop"
                        value={destinationQuery}
                        suggestions={destinationSuggestions}
                        loading={!busStops}
                        open={activeJourneyField === 'destination'}
                        onFocus={() => setActiveJourneyField('destination')}
                        onBlurOutside={() =>
                          setActiveJourneyField((current) =>
                            current === 'destination' ? '' : current,
                          )
                        }
                        onChange={(value) => {
                          setDestinationQuery(value)
                          setDestinationStopId('')
                          setJourneyResults([])
                          setJourneyError('')
                        }}
                        onSelect={(stop) => {
                          setDestinationQuery(stop.name)
                          setDestinationStopId(stop.id)
                          setActiveJourneyField('')
                        }}
                        onClear={() => {
                          setDestinationQuery('')
                          setDestinationStopId('')
                          setJourneyResults([])
                          setJourneyError('')
                        }}
                      />
                    </div>
                    <button
                      className="journey-submit"
                      type="button"
                      disabled={
                        !originStopId ||
                        !destinationStopId ||
                        originStopId === destinationStopId ||
                        journeyLoading
                      }
                      onClick={() => void findJourneys()}
                    >
                      {journeyLoading && <RefreshCw className="journey-spinner" size={15} />}
                      {journeyLoading ? 'Finding buses…' : 'Find buses'}
                    </button>
                    {originStopId && destinationStopId && originStopId === destinationStopId && (
                      <p className="journey-message" role="status" aria-live="polite">
                        Choose two different stops to find buses.
                      </p>
                    )}
                    {journeyError && (
                      <div className="journey-error-box" role="status" aria-live="polite">
                        <p className="journey-message">{journeyError}</p>
                        {journeyError === NO_JOURNEY_MESSAGE && (
                          <button
                            type="button"
                            className="inline-retry"
                            onClick={() => switchTransportMode('metro')}
                          >
                            Check Namma Metro instead
                          </button>
                        )}
                      </div>
                    )}
                    {journeyResults.length > 0 && (
                      <div className="journey-results">
                        {journeyResults[0]?.[0]?.walk && (
                          <p className="journey-message" role="status">
                            {journeyResults.some(
                              (legs) => legs.length !== journeyResults[0]!.length || !legs[0]?.walk,
                            )
                              ? 'Trips with live buses are first. The simpler trips below have no live bus right now.'
                              : journeyResults[0].length > 1
                                ? 'These trips need one change of bus.'
                                : 'These direct buses are a short walk away.'}
                          </p>
                        )}
                        {journeyResults.map((legs) => (
                          <JourneyTrip
                            key={legs.map(({ pattern }) => pattern.id).join('+')}
                            legs={legs}
                            stopMap={placeByStopId}
                            liveBusCounts={liveBusCounts}
                            onOpenRoute={openRoute}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                  <div className="landing-actions">
                    <button
                      type="button"
                      onClick={() => {
                        setSearchMode('routes')
                        setShowResults(true)
                        window.requestAnimationFrame(() => bmtcSearchInputRef.current?.focus())
                      }}
                    >
                      <RouteIcon size={17} />
                      <span>
                        <strong>Explore routes</strong>
                        <small>{routeCount} route records</small>
                      </span>
                      <ArrowUpRight size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchMode('stops')
                        setShowResults(true)
                        window.requestAnimationFrame(() => bmtcSearchInputRef.current?.focus())
                      }}
                    >
                      <MapPin size={17} />
                      <span>
                        <strong>Find a stop</strong>
                        <small>{placeCount} bus stops</small>
                      </span>
                      <ArrowUpRight size={16} />
                    </button>
                  </div>
                  {locationError && (
                    <div className="location-feedback" role="status" aria-live="polite">
                      <span>{locationError}</span>
                      <button
                        type="button"
                        className="location-feedback-close"
                        onClick={() => setLocationError('')}
                        aria-label="Dismiss location notice"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  )}
                  {location && (
                    <section className="nearby-section">
                      <div className="landing-section-title">
                        <span>Near you</span>
                        <small>Within 2.5 km</small>
                      </div>
                      {locationVehicles.length ? (
                        <div className="nearby-list nearby-location-buses">
                          {locationVehicles.map(({ vehicle, distance }) => {
                            const route = routeMap.get(vehicle.routeId)
                            return (
                              <button
                                key={vehicle.id}
                                className="nearby-bus"
                                onClick={() => handleVehicleId(vehicle.id)}
                              >
                                <RouteBadge
                                  route={
                                    route ?? {
                                      id: vehicle.routeId,
                                      number: 'Bus',
                                      name: '',
                                      color: '158263',
                                      patternCount: 0,
                                      patternBucket: 0,
                                    }
                                  }
                                />
                                <span>
                                  <strong>
                                    {route?.number ? `Route ${route.number}` : 'BMTC bus'}
                                  </strong>
                                  <small>
                                    {Math.round(distance)} m away ·{' '}
                                    {ago(Math.max(0, clock / 1000 - vehicle.timestamp))}
                                  </small>
                                </span>
                                <ArrowUpRight size={15} />
                              </button>
                            )
                          })}
                        </div>
                      ) : (
                        <div className="empty-nearby-buses">
                          No recent live bus positions nearby.
                        </div>
                      )}
                      <div className="nearby-stop-list">
                        {locationStops.map(({ stop, distance }) => (
                          <button key={stop.id} onClick={() => openStop(stop)}>
                            <MapPin size={15} />
                            <span>
                              <strong>{stop.name}</strong>
                              <small>
                                {Math.round(distance)} m · {stop.routes.length} routes
                              </small>
                            </span>
                            <ArrowUpRight size={14} />
                          </button>
                        ))}
                        {!locationStops.length && <p>No stops found close to this location.</p>}
                      </div>
                    </section>
                  )}
                  <div className="landing-section-title">
                    <span>
                      {busiestLiveRoutes.length ? 'Live on the road now' : 'Browse routes'}
                    </span>
                    <small>
                      {busiestLiveRoutes.length
                        ? 'Routes with the most live buses'
                        : 'All BMTC routes'}
                    </small>
                  </div>
                  <div className="route-list">
                    {!busRoutes &&
                      Array.from({ length: LANDING_ROUTE_ROWS }, (_, row) => (
                        <RouteRowPlaceholder key={row} />
                      ))}
                    {(busiestLiveRoutes.length
                      ? busiestLiveRoutes
                      : matchedRoutes.slice(0, LANDING_ROUTE_ROWS)
                    ).map((route) => (
                      <RouteRow
                        key={route.id}
                        route={route}
                        liveCount={feedTimestamp ? (liveBusCounts.get(route.id) ?? 0) : undefined}
                        onClick={() => openRoute(route)}
                      />
                    ))}
                  </div>
                  <div className="data-note">
                    <Radio size={15} />
                    <span>
                      Live positions come from a public community feed. Timings and coverage can
                      vary.
                    </span>
                  </div>
                </section>
              )}
            </div>

            <footer className="panel-footer">
              <span>
                {routeCount} routes · {placeCount} stops
              </span>
              <a
                href="https://github.com/reclaimchennai/India_GTFS/tree/main/karnataka"
                target="_blank"
                rel="noreferrer"
              >
                Data and credits <ArrowUpRight size={12} />
              </a>
            </footer>
          </>
        )}
      </aside>

      {rideVehicleId && (
        <RidePanel
          vehicle={rideVehicle}
          speedMps={drawnRideBus?.speedMps}
          routeNumber={rideRoute?.number}
          routeName={rideRoute?.name}
          nextStop={
            nextRideStop
              ? { name: nextRideStop.stop.name, distance: nextRideStop.distance }
              : undefined
          }
          camera={rideCamera}
          windowSide={rideWindowSide}
          lighting={effectiveRideLighting}
          visible={rideControlsVisible}
          time={mapTime}
          playbackRate={playbackRate}
          playbackSpeed={ridePlaybackSpeed}
          historyStart={historyRange.start}
          historyEnd={historyRange.end}
          onCamera={setRideCamera}
          onWindowSide={setRideWindowSide}
          onCycleLighting={cycleRideLighting}
          onShare={shareRide}
          christmasControls={rideChristmasControls}
          onTogglePlayback={toggleRidePlayback}
          onPlaybackSpeed={chooseRidePlaybackSpeed}
          onSeek={(time) => {
            setPlaybackRate(0)
            setMapTime(time)
          }}
          onLive={() => {
            setPlaybackRate(0)
            setMapTime(null)
          }}
          onHide={() => setRideControlsVisible(false)}
          onShow={() => setRideControlsVisible(true)}
          onExit={exitRide}
        />
      )}

      {transportMode === 'metro' &&
        metroRideActive &&
        metroSelectedJourney &&
        metroTrackingSnapshot && (
          <RidePanel
            mode="metro"
            metro={{
              tracking: metroTrackingSnapshot,
              routeTitle: `${metroStationsById.get(metroSelectedJourney.originStationId)?.name ?? metroSelectedJourney.originStationId} → ${metroStationsById.get(metroSelectedJourney.destinationStationId)?.name ?? metroSelectedJourney.destinationStationId}`,
              activeLine: metroTrackingSnapshot.activeLineId
                ? metroLinesById.get(metroTrackingSnapshot.activeLineId)
                : undefined,
              stationsById: metroStationsById,
              paused: metroPlaybackPaused,
              onResetCamera: handleResetMetroCamera,
              onRestart: restartMetroTracking,
              onSwitchToFollow: switchMetroRideToFollow,
            }}
            camera={metroRideCamera}
            windowSide={rideWindowSide}
            lighting={effectiveRideLighting}
            visible={metroRideControlsVisible}
            time={null}
            playbackRate={metroPlaybackPaused ? 0 : metroPlaybackSpeed}
            playbackSpeed={metroPlaybackSpeed}
            onCamera={setMetroRideCamera}
            onWindowSide={setRideWindowSide}
            onCycleLighting={cycleRideLighting}
            onShare={shareRide}
            christmasControls={rideChristmasControls}
            onTogglePlayback={toggleMetroPlaybackPause}
            onPlaybackSpeed={changeMetroPlaybackSpeed}
            onSeek={seekMetroTracking}
            onLive={() => {}}
            onHide={() => setMetroRideControlsVisible(false)}
            onShow={() => setMetroRideControlsVisible(true)}
            onExit={exitMetroRide3D}
          />
        )}

      {transportMode === 'metro' &&
        !metroRideActive &&
        metroFleetRideActive &&
        selectedMetroTrain &&
        fleetRideTracking && (
          <RidePanel
            mode="metro"
            metro={{
              tracking: fleetRideTracking,
              routeTitle: `${metroLinesById.get(selectedMetroTrain.lineId)?.name ?? selectedMetroTrain.lineId} → ${selectedMetroTrain.headsign || 'Terminus'}`,
              activeLine: metroLinesById.get(selectedMetroTrain.lineId),
              stationsById: metroStationsById,
              paused: false,
              isFleetMode: true,
              fleetSourceLabel: selectedMetroTrain.sourceLabel,
              fleetStale: metroFleetStale,
              trainIndex: selectedMetroTrainIndex,
              totalTrains: metroFleetSnapshot?.trainCount ?? 1,
              onPrevTrain: () => handleSwitchMetroTrain(-1),
              onNextTrain: () => handleSwitchMetroTrain(1),
              onResetCamera: handleResetMetroCamera,
              onRestart: () => {},
              onSwitchToFollow: switchMetroFleetRideToFollow,
            }}
            camera={metroRideCamera}
            windowSide={rideWindowSide}
            lighting={effectiveRideLighting}
            visible={metroRideControlsVisible}
            time={null}
            playbackRate={1}
            playbackSpeed={1}
            onCamera={setMetroRideCamera}
            onWindowSide={setRideWindowSide}
            onCycleLighting={cycleRideLighting}
            onShare={shareRide}
            christmasControls={rideChristmasControls}
            onTogglePlayback={() => {}}
            onPlaybackSpeed={() => {}}
            onSeek={() => {}}
            onLive={() => {}}
            onHide={() => setMetroRideControlsVisible(false)}
            onShow={() => setMetroRideControlsVisible(true)}
            onExit={exitMetroFleetRide3D}
          />
        )}

      {transportMode === 'metro' &&
        !metroRideActive &&
        !metroFleetRideActive &&
        selectedMetroTrain && (
          <MetroFleetTrainCard
            train={selectedMetroTrain}
            line={metroLinesById.get(selectedMetroTrain.lineId)}
            stationsById={metroStationsById}
            following={followMetroTrainId === selectedMetroTrain.id}
            stale={metroFleetStale}
            trainIndex={selectedMetroTrainIndex}
            totalTrains={metroFleetSnapshot?.trainCount ?? 1}
            webglFallbackNotice={metroFleetWebglNotice}
            onToggleFollow={handleToggleFollowMetroTrain}
            onStartRide3D={startMetroFleetRide3D}
            onPrevTrain={() => handleSwitchMetroTrain(-1)}
            onNextTrain={() => handleSwitchMetroTrain(1)}
            onResetCamera={handleResetMetroCamera}
            onSelectStation={openMetroStation}
            onClose={handleCloseMetroTrain}
          />
        )}

      <div className="map-top-controls">
        {transportMode === 'bmtc' && (
          <Button
            variant="outline"
            className="map-time-trigger"
            onClick={() => setTimeDialogOpen(true)}
            aria-label="Open map time controls"
          >
            <Clock3 size={16} />
            <strong>{formatIstTime(mapTime ?? clock)}</strong>
            <span>IST</span>
            <ChevronDown size={14} />
          </Button>
        )}
        <div
          ref={themeControlsRef}
          className="theme-controls"
          role="group"
          aria-label="Map appearance"
        >
          {(
            [
              ['light', Sun, 'Light mode'],
              ['dark', Moon, 'Dark mode'],
              ['system', Monitor, 'Use system theme'],
            ] as const
          ).map(([mode, Icon, title]) => (
            <Button
              key={mode}
              variant={themeMode === mode ? 'default' : 'outline'}
              size="icon"
              className="theme-button"
              onClick={() => setThemeMode(mode)}
              aria-label={title}
              aria-pressed={themeMode === mode}
              title={title}
            >
              <Icon size={16} />
            </Button>
          ))}
          <ChristmasControls
            enabled={christmasMode}
            onToggle={toggleChristmasMode}
            sound={christmasSound}
            variant="outline"
            buttonClassName="theme-button"
          />
        </div>
      </div>

      {transportMode === 'metro' ? (
        <>
          <div className="map-status">
            <span
              className={`status-pip ${
                metroNetwork &&
                !metroError &&
                !metroFleetError &&
                !metroFleetStale &&
                metroFleetSnapshot?.status === 'ok' &&
                metroFleetSnapshot.trainCount > 0
                  ? 'live'
                  : ''
              }`}
            />
            <strong key={metroBadge.title}>{metroBadge.title}</strong>
            <span className="status-detail" key={metroBadge.detail}>
              {metroBadge.detail}
            </span>
            {metroLoading && <RefreshCw className="status-spin" size={12} />}
          </div>
          {metroNetwork && (
            <MetroNetworkFilters
              lines={displayMetroLines}
              activeFilters={metroFilters}
              onFiltersChange={setMetroFilters}
            />
          )}
        </>
      ) : (
        <>
          <div className="map-status">
            <span className={`status-pip ${feedTimestamp && !feedError ? 'live' : ''}`} />
            <strong>
              {mapTime !== null
                ? 'Map playback'
                : feedTimestamp && !feedError
                  ? 'Live positions'
                  : 'Live buses'}
            </strong>
            <span>
              {mapTime !== null
                ? mapVehicles.length
                  ? `${visibleFilteredMapVehicles.length.toLocaleString()} buses at ${formatIstTime(mapTime)} IST`
                  : 'No captured positions at this time'
                : feedError
                  ? 'Realtime feed is unavailable'
                  : feedTimestamp
                    ? `${visibleFilteredMapVehicles.length.toLocaleString()} buses shown`
                    : 'Map data loaded'}
            </span>
            {refreshing && <RefreshCw className="status-spin" size={12} />}
          </div>

          <div className="service-filter" role="group" aria-label="Filter buses by service type">
            <ToggleGroup
              type="multiple"
              value={activeServices}
              onValueChange={(value) => setActiveServices(value as ServiceType[])}
              variant="outline"
              size="sm"
              spacing={1}
              aria-label="Bus service types"
            >
              {serviceTypes.map(({ id, label }) => {
                const count = visibleMapVehicles.filter(
                  (vehicle) => serviceTypeFor(vehicle, routeMap.get(vehicle.routeId)) === id,
                ).length
                return (
                  <ToggleGroupItem
                    key={id}
                    value={id}
                    aria-label={`${label}, ${count} buses`}
                    className={`service-filter-item service-${id}`}
                  >
                    <span className="service-dot" />
                    {label}
                    <span className="service-count">{count}</span>
                  </ToggleGroupItem>
                )
              })}
            </ToggleGroup>
          </div>
        </>
      )}

      <Dialog open={timeDialogOpen} onOpenChange={setTimeDialogOpen}>
        <DialogContent className="map-time-dialog">
          <DialogHeader>
            <DialogTitle>Map time</DialogTitle>
            <DialogDescription>
              Review BMTC positions captured during this session.
            </DialogDescription>
          </DialogHeader>
          <div className="time-day-row">
            <Button
              variant="outline"
              size="icon"
              aria-label="Previous day"
              disabled={
                historyRange.start === undefined ||
                mapDayStart - 86_400_000 + 86_399_000 < historyRange.start
              }
              title={
                historyRange.start === undefined
                  ? 'No earlier positions captured in this session'
                  : 'Previous day'
              }
              onClick={() => {
                setPlaybackRate(0)
                setMapTime(mapDayStart - 86_400_000 + selectedMinute * 60_000)
              }}
            >
              <ChevronLeft />
            </Button>
            <div className="time-readout">
              <strong>
                {formatIstTime(mapTime ?? clock)} <small>IST</small>
              </strong>
              <span>{formatIstDate(mapTime ?? clock)}</span>
            </div>
            <Button
              variant="outline"
              size="icon"
              aria-label="Next day"
              disabled={
                historyRange.end === undefined || mapDayStart + 86_400_000 > historyRange.end
              }
              title={
                historyRange.end === undefined
                  ? 'Cannot jump past the latest captured position'
                  : 'Next day'
              }
              onClick={() => {
                setPlaybackRate(0)
                setMapTime(mapDayStart + 86_400_000 + selectedMinute * 60_000)
              }}
            >
              <ChevronRight />
            </Button>
          </div>
          <div className="time-slider-wrap">
            <Slider
              aria-label="Map time in Indian Standard Time"
              min={0}
              max={1439}
              step={1}
              value={[selectedMinute]}
              onValueChange={(value) => {
                setPlaybackRate(0)
                setMapTime(mapDayStart + (value[0] ?? 0) * 60_000)
              }}
            />
            <div className="time-slider-labels">
              <span>00:00</span>
              <span>12:00</span>
              <span>23:59</span>
            </div>
          </div>
          <section className="playback-speed" aria-label="Playback speed">
            <h3>Playback speed</h3>
            <div className="playback-options">
              {([0, 1, 2, 4, 10, 60, 300] as const).map((speed) => (
                <Button
                  key={speed}
                  variant={playbackRate === speed ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => {
                    if (mapTime === null) setMapTime(clock)
                    setPlaybackRate(speed)
                  }}
                  aria-pressed={playbackRate === speed}
                >
                  {speed === 0 ? (
                    playbackRate === 0 ? (
                      <Pause size={15} />
                    ) : (
                      <Play size={15} />
                    )
                  ) : (
                    `${speed}×`
                  )}
                  {speed === 0 && 'Pause'}
                </Button>
              ))}
            </div>
          </section>
          <p className="time-history-note">
            {historyRange.start !== undefined && historyRange.end !== undefined
              ? `Captured in this session: ${formatIstTime(historyRange.start)}–${formatIstTime(historyRange.end)} IST (max 6 hours). `
              : 'No live positions captured in this session yet. '}
            The public BMTC feed does not include archived timetable playback.
          </p>
          <Button
            className="back-to-now"
            onClick={() => {
              setMapTime(null)
              setPlaybackRate(0)
              setTimeDialogOpen(false)
            }}
          >
            <RotateCcw size={16} /> Back to now
          </Button>
        </DialogContent>
      </Dialog>
    </main>
  )
}

export default App
