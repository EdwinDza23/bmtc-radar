import {
  ArrowLeft,
  ArrowUpRight,
  Ban,
  CheckCircle2,
  ChevronDown,
  CircleDot,
  Info,
  Route as RouteIcon,
  X,
} from 'lucide-react'
import {
  getLineRenderStyle,
  getLineStatusLabel,
  getLineStatusMessage,
  isLineJourneyEnabled,
} from '../metro-network'
import type { MetroLine, MetroStation } from '../metro.types'
import { MetroFutureStations, MetroLineProfileFacts, MetroSourceLink } from './metro-line-facts'
import { MetroLineSwatch, MetroStatusBadge } from './metro-status-ui'

type Props = {
  line: MetroLine
  selectedDirection: string
  stationsById: Map<string, MetroStation>
  linesById: Map<string, MetroLine>
  onDirectionChange: (direction: string) => void
  onSelectStation: (stationId: string) => void
  onBack: () => void
}

function getOperationalSectionSummary(
  line: MetroLine,
  stationsById: Map<string, MetroStation>,
): string {
  if (!isLineJourneyEnabled(line)) {
    return 'No operational sections available yet'
  }
  const dir = line.directions[0]
  if (dir && dir.stationIds.length >= 2) {
    const start = stationsById.get(dir.stationIds[0]!)?.name ?? dir.stationIds[0]
    const end = stationsById.get(dir.stationIds.at(-1)!)?.name ?? dir.stationIds.at(-1)
    return `${start} – ${end}`
  }
  return line.corridor || line.operationalNote || 'Operational corridor verified'
}

