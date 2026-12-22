import { ArrowLeft, ArrowUpRight, Ban, CheckCircle2, TrainFront, X } from 'lucide-react'
import {
  getLineStatusMessage,
  isLineJourneyEnabled,
  isStationJourneyEnabled,
} from '../metro-network'
import type { MetroLine, MetroLineSegment, MetroStation } from '../metro.types'
import { MetroStatusBadge } from './metro-status-ui'

type Props = {
  station: MetroStation
  linesById: Map<string, MetroLine>
  segments: readonly MetroLineSegment[]
  onSelectLine: (lineId: string) => void
  onPlanFrom?: (stationId: string) => void
  onPlanTo?: (stationId: string) => void
  onBack: () => void
}

export function MetroStationDetail({
  station,
  linesById,
  segments,
  onSelectLine,
  onPlanFrom,
  onPlanTo,
  onBack,
}: Props) {
  const connectedLines = station.lineIds
    .map((id) => linesById.get(id))
    .filter((line): line is MetroLine => Boolean(line))
  const journeyEnabled = isStationJourneyEnabled(station, linesById, segments)
  const kannadaName = station.translations?.kn

  return (
    <>
      <div className="panel-heading">
        <button className="back-button" onClick={onBack}>
          <ArrowLeft size={17} /> Metro network
        </button>
        <button className="close-button" onClick={onBack} aria-label="Close Metro station details">
          <X size={18} />
        </button>
      </div>
      <section className="stop-detail metro-station-detail">
        <span className="eyebrow">
          NAMMA METRO STATION{station.isInterchange ? ' · INTERCHANGE' : ''}
        </span>
        <h1>{station.name}</h1>
        {kannadaName && <p className="metro-station-translation">{kannadaName}</p>}

        <div className="metro-detail-status-row">
          <MetroStatusBadge status={station.status} />
          {station.isInterchange && (
            <span className="metro-interchange-pill">
              <TrainFront size={12} /> {connectedLines.length} lines intersect
            </span>
          )}
        </div>

        <div
          className={`metro-availability-banner ${journeyEnabled ? 'is-enabled' : 'is-blocked'}`}
          role="status"
        >
          {journeyEnabled ? <CheckCircle2 size={16} /> : <Ban size={16} />}
          <div>
            <strong>
              {journeyEnabled
                ? 'Eligible for journey planning'
                : 'Not available for journey planning'}
            </strong>
            <p>
              {journeyEnabled
                ? 'This station is operational and available for route planning and fare estimation.'
                : getLineStatusMessage(station.status)}
            </p>
          </div>
        </div>

        {journeyEnabled && (onPlanFrom || onPlanTo) && (
          <div className="metro-station-plan-actions">
            {onPlanFrom && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => onPlanFrom(station.id)}
              >
                Plan from here
              </button>
            )}
            {onPlanTo && (
              <button type="button" className="primary-button" onClick={() => onPlanTo(station.id)}>
                Plan to here
              </button>
            )}
          </div>
        )}

        <div className="metro-facts">
          <div className="fact-row">
            <span>Station ID</span>
            <strong>{station.id}</strong>
          </div>
          <div className="fact-row">
            <span>Source</span>
            <strong>{station.source}</strong>
          </div>
          <div className="fact-row">
            <span>Last verified</span>
            <strong>{station.lastVerifiedAt || 'Verification date unavailable'}</strong>
          </div>
        </div>

        <div className="stops-heading route-list-title">
          <span>Lines at this station</span>
          <small>Select a line to inspect its full status and alignment</small>
        </div>
        <div className="route-list">
          {connectedLines.map((line) => {
            const lineOperational = isLineJourneyEnabled(line)
            return (
              <button
                key={line.id}
                className="result-row route-result"
                onClick={() => onSelectLine(line.id)}
              >
                <span
                  className="metro-line-badge is-sm"
                  style={{ backgroundColor: line.color, color: line.textColor || '#ffffff' }}
                >
                  {line.shortName}
                </span>
                <span className="result-copy">
                  <strong>{line.name}</strong>
                  <small>
                    {line.status === 'PARTIALLY_OPERATIONAL'
                      ? 'Partially operational (operational section active)'
                      : lineOperational
                        ? 'Operational'
                        : getLineStatusMessage(line.status)}
                  </small>
                </span>
                <ArrowUpRight size={16} />
              </button>
            )
          })}
        </div>
      </section>
    </>
  )
}
