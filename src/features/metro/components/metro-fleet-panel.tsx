import { AlertTriangle, Compass, Crosshair, RefreshCw, TrainFront, X } from 'lucide-react'
import { Button } from '../../../components/ui/button'
import type { MetroLiveFleetSnapshot, MetroLiveTrainRecord } from '../metro-live'
import type { MetroLine, MetroStation } from '../metro.types'

type FleetStatusProps = {
  snapshot?: MetroLiveFleetSnapshot
  loading: boolean
  error: string
  stale: boolean
  onRetry: () => void
}

export function MetroFleetStatusStrip({
  snapshot,
  loading,
  error,
  stale,
  onRetry,
}: FleetStatusProps) {
  const hasError = Boolean(error || snapshot?.status === 'error')
  const count = snapshot?.trainCount ?? 0

  let tone = 'is-pending'
  let headline = 'Loading scheduled trains…'
  let detail = 'Scheduled / Estimated · Preparing timetable positions'

  if (hasError) {
    tone = 'is-error'
    headline = 'Simulated trains unavailable'
    detail = error || snapshot?.errorMessage || 'Could not evaluate scheduled Metro positions.'
  } else if (loading && !snapshot) {
    tone = 'is-pending'
  } else if (stale && snapshot) {
    tone = 'is-stale'
    headline = `${count} trains (updating…)`
    detail = 'Scheduled / Estimated · Data may be slightly stale'
  } else if (count === 0) {
    tone = 'is-empty'
    headline = 'No scheduled trains running'
    detail = 'Scheduled / Estimated · Outside active service hours (IST)'
  } else {
    tone = 'is-estimated'
    headline = `${count} active trains on map`
    detail = 'Scheduled / Estimated · Not live GPS'
  }

  return (
    <div className={`metro-fleet-strip ${tone}`} role="status" aria-live="polite">
      <span className="metro-fleet-dot" aria-hidden="true" />
      <span className="metro-fleet-strip-copy">
        <strong>{headline}</strong>
        <small>{detail}</small>
      </span>
      {hasError && (
        <button
          type="button"
          className="refresh-button"
          onClick={onRetry}
          aria-label="Retry loading scheduled Metro trains"
          title="Retry"
        >
          <RefreshCw size={15} />
        </button>
      )}
    </div>
  )
}

type SelectedTrainProps = {
  train: MetroLiveTrainRecord
  line?: MetroLine
  stationsById: Map<string, MetroStation>
  following: boolean
  stale: boolean
  onToggleFollow: () => void
  onSelectStation: (stationId: string) => void
  onClose: () => void
}

export function MetroFleetTrainCard({
  train,
  line,
  stationsById,
  following,
  stale,
  onToggleFollow,
  onSelectStation,
  onClose,
}: SelectedTrainProps) {
  const nextStation = train.nextStationId ? stationsById.get(train.nextStationId) : undefined
  const currentStation = train.currentStationId
    ? stationsById.get(train.currentStationId)
    : undefined
  const statusLabel = train.status === 'AT_STATION' ? 'At station' : 'In progress'
  const distanceLabel =
    train.nextStopDistanceMeters === undefined
      ? '—'
      : train.nextStopDistanceMeters >= 1000
        ? `${(train.nextStopDistanceMeters / 1000).toFixed(1)} km`
        : `${Math.round(train.nextStopDistanceMeters)} m`

  return (
    <section
      className="metro-fleet-card"
      aria-label={`Selected Metro train on ${line?.name ?? train.lineId}`}
    >
      <div className="metro-fleet-card-head">
        <span
          className="metro-line-badge is-sm"
          style={{
            backgroundColor: line?.color ?? '#168567',
            color: line?.textColor ?? '#ffffff',
          }}
        >
          {line?.shortName ?? 'M'}
        </span>
        <div className="metro-fleet-card-title">
          <div className="metro-fleet-card-badges">
            <span className="metro-tracking-pill is-estimated">Scheduled / Estimated</span>
            {stale && (
              <span className="metro-fleet-stale-pill">
                <AlertTriangle size={11} aria-hidden="true" /> Updating…
              </span>
            )}
          </div>
          <strong>{line?.name ?? train.lineId}</strong>
          <small>
            To {train.headsign || nextStation?.name || 'terminus'} · Direction {train.direction}
          </small>
        </div>
        <button
          type="button"
          className="metro-follow-close"
          onClick={onClose}
          aria-label="Close train details"
          title="Close"
        >
          <X size={16} />
        </button>
      </div>

      <div className="metro-fleet-card-grid">
        <div>
          <span>Status</span>
          <strong>{statusLabel}</strong>
        </div>
        <div>
          <span>Est. speed</span>
          <strong>{Math.round(train.speedKmh)} km/h</strong>
        </div>
        <div>
          <span>Next station</span>
          <strong>
            {nextStation && train.nextStationId ? (
              <button
                type="button"
                className="metro-fleet-station-link"
                onClick={() => onSelectStation(train.nextStationId!)}
              >
                {nextStation.name}
              </button>
            ) : (
              'Terminus'
            )}
          </strong>
          {train.nextStopDistanceMeters !== undefined && <small>{distanceLabel} ahead</small>}
        </div>
        <div>
          <span>Current / from</span>
          <strong>{currentStation?.name ?? '—'}</strong>
          <small>
            <Compass size={11} aria-hidden="true" /> {Math.round(train.bearing)}°
          </small>
        </div>
      </div>

      <div className="metro-fleet-card-progress" aria-label="Trip progress">
        <div
          className="metro-fleet-card-progress-bar"
          style={{
            width: `${Math.max(2, Math.min(100, train.progressPercentage))}%`,
            backgroundColor: line?.color ?? '#168567',
          }}
        />
      </div>

      <div className="metro-fleet-card-actions">
        <Button
          type="button"
          size="sm"
          variant={following ? 'default' : 'outline'}
          onClick={onToggleFollow}
          aria-pressed={following}
        >
          <Crosshair size={14} aria-hidden="true" />
          <span>{following ? 'Following train' : 'Follow train'}</span>
        </Button>
        <span className="metro-fleet-disclaimer">
          <TrainFront size={12} aria-hidden="true" />
          <span>Timetable simulation · not live GPS</span>
        </span>
      </div>
    </section>
  )
}
