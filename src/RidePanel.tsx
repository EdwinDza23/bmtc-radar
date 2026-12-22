import {
  ArrowLeft,
  BusFront,
  Eye,
  EyeOff,
  Navigation,
  Orbit,
  Pause,
  Play,
  RotateCcw,
  Route as RouteIcon,
  TrainFront,
  X,
} from 'lucide-react'
import { Button } from './components/ui/button'
import { Slider } from './components/ui/slider'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'
import type { RideCamera } from './core/tracking'
import type { TransportMode } from './core/transport-mode'
import { formatSecondsOfDay } from './features/metro/metro-routing'
import type { MetroTrackingState } from './features/metro/metro-tracking'
import type { MetroLine, MetroStation } from './features/metro/metro.types'
import type { Vehicle } from './types'

export type { RideCamera }

type MetroRideProps = {
  tracking: MetroTrackingState
  routeTitle: string
  activeLine?: MetroLine
  stationsById: Map<string, MetroStation>
  paused: boolean
  onRestart: () => void
  onSwitchToFollow: () => void
}

type Props = {
  mode?: TransportMode
  vehicle?: Vehicle
  routeNumber?: string
  routeName?: string
  nextStop?: { name: string; distance: number }
  metro?: MetroRideProps
  camera: RideCamera
  visible: boolean
  time: number | null
  playbackRate: number
  playbackSpeed: 1 | 2 | 4
  historyStart?: number
  historyEnd?: number
  onCamera: (camera: RideCamera) => void
  onTogglePlayback: () => void
  onPlaybackSpeed: (speed: 1 | 2 | 4) => void
  onSeek: (time: number) => void
  onLive: () => void
  onHide: () => void
  onShow: () => void
  onExit: () => void
}

