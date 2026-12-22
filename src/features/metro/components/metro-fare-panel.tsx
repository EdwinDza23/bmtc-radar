import { AlertTriangle, CheckCircle2, ExternalLink, Info, RefreshCw, Ticket } from 'lucide-react'
import { METRO_FARE_DISCLAIMER, calculateMetroFare, getFareProducts } from '../metro-fares'
import type { FareCatalogMetadata, GtfsFaresSnapshot, MetroFareCatalog } from '../metro-fare.types'
import type { MetroNetworkSnapshot, MetroStation } from '../metro.types'

type Props = {
  network: MetroNetworkSnapshot
  originStation?: MetroStation
  destinationStation?: MetroStation
  catalog?: MetroFareCatalog
  gtfsFares?: GtfsFaresSnapshot
  fareMetadata?: FareCatalogMetadata
  loading: boolean
  error: string
  selectedCategory: string
  passengerCount: number
  travelTimestampMs: number
  referenceIsoDate?: string
  travelTimeSec?: number
  onCategoryChange: (code: string) => void
  onPassengerCountChange: (count: number) => void
  onRetry?: () => void
}

function formatInr(amount: number): string {
  return Number.isInteger(amount) ? `₹${amount}` : `₹${amount.toFixed(2)}`
}

function formatIsoDay(raw?: string | null): string {
  if (!raw) return 'Unavailable'
  return raw.slice(0, 10)
}

function getFareSyncIndicator(
  fareVersionId: string,
  isStale: boolean,
  metadata?: FareCatalogMetadata,
): { label: string; tone: 'ok' | 'warn' } {
  if (isStale) return { label: 'Verification overdue', tone: 'warn' }
  if (metadata && (metadata.pendingApprovalCount ?? 0) > 0) {
    return { label: 'Update pending review', tone: 'warn' }
  }
  const record = metadata?.versions.find((v) => v.id === fareVersionId)
  if (record?.publishingStatus === 'AUTO_PUBLISHED') {
    return { label: 'Auto-updated', tone: 'ok' }
  }
  return { label: 'Verified', tone: 'ok' }
}

