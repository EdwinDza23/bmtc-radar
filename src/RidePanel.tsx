import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  Bird,
  BusFront,
  Check,
  ChevronLeft,
  ChevronRight,
  Compass,
  Crosshair,
  Eye,
  EyeOff,
  Maximize2,
  Minimize2,
  Moon,
  Navigation,
  Orbit,
  PanelsTopLeft,
  Pause,
  Play,
  RotateCcw,
  Scan,
  Share2,
  Sun,
  Sunset,
  TrainFront,
} from 'lucide-react'
import { Button } from './components/ui/button'
import { Slider } from './components/ui/slider'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'
import {
  isMetroRideCamera,
  isRideCamera,
  type RideCamera,
  type RideLightingMode,
  type WindowSide,
} from './core/tracking'
import type { TransportMode } from './core/transport-mode'
import { formatSecondsOfDay } from './features/metro/metro-routing'
import type { MetroTrackingState } from './features/metro/metro-tracking'
import type { MetroLine, MetroStation } from './features/metro/metro.types'
import type { Vehicle } from './types'

export type { RideCamera, RideLightingMode, WindowSide }

type MetroRideProps = {
  tracking: MetroTrackingState
  routeTitle: string
  activeLine?: MetroLine
  stationsById: Map<string, MetroStation>
  paused: boolean
  isFleetMode?: boolean
  fleetSourceLabel?: string
  fleetStale?: boolean
  trainIndex?: number
  totalTrains?: number
  onPrevTrain?: () => void
  onNextTrain?: () => void
  onResetCamera?: () => void
  onRestart: () => void
  onSwitchToFollow: () => void
}

type Props = {
  mode?: TransportMode
  vehicle?: Vehicle
  /** Speed the bus is drawn at, worked out from its GPS positions. */
  speedMps?: number
  routeNumber?: string
  routeName?: string
  nextStop?: { name: string; distance: number }
  metro?: MetroRideProps
  camera: RideCamera
  windowSide: WindowSide
  lighting: RideLightingMode
  visible: boolean
  christmasControls?: ReactNode
  time: number | null
  playbackRate: number
  playbackSpeed: 1 | 2 | 4
  historyStart?: number
  historyEnd?: number
  onCamera: (camera: RideCamera) => void
  onWindowSide: (side: WindowSide) => void
  onCycleLighting: () => void
  onShare: () => Promise<boolean> | boolean
  onTogglePlayback: () => void
  onPlaybackSpeed: (speed: 1 | 2 | 4) => void
  onSeek: (time: number) => void
  onLive: () => void
  onHide: () => void
  onShow: () => void
  onExit: () => void
}

const CAMERAS: { id: RideCamera; label: string; shortcut: string; Icon: typeof Navigation }[] = [
  { id: 'chase', label: 'Chase', shortcut: '1', Icon: Navigation },
  { id: 'front', label: 'Front', shortcut: '2', Icon: TrainFront },
  { id: 'window', label: 'Window', shortcut: '3', Icon: PanelsTopLeft },
  { id: 'side', label: 'Side', shortcut: '4', Icon: Scan },
  { id: 'orbit', label: 'Orbit', shortcut: '5', Icon: Orbit },
  { id: 'aerial', label: 'Aerial', shortcut: '6', Icon: Bird },
  { id: 'map', label: 'Map', shortcut: '7', Icon: Compass },
]

const METRO_CAMERAS: {
  id: 'front' | 'orbit' | 'chase'
  label: string
  shortcut: string
  Icon: typeof Navigation
}[] = [
  { id: 'front', label: 'Front', shortcut: '1', Icon: TrainFront },
  { id: 'orbit', label: 'Orbit', shortcut: '2', Icon: Orbit },
  { id: 'chase', label: 'Chase', shortcut: '3', Icon: Navigation },
]

function formatTime(timestamp: number) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(timestamp)
}

function distanceLabel(metres: number) {
  return metres >= 1_000 ? `${(metres / 1_000).toFixed(1)} km` : `${Math.round(metres)} m`
}

function lightingLabel(mode: RideLightingMode): string {
  if (mode === 'day') return 'Switch lighting to sunset'
  if (mode === 'sunset') return 'Switch lighting to night'
  return 'Switch lighting to daylight'
}

