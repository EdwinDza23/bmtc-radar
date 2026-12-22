import {
  ArrowLeft,
  BusFront,
  Eye,
  EyeOff,
  Navigation,
  Orbit,
  Pause,
  Play,
  Route as RouteIcon,
  X,
} from 'lucide-react'
import { Button } from './components/ui/button'
import { Slider } from './components/ui/slider'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'
import type { RideCamera } from './core/tracking'
import type { Vehicle } from './types'

export type { RideCamera }

type Props = {
  vehicle?: Vehicle
  routeNumber?: string
  routeName?: string
  nextStop?: { name: string; distance: number }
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
  { id: 'chase', label: 'Chase', Icon: Navigation },
  { id: 'front', label: 'Front', Icon: BusFront },
  { id: 'orbit', label: 'Orbit', Icon: Orbit },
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
  vehicle,
  routeNumber,
  routeName,
  nextStop,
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
  const canSeek =
    historyStart !== undefined && historyEnd !== undefined && historyEnd > historyStart
  const displayTime = time ?? historyEnd ?? Date.now()
  const actualSpeed = vehicle?.speed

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