export function MetroFarePanel({
  network,
  originStation,
  destinationStation,
  catalog,
  gtfsFares,
  fareMetadata,
  loading,
  error,
  selectedCategory,
  passengerCount,
  travelTimestampMs,
  referenceIsoDate,
  travelTimeSec,
  onCategoryChange,
  onPassengerCountChange,
  onRetry,
}: Props) {
  if (loading && !catalog) {
    return (
      <section className="metro-fare-card" aria-label="Metro fare estimate">
        <div className="metro-fare-head">
          <Ticket size={15} />
          <strong>Fare estimate</strong>
        </div>
        <p className="metro-fare-muted">Loading verified BMRCL fare rules…</p>
      </section>
    )
  }

  if (error && !catalog) {
    return (
      <section className="metro-fare-card" aria-label="Metro fare estimate">
        <div className="metro-fare-head">
          <Ticket size={15} />
          <strong>Fare estimate unavailable</strong>
        </div>
        <p className="metro-fare-muted">{error}</p>
        {onRetry && (
          <button type="button" className="inline-retry" onClick={onRetry}>
            <RefreshCw size={13} /> Retry loading fares
          </button>
        )}
      </section>
    )
  }

  if (!catalog) return null

  const products = getFareProducts(catalog, referenceIsoDate)
  const activeCode = products.some((p) => p.code === selectedCategory)
    ? selectedCategory
    : (products[0]?.code ?? 'TOKEN')

  const result = calculateMetroFare({
    network,
    catalog,
    gtfsFares,
    originStationId: originStation?.id ?? '',
    destinationStationId: destinationStation?.id ?? '',
    productCode: activeCode,
    passengerCount,
    travelTimestampMs,
    referenceIsoDate,
    travelTimeSec,
  })

  const syncIndicator = getFareSyncIndicator(result.fareVersionId, result.isStale, fareMetadata)

  return (
    <section className="metro-fare-card" aria-label="Metro fare estimate">
      <div className="metro-fare-head">
        <div>
          <span className="eyebrow">ESTIMATED METRO FARE</span>
          <h3>
            {result.productCategory === 'DAY_PASS'
              ? 'Day Pass options'
              : originStation && destinationStation
                ? `${originStation.name} → ${destinationStation.name}`
                : 'Select stations to estimate fare'}
          </h3>
        </div>
        <div className="metro-fare-badges">
          <span
            className={`metro-fare-sync-pill is-${syncIndicator.tone}`}
            title={
              fareMetadata?.lastCheckedAt
                ? `Last monitored: ${formatIsoDay(fareMetadata.lastCheckedAt)}`
                : undefined
            }
          >
            {syncIndicator.tone === 'ok' ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
            {syncIndicator.label}
          </span>
          <span className="metro-fare-version-pill">v{result.fareVersion}</span>
        </div>
      </div>

      {error && catalog && (
        <div className="metro-fare-alert is-warning" role="status">
          <AlertTriangle size={14} />
          <span>{error} Previous verified fares retained.</span>
        </div>
      )}

      <div className="metro-fare-tabs" role="tablist" aria-label="Metro ticket categories">
        {products.map((product) => (
          <button
            key={product.id}
            type="button"
            role="tab"
            aria-selected={activeCode === product.code}
            className={`metro-fare-tab${activeCode === product.code ? ' is-active' : ''}`}
            onClick={() => onCategoryChange(product.code)}
          >
            {product.name}
          </button>
        ))}
      </div>

      {activeCode === 'GROUP' && (
        <div className="metro-group-size-row">
          <label htmlFor="metro-group-passengers">Passengers</label>
          <div className="metro-group-controls">
            <input
              id="metro-group-passengers"
              type="number"
              min={1}
              max={1000}
              value={passengerCount}
              onChange={(event) => {
                const parsed = Number(event.target.value)
                onPassengerCountChange(
                  Number.isFinite(parsed) ? Math.max(1, Math.floor(parsed)) : 1,
                )
              }}
            />
            {[25, 50, 100].map((preset) => (
              <button
                key={preset}
                type="button"
                className={`metro-preset-chip${passengerCount === preset ? ' is-active' : ''}`}
                onClick={() => onPassengerCountChange(preset)}
              >
                {preset}
              </button>
            ))}
          </div>
        </div>
      )}

      {result.isStale && result.staleReason && (
        <div className="metro-fare-alert is-warning" role="status">
          <AlertTriangle size={14} />
          <span>{result.staleReason}</span>
        </div>
      )}

      {result.hasSourceConflict && result.conflictNote && (
        <div className="metro-fare-alert is-info" role="status">
          <Info size={14} />
          <span>{result.conflictNote}</span>
        </div>
      )}

      {result.status !== 'ok' ? (
        <div className="metro-fare-unavailable" role="status">
          <strong>
            {result.status === 'ineligible' ? 'Eligibility condition' : 'Fare unavailable'}
          </strong>
          <p>{result.unavailableReason}</p>
        </div>
      ) : result.productCategory === 'DAY_PASS' && result.dayPassOptions ? (
        <div className="metro-daypass-list">
          {result.dayPassOptions.map((pass) => (
            <div key={pass.ruleId} className="metro-daypass-row">
              <div>
                <strong>{pass.passName}</strong>
                <small>{pass.validityPeriod}</small>
                <small>{pass.eligibility}</small>
              </div>
              <strong className="metro-fare-price">{formatInr(pass.price)}</strong>
            </div>
          ))}
        </div>
      ) : (
        <div className="metro-fare-breakdown">
          <div className="metro-fare-price-row">
            <div>
              <span className="metro-fare-category-label">{result.productName}</span>
              {result.discountLabel && (
                <span className="metro-fare-discount-pill">{result.discountLabel}</span>
              )}
            </div>
            <div className="metro-fare-amount-stack">
              <strong className="metro-fare-price">{formatInr(result.finalFare)}</strong>
              {result.discountAmount > 0 && (
                <small className="metro-fare-savings">
                  Base {formatInr(result.baseFare)} · Save {formatInr(result.discountAmount)}
                </small>
              )}
              {result.perPassengerFare !== undefined && result.passengerCount && (
                <small className="metro-fare-savings">
                  {formatInr(result.perPassengerFare)} / passenger × {result.passengerCount}
                </small>
              )}
            </div>
          </div>
          {result.conditions.length > 0 && (
            <ul className="metro-fare-conditions">
              {result.conditions.map((cond, idx) => (
                <li key={idx}>{cond}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="metro-fare-meta">
        <div>
          <span>Source</span>
          <strong>
            {result.sourceUrl ? (
              <a
                href={result.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="metro-source-link"
              >
                {result.source} <ExternalLink size={11} />
              </a>
            ) : (
              result.source
            )}
          </strong>
        </div>
        <div>
          <span>Last verified</span>
          <strong>{result.lastVerifiedAt || 'Unavailable'}</strong>
        </div>
        <div>
          <span>Effective from</span>
          <strong>{result.effectiveFrom || 'Unavailable'}</strong>
        </div>
        {fareMetadata?.lastCheckedAt && (
          <div>
            <span>Last checked</span>
            <strong>{formatIsoDay(fareMetadata.lastCheckedAt)}</strong>
          </div>
        )}
      </div>

      <p className="metro-fare-disclaimer">{METRO_FARE_DISCLAIMER}</p>
    </section>
  )
}
