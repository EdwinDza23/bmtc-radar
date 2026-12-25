import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Crosshair,
  Gauge,
  Info,
  MapPin,
  MoreVertical,
  Navigation,
  RefreshCw,
  RotateCcw,
  TrainFront,
  X,
} from 'lucide-react'
import { Button } from '../../../components/ui/button'
import type { MetroLiveFleetSnapshot, MetroLiveTrainRecord } from '../metro-live'
import type { MetroLine, MetroStation } from '../metro.types'

type FleetStatusProps = {
  snapshot?: MetroLiveFleetSnapshot
  loading: boolean
  error: string
  stale: boolean
  onRetry: () => void
  onSelectTrain?: () => void
}

export function MetroFleetStatusStrip({
  snapshot,
  loading,
  error,
  stale,
  onRetry,
  onSelectTrain,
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
      {hasError ? (
        <button
          type="button"
          className="refresh-button"
          onClick={onRetry}
          aria-label="Retry loading scheduled Metro trains"
          title="Retry"
        >
          <RefreshCw size={15} />
        </button>
      ) : (
        count > 0 &&
        onSelectTrain && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onSelectTrain}
            aria-label="Inspect active Metro trains"
          >
            Track
          </Button>
        )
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
  trainIndex?: number
  totalTrains?: number
  webglFallbackNotice?: string
  onToggleFollow: () => void
  onStartRide3D?: () => void
  onPrevTrain?: () => void
  onNextTrain?: () => void
  onResetCamera?: () => void
  onSelectStation: (stationId: string) => void
  onClose: () => void
}

function getStationProgress(
  train: MetroLiveTrainRecord,
  line: MetroLine | undefined,
): { current: number; total: number } | null {
  const dirStations =
    line?.directions.find((d) => d.direction === train.direction)?.stationIds ??
    line?.stationIds ??
    []
  const total = dirStations.length
  if (total === 0) return null

  const currentIdx = train.currentStationId ? dirStations.indexOf(train.currentStationId) : -1
  if (currentIdx >= 0) {
    return { current: currentIdx + 1, total }
  }
  const nextIdx = train.nextStationId ? dirStations.indexOf(train.nextStationId) : -1
  if (nextIdx > 0) {
    return { current: nextIdx, total }
  }
  const fallback = Math.max(1, Math.min(total, Math.round((train.progressPercentage / 100) * total)))
  return { current: fallback, total }
}

function MetroHeaderArtwork() {
  const id = useId().replace(/:/g, '')
  const skyGradId = `metro-sky-${id}`
  const trackGradId = `metro-track-${id}`
  const pierGradId = `metro-pier-${id}`

  return (
    <svg
      className="mtc-artwork"
      viewBox="0 0 240 120"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={skyGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--metro-accent)" stopOpacity="0.18" />
          <stop offset="100%" stopColor="var(--metro-accent)" stopOpacity="0.02" />
        </linearGradient>
        <linearGradient id={trackGradId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="var(--metro-accent)" stopOpacity="0" />
          <stop offset="28%" stopColor="var(--metro-accent)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--metro-accent)" stopOpacity="0.5" />
        </linearGradient>
        <linearGradient id={pierGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--metro-accent)" stopOpacity="0.26" />
          <stop offset="100%" stopColor="var(--metro-accent)" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Subtle city skyline silhouettes */}
      <g fill={`url(#${skyGradId})`}>
        <rect x="26" y="42" width="16" height="58" rx="1.5" />
        <rect x="46" y="26" width="19" height="74" rx="1.5" />
        <path d="M51 26V18h9v8h-9z" />
        <rect x="54.5" y="10" width="2" height="9" />
        <rect x="69" y="54" width="14" height="46" rx="1.5" />
        <rect x="86" y="38" width="20" height="62" rx="1.5" />
        <rect x="110" y="30" width="22" height="70" rx="1.5" />
        <rect x="115" y="24" width="12" height="7" rx="1" />
        <rect x="136" y="48" width="16" height="52" rx="1.5" />
        <rect x="156" y="22" width="24" height="78" rx="1.5" />
        <rect x="163" y="15" width="10" height="8" rx="1" />
        <rect x="184" y="44" width="18" height="56" rx="1.5" />
        <rect x="206" y="32" width="22" height="68" rx="1.5" />
      </g>

      {/* Viaduct support piers */}
      <g fill={`url(#${pierGradId})`}>
        <rect x="76" y="76" width="10" height="24" rx="1" opacity="0.45" />
        <rect x="122" y="73" width="11" height="27" rx="1" opacity="0.65" />
        <rect x="168" y="71" width="12" height="29" rx="1" opacity="0.82" />
        <rect x="212" y="70" width="13" height="30" rx="1" opacity="0.92" />
      </g>

      {/* Curved elevated viaduct deck */}
      <path
        d="M12 92 Q 124 64, 240 69 L 240 76 Q 124 71, 12 97 Z"
        fill={`url(#${trackGradId})`}
      />
      <path
        d="M42 84 Q 134 64, 240 68.5"
        stroke="var(--metro-accent)"
        strokeOpacity="0.42"
        strokeWidth="1.2"
        strokeLinecap="round"
      />

      {/* Sleek minimalist 3-window metro train */}
      <g transform="translate(132, 46) rotate(-1.5) scale(0.95)">
        <path
          d="M12 22 C4 22 0 18 2 11 L7 4 C9.5 1.5 13 1 18 1 H86 C92 1 97 3 99 8 L102 15 C103 19.5 100 22 95 22 Z"
          fill="var(--mtc-train-fill)"
          stroke="var(--metro-accent)"
          strokeOpacity="0.65"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="M9 12.5 L12.5 6.5 C13.5 5 15 4.5 17 4.5 H26 V13 H10 C9.2 13 8.8 12.8 9 12.5 Z"
          fill="var(--metro-accent)"
          fillOpacity="0.22"
        />
        <rect
          x="30"
          y="4.5"
          width="17"
          height="8.5"
          rx="2"
          fill="var(--metro-accent)"
          fillOpacity="0.22"
        />
        <rect
          x="51"
          y="4.5"
          width="17"
          height="8.5"
          rx="2"
          fill="var(--metro-accent)"
          fillOpacity="0.22"
        />
        <rect
          x="72"
          y="4.5"
          width="17"
          height="8.5"
          rx="2"
          fill="var(--metro-accent)"
          fillOpacity="0.22"
        />
        <line
          x1="4"
          y1="17.5"
          x2="99"
          y2="17.5"
          stroke="var(--metro-accent)"
          strokeOpacity="0.48"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </g>
    </svg>
  )
}

export function MetroFleetTrainCard({
  train,
  line,
  stationsById,
  following,
  stale,
  trainIndex,
  totalTrains,
  webglFallbackNotice,
  onToggleFollow,
  onStartRide3D,
  onPrevTrain,
  onNextTrain,
  onResetCamera,
  onSelectStation,
  onClose,
}: SelectedTrainProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const infoWrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen && !infoOpen) return
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (menuOpen && menuWrapRef.current && !menuWrapRef.current.contains(target)) {
        setMenuOpen(false)
      }
      if (infoOpen && infoWrapRef.current && !infoWrapRef.current.contains(target)) {
        setInfoOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        setInfoOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [menuOpen, infoOpen])

  const nextStation = train.nextStationId ? stationsById.get(train.nextStationId) : undefined
  const currentStation = train.currentStationId
    ? stationsById.get(train.currentStationId)
    : undefined

  const stationProgress = useMemo(() => getStationProgress(train, line), [train, line])
  const clampedPct = Math.max(0, Math.min(100, train.progressPercentage))
  const roundedPct = Math.round(clampedPct)

  const reversalStatusLabel = (() => {
    switch (train.reversalPhase) {
      case 'platform_dwell':
        return 'Terminal dwell'
      case 'crossover_out':
        return 'Crossover to reverse'
      case 'reversing_pause':
        return 'Changing direction'
      case 'crossover_in':
        return 'Entering return track'
      case 'return_dwell':
        return 'Boarding (Return)'
      default:
        return undefined
    }
  })()

  const directionLabel =
    train.trackRole === 'crossover'
      ? 'Turnaround crossover'
      : train.direction === '1'
        ? 'Return'
        : 'Outbound'

  const destinationText = train.headsign || nextStation?.name || 'terminus'
  const distanceLabel =
    train.nextStopDistanceMeters === undefined
      ? undefined
      : train.nextStopDistanceMeters >= 1000
        ? `${(train.nextStopDistanceMeters / 1000).toFixed(1)} km ahead`
        : `${Math.round(train.nextStopDistanceMeters)} m ahead`

  const lineAccent = line?.color ?? '#8b238a'
  const cardStyle = {
    '--metro-accent': lineAccent,
    '--metro-accent-text': line?.textColor === '#000000' && lineAccent.toLowerCase() === '#f5c400' ? '#17191f' : '#ffffff',
  } as CSSProperties

  const displayIndex = (trainIndex ?? 0) + 1
  const hasSwitcher = totalTrains !== undefined && totalTrains > 1 && Boolean(onPrevTrain && onNextTrain)
  const hasOverflowActions = Boolean(
    onResetCamera || train.nextStationId || train.currentStationId,
  )

  return (
    <section
      className="metro-fleet-card mtc-card"
      style={cardStyle}
      aria-label={`Selected Metro train on ${line?.name ?? train.lineId}`}
    >
      <div className="mtc-bg-layer" aria-hidden="true">
        <MetroHeaderArtwork />
      </div>

      {/* Header */}
      <header className="mtc-head">
        <span className="mtc-line-badge" aria-hidden="true">
          {line?.shortName ?? 'M'}
        </span>

        <div className="mtc-head-copy">
          <div className="mtc-badge-row">
            <span className="mtc-sim-pill">
              <Calendar size={12} strokeWidth={2.2} aria-hidden="true" />
              <span>SIMULATED (SCHEDULED)</span>
            </span>
            {train.isReversing && (
              <span className="mtc-reversing-pill">
                {reversalStatusLabel ? `Reversing · ${reversalStatusLabel}` : 'Reversing'}
              </span>
            )}
            {stale && (
              <span className="metro-fleet-stale-pill">
                <AlertTriangle size={11} aria-hidden="true" /> Updating…
              </span>
            )}
          </div>
          <h2 className="mtc-title">{line?.name ?? train.lineId}</h2>
          <p className="mtc-subtitle">
            To {destinationText} · {directionLabel}
            {train.cycleIndex !== undefined && train.cycleIndex > 0
              ? ` · Cycle ${train.cycleIndex + 1}`
              : ''}
          </p>
        </div>

        <button
          type="button"
          className="mtc-close-btn"
          onClick={onClose}
          aria-label="Close train details"
          title="Close"
        >
          <X size={16} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </header>

      {/* Next Station Spotlight */}
      <div className="mtc-next-station">
        <div className="mtc-next-station-copy">
          <span className="mtc-next-label">NEXT STATION</span>
          <strong className="mtc-next-name">
            {nextStation?.name ?? 'Terminus'}
          </strong>
          <span className="mtc-next-distance">
            <MapPin size={13} strokeWidth={2} aria-hidden="true" />
            <span>{distanceLabel ?? (nextStation ? 'Approaching' : 'Terminal station')}</span>
          </span>
        </div>

        <button
          type="button"
          className="mtc-next-btn metro-fleet-station-link"
          disabled={!train.nextStationId}
          onClick={() => {
            if (train.nextStationId) onSelectStation(train.nextStationId)
          }}
          aria-label={nextStation ? `Inspect ${nextStation.name} station` : 'Terminus station'}
          title={nextStation ? `View ${nextStation.name}` : 'Terminus'}
        >
          <TrainFront size={17} strokeWidth={2.1} aria-hidden="true" />
          <ChevronRight size={15} strokeWidth={2.4} aria-hidden="true" />
        </button>
      </div>

      {/* Journey Progress */}
      <div className="mtc-progress-section">
        <div className="mtc-progress-meta">
          <span className="mtc-progress-stations">
            {stationProgress ? (
              <>
                <strong>{stationProgress.current}</strong> of{' '}
                <strong>{stationProgress.total}</strong> stations
              </>
            ) : (
              'Journey progress'
            )}
          </span>
          <span className="mtc-progress-pct">{roundedPct}% complete</span>
        </div>
        <div
          className="mtc-progress-track"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={roundedPct}
          aria-label="Trip progress"
        >
          <div className="mtc-progress-fill" style={{ width: `${Math.max(2, clampedPct)}%` }} />
          <span
            className="mtc-progress-thumb"
            style={{ left: `${Math.max(2, Math.min(98, clampedPct))}%` }}
            aria-hidden="true"
          />
        </div>
      </div>

      {/* Operational Info Cards */}
      <div className="mtc-metrics-grid">
        <div
          className="mtc-metric-card"
          title={
            reversalStatusLabel
              ? `${currentStation?.name ?? '—'} · ${reversalStatusLabel}`
              : (currentStation?.name ?? undefined)
          }
        >
          <span className="mtc-metric-icon" aria-hidden="true">
            <CircleDot size={15} strokeWidth={2} />
          </span>
          <div className="mtc-metric-copy">
            <span className="mtc-metric-label">Current station</span>
            <strong className="mtc-metric-value">{currentStation?.name ?? '—'}</strong>
          </div>
        </div>

        <div className="mtc-metric-card">
          <span className="mtc-metric-icon" aria-hidden="true">
            <Gauge size={15} strokeWidth={2} />
          </span>
          <div className="mtc-metric-copy">
            <span className="mtc-metric-label">Est. speed</span>
            <strong className="mtc-metric-value">{Math.round(train.speedKmh)} km/h</strong>
          </div>
        </div>

        <div className="mtc-metric-card">
          <span className="mtc-metric-icon" aria-hidden="true">
            <Navigation size={14} strokeWidth={2} />
          </span>
          <div className="mtc-metric-copy">
            <span className="mtc-metric-label">Heading</span>
            <strong className="mtc-metric-value">{Math.round(train.bearing)}°</strong>
          </div>
        </div>
      </div>

      {webglFallbackNotice && (
        <div className="metro-follow-fallback" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{webglFallbackNotice}</span>
        </div>
      )}

      {/* Action Buttons */}
      <div className="mtc-actions">
        {onStartRide3D && (
          <Button
            type="button"
            className="mtc-btn-ride"
            onClick={onStartRide3D}
          >
            <TrainFront size={17} strokeWidth={2.1} aria-hidden="true" />
            <span>Ride in 3D</span>
            <ArrowUpRight size={15} strokeWidth={2.3} aria-hidden="true" />
          </Button>
        )}

        <Button
          type="button"
          variant="outline"
          className={`mtc-btn-follow${following ? ' is-following' : ''}`}
          onClick={onToggleFollow}
          aria-pressed={following}
        >
          <Crosshair size={16} strokeWidth={2.1} aria-hidden="true" />
          <span>{following ? 'Following' : 'Follow train'}</span>
        </Button>

        {hasOverflowActions && (
          <div className="mtc-menu-wrap" ref={menuWrapRef}>
            <button
              type="button"
              className="mtc-btn-more"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label="More train actions"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title="More options"
            >
              <MoreVertical size={17} strokeWidth={2.2} aria-hidden="true" />
            </button>
            {menuOpen && (
              <div className="mtc-popover-menu" role="menu" aria-label="Train actions">
                {onResetCamera && (
                  <button
                    type="button"
                    role="menuitem"
                    aria-label="Reset camera to train"
                    onClick={() => {
                      setMenuOpen(false)
                      onResetCamera()
                    }}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    <span>Reset camera</span>
                  </button>
                )}
                {train.nextStationId && nextStation && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      onSelectStation(train.nextStationId!)
                    }}
                  >
                    <MapPin size={14} aria-hidden="true" />
                    <span>View {nextStation.name}</span>
                  </button>
                )}
                {train.currentStationId && currentStation && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      onSelectStation(train.currentStationId!)
                    }}
                  >
                    <CircleDot size={14} aria-hidden="true" />
                    <span>View {currentStation.name}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Footer */}
      <footer className="mtc-footer">
        {hasSwitcher && (
          <>
            <div className="mtc-switcher" role="group" aria-label="Switch Metro train">
              <button
                type="button"
                className="mtc-switch-btn"
                onClick={onPrevTrain}
                aria-label="Previous active train"
                title="Previous train"
              >
                <ChevronLeft size={15} strokeWidth={2.3} aria-hidden="true" />
              </button>
              <span className="mtc-switch-count metro-fleet-switch-count">
                {displayIndex} / {totalTrains}
              </span>
              <button
                type="button"
                className="mtc-switch-btn"
                onClick={onNextTrain}
                aria-label="Next active train"
                title="Next train"
              >
                <ChevronRight size={15} strokeWidth={2.3} aria-hidden="true" />
              </button>
            </div>
            <span className="mtc-footer-divider" aria-hidden="true" />
          </>
        )}

        <div className="mtc-disclaimer-row" ref={infoWrapRef}>
          <span className="mtc-disclaimer">
            <TrainFront size={13.5} strokeWidth={2} aria-hidden="true" />
            <span>Timetable simulation · Not live GPS</span>
          </span>
          <button
            type="button"
            className="mtc-info-btn"
            onClick={() => setInfoOpen((prev) => !prev)}
            aria-label="About timetable simulation"
            aria-expanded={infoOpen}
            title="About this simulation"
          >
            <Info size={15} strokeWidth={2} aria-hidden="true" />
          </button>
          {infoOpen && (
            <div className="mtc-info-popover" role="tooltip">
              Positions, speeds, and headings are estimated from official BMRCL GTFS schedules and
              track geometry. This is not live GPS telemetry.
            </div>
          )}
        </div>
      </footer>
    </section>
  )
}