export function RidePanel({
  mode = 'bmtc',
  vehicle,
  speedMps,
  routeNumber,
  routeName,
  nextStop,
  metro,
  camera,
  windowSide,
  lighting,
  visible,
  christmasControls,
  time,
  playbackRate,
  playbackSpeed,
  historyStart,
  historyEnd,
  onCamera,
  onWindowSide,
  onCycleLighting,
  onShare,
  onTogglePlayback,
  onPlaybackSpeed,
  onSeek,
  onLive,
  onHide,
  onShow,
  onExit,
}: Props) {
  const [isFullscreen, setIsFullscreen] = useState(() => Boolean(document.fullscreenElement))
  const [shareCopied, setShareCopied] = useState(false)
  const [idleHidden, setIdleHidden] = useState(false)
  const hoveringControlsRef = useRef(false)
  const idleTimerRef = useRef<number | undefined>(undefined)
  const shareTimerRef = useRef<number | undefined>(undefined)

  const isMetro = mode === 'metro' && Boolean(metro)
  const isFleetMetro = isMetro && Boolean(metro?.isFleetMode)
  const visibleCameras = isMetro ? METRO_CAMERAS : CAMERAS
  const isCompleted = isMetro && !isFleetMetro && metro?.tracking.status === 'COMPLETED'
  const isPlaying = isMetro ? !metro?.paused && !isCompleted : time === null || playbackRate > 0

  const resetIdleTimer = useCallback(() => {
    setIdleHidden(false)
    if (idleTimerRef.current !== undefined) window.clearTimeout(idleTimerRef.current)
    if (!visible || !isPlaying || hoveringControlsRef.current) return
    idleTimerRef.current = window.setTimeout(() => {
      if (!hoveringControlsRef.current) setIdleHidden(true)
    }, 5200)
  }, [isPlaying, visible])

  useEffect(() => {
    resetIdleTimer()
    const wake = () => resetIdleTimer()
    window.addEventListener('pointermove', wake, { passive: true })
    window.addEventListener('pointerdown', wake, { passive: true })
    window.addEventListener('touchstart', wake, { passive: true })
    window.addEventListener('keydown', wake)
    return () => {
      if (idleTimerRef.current !== undefined) window.clearTimeout(idleTimerRef.current)
      window.removeEventListener('pointermove', wake)
      window.removeEventListener('pointerdown', wake)
      window.removeEventListener('touchstart', wake)
      window.removeEventListener('keydown', wake)
    }
  }, [resetIdleTimer])

  useEffect(() => {
    const syncFullscreen = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', syncFullscreen)
    return () => document.removeEventListener('fullscreenchange', syncFullscreen)
  }, [])

  useEffect(
    () => () => {
      if (shareTimerRef.current !== undefined) window.clearTimeout(shareTimerRef.current)
    },
    [],
  )

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen()
        setIsFullscreen(false)
      } else if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen()
        setIsFullscreen(true)
      } else {
        setIsFullscreen((prev) => !prev)
      }
    } catch {
      setIsFullscreen((prev) => !prev)
    }
  }, [])

  const handleShare = useCallback(async () => {
    const shared = await onShare()
    if (shared) {
      setShareCopied(true)
      if (shareTimerRef.current !== undefined) window.clearTimeout(shareTimerRef.current)
      shareTimerRef.current = window.setTimeout(() => setShareCopied(false), 2000)
    }
  }, [onShare])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return

      if (event.code === 'Space' && !isFleetMetro && target?.getAttribute('role') !== 'button') {
        event.preventDefault()
        if (isCompleted && metro) metro.onRestart()
        else onTogglePlayback()
        return
      }
      if ((event.key === 'r' || event.key === 'R') && isMetro && metro?.onResetCamera) {
        metro.onResetCamera()
        return
      }
      if (event.key >= '1' && event.key <= '7') {
        const nextCam = visibleCameras[Number(event.key) - 1]?.id
        if (nextCam) onCamera(nextCam)
        return
      }
      if (event.key === 'l' || event.key === 'L') {
        onCycleLighting()
        return
      }
      if ((event.key === 'w' || event.key === 'W') && !isMetro && camera === 'window') {
        onWindowSide(windowSide === 'right' ? 'left' : 'right')
        return
      }
      if (event.key === 'f' || event.key === 'F') {
        void toggleFullscreen()
        return
      }
      if (event.key === 'h' || event.key === 'H') {
        if (visible) onHide()
        else onShow()
        return
      }
      if (event.key === 'Escape') {
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {})
        } else if (!visible) {
          onShow()
        } else {
          onExit()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    camera,
    isCompleted,
    isFleetMetro,
    isMetro,
    metro,
    onCamera,
    onCycleLighting,
    onExit,
    onHide,
    onShow,
    onTogglePlayback,
    onWindowSide,
    toggleFullscreen,
    visible,
    visibleCameras,
    windowSide,
  ])

  if (!visible) {
    return (
      <div className="ride-minimal-dock">
        <Button
          className="ride-show-controls"
          variant="default"
          onClick={onShow}
          aria-label="Show ride controls"
          title="Show ride controls (H)"
        >
          <Eye size={15} /> Show controls
        </Button>
        {!isFleetMetro && (
          <Button
            className="ride-minimal-btn"
            variant="ghost"
            size="icon"
            onClick={isCompleted && metro ? metro.onRestart : onTogglePlayback}
            aria-label={isCompleted ? 'Replay ride' : isPlaying ? 'Pause ride' : 'Resume ride'}
            title={isCompleted ? 'Replay' : isPlaying ? 'Pause' : 'Resume'}
          >
            {isCompleted ? (
              <RotateCcw size={15} />
            ) : isPlaying ? (
              <Pause size={15} fill="currentColor" />
            ) : (
              <Play size={15} fill="currentColor" />
            )}
          </Button>
        )}
      </div>
    )
  }

  const LightingIcon = lighting === 'night' ? Sun : lighting === 'sunset' ? Moon : Sunset

  const badgeText = isMetro ? metro?.activeLine?.shortName || 'M' : routeNumber || 'BMTC'
  const badgeStyle =
    isMetro && metro?.activeLine
      ? { background: metro.activeLine.color, color: metro.activeLine.textColor || '#ffffff' }
      : undefined
  const titleText = isMetro ? metro!.routeTitle : routeName || 'BMTC bus ride'

  const metroStartSec = metro?.tracking.journeyStartSec ?? 0
  const metroEndSec = metro?.tracking.journeyEndSec ?? 1
  const metroClampedSec = metro
    ? Math.max(metroStartSec, Math.min(metroEndSec, metro.tracking.journeyTimeSec))
    : 0
  const metroSourceLabel = metro
    ? isFleetMetro
      ? (metro.fleetSourceLabel ?? 'Scheduled / Estimated')
      : metro.tracking.trackingSource === 'SCHEDULED'
        ? 'Schedule-based'
        : metro.tracking.trackingSource === 'ESTIMATED'
          ? 'Estimated (Frequency)'
          : 'Tracking unavailable'
    : ''

  const bmtcCanSeek =
    historyStart !== undefined && historyEnd !== undefined && historyEnd > historyStart
  const bmtcDisplayTime = time ?? historyEnd ?? Date.now()
  const subtitleText = isMetro
    ? `${metroSourceLabel}${metro?.fleetStale ? ' · Updating…' : ''} · ${formatSecondsOfDay(metroClampedSec)} IST`
    : time === null
      ? 'Live GPS'
      : `${formatTime(bmtcDisplayTime)} IST`

  const nextStation =
    isMetro && metro?.tracking.nextStationId
      ? metro.stationsById.get(metro.tracking.nextStationId)
      : undefined
  const currentStation =
    isMetro && metro?.tracking.currentStationId
      ? metro.stationsById.get(metro.tracking.currentStationId)
      : undefined

  const speedDisplay = isMetro
    ? metro?.tracking.estimatedSpeedKmh === undefined
      ? '—'
      : Math.round(metro.tracking.estimatedSpeedKmh)
    : speedMps === undefined
      ? '—'
      : Math.round(speedMps * 3.6)

  const speedUnit = 'km/h est.'
  const speedCaption = isMetro
    ? metro!.tracking.trackingSource === 'UNAVAILABLE'
      ? 'Unavailable'
      : metro!.tracking.isTransferring
        ? 'Interchange transfer'
        : metro!.tracking.status === 'AT_STATION'
          ? currentStation?.name
            ? `At ${currentStation.name}`
            : 'At station'
          : metro!.tracking.status === 'COMPLETED'
            ? 'Arrived'
            : currentStation?.name
              ? `Near ${currentStation.name}`
              : 'Schedule estimate'
    : !vehicle
      ? 'Waiting for GPS'
      : speedMps === undefined
        ? 'Speed unavailable'
        : speedMps < 0.5
          ? 'Waiting'
          : 'From live GPS'

  const primaryStopHeading = isMetro
    ? isCompleted
      ? 'Destination reached'
      : (nextStation?.name ?? (isFleetMetro ? 'Terminus' : 'Station unavailable'))
    : (nextStop?.name ?? 'Stop information unavailable')

  const primaryStopMeta = isMetro
    ? isCompleted
      ? `100% complete · Arrived ${metro?.tracking.estimatedArrivalSec !== undefined ? formatSecondsOfDay(metro.tracking.estimatedArrivalSec) : ''}`
      : isFleetMetro
        ? `${metro!.tracking.nextStopDistanceMeters !== undefined ? distanceLabel(metro!.tracking.nextStopDistanceMeters) : '—'} · ${Math.round(metro!.tracking.progressPercentage)}% trip`
        : `${metro!.tracking.nextStopDistanceMeters !== undefined ? distanceLabel(metro!.tracking.nextStopDistanceMeters) : '—'} · ${metro!.tracking.remainingStationIds.length} left · ${Math.round(metro!.tracking.progressPercentage)}%${metro!.tracking.estimatedArrivalSec !== undefined ? ` · ETA ${formatSecondsOfDay(metro!.tracking.estimatedArrivalSec)}` : ''}`
    : nextStop
      ? `${distanceLabel(nextStop.distance)} · ETA unavailable`
      : 'Using published BMTC stop data'

  const canSeek = isMetro
    ? metro!.tracking.trackingSource !== 'UNAVAILABLE' && metroEndSec > metroStartSec
    : bmtcCanSeek

  const bindHover = {
    onMouseEnter: () => {
      hoveringControlsRef.current = true
      setIdleHidden(false)
    },
    onMouseLeave: () => {
      hoveringControlsRef.current = false
      resetIdleTimer()
    },
    onFocusCapture: () => {
      hoveringControlsRef.current = true
      setIdleHidden(false)
    },
    onBlurCapture: () => {
      hoveringControlsRef.current = false
      resetIdleTimer()
    },
  }

  return (
    <div
      className={`ride-hud${idleHidden ? ' is-idle-hidden' : ''}`}
      role="region"
      aria-label={isMetro ? '3D Metro ride controls' : '3D bus ride controls'}
    >
      <header className="ride-top-bar" {...bindHover}>
        <div className="ride-top-left">
          <Button
            className="ride-top-btn"
            variant="ghost"
            size="icon"
            onClick={onExit}
            aria-label="Exit 3D Ride and return to map"
            title="Back to map (Esc)"
          >
            <ArrowLeft size={18} />
          </Button>
          <div className="ride-identity-pill">
            <span className="ride-route-badge" style={badgeStyle}>
              {badgeText}
            </span>
            <div className="ride-identity-text">
              <strong>{titleText}</strong>
              <span>{subtitleText}</span>
              {camera !== 'map' && (
                <span className="ride-traffic-note">
                  {isMetro
                    ? 'Buses marked “Live” are real'
                    : time === null
                      ? 'BMTC buses are live'
                      : 'BMTC buses follow recorded GPS'}
                  {' · other traffic is simulated'}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="ride-top-actions">
          {isMetro && (
            <Button
              className="ride-top-pill"
              variant="ghost"
              size="sm"
              onClick={metro!.onSwitchToFollow}
              title="Switch to 2D Follow view"
            >
              2D Follow
            </Button>
          )}
          {isMetro && metro?.onResetCamera && (
            <Button
              className="ride-top-btn"
              variant="ghost"
              size="icon"
              onClick={metro.onResetCamera}
              aria-label="Reset camera"
              title="Reset camera (R)"
            >
              <Crosshair size={17} />
            </Button>
          )}
          {!isMetro && time !== null && (
            <Button className="ride-top-pill is-live-pill" variant="ghost" size="sm" onClick={onLive}>
              Live GPS
            </Button>
          )}
          <Button
            className="ride-top-btn"
            variant="ghost"
            size="icon"
            onClick={() => void handleShare()}
            aria-label={shareCopied ? 'Ride link copied' : 'Share ride link'}
            title={shareCopied ? 'Link copied' : 'Share ride'}
          >
            {shareCopied ? <Check size={17} /> : <Share2 size={17} />}
          </Button>
          <Button
            className="ride-top-btn"
            variant="ghost"
            size="icon"
            onClick={onCycleLighting}
            aria-label={lightingLabel(lighting)}
            title={`${lightingLabel(lighting)} (L)`}
          >
            <LightingIcon size={17} />
          </Button>
          {christmasControls}
          <Button
            className="ride-top-btn"
            variant="ghost"
            size="icon"
            onClick={() => void toggleFullscreen()}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            title={isFullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
          >
            {isFullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </Button>
          <Button
            className="ride-top-btn"
            variant="ghost"
            size="icon"
            onClick={onHide}
            aria-label="Hide ride controls"
            title="Hide controls (H)"
          >
            <EyeOff size={17} />
          </Button>
        </div>
      </header>

      <section className="ride-panel" {...bindHover}>
        {!isMetro && camera === 'window' && (
          <div className="ride-seat-bar" role="group" aria-label="Window seat side">
            <button
              type="button"
              className="ride-seat-btn"
              aria-pressed={windowSide === 'left'}
              onClick={() => onWindowSide('left')}
            >
              <ChevronLeft size={14} /> Left window
            </button>
            <button
              type="button"
              className="ride-seat-btn"
              aria-pressed={windowSide === 'right'}
              onClick={() => onWindowSide('right')}
            >
              Right window <ChevronRight size={14} />
            </button>
          </div>
        )}

        <div className="ride-telemetry">
          <div className="ride-speed-block">
            <strong>{speedDisplay}</strong>
            <span>{speedUnit}</span>
            <small>{speedCaption}</small>
          </div>
          <div className="ride-next-stop">
            <span className="ride-next-label">{isMetro ? 'NEXT STATION' : 'NEXT STOP'}</span>
            <strong>{primaryStopHeading}</strong>
            <small>{primaryStopMeta}</small>
          </div>
          {isFleetMetro ? (
            <div className="ride-fleet-switcher" role="group" aria-label="Switch active Metro train">
              <Button
                className="ride-top-btn"
                variant="ghost"
                size="icon"
                onClick={metro?.onPrevTrain}
                disabled={!metro?.onPrevTrain || (metro?.totalTrains ?? 0) <= 1}
                aria-label="Previous active train"
                title="Previous train"
              >
                <ChevronLeft size={16} />
              </Button>
              <span className="ride-fleet-count">
                {(metro?.trainIndex ?? 0) + 1}/{Math.max(1, metro?.totalTrains ?? 1)}
              </span>
              <Button
                className="ride-top-btn"
                variant="ghost"
                size="icon"
                onClick={metro?.onNextTrain}
                disabled={!metro?.onNextTrain || (metro?.totalTrains ?? 0) <= 1}
                aria-label="Next active train"
                title="Next train"
              >
                <ChevronRight size={16} />
              </Button>
            </div>
          ) : (
            <div className="ride-playback">
              <Button
                className="ride-play-button"
                variant="default"
                size="icon"
                onClick={isCompleted && metro ? metro.onRestart : onTogglePlayback}
                aria-label={
                  isMetro
                    ? isCompleted
                      ? 'Replay Metro 3D ride'
                      : metro!.paused
                        ? 'Resume Metro 3D ride'
                        : 'Pause Metro 3D ride'
                    : time === null
                      ? 'Pause live ride'
                      : playbackRate > 0
                        ? 'Pause GPS playback'
                        : 'Play GPS history'
                }
                title={
                  isCompleted
                    ? 'Replay journey'
                    : isPlaying
                      ? 'Pause (Space)'
                      : 'Play (Space)'
                }
              >
                {isCompleted ? (
                  <RotateCcw size={16} />
                ) : isPlaying ? (
                  <Pause size={16} fill="currentColor" />
                ) : (
                  <Play size={16} fill="currentColor" />
                )}
              </Button>
              <div
                className="ride-speed-options"
                role="group"
                aria-label={isMetro ? 'Metro playback speed' : 'GPS playback speed'}
              >
                {([1, 2, 4] as const).map((speed) => (
                  <Button
                    key={speed}
                    className="ride-speed-option"
                    variant={playbackSpeed === speed ? 'secondary' : 'ghost'}
                    size="sm"
                    onClick={() => onPlaybackSpeed(speed)}
                    aria-pressed={playbackSpeed === speed}
                  >
                    {speed}×
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>

        {isFleetMetro ? (
          <div className="ride-fleet-progress-row" aria-label="Trip progress">
            <span>{formatSecondsOfDay(metroStartSec)}</span>
            <div className="ride-fleet-progress-track">
              <div
                className="ride-fleet-progress-fill"
                style={{
                  width: `${Math.max(2, Math.min(100, metro?.tracking.progressPercentage ?? 0))}%`,
                  background: metro?.activeLine?.color ?? '#168567',
                }}
              />
            </div>
            <span>{formatSecondsOfDay(metroEndSec)}</span>
          </div>
        ) : (
          <div className="ride-timeline-row">
            <span>
              {isMetro
                ? canSeek
                  ? formatSecondsOfDay(metroStartSec)
                  : '—'
                : historyStart === undefined
                  ? 'LIVE'
                  : formatTime(historyStart)}
            </span>
            <Slider
              aria-label={
                isMetro ? 'Metro journey timeline position' : 'Recorded BMTC GPS playback position'
              }
              min={isMetro ? metroStartSec : (historyStart ?? 0)}
              max={isMetro ? metroEndSec : (historyEnd ?? 1)}
              step={isMetro ? 5 : 1_000}
              value={[
                isMetro
                  ? metroClampedSec
                  : canSeek
                    ? Math.max(historyStart!, Math.min(historyEnd!, bmtcDisplayTime))
                    : 0,
              ]}
              disabled={!canSeek}
              onValueChange={(value) => {
                const next = value[0]
                if (next !== undefined) onSeek(next)
              }}
            />
            <span>
              {isMetro
                ? canSeek
                  ? formatSecondsOfDay(metroEndSec)
                  : '—'
                : historyEnd === undefined
                  ? 'LIVE'
                  : formatTime(historyEnd)}
            </span>
          </div>
        )}

        <div className="ride-control-row">
          <ToggleGroup
            className={`ride-camera-options${isMetro ? ' is-metro' : ''}`}
            type="single"
            value={camera}
            onValueChange={(value) => {
              if (isMetro) {
                if (isMetroRideCamera(value)) onCamera(value)
              } else if (isRideCamera(value)) {
                onCamera(value)
              }
            }}
            aria-label={isMetro ? 'Metro ride camera' : 'Ride camera'}
          >
            {visibleCameras.map(({ id, label, shortcut, Icon }) => {
              const ViewIcon = !isMetro && id === 'front' ? BusFront : Icon
              return (
                <ToggleGroupItem
                  key={id}
                  className="ride-camera-option"
                  value={id}
                  aria-label={`${label} camera`}
                  title={`${label} camera (${shortcut})`}
                >
                  <ViewIcon size={15} />
                  <span>{label}</span>
                </ToggleGroupItem>
              )
            })}
          </ToggleGroup>
        </div>
      </section>

      {idleHidden && (
        <div className="ride-minimal-dock">
          <Button
            className="ride-show-controls"
            variant="default"
            onClick={resetIdleTimer}
            aria-label="Reveal ride controls"
          >
            <Eye size={14} /> Controls
          </Button>
        </div>
      )}
    </div>
  )
}
