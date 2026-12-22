import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Pause,
  Play,
  RotateCcw,
  TrainFront,
  X,
} from 'lucide-react'
import { Button } from '../../../components/ui/button'
import { Slider } from '../../../components/ui/slider'
import { formatSecondsOfDay, type MetroJourneyOption } from '../metro-routing'
import type { MetroTrackingState } from '../metro-tracking'
import type { MetroLine, MetroStation } from '../metro.types'

type Props = {
  journey: MetroJourneyOption
  tracking: MetroTrackingState
  linesById: Map<string, MetroLine>
  stationsById: Map<string, MetroStation>
  paused: boolean
  playbackSpeed: 1 | 2 | 4
  webglFallbackNotice?: string
  onTogglePause: () => void
  onPlaybackSpeed: (speed: 1 | 2 | 4) => void
  onSeek: (timeSec: number) => void
  onRestart: () => void
  onStartRide3D: () => void
  onStopFollow: () => void
  onInspectStation: (stationId: string) => void
}

function formatDistance(metres?: number): string {
  if (metres === undefined) return '—'
  return metres >= 1_000 ? `${(metres / 1_000).toFixed(1)} km` : `${Math.round(metres)} m`
}

function trackingBadgeInfo(tracking: MetroTrackingState): {
  label: string
  toneClass: string
} {
  if (tracking.trackingSource === 'UNAVAILABLE') {
    return { label: 'Tracking unavailable', toneClass: 'is-unavailable' }
  }
  if (tracking.trackingSource === 'SCHEDULED') {
    return { label: 'Schedule-based', toneClass: 'is-scheduled' }
  }
  return { label: 'Estimated', toneClass: 'is-estimated' }
}

function statusHeadline(tracking: MetroTrackingState): string {
  if (tracking.trackingSource === 'UNAVAILABLE') return 'Schedule or geometry unavailable'
  if (tracking.status === 'COMPLETED') return 'Arrived at destination'
  if (tracking.status === 'UPCOMING') return 'Scheduled departure ahead'
  if (tracking.isTransferring) return 'Interchange transfer'
  if (tracking.status === 'AT_STATION') return 'At station'
  return 'In progress along route'
}

