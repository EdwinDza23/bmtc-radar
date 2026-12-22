import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  Clock3,
  Info,
  LocateFixed,
  MapPin,
  RefreshCw,
  Route as RouteIcon,
  TrainFront,
  X,
} from 'lucide-react'
import {
  getDuplicateStationNameIds,
  getJourneyEnabledMetroStations,
  searchMetroStations,
} from '../metro-network'
import {
  calculateMetroRoutes,
  formatDurationMinutes,
  formatSecondsOfDay,
  getIstDateAndTimeSec,
  type MetroJourneyOption,
  type MetroRouteSearchResult,
} from '../metro-routing'
import type { MetroTrackingState } from '../metro-tracking'
import type { FareCatalogMetadata, GtfsFaresSnapshot, MetroFareCatalog } from '../metro-fare.types'
import type {
  MetroLine,
  MetroNetworkSnapshot,
  MetroScheduleSnapshot,
  MetroStation,
} from '../metro.types'
import { MetroFarePanel } from './metro-fare-panel'
import { MetroFollowPanel } from './metro-follow-panel'

type Props = {
  network: MetroNetworkSnapshot
  schedules?: MetroScheduleSnapshot
  schedulesLoading: boolean
  schedulesError: string
  fareCatalog?: MetroFareCatalog
  gtfsFares?: GtfsFaresSnapshot
  fareMetadata?: FareCatalogMetadata
  faresLoading: boolean
  faresError: string
  linesById: Map<string, MetroLine>
  originStationId: string
  destinationStationId: string
  selectedJourneyId: string
  departureTimeSec: number | null
  fareCategory: string
  passengerCount: number
  followActive: boolean
  trackingState?: MetroTrackingState
  trackingPaused: boolean
  playbackSpeed: 1 | 2 | 4
  webglFallbackNotice?: string
  onOriginChange: (stationId: string) => void
  onDestinationChange: (stationId: string) => void
  onSwapStations: () => void
  onSelectJourney: (journey: MetroJourneyOption | undefined) => void
  onDepartureTimeSecChange: (timeSec: number | null) => void
  onFareCategoryChange: (code: string) => void
  onPassengerCountChange: (count: number) => void
  onToggleFollow: () => void
  onStartRide3D: () => void
  onTogglePauseFollow: () => void
  onPlaybackSpeedChange: (speed: 1 | 2 | 4) => void
  onSeekTracking: (timeSec: number) => void
  onRestartTracking: () => void
  onInspectStation: (stationId: string) => void
  onRetrySchedules: () => void
  onRetryFares: () => void
}