const cameras: { id: RideCamera; label: string; Icon: typeof Navigation }[] = [
  { id: 'front', label: 'Front', Icon: BusFront },
  { id: 'orbit', label: 'Orbit', Icon: Orbit },
  { id: 'chase', label: 'Chase', Icon: Navigation },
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

export function RidePanel({
  mode = 'bmtc',
  vehicle,
  routeNumber,
  routeName,
  nextStop,
  metro,
  camera,
  visible,
  time,
  playbackRate,
  playbackSpeed,
  historyStart,
  historyEnd,
  onCamera,
  onTogglePlayback,
  onPlaybackSpeed,
  onSeek,
  onLive,
  onHide,
  onShow,
  onExit,
}: Props) {
  if (!visible) {
    return (
      <Button
        className="ride-show-controls"
        variant="default"
        onClick={onShow}
        aria-label="Show ride controls"
        title="Show ride controls"
      >
        <Eye size={16} /> Show controls
      </Button>
    )
  }

  if (mode === 'metro' && metro) {
    const { tracking, routeTitle, activeLine, stationsById, paused, onRestart, onSwitchToFollow } =
      metro
    const startSec = tracking.journeyStartSec ?? 0
    const endSec = tracking.journeyEndSec ?? 1
    const canSeek = tracking.trackingSource !== 'UNAVAILABLE' && endSec > startSec
    const clampedSec = Math.max(startSec, Math.min(endSec, tracking.journeyTimeSec))
    const nextStation = tracking.nextStationId
      ? stationsById.get(tracking.nextStationId)
      : undefined
    const sourceLabel =
      tracking.trackingSource === 'SCHEDULED'
        ? 'Schedule-based'
        : tracking.trackingSource === 'ESTIMATED'
          ? 'Estimated (Frequency)'
          : 'Tracking unavailable'
    const isCompleted = tracking.status === 'COMPLETED'

    return (
      <section className="ride-panel" aria-label="3D Metro ride controls">
        <div className="ride-panel-head">
          <Button
            className="ride-exit"
            variant="ghost"
            size="icon"
            onClick={onExit}
            aria-label="Exit 3D Ride and return to map"
            title="Back to map"
          >
            <ArrowLeft size={19} />
          </Button>
          <div className="ride-route-title">
            <span
              className="ride-route-badge"
              style={
                activeLine
                  ? { background: activeLine.color, color: activeLine.textColor || '#ffffff' }
                  : undefined
              }
            >
              {activeLine?.shortName || 'M'}
            </span>
            <div>
              <strong>{routeTitle}</strong>
              <span>
                {sourceLabel} · {formatSecondsOfDay(clampedSec)} IST
              </span>
            </div>
          </div>
          <Button
            className="ride-hide"
            variant="ghost"
            size="icon"
            onClick={onHide}
            aria-label="Hide ride controls"
            title="Hide controls"
          >
            <EyeOff size={17} />
          </Button>
          <Button
            className="ride-close"
            variant="ghost"
            size="icon"
            onClick={onExit}
            aria-label="Exit 3D Ride and return to map"
            title="Exit 3D Ride"
          >
            <X size={17} />
          </Button>
        </div>

        <div className="ride-telemetry">
          <div className="ride-speed-block">
            <strong>
              {tracking.estimatedSpeedKmh === undefined
                ? '—'
                : Math.round(tracking.estimatedSpeedKmh)}
            </strong>
            <span>km/h est.</span>
            <small>
              {tracking.trackingSource === 'UNAVAILABLE'
                ? 'Unavailable'
                : tracking.isTransferring
                  ? 'Interchange transfer'
                  : tracking.status === 'AT_STATION'
                    ? 'At station'
                    : tracking.status === 'COMPLETED'
                      ? 'Arrived'
                      : 'Schedule estimate'}
            </small>
          </div>
          <div className="ride-next-stop">
            <span className="ride-next-label">NEXT STATION</span>
            <strong>
              {isCompleted ? 'Destination reached' : (nextStation?.name ?? 'Station unavailable')}
            </strong>
            <small>
              {isCompleted
                ? `100% complete`
                : `${tracking.nextStopDistanceMeters !== undefined ? distanceLabel(tracking.nextStopDistanceMeters) : '—'} · ${tracking.remainingStationIds.length} left · ${Math.round(tracking.progressPercentage)}%`}
            </small>
          </div>
          <div className="ride-playback">
            <Button
              className="ride-play-button"
              variant="default"
              size="icon"
              onClick={isCompleted ? onRestart : onTogglePlayback}
              aria-label={
                isCompleted
                  ? 'Replay Metro 3D ride'
                  : paused
                    ? 'Resume Metro 3D ride'
                    : 'Pause Metro 3D ride'
              }
              title={isCompleted ? 'Replay journey' : paused ? 'Resume' : 'Pause'}
            >
              {isCompleted ? (
                <RotateCcw size={17} />
              ) : paused ? (
                <Play size={17} fill="currentColor" />
              ) : (
                <Pause size={17} fill="currentColor" />
              )}
            </Button>
            <span>{isCompleted ? 'DONE' : paused ? 'PAUSED' : `${playbackSpeed}×`}</span>
          </div>
        </div>

        <div className="ride-timeline-row">
          <span>{canSeek ? formatSecondsOfDay(startSec) : '—'}</span>
          <Slider
            aria-label="Metro journey timeline position"
            min={startSec}
            max={endSec}
            step={5}
            value={[clampedSec]}
            disabled={!canSeek}
            onValueChange={(value) => {
              const next = value[0]
              if (next !== undefined) onSeek(next)
            }}
          />
          <span>{canSeek ? formatSecondsOfDay(endSec) : '—'}</span>
        </div>

        <div className="ride-control-row">
          <div className="ride-speed-options" role="group" aria-label="Metro playback speed">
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
          <ToggleGroup
            className="ride-camera-options"
            type="single"
            value={camera}
            onValueChange={(value) => {
              if (value === 'chase' || value === 'front' || value === 'orbit') onCamera(value)
            }}
            aria-label="Metro ride camera"
          >
            {cameras.map(({ id, label, Icon }) => {
              const ViewIcon = id === 'front' ? TrainFront : Icon
              return (
                <ToggleGroupItem
                  key={id}
                  className="ride-camera-option"
                  value={id}
                  aria-label={`${label} camera`}
                  title={`${label} camera`}
                >
                  <ViewIcon size={15} /> {label}
                </ToggleGroupItem>
              )
            })}
          </ToggleGroup>
          <div className="ride-status">
            <RouteIcon size={14} />
            <span>{sourceLabel}</span>
            <Button
              className="ride-live-button"
              variant="ghost"
              size="xs"
              onClick={onSwitchToFollow}
            >
              2D Follow
            </Button>
          </div>
        </div>
      </section>
    )
  }

  const canSeek =
    historyStart !== undefined && historyEnd !== undefined && historyEnd > historyStart
  const displayTime = time ?? historyEnd ?? Date.now()
  const actualSpeed = vehicle?.speed

  return (
    <section className="ride-panel" aria-label="3D bus ride controls">
      <div className="ride-panel-head">
        <Button
          className="ride-exit"
          variant="ghost"
          size="icon"
          onClick={onExit}
          aria-label="Exit 3D Ride and return to map"
          title="Back to map"
        >
          <ArrowLeft size={19} />
        </Button>
        <div className="ride-route-title">
          <span className="ride-route-badge">{routeNumber || 'BMTC'}</span>
          <div>
            <strong>{routeName || 'BMTC bus ride'}</strong>
            <span>{time === null ? 'Live GPS' : `${formatTime(displayTime)} IST`}</span>
          </div>
        </div>
        <Button
          className="ride-hide"
          variant="ghost"
          size="icon"
          onClick={onHide}
          aria-label="Hide ride controls"
          title="Hide controls"
        >
          <EyeOff size={17} />
        </Button>
        <Button
          className="ride-close"
          variant="ghost"
          size="icon"
          onClick={onExit}
          aria-label="Exit 3D Ride and return to map"
          title="Exit 3D Ride"
        >
          <X size={17} />
        </Button>
      </div>

      <div className="ride-telemetry">
        <div className="ride-speed-block">
          <strong>{actualSpeed === undefined ? '—' : Math.round(actualSpeed * 3.6)}</strong>
          <span>km/h actual</span>
          {!vehicle && <small>Waiting for GPS</small>}
          {vehicle && actualSpeed === undefined && <small>Speed unavailable</small>}
        </div>
        <div className="ride-next-stop">
          <span className="ride-next-label">NEXT STOP</span>
          <strong>{nextStop?.name ?? 'Stop information unavailable'}</strong>
          <small>
            {nextStop
              ? `${distanceLabel(nextStop.distance)} · ETA unavailable`
              : 'Using published BMTC stop data'}
          </small>
        </div>
        <div className="ride-playback">
          <Button
            className="ride-play-button"
            variant="default"
            size="icon"
            onClick={onTogglePlayback}
            aria-label={
              time === null
                ? 'Pause live ride'
                : playbackRate > 0
                  ? 'Pause GPS playback'
                  : 'Play GPS history'
            }
            title={
              time === null
                ? 'Pause live view'
                : playbackRate > 0
                  ? 'Pause playback'
                  : 'Play recorded GPS positions'
            }
          >
            {time === null || playbackRate > 0 ? (
              <Pause size={17} fill="currentColor" />
            ) : (
              <Play size={17} fill="currentColor" />
            )}
          </Button>
          <span>{time === null ? 'LIVE' : playbackRate > 0 ? `${playbackRate}×` : 'PAUSED'}</span>
        </div>
      </div>

      <div className="ride-timeline-row">
        <span>{historyStart === undefined ? 'LIVE' : formatTime(historyStart)}</span>
        <Slider
          aria-label="Recorded BMTC GPS playback position"
          min={historyStart ?? 0}
          max={historyEnd ?? 1}
          step={1_000}
          value={[canSeek ? Math.max(historyStart!, Math.min(historyEnd!, displayTime)) : 0]}
          disabled={!canSeek}
          onValueChange={(value) => {
            const next = value[0]
            if (next !== undefined) onSeek(next)
          }}
        />
        <span>{historyEnd === undefined ? 'LIVE' : formatTime(historyEnd)}</span>
      </div>

      <div className="ride-control-row">
        <div className="ride-speed-options" role="group" aria-label="GPS playback speed">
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
        <ToggleGroup
          className="ride-camera-options"
          type="single"
          value={camera}
          onValueChange={(value) => {
            if (value === 'chase' || value === 'front' || value === 'orbit') onCamera(value)
          }}
          aria-label="Ride camera"
        >
          {cameras.map(({ id, label, Icon }) => (
            <ToggleGroupItem
              key={id}
              className="ride-camera-option"
              value={id}
              aria-label={`${label} camera`}
              title={`${label} camera`}
            >
              <Icon size={15} /> {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="ride-status">
          <RouteIcon size={14} />
          <span>
            {vehicle ? `GPS ${formatTime(vehicle.timestamp * 1_000)}` : 'Waiting for bus GPS'}
          </span>
          {time !== null && (
            <Button className="ride-live-button" variant="ghost" size="xs" onClick={onLive}>
              Live
            </Button>
          )}
        </div>
      </div>
    </section>
  )
}