export function MetroFollowPanel({
  journey,
  tracking,
  linesById,
  stationsById,
  paused,
  playbackSpeed,
  webglFallbackNotice,
  onTogglePause,
  onPlaybackSpeed,
  onSeek,
  onRestart,
  onStartRide3D,
  onStopFollow,
  onInspectStation,
}: Props) {
  const badge = trackingBadgeInfo(tracking)
  const activeLine = tracking.activeLineId ? linesById.get(tracking.activeLineId) : undefined
  const currentStation = tracking.currentStationId
    ? stationsById.get(tracking.currentStationId)
    : undefined
  const nextStation = tracking.nextStationId ? stationsById.get(tracking.nextStationId) : undefined
  const prevStation = tracking.previousStationId
    ? stationsById.get(tracking.previousStationId)
    : undefined

  const startSec = tracking.journeyStartSec ?? 0
  const endSec = tracking.journeyEndSec ?? 1
  const canSeek = tracking.trackingSource !== 'UNAVAILABLE' && endSec > startSec
  const clampedTimeSec = Math.max(startSec, Math.min(endSec, tracking.journeyTimeSec))
  const completedSet = new Set(tracking.completedStationIds)
  const remainingCount = tracking.remainingStationIds.length

  return (
    <section className="metro-follow-card" aria-label="Metro journey tracking">
      <div className="metro-follow-head">
        <div className="metro-follow-title">
          <span
            className="metro-line-badge is-sm"
            style={{
              backgroundColor: activeLine?.color ?? '#168567',
              color: activeLine?.textColor ?? '#ffffff',
            }}
          >
            {activeLine?.shortName ?? 'M'}
          </span>
          <div>
            <div className="metro-follow-badges">
              <span className={`metro-tracking-pill ${badge.toneClass}`}>{badge.label}</span>
              <span className="metro-follow-state-text">{statusHeadline(tracking)}</span>
            </div>
            <strong>
              {stationsById.get(journey.originStationId)?.name ?? journey.originStationId} →{' '}
              {stationsById.get(journey.destinationStationId)?.name ?? journey.destinationStationId}
            </strong>
          </div>
        </div>
        <button
          type="button"
          className="metro-follow-close"
          onClick={onStopFollow}
          aria-label="Stop following Metro journey"
          title="Stop following"
        >
          <X size={16} />
        </button>
      </div>

      {webglFallbackNotice && (
        <div className="metro-follow-fallback" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{webglFallbackNotice}</span>
        </div>
      )}

      {tracking.trackingSource === 'UNAVAILABLE' ? (
        <div className="metro-follow-unavailable" role="status">
          <strong>Live or scheduled train position unavailable</strong>
          <p>{tracking.statusMessage}</p>
        </div>
      ) : (
        <>
          <div className="metro-follow-metrics">
            <div>
              <span>{tracking.status === 'AT_STATION' ? 'Current station' : 'Nearest / from'}</span>
              <strong>{currentStation?.name ?? '—'}</strong>
              {prevStation && prevStation.id !== currentStation?.id && (
                <small>Prev: {prevStation.name}</small>
              )}
            </div>
            <div>
              <span>Next station</span>
              <strong>
                {tracking.status === 'COMPLETED'
                  ? 'Destination reached'
                  : (nextStation?.name ?? '—')}
              </strong>
              <small>
                {tracking.status === 'COMPLETED'
                  ? '0 stations left'
                  : `${formatDistance(tracking.nextStopDistanceMeters)} · ${remainingCount} left`}
              </small>
            </div>
            <div>
              <span>Est. train speed</span>
              <strong>
                {tracking.estimatedSpeedKmh === undefined
                  ? '—'
                  : `${Math.round(tracking.estimatedSpeedKmh)} km/h`}
              </strong>
              <small>
                {tracking.estimatedArrivalSec !== undefined
                  ? `ETA ${formatSecondsOfDay(tracking.estimatedArrivalSec)} IST`
                  : 'Schedule estimate'}
              </small>
            </div>
          </div>

          {tracking.isTransferring && tracking.activeInterchange && (
            <div className="metro-interchange-callout" role="status">
              <ArrowRightLeft size={13} aria-hidden="true" />
              <span>
                Transferring at <strong>{tracking.activeInterchange.stationName}</strong> from{' '}
                {linesById.get(tracking.activeInterchange.fromLineId)?.name ??
                  tracking.activeInterchange.fromLineId}{' '}
                to{' '}
                {linesById.get(tracking.activeInterchange.toLineId)?.name ??
                  tracking.activeInterchange.toLineId}
              </span>
            </div>
          )}

          <div className="metro-follow-progress-block">
            <div className="metro-follow-progress-meta">
              <span>Journey progress</span>
              <strong>{Math.round(tracking.progressPercentage)}%</strong>
            </div>
            <div
              className="metro-follow-progress-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(tracking.progressPercentage)}
              aria-label="Metro journey progress"
            >
              <div
                style={{
                  width: `${Math.max(0, Math.min(100, tracking.progressPercentage))}%`,
                  backgroundColor: activeLine?.color ?? '#168567',
                }}
              />
            </div>
            <div className="metro-follow-timeline-row">
              <span>{formatSecondsOfDay(startSec)}</span>
              <Slider
                aria-label="Metro journey simulation time"
                min={startSec}
                max={endSec}
                step={5}
                value={[clampedTimeSec]}
                disabled={!canSeek}
                onValueChange={(value) => {
                  const next = value[0]
                  if (next !== undefined) onSeek(next)
                }}
              />
              <span>{formatSecondsOfDay(endSec)}</span>
            </div>
            <div className="metro-follow-time-caption">
              <span>Sim. time {formatSecondsOfDay(clampedTimeSec)} IST</span>
              <span>Playback speed: {paused ? 'Paused' : `${playbackSpeed}×`}</span>
            </div>
          </div>

          <div className="metro-follow-controls">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={tracking.status === 'COMPLETED' ? onRestart : onTogglePause}
              aria-label={
                tracking.status === 'COMPLETED'
                  ? 'Replay Metro journey'
                  : paused
                    ? 'Resume Metro follow'
                    : 'Pause Metro follow'
              }
            >
              {tracking.status === 'COMPLETED' ? (
                <>
                  <RotateCcw size={14} /> Replay
                </>
              ) : paused ? (
                <>
                  <Play size={14} /> Resume
                </>
              ) : (
                <>
                  <Pause size={14} /> Pause
                </>
              )}
            </Button>
            <div
              className="metro-playback-speed-group"
              role="group"
              aria-label="Follow playback speed"
            >
              {([1, 2, 4] as const).map((speed) => (
                <button
                  key={speed}
                  type="button"
                  className={`metro-preset-chip${playbackSpeed === speed ? ' is-active' : ''}`}
                  onClick={() => onPlaybackSpeed(speed)}
                  aria-pressed={playbackSpeed === speed}
                >
                  {speed}×
                </button>
              ))}
            </div>
            <Button type="button" size="sm" onClick={onStartRide3D}>
              <TrainFront size={14} /> Ride in 3D
            </Button>
          </div>
        </>
      )}

      <p className="metro-follow-source-note">{tracking.statusMessage}</p>

      <ol className="metro-follow-stations" aria-label="Metro journey station progression">
        {journey.orderedStationIds.map((sid, idx) => {
          const st = stationsById.get(sid)
          const isCurrent =
            tracking.currentStationId === sid && tracking.trackingSource !== 'UNAVAILABLE'
          const isNext = tracking.nextStationId === sid && tracking.trackingSource !== 'UNAVAILABLE'
          const isDone =
            tracking.trackingSource !== 'UNAVAILABLE' && completedSet.has(sid) && !isCurrent
          const ix = journey.interchanges.find((item) => item.stationId === sid)
          const stateLabel = isCurrent
            ? tracking.isTransferring
              ? 'Transfer'
              : tracking.status === 'COMPLETED'
                ? 'Arrived'
                : 'Current'
            : isNext
              ? 'Next'
              : isDone
                ? 'Passed'
                : 'Upcoming'

          return (
            <li
              key={`${sid}-${idx}`}
              className={`metro-follow-station-row is-${stateLabel.toLowerCase()}`}
            >
              <button type="button" onClick={() => onInspectStation(sid)}>
                <span className="metro-follow-step-dot" aria-hidden="true">
                  {isDone ? <CheckCircle2 size={12} /> : idx + 1}
                </span>
                <span className="metro-follow-step-copy">
                  <strong>
                    {st?.name ?? sid}
                    {ix && <span className="metro-interchange-tag">⇄ Interchange</span>}
                  </strong>
                  <small>{stateLabel}</small>
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