function MetroStationPicker({
  label,
  placeholder,
  value,
  selectedStationId,
  suggestions,
  duplicateNameIds,
  linesById,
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
  selectedStationId: string
  suggestions: MetroStation[]
  duplicateNameIds: Set<string>
  linesById: Map<string, MetroLine>
  open: boolean
  onFocus: () => void
  onBlurOutside: () => void
  onChange: (value: string) => void
  onSelect: (station: MetroStation) => void
  onClear: () => void
}) {
  const inputId = useId()
  const listboxId = useId()
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setHighlightedIndex(0)
  }, [value, open])

  useEffect(() => {
    if (!open) return
    const handlePointer = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        onBlurOutside()
      }
    }
    window.addEventListener('pointerdown', handlePointer)
    return () => window.removeEventListener('pointerdown', handlePointer)
  }, [onBlurOutside, open])

  const showDropdown = open && !selectedStationId

  return (
    <div ref={wrapRef} className="journey-field metro-station-field">
      <label htmlFor={inputId}>{label}</label>
      <div className="journey-input-wrap">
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
        {(value || selectedStationId) && (
          <button
            type="button"
            className="metro-field-clear"
            onClick={onClear}
            aria-label={`Clear ${label} station`}
          >
            <X size={14} />
          </button>
        )}
      </div>
      {showDropdown && (
        <div
          id={listboxId}
          role="listbox"
          className="journey-suggestions metro-station-suggestions"
        >
          {suggestions.map((station, idx) => {
            const isDup = duplicateNameIds.has(station.id)
            return (
              <button
                key={station.id}
                id={`${listboxId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={idx === highlightedIndex}
                className={idx === highlightedIndex ? 'is-highlighted' : ''}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(station)}
              >
                <span className="metro-suggestion-badges" aria-hidden="true">
                  {station.lineIds.map((lid) => {
                    const line = linesById.get(lid)
                    return (
                      <span
                        key={lid}
                        className="metro-line-dot"
                        style={{ backgroundColor: line?.color ?? '#168567' }}
                        title={line?.name ?? lid}
                      />
                    )
                  })}
                </span>
                <span className="metro-suggestion-copy">
                  <strong>
                    {station.name}
                    {station.isInterchange && (
                      <span className="metro-interchange-tag">Interchange</span>
                    )}
                  </strong>
                  <small>
                    {station.lineIds.map((id) => linesById.get(id)?.name ?? id).join(' · ')}
                    {isDup ? ` (${station.id})` : ''}
                  </small>
                </span>
              </button>
            )
          })}
          {suggestions.length === 0 && (
            <small className="journey-no-results">
              {value.trim()
                ? `No operational Metro stations match “${value.trim()}”`
                : 'Type to search operational Metro stations'}
            </small>
          )}
        </div>
      )}
    </div>
  )
}

function secondsToTimeInput(sec: number | null): string {
  if (sec === null) return ''
  return formatSecondsOfDay(sec)
}

function timeInputToSeconds(value: string): number | null {
  if (!value) return null
  const [h, m] = value.split(':').map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null
  return h! * 3600 + m! * 60
}

export function MetroPlanner({
  network,
  schedules,
  schedulesLoading,
  schedulesError,
  fareCatalog,
  gtfsFares,
  fareMetadata,
  faresLoading,
  faresError,
  linesById,
  originStationId,
  destinationStationId,
  selectedJourneyId,
  departureTimeSec,
  fareCategory,
  passengerCount,
  followActive,
  trackingState,
  trackingPaused,
  playbackSpeed,
  webglFallbackNotice,
  onOriginChange,
  onDestinationChange,
  onSwapStations,
  onSelectJourney,
  onDepartureTimeSecChange,
  onFareCategoryChange,
  onPassengerCountChange,
  onToggleFollow,
  onStartRide3D,
  onTogglePauseFollow,
  onPlaybackSpeedChange,
  onSeekTracking,
  onRestartTracking,
  onInspectStation,
  onRetrySchedules,
  onRetryFares,
}: Props) {
  const stationsById = useMemo(
    () => new Map(network.stations.map((station) => [station.id, station])),
    [network.stations],
  )
  const operationalStations = useMemo(() => getJourneyEnabledMetroStations(network), [network])
  const duplicateNameIds = useMemo(
    () => getDuplicateStationNameIds(operationalStations),
    [operationalStations],
  )

  const [originQuery, setOriginQuery] = useState('')
  const [destinationQuery, setDestinationQuery] = useState('')
  const [activeField, setActiveField] = useState<'origin' | 'destination' | ''>('')
  const [expandedLegIndex, setExpandedLegIndex] = useState<number | null>(null)
  const [showDayPassStandalone, setShowDayPassStandalone] = useState(false)

  useEffect(() => {
    setOriginQuery(originStationId ? (stationsById.get(originStationId)?.name ?? '') : '')
  }, [originStationId, stationsById])

  useEffect(() => {
    setDestinationQuery(
      destinationStationId ? (stationsById.get(destinationStationId)?.name ?? '') : '',
    )
  }, [destinationStationId, stationsById])

  const originSuggestions = useMemo(
    () =>
      searchMetroStations(network, originQuery, {
        journeyOnly: true,
        excludeStationId: destinationStationId || undefined,
        limit: 8,
      }),
    [destinationStationId, network, originQuery],
  )

  const destinationSuggestions = useMemo(
    () =>
      searchMetroStations(network, destinationQuery, {
        journeyOnly: true,
        excludeStationId: originStationId || undefined,
        limit: 8,
      }),
    [destinationQuery, network, originStationId],
  )

  const [nowTimestampMs, setNowTimestampMs] = useState(() => Date.now())
  useEffect(() => {
    if (departureTimeSec === null && !followActive) {
      setNowTimestampMs(Date.now())
    }
  }, [departureTimeSec, destinationStationId, followActive, originStationId])
  const effectiveIst = useMemo(() => {
    const base = getIstDateAndTimeSec(nowTimestampMs)
    return {
      dateStr: base.dateStr,
      isoDate: `${base.dateStr.slice(0, 4)}-${base.dateStr.slice(4, 6)}-${base.dateStr.slice(6, 8)}`,
      timeSec: departureTimeSec ?? base.timeSec,
    }
  }, [departureTimeSec, nowTimestampMs])

  const routeResult: MetroRouteSearchResult | undefined = useMemo(() => {
    if (!schedules || !originStationId || !destinationStationId) return undefined
    return calculateMetroRoutes(network, schedules, originStationId, destinationStationId, {
      dateStr: effectiveIst.dateStr,
      timeSec: effectiveIst.timeSec,
    })
  }, [
    destinationStationId,
    effectiveIst.dateStr,
    effectiveIst.timeSec,
    network,
    originStationId,
    schedules,
  ])

  const routes = routeResult?.routes ?? []
  const activeJourney = useMemo(
    () => routes.find((r) => r.id === selectedJourneyId) ?? routes[0],
    [routes, selectedJourneyId],
  )

  useEffect(() => {
    onSelectJourney(activeJourney)
    setExpandedLegIndex(null)
  }, [activeJourney?.id])

  const originStation = originStationId ? stationsById.get(originStationId) : undefined
  const destinationStation = destinationStationId
    ? stationsById.get(destinationStationId)
    : undefined

  return (
    <section className="journey-planner metro-planner" aria-label="Metro journey planner">
      <div className="journey-heading">
        <span>Plan a Metro journey</span>
        <button
          type="button"
          className="metro-daypass-toggle"
          onClick={() => setShowDayPassStandalone((v) => !v)}
          aria-expanded={showDayPassStandalone}
        >
          {showDayPassStandalone ? 'Hide fares' : 'Day pass & fares'}
        </button>
      </div>

      <div className="journey-fields">
        <MetroStationPicker
          label="From"
          placeholder="Search origin Metro station"
          value={originQuery}
          selectedStationId={originStationId}
          suggestions={originSuggestions}
          duplicateNameIds={duplicateNameIds}
          linesById={linesById}
          open={activeField === 'origin'}
          onFocus={() => setActiveField('origin')}
          onBlurOutside={() => setActiveField((cur) => (cur === 'origin' ? '' : cur))}
          onChange={(val) => {
            setOriginQuery(val)
            if (originStationId) onOriginChange('')
          }}
          onSelect={(station) => {
            setOriginQuery(station.name)
            onOriginChange(station.id)
            setActiveField('')
          }}
          onClear={() => {
            setOriginQuery('')
            onOriginChange('')
          }}
        />

        <button
          type="button"
          className="journey-swap"
          onClick={onSwapStations}
          aria-label="Swap origin and destination Metro stations"
          title="Swap origin and destination"
        >
          <ArrowRightLeft size={15} />
        </button>

        <MetroStationPicker
          label="To"
          placeholder="Search destination Metro station"
          value={destinationQuery}
          selectedStationId={destinationStationId}
          suggestions={destinationSuggestions}
          duplicateNameIds={duplicateNameIds}
          linesById={linesById}
          open={activeField === 'destination'}
          onFocus={() => setActiveField('destination')}
          onBlurOutside={() => setActiveField((cur) => (cur === 'destination' ? '' : cur))}
          onChange={(val) => {
            setDestinationQuery(val)
            if (destinationStationId) onDestinationChange('')
          }}
          onSelect={(station) => {
            setDestinationQuery(station.name)
            onDestinationChange(station.id)
            setActiveField('')
          }}
          onClear={() => {
            setDestinationQuery('')
            onDestinationChange('')
          }}
        />
      </div>

      <div className="metro-departure-bar">
        <span className="metro-departure-label">
          <Clock3 size={13} aria-hidden="true" /> Depart (IST)
        </span>
        <div className="metro-departure-controls">
          <button
            type="button"
            className={`metro-preset-chip${departureTimeSec === null ? ' is-active' : ''}`}
            onClick={() => {
              setNowTimestampMs(Date.now())
              onDepartureTimeSecChange(null)
            }}
          >
            Now
          </button>
          <button
            type="button"
            className={`metro-preset-chip${departureTimeSec === 32400 ? ' is-active' : ''}`}
            onClick={() => onDepartureTimeSecChange(32400)}
          >
            09:00
          </button>
          <button
            type="button"
            className={`metro-preset-chip${departureTimeSec === 50400 ? ' is-active' : ''}`}
            onClick={() => onDepartureTimeSecChange(50400)}
          >
            14:00
          </button>
          <input
            type="time"
            aria-label="Departure time in IST"
            className="metro-time-input"
            value={secondsToTimeInput(effectiveIst.timeSec)}
            onChange={(event) => onDepartureTimeSecChange(timeInputToSeconds(event.target.value))}
          />
        </div>
      </div>

      {originStationId && destinationStationId && schedulesLoading && !schedules && (
        <div className="empty-card metro-planner-state">
          <RefreshCw className="journey-spinner" size={15} />
          <span>Loading Metro timetable and route graph…</span>
        </div>
      )}

      {originStationId && destinationStationId && schedulesError && !schedules && (
        <div className="empty-card metro-planner-state">
          <span>{schedulesError}</span>
          <button type="button" className="inline-retry" onClick={onRetrySchedules}>
            Retry
          </button>
        </div>
      )}

      {routeResult && routeResult.status !== 'ok' && (
        <div className="metro-no-route-card" role="status">
          <strong>
            {routeResult.status === 'no_service'
              ? 'Service unavailable at this time'
              : routeResult.status === 'invalid_stations'
                ? 'Invalid station selection'
                : 'No connecting route found'}
          </strong>
          <p>{routeResult.message}</p>
          {routeResult.status === 'no_service' && (
            <div className="metro-no-service-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => onDepartureTimeSecChange(32400)}
              >
                Check 09:00 IST service
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => onDepartureTimeSecChange(21600)}
              >
                Check 06:00 first trains
              </button>
            </div>
          )}
        </div>
      )}

      {routes.length > 0 && (
        <div className="metro-alternatives-wrap">
          <div className="landing-section-title">
            <span>
              {routes.length === 1 ? 'Recommended route' : `Route options (${routes.length})`}
            </span>
            <small>{formatSecondsOfDay(effectiveIst.timeSec)} IST</small>
          </div>
          <div className="metro-route-options" role="radiogroup" aria-label="Metro route options">
            {routes.map((route) => {
              const isSelected = activeJourney?.id === route.id
              return (
                <button
                  key={route.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  className={`metro-route-card${isSelected ? ' is-selected' : ''}`}
                  onClick={() => onSelectJourney(route)}
                >
                  <div className="metro-route-card-top">
                    <span className="metro-route-category">{route.label}</span>
                    <strong className="metro-route-duration">
                      {formatDurationMinutes(route.totalDurationSec)}
                      {route.isDurationEstimated && (
                        <span
                          className="metro-est-pill"
                          title="Includes estimated wait or transfer"
                        >
                          Est.
                        </span>
                      )}
                    </strong>
                  </div>
                  <div className="metro-route-lines-row">
                    {route.legs.map((leg, idx) => {
                      const line = linesById.get(leg.lineId)
                      return (
                        <span key={`${leg.lineId}-${idx}`} className="metro-route-line-chip">
                          {idx > 0 && <span className="metro-route-arrow">→</span>}
                          <span
                            className="metro-line-badge is-sm"
                            style={{
                              backgroundColor: line?.color ?? '#168567',
                              color: line?.textColor ?? '#ffffff',
                            }}
                          >
                            {line?.shortName ?? leg.lineId}
                          </span>
                        </span>
                      )
                    })}
                  </div>
                  <div className="metro-route-card-meta">
                    <span>
                      {route.interchangeCount === 0
                        ? 'Direct'
                        : `${route.interchangeCount} interchange${route.interchangeCount > 1 ? 's' : ''}`}
                    </span>
                    <span>·</span>
                    <span>{route.stationCount} stations</span>
                    {route.departureSec !== undefined && route.arrivalSec !== undefined && (
                      <>
                        <span>·</span>
                        <span>
                          {formatSecondsOfDay(route.departureSec)}–
                          {formatSecondsOfDay(route.arrivalSec)}
                        </span>
                      </>
                    )}
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {activeJourney && (
        <div className="metro-journey-details">
          <div className="metro-journey-summary-grid">
            <div>
              <span>Total time</span>
              <strong>
                {formatDurationMinutes(activeJourney.totalDurationSec)}
                {activeJourney.isDurationEstimated ? ' (est.)' : ''}
              </strong>
            </div>
            <div>
              <span>Interchanges</span>
              <strong>
                {activeJourney.interchangeCount === 0
                  ? 'None (Direct)'
                  : `${activeJourney.interchangeCount}`}
              </strong>
            </div>
            <div>
              <span>Wait & transfer</span>
              <strong>
                {Math.round(
                  (activeJourney.waitDurationSec + activeJourney.transferDurationSec) / 60,
                )}{' '}
                min
              </strong>
            </div>
          </div>

          <div className="metro-service-note">
            <Info size={13} />
            <span>{activeJourney.serviceNote}</span>
          </div>

          <div className="vehicle-actions metro-journey-actions">
            <button
              type="button"
              className={`secondary-button${followActive ? ' is-active' : ''}`}
              onClick={onToggleFollow}
              aria-pressed={followActive}
            >
              <LocateFixed size={15} />
              {followActive ? 'Stop following' : 'Follow journey'}
            </button>
            <button type="button" className="primary-button" onClick={onStartRide3D}>
              <TrainFront size={16} /> Ride in 3D
            </button>
          </div>

          {followActive && trackingState && (
            <MetroFollowPanel
              journey={activeJourney}
              tracking={trackingState}
              linesById={linesById}
              stationsById={stationsById}
              paused={trackingPaused}
              playbackSpeed={playbackSpeed}
              webglFallbackNotice={webglFallbackNotice}
              onTogglePause={onTogglePauseFollow}
              onPlaybackSpeed={onPlaybackSpeedChange}
              onSeek={onSeekTracking}
              onRestart={onRestartTracking}
              onStartRide3D={onStartRide3D}
              onStopFollow={onToggleFollow}
              onInspectStation={onInspectStation}
            />
          )}

          <div className="metro-legs-list">
            {activeJourney.legs.map((leg, idx) => {
              const line = linesById.get(leg.lineId)
              const boardStation = stationsById.get(leg.boardStationId)
              const alightStation = stationsById.get(leg.alightStationId)
              const interchangeAfter = activeJourney.interchanges[idx]
              const isExpanded = expandedLegIndex === idx

              return (
                <div key={`${leg.patternId}-${idx}`} className="metro-leg-block">
                  <div className="metro-leg-card">
                    <div className="metro-leg-head">
                      <span
                        className="metro-line-badge is-sm"
                        style={{
                          backgroundColor: line?.color ?? '#168567',
                          color: line?.textColor ?? '#ffffff',
                        }}
                      >
                        {line?.shortName ?? leg.lineId}
                      </span>
                      <div className="metro-leg-title">
                        <strong>{line?.name ?? leg.lineId}</strong>
                        <small>
                          Towards {leg.headsign || alightStation?.name} ·{' '}
                          {leg.stationIds.length - 1} stops ·{' '}
                          {formatDurationMinutes(leg.rideDurationSec)}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="metro-leg-expand"
                        onClick={() => setExpandedLegIndex(isExpanded ? null : idx)}
                        aria-expanded={isExpanded}
                        aria-label={`${isExpanded ? 'Hide' : 'Show'} stations for ${line?.name ?? leg.lineId}`}
                      >
                        {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                      </button>
                    </div>

                    <div className="metro-leg-endpoints">
                      <button type="button" onClick={() => onInspectStation(leg.boardStationId)}>
                        <strong>{boardStation?.name ?? leg.boardStationId}</strong>
                        <span>
                          {leg.departureSec !== undefined
                            ? `${formatSecondsOfDay(leg.departureSec)} ${leg.isScheduleExact ? 'sched.' : 'est.'}`
                            : 'Board'}
                        </span>
                      </button>
                      <button type="button" onClick={() => onInspectStation(leg.alightStationId)}>
                        <strong>{alightStation?.name ?? leg.alightStationId}</strong>
                        <span>
                          {leg.arrivalSec !== undefined
                            ? `${formatSecondsOfDay(leg.arrivalSec)}`
                            : 'Alight'}
                        </span>
                      </button>
                    </div>

                    {leg.frequencyHeadwaySec && (
                      <div className="metro-leg-frequency">
                        <TrainFront size={12} /> Frequency-based service (~every{' '}
                        {Math.round(leg.frequencyHeadwaySec / 60)} min; wait est.{' '}
                        {Math.round(leg.waitDurationSec / 60)} min)
                      </div>
                    )}

                    {isExpanded && (
                      <ol className="metro-leg-station-list">
                        {leg.stationIds.map((sid) => {
                          const st = stationsById.get(sid)
                          return (
                            <li key={sid}>
                              <button type="button" onClick={() => onInspectStation(sid)}>
                                <span
                                  className="metro-leg-dot"
                                  style={{ borderColor: line?.color ?? '#168567' }}
                                />
                                <span>{st?.name ?? sid}</span>
                              </button>
                            </li>
                          )
                        })}
                      </ol>
                    )}
                  </div>

                  {interchangeAfter && (
                    <div className="metro-interchange-callout">
                      <RouteIcon size={13} />
                      <span>
                        Change at <strong>{interchangeAfter.stationName}</strong> to{' '}
                        <strong>
                          {linesById.get(interchangeAfter.toLineId)?.name ??
                            interchangeAfter.toLineId}
                        </strong>{' '}
                        · {Math.round(interchangeAfter.transferSec / 60)} min transfer (
                        {interchangeAfter.isEstimated ? 'estimated' : 'GTFS rule'})
                      </span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {(activeJourney || showDayPassStandalone || fareCategory === 'DAY_PASS') && (
        <MetroFarePanel
          network={network}
          originStation={originStation}
          destinationStation={destinationStation}
          catalog={fareCatalog}
          gtfsFares={gtfsFares}
          fareMetadata={fareMetadata}
          loading={faresLoading}
          error={faresError}
          selectedCategory={fareCategory}
          passengerCount={passengerCount}
          travelTimestampMs={nowTimestampMs}
          referenceIsoDate={effectiveIst.isoDate}
          travelTimeSec={effectiveIst.timeSec}
          onCategoryChange={onFareCategoryChange}
          onPassengerCountChange={onPassengerCountChange}
          onRetry={onRetryFares}
        />
      )}
    </section>
  )
}
