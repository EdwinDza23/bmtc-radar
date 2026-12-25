import { ExternalLink } from 'lucide-react'
import { METRO_LINE_PROFILES, type MetroFact } from '../metro-line-profiles'
import { getLineStatusLabel } from '../metro-network'
import type { MetroLine, MetroLineStatus, MetroPlannedStation, MetroStation } from '../metro.types'

const CONFIDENCE_LABELS: Record<MetroFact['confidence'], string> = {
  published: 'Published',
  reported: 'Reported',
  assumed: 'Our estimate',
}

const formatDate = (isoDate: string) =>
  new Date(isoDate).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })

export function MetroSourceLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="metro-source-link">
      {children} <ExternalLink size={11} />
    </a>
  )
}

function SourcedFact({ label, value, confidence, sourceUrl }: MetroFact) {
  const tag = CONFIDENCE_LABELS[confidence]
  return (
    <div className="fact-row">
      <span>{label}</span>
      <strong>
        {value}
        <small className={`metro-fact-confidence is-${confidence}`}>
          {sourceUrl ? <MetroSourceLink href={sourceUrl}>{tag}</MetroSourceLink> : tag}
        </small>
      </strong>
    </div>
  )
}

/** History, trains and simulation inputs of a line in service, each with how sure we are of it. */
export function MetroLineProfileFacts({ lineId }: { lineId: string }) {
  const profile = METRO_LINE_PROFILES[lineId]
  if (!profile) return null
  return (
    <div className="metro-line-profile">
      <details>
        <summary>History</summary>
        {profile.history.map(({ date, event }) => (
          <div className="fact-row" key={`${date}-${event}`}>
            <span>{formatDate(date)}</span>
            <strong>{event}</strong>
          </div>
        ))}
        <p>
          <MetroSourceLink href={profile.historySourceUrl}>Source</MetroSourceLink> Checked{' '}
          {formatDate(profile.asOf)}
        </p>
      </details>
      <details>
        <summary>Trains</summary>
        {profile.trains.map((train) => (
          <div key={train.name}>
            <h2>{train.name}</h2>
            {train.facts.map((fact) => (
              <SourcedFact key={fact.label} {...fact} />
            ))}
          </div>
        ))}
        <p>The 3D trains are drawn from photos, so small details differ from the real ones.</p>
      </details>
      <details>
        <summary>How trains move here</summary>
        <p>
          Train positions and speeds are estimates worked out from the timetable. They are not live
          data from BMRCL.
        </p>
        <SourcedFact
          label="Highest speed used"
          value={`${profile.motion.maxSpeedKmh} km/h`}
          confidence="reported"
        />
        {profile.motionFacts.map((fact) => (
          <SourcedFact key={fact.label} {...fact} />
        ))}
      </details>
    </div>
  )
}

/** Stations that are not open: plain text, never a link to a station anyone can travel from. */
export function MetroFutureStations({
  title,
  status,
  color,
  stations,
  stationsById,
  linesById,
}: {
  title: string
  status: MetroLineStatus
  color: string
  stations: readonly MetroPlannedStation[]
  stationsById: Map<string, MetroStation>
  linesById: Map<string, MetroLine>
}) {
  const statusLabel = getLineStatusLabel(status)
  return (
    <>
      <div className="stops-heading">
        <span>{title}</span>
        <small>{statusLabel}: not open, and not used in journeys</small>
      </div>
      <ol className="stop-timeline metro-station-timeline is-future">
        {stations.map((station, index) => {
          const open = station.nearby && stationsById.get(station.nearby.stationId)
          return (
            <li key={station.id}>
              <span className="timeline-dot" style={{ borderColor: color }}>
                {index + 1}
              </span>
              <span className="timeline-copy">
                <strong>{station.name}</strong>
                <small>
                  {open
                    ? `${statusLabel} · near ${open.name} (${open.lineIds
                        .map((id) => linesById.get(id)?.name ?? id)
                        .join(', ')})`
                    : statusLabel}
                </small>
              </span>
            </li>
          )
        })}
      </ol>
    </>
  )
}