export function MetroLineDetail({
  line,
  selectedDirection,
  stationsById,
  linesById,
  onDirectionChange,
  onSelectStation,
  onBack,
}: Props) {
  const journeyEnabled = isLineJourneyEnabled(line)
  const activeDirection =
    line.directions.find((d) => d.direction === selectedDirection) ?? line.directions[0]
  const stationIds = activeDirection?.stationIds ?? line.stationIds
  const operationalSummary = getOperationalSectionSummary(line, stationsById)
  const verifiedStationCount =
    line.verifiedStationCount !== undefined && line.verifiedStationCount !== null
      ? line.verifiedStationCount
      : line.stationIds.length > 0 && line.dataOrigin !== 'planned'
        ? line.stationIds.length
        : null

  return (
    <>
      <div className="panel-heading">
        <button className="back-button" onClick={onBack}>
          <ArrowLeft size={17} /> Metro network
        </button>
        <button className="close-button" onClick={onBack} aria-label="Close Metro line details">
          <X size={18} />
        </button>
      </div>
      <section className="route-detail metro-line-detail">
        <div className="route-title">
          <span
            className="metro-line-badge"
            style={{ backgroundColor: line.color, color: line.textColor || '#ffffff' }}
          >
            {line.shortName}
          </span>
          <div>
            <span className="eyebrow">NAMMA METRO LINE</span>
            <h1>{line.name}</h1>
          </div>
        </div>

        <div className="metro-detail-status-row">
          <MetroStatusBadge status={line.status} />
          <span className="metro-detail-swatch-pill">
            <MetroLineSwatch renderStyle={getLineRenderStyle(line.status)} color={line.color} />
            <span>
              {line.status === 'OPERATIONAL' || line.status === 'PARTIALLY_OPERATIONAL'
                ? 'Solid operational line'
                : line.status === 'UNDER_CONSTRUCTION'
                  ? 'Dashed alignment'
                  : line.status === 'APPROVED'
                    ? 'Long dashed alignment'
                    : line.status === 'PLANNED'
                      ? 'Light dashed alignment'
                      : line.status === 'PROPOSED'
                        ? 'Not drawn on the map'
                        : 'Service interrupted'}
            </span>
          </span>
        </div>

        <div
          className={`metro-availability-banner ${journeyEnabled ? 'is-enabled' : 'is-blocked'}`}
          role="status"
        >
          {journeyEnabled ? <CheckCircle2 size={16} /> : <Ban size={16} />}
          <div>
            <strong>
              {journeyEnabled
                ? line.status === 'PARTIALLY_OPERATIONAL'
                  ? 'Partially available for journeys'
                  : 'Available for journey planning'
                : 'Not available for journey planning'}
            </strong>
            <p>{getLineStatusMessage(line.status)}</p>
          </div>
        </div>

        <div className="metro-facts">
          <div className="fact-row">
            <span>Operational section</span>
            <strong>{operationalSummary}</strong>
          </div>
          {line.plannedSegments && line.plannedSegments.length > 0 && (
            <div className="fact-row">
              <span>Unavailable section</span>
              <strong>
                {line.plannedSegments
                  .map(
                    (seg) =>
                      `${seg.corridor || seg.name} (${getLineStatusLabel(seg.status).toLowerCase()})`,
                  )
                  .join('; ')}
              </strong>
            </div>
          )}
          {line.corridor && !journeyEnabled && (
            <div className="fact-row">
              <span>Planned corridor</span>
              <strong>{line.corridor}</strong>
            </div>
          )}
          <div className="fact-row">
            <span>{journeyEnabled ? 'Verified stations' : 'Stations planned'}</span>
            <strong>
              {verifiedStationCount !== null
                ? line.status === 'PARTIALLY_OPERATIONAL'
                  ? `${verifiedStationCount} operational stations`
                  : `${verifiedStationCount} stations`
                : 'Not yet verified'}
            </strong>
          </div>
          {line.lengthKm && (
            <div className="fact-row">
              <span>Planned length</span>
              <strong>{line.lengthKm} km</strong>
            </div>
          )}
          {line.structure && (
            <div className="fact-row">
              <span>Structure</span>
              <strong>{line.structure}</strong>
            </div>
          )}
          {line.expectedOpening && (
            <div className="fact-row">
              <span>Expected opening</span>
              <strong>{line.expectedOpening}</strong>
            </div>
          )}
          <div className="fact-row">
            <span>Source</span>
            <strong>
              {line.sourceUrl ? (
                <MetroSourceLink href={line.sourceUrl}>{line.source}</MetroSourceLink>
              ) : (
                line.source
              )}
            </strong>
          </div>
          <div className="fact-row">
            <span>Last verified</span>
            <strong>{line.lastVerifiedAt || 'Verification date unavailable'}</strong>
          </div>
        </div>

        {line.operationalNote && (
          <div className="subtle-note metro-operational-note">
            <Info size={14} />
            <span>{line.operationalNote}</span>
          </div>
        )}

        <MetroLineProfileFacts lineId={line.id} />

        {line.directions.length > 1 && (
          <label className="direction-select">
            <span>Direction</span>
            <span className="select-control">
              <select
                value={activeDirection?.direction ?? ''}
                onChange={(event) => onDirectionChange(event.target.value)}
              >
                {line.directions.map((dir) => {
                  const first = stationsById.get(dir.stationIds[0] ?? '')?.name
                  return (
                    <option key={dir.direction} value={dir.direction}>
                      {first ? `${first} → ` : ''}
                      {dir.headsign || 'Direction ' + dir.direction}
                    </option>
                  )
                })}
              </select>
              <ChevronDown size={16} />
            </span>
          </label>
        )}

        {stationIds.length > 0 ? (
          <>
            <div className="stops-heading">
              <span>
                <CircleDot size={13} /> Stations on this line
              </span>
              <small>
                {journeyEnabled
                  ? 'Tap a station for interchange and status detail'
                  : 'Station details are view-only while non-operational'}
              </small>
            </div>
            <ol className="stop-timeline metro-station-timeline">
              {stationIds.map((stationId, index) => {
                const station = stationsById.get(stationId)
                if (!station) return null
                const otherLines = station.lineIds
                  .filter((id) => id !== line.id)
                  .map((id) => linesById.get(id))
                  .filter((other): other is MetroLine => Boolean(other))
                return (
                  <li key={`${stationId}-${index}`}>
                    <button onClick={() => onSelectStation(station.id)}>
                      <span
                        className="timeline-dot"
                        style={{
                          borderColor: line.color,
                          color: line.color,
                        }}
                      >
                        {index + 1}
                      </span>
                      <span className="timeline-copy">
                        <strong>
                          {station.name}
                          {station.isInterchange && (
                            <span className="metro-interchange-tag">Interchange</span>
                          )}
                        </strong>
                        <small>
                          {otherLines.length > 0
                            ? `Connects to ${otherLines.map((l) => l.name).join(', ')}`
                            : station.isJourneyEnabled
                              ? 'Operational station'
                              : 'Not journey-enabled'}
                        </small>
                      </span>
                      <ArrowUpRight size={15} />
                    </button>
                  </li>
                )
              })}
            </ol>
          </>
        ) : line.plannedStations?.length ? (
          <MetroFutureStations
            title="Stations on this line"
            status={line.status}
            color={line.color}
            stations={line.plannedStations}
            stationsById={stationsById}
            linesById={linesById}
          />
        ) : (
          <div className="empty-card metro-empty-geometry">
            <RouteIcon size={18} />
            <span>
              No reliable route or station positions are published for {line.name}, so it is not
              drawn on the map.
            </span>
          </div>
        )}

        {line.plannedSegments?.map((segment) => (
          <div key={segment.id} className="metro-planned-segment">
            <MetroFutureStations
              title={segment.name}
              status={segment.status}
              color={line.color}
              stations={segment.stations}
              stationsById={stationsById}
              linesById={linesById}
            />
            <p className="metro-planned-segment-facts">
              {[
                segment.structure,
                segment.lengthKm && `${segment.lengthKm} km`,
                segment.expectedOpening,
                segment.operationalNote,
              ]
                .filter(Boolean)
                .join(' · ')}{' '}
              {segment.sourceUrl && (
                <MetroSourceLink href={segment.sourceUrl}>{segment.source}</MetroSourceLink>
              )}
            </p>
          </div>
        ))}
      </section>
    </>
  )
}
