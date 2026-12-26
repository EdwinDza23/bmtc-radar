import { validateMetroStationPair } from './metro-network.ts'
import { getIstDateAndTimeSec } from './metro-routing.ts'
import type {
  DayPassOption,
  FareCalculationResult,
  FareCatalogMetadata,
  FareProduct,
  FareRule,
  FareVersion,
  GtfsFaresSnapshot,
  MetroFareCatalog,
} from './metro-fare.types.ts'
import type { MetroNetworkSnapshot } from './metro.types.ts'

export const METRO_FARE_DISCLAIMER =
  'Fare shown is an estimate based on the latest verified fare information. Final fare is subject to BMRCL ticketing rules. Namma Radar does not sell or issue Metro tickets.'

let cachedCatalog: MetroFareCatalog | undefined
let pendingCatalog: Promise<MetroFareCatalog> | undefined
let cachedGtfsFares: GtfsFaresSnapshot | undefined
let pendingGtfsFares: Promise<GtfsFaresSnapshot> | undefined
let cachedMetadata: FareCatalogMetadata | undefined
let pendingMetadata: Promise<FareCatalogMetadata | undefined> | undefined

export function clearMetroFareCache(): void {
  cachedCatalog = undefined
  pendingCatalog = undefined
  cachedGtfsFares = undefined
  pendingGtfsFares = undefined
  cachedMetadata = undefined
  pendingMetadata = undefined
}

function isoDateFromTimestamp(timestampMs = Date.now()): string {
  const { dateStr } = getIstDateAndTimeSec(timestampMs)
  return `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}`
}

function isEffectiveOn(
  effectiveFrom: string,
  effectiveTo: string | undefined,
  isoDate: string,
): boolean {
  if (isoDate < effectiveFrom) return false
  if (effectiveTo && isoDate > effectiveTo) return false
  return true
}

function roundToStep(value: number, step = 1): number {
  if (!Number.isFinite(step) || step <= 0) return Math.round(value * 100) / 100
  return Math.round(value / step) * step
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`)
  const b = Date.parse(`${toIso}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.floor((b - a) / 86_400_000)
}

export function detectStaleFareVersion(
  version: FareVersion,
  referenceIsoDate: string,
): { isStale: boolean; reason?: string } {
  if (version.effectiveTo && referenceIsoDate > version.effectiveTo) {
    return {
      isStale: true,
      reason: `Fare version ${version.version} expired on ${version.effectiveTo}.`,
    }
  }
  const staleDays = version.staleAfterDays ?? 120
  if (version.verifiedAt) {
    const ageDays = daysBetweenIso(version.verifiedAt, referenceIsoDate)
    if (ageDays > staleDays) {
      return {
        isStale: true,
        reason: `Fare rules were last verified ${ageDays} days ago (${version.verifiedAt}); verification may be overdue.`,
      }
    }
  }
  return { isStale: false }
}

export function getActiveFareVersion(
  catalog: MetroFareCatalog,
  referenceIsoDate = isoDateFromTimestamp(),
): FareVersion | undefined {
  // Check if a scheduled version has reached its effective date and takes precedence.
  const dueScheduled = catalog.versions
    .filter(
      (v) =>
        v.status === 'SCHEDULED' && isEffectiveOn(v.effectiveFrom, v.effectiveTo, referenceIsoDate),
    )
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]

  const activeById = catalog.versions.find(
    (v) => v.id === catalog.activeVersionId && v.status === 'ACTIVE',
  )
  if (dueScheduled && (!activeById || dueScheduled.effectiveFrom >= activeById.effectiveFrom)) {
    return dueScheduled
  }
  if (
    activeById &&
    isEffectiveOn(activeById.effectiveFrom, activeById.effectiveTo, referenceIsoDate)
  ) {
    return activeById
  }
  const validCandidates = catalog.versions
    .filter(
      (v) =>
        (v.status === 'ACTIVE' || v.status === 'SCHEDULED') &&
        isEffectiveOn(v.effectiveFrom, v.effectiveTo, referenceIsoDate),
    )
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))
  return validCandidates[0] ?? activeById
}

export function getFareProducts(
  catalog: MetroFareCatalog,
  referenceIsoDate = isoDateFromTimestamp(),
): FareProduct[] {
  return catalog.products.filter(
    (product) =>
      product.isActive &&
      isEffectiveOn(product.effectiveFrom, product.effectiveTo, referenceIsoDate),
  )
}

export function getFareProductByCode(
  catalog: MetroFareCatalog,
  code: string,
  referenceIsoDate = isoDateFromTimestamp(),
): FareProduct | undefined {
  return getFareProducts(catalog, referenceIsoDate).find((p) => p.code === code)
}

function getApplicableRules(
  catalog: MetroFareCatalog,
  productId: string,
  versionId: string,
  referenceIsoDate: string,
): FareRule[] {
  return catalog.rules.filter(
    (rule) =>
      rule.fareProductId === productId &&
      (!rule.fareVersionId || rule.fareVersionId === versionId) &&
      isEffectiveOn(rule.effectiveFrom, rule.effectiveTo, referenceIsoDate),
  )
}

function resolveStationBaseFare(
  catalog: MetroFareCatalog,
  gtfsFares: GtfsFaresSnapshot | undefined,
  originZoneId: string,
  destZoneId: string,
  originStationId: string,
  destStationId: string,
  matchingRule?: FareRule,
): {
  baseFare?: number
  source: string
  hasConflict: boolean
  conflictNote?: string
} {
  const officialOverride =
    matchingRule?.baseFare ??
    catalog.officialBaseFareOverrides?.[originZoneId]?.[destZoneId] ??
    catalog.officialBaseFareOverrides?.[originStationId]?.[destStationId]

  let gtfsFare: number | undefined
  if (gtfsFares) {
    const fareId = gtfsFares.rulesMatrix[originZoneId]?.[destZoneId]
    const attr = fareId ? gtfsFares.attributes[fareId] : undefined
    if (attr && attr.currency === 'INR' && attr.price >= 0) {
      gtfsFare = attr.price
    }
  }

  if (officialOverride !== undefined && gtfsFare !== undefined && officialOverride !== gtfsFare) {
    return {
      baseFare: officialOverride,
      source: 'BMRCL Official (authoritative override)',
      hasConflict: true,
      conflictNote: `Official verified fare (INR ${officialOverride}) differs from GTFS fare (INR ${gtfsFare}); official BMRCL rule applied.`,
    }
  }

  if (officialOverride !== undefined) {
    return {
      baseFare: officialOverride,
      source: 'BMRCL Official',
      hasConflict: false,
    }
  }

  if (gtfsFare !== undefined) {
    return {
      baseFare: gtfsFare,
      source: 'BMRCL Official & India GTFS',
      hasConflict: false,
    }
  }

  return {
    baseFare: undefined,
    source: 'Unavailable',
    hasConflict: false,
  }
}

function isOffPeakOrHoliday(
  rule: FareRule,
  isoDate: string,
  timeSec: number,
): { isOffPeak: boolean; label: string } {
  const [y, m, d] = isoDate.split('-').map(Number)
  const utcDay = new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1)).getUTCDay()
  const mmdd = isoDate.slice(5)
  if (utcDay === 0) {
    return { isOffPeak: true, label: 'Sunday off-peak concession' }
  }
  if (rule.nationalHolidays?.includes(mmdd)) {
    return { isOffPeak: true, label: 'National holiday concession' }
  }
  for (const window of rule.offPeakWindows ?? []) {
    if (timeSec >= window.startSec && timeSec < window.endSec) {
      return { isOffPeak: true, label: `Off-peak window (${window.label})` }
    }
  }
  return { isOffPeak: false, label: 'Peak hours concession' }
}

export type MetroFareCalculationInput = {
  network: MetroNetworkSnapshot
  catalog: MetroFareCatalog
  gtfsFares?: GtfsFaresSnapshot
  originStationId: string
  destinationStationId: string
  productCode: string
  passengerCount?: number
  travelTimestampMs?: number
  referenceIsoDate?: string
  travelTimeSec?: number
}

export function calculateMetroFare({
  network,
  catalog,
  gtfsFares,
  originStationId,
  destinationStationId,
  productCode,
  passengerCount = 1,
  travelTimestampMs = Date.now(),
  referenceIsoDate,
  travelTimeSec,
}: MetroFareCalculationInput): FareCalculationResult {
  const ist = getIstDateAndTimeSec(travelTimestampMs)
  const isoDate =
    referenceIsoDate ??
    `${ist.dateStr.slice(0, 4)}-${ist.dateStr.slice(4, 6)}-${ist.dateStr.slice(6, 8)}`
  const timeSec = travelTimeSec ?? ist.timeSec
  const calculatedAt = new Date(travelTimestampMs).toISOString()

  const activeVersion = getActiveFareVersion(catalog, isoDate)
  if (!activeVersion) {
    return {
      status: 'unavailable',
      originStationId,
      destinationStationId,
      productCode,
      productCategory: 'OTHER',
      productName: productCode,
      baseFare: 0,
      discountPercentage: 0,
      discountAmount: 0,
      finalFare: 0,
      currency: 'INR',
      fareVersionId: '',
      fareVersion: 'Unavailable',
      source: 'BMRCL Official',
      sourceUrl: 'https://english.bmrc.co.in/tickets/',
      effectiveFrom: '',
      lastVerifiedAt: '',
      isEstimated: true,
      isStale: true,
      hasSourceConflict: false,
      conditions: [],
      unavailableReason: 'No active verified fare configuration is available for this date.',
      calculatedAt,
    }
  }

  const staleCheck = detectStaleFareVersion(activeVersion, isoDate)
  const product = getFareProductByCode(catalog, productCode, isoDate)

  const makeUnavailable = (
    reason: string,
    status: 'unavailable' | 'ineligible' = 'unavailable',
  ): FareCalculationResult => ({
    status,
    originStationId,
    destinationStationId,
    productCode,
    productCategory: product?.category ?? 'OTHER',
    productName: product?.name ?? productCode,
    baseFare: 0,
    discountPercentage: 0,
    discountAmount: 0,
    finalFare: 0,
    currency: 'INR',
    fareVersionId: activeVersion.id,
    fareVersion: activeVersion.version,
    source: activeVersion.source,
    sourceUrl: activeVersion.sourceUrl,
    effectiveFrom: activeVersion.effectiveFrom,
    lastVerifiedAt: activeVersion.verifiedAt ?? activeVersion.retrievedAt,
    isEstimated: true,
    isStale: staleCheck.isStale,
    staleReason: staleCheck.reason,
    hasSourceConflict: false,
    conditions: [],
    unavailableReason: reason,
    calculatedAt,
  })

  if (!product) {
    return makeUnavailable(`Ticket category "${productCode}" is not currently available.`)
  }

  const rules = getApplicableRules(catalog, product.id, activeVersion.id, isoDate)
  if (rules.length === 0) {
    return makeUnavailable(`No active pricing rules are verified for ${product.name}.`)
  }

  // Day pass is a separate travel product and never calculated from station-to-station distance.
  if (product.category === 'DAY_PASS' || product.calculationType === 'FIXED_PRICE') {
    const dayPassOptions: DayPassOption[] = rules
      .filter((r) => typeof r.baseFare === 'number' && r.baseFare >= 0)
      .map((r) => ({
        ruleId: r.id,
        passCode: r.passCode ?? r.id,
        passName: r.passName ?? product.name,
        price: r.baseFare!,
        currency: 'INR',
        validityPeriod: r.validityPeriod ?? '1 operational day',
        eligibility: r.eligibility ?? 'All passengers',
        refundableDepositInr:
          typeof r.conditions?.refundableDepositInr === 'number'
            ? r.conditions.refundableDepositInr
            : undefined,
        effectiveFrom: r.effectiveFrom,
        effectiveTo: r.effectiveTo,
      }))

    if (dayPassOptions.length === 0) {
      return makeUnavailable('Day pass pricing is currently unavailable or expired.')
    }

    const primary = dayPassOptions[0]!
    return {
      status: 'ok',
      originStationId,
      destinationStationId,
      productCode: product.code,
      productCategory: product.category,
      productName: product.name,
      baseFare: primary.price,
      discountPercentage: 0,
      discountAmount: 0,
      finalFare: primary.price,
      currency: 'INR',
      fareVersionId: activeVersion.id,
      fareVersion: activeVersion.version,
      source: activeVersion.source,
      sourceUrl: activeVersion.sourceUrl,
      effectiveFrom: activeVersion.effectiveFrom,
      lastVerifiedAt: activeVersion.verifiedAt ?? activeVersion.retrievedAt,
      isEstimated: true,
      isStale: staleCheck.isStale,
      staleReason: staleCheck.reason,
      hasSourceConflict: false,
      conditions: [
        'Day passes are flat-rate travel products independent of station-to-station distance.',
        ...dayPassOptions.map((opt) => `${opt.passName}: INR ${opt.price} (${opt.validityPeriod})`),
      ],
      dayPassOptions,
      calculatedAt,
    }
  }

  // Station-to-station categories require valid operational origin & destination stations.
  const pairValidation = validateMetroStationPair(network, originStationId, destinationStationId)
  if (!pairValidation.valid) {
    return makeUnavailable(pairValidation.reason, 'ineligible')
  }

  const { origin, destination } = pairValidation
  const specificRule = rules.find(
    (r) =>
      ((r.originStationId === origin.id && r.destinationStationId === destination.id) ||
        (r.originZoneId === origin.zoneId && r.destinationZoneId === destination.zoneId)) &&
      (product.category !== 'GROUP' ||
        ((r.minimumPassengers === undefined || passengerCount >= r.minimumPassengers) &&
          (r.maximumPassengers === undefined || passengerCount <= r.maximumPassengers))),
  )

  if (product.category === 'GROUP' || product.calculationType === 'GROUP_PRICING') {
    if (!Number.isInteger(passengerCount) || passengerCount < 1) {
      return makeUnavailable('Enter a valid whole number of passengers.', 'ineligible')
    }
    const groupRule =
      specificRule ??
      rules.find(
        (r) =>
          (r.minimumPassengers === undefined || passengerCount >= r.minimumPassengers) &&
          (r.maximumPassengers === undefined || passengerCount <= r.maximumPassengers),
      )

    if (!groupRule) {
      const minBound = Math.min(...rules.map((r) => r.minimumPassengers ?? 1))
      const maxBound = Math.max(...rules.map((r) => r.maximumPassengers ?? Infinity))
      return makeUnavailable(
        `Group ticket concessions apply to ${minBound}–${Number.isFinite(maxBound) ? maxBound.toLocaleString() : '1,000'} passengers travelling together between the same stations.`,
        'ineligible',
      )
    }

    const baseResolution = resolveStationBaseFare(
      catalog,
      gtfsFares,
      origin.zoneId,
      destination.zoneId,
      origin.id,
      destination.id,
      groupRule,
    )
    if (baseResolution.baseFare === undefined) {
      return makeUnavailable('Station-to-station fare data is unavailable for this pair.')
    }

    const discountPct = groupRule.discountPercentage ?? 0
    const rawPerPassenger = baseResolution.baseFare * (1 - discountPct / 100)
    const perPassengerFare = roundToStep(rawPerPassenger, groupRule.roundingStep ?? 1)
    const totalBase = baseResolution.baseFare * passengerCount
    const finalFare = roundToStep(perPassengerFare * passengerCount, 0.01)
    const discountAmount = Math.max(0, roundToStep(totalBase - finalFare, 0.01))
    const note =
      typeof groupRule.conditions?.validityNote === 'string'
        ? groupRule.conditions.validityNote
        : undefined

    return {
      status: 'ok',
      originStationId: origin.id,
      destinationStationId: destination.id,
      productCode: product.code,
      productCategory: product.category,
      productName: product.name,
      baseFare: totalBase,
      discountPercentage: discountPct,
      discountAmount,
      finalFare,
      perPassengerFare,
      passengerCount,
      currency: 'INR',
      fareVersionId: activeVersion.id,
      fareVersion: activeVersion.version,
      source: baseResolution.source,
      sourceUrl: activeVersion.sourceUrl,
      effectiveFrom: groupRule.effectiveFrom,
      lastVerifiedAt: activeVersion.verifiedAt ?? activeVersion.retrievedAt,
      isEstimated: true,
      isStale: staleCheck.isStale,
      staleReason: staleCheck.reason,
      hasSourceConflict: baseResolution.hasConflict,
      conflictNote: baseResolution.conflictNote,
      discountLabel:
        discountPct > 0
          ? `${discountPct}% group concession (${passengerCount} passengers)`
          : undefined,
      conditions: [
        ...(note ? [note] : []),
        `Base single-journey fare: INR ${baseResolution.baseFare} × ${passengerCount} passengers.`,
      ],
      calculatedAt,
    }
  }

  const rule = specificRule ?? rules[0]!
  const baseResolution = resolveStationBaseFare(
    catalog,
    gtfsFares,
    origin.zoneId,
    destination.zoneId,
    origin.id,
    destination.id,
    rule,
  )
  if (baseResolution.baseFare === undefined) {
    return makeUnavailable('Station-to-station fare data is unavailable for this pair.')
  }

  let discountPct = rule.discountPercentage ?? 0
  let discountLabel: string | undefined

  if (product.category === 'SMART_CARD' || product.calculationType === 'DISCOUNTED_BASE_FARE') {
    const windowCheck = isOffPeakOrHoliday(rule, isoDate, timeSec)
    if (windowCheck.isOffPeak) {
      discountPct = windowCheck.label.includes('holiday')
        ? (rule.holidayDiscountPercentage ?? rule.offPeakDiscountPercentage ?? discountPct)
        : (rule.offPeakDiscountPercentage ?? discountPct)
      discountLabel = `${discountPct}% off (${windowCheck.label})`
    } else {
      discountPct = rule.peakDiscountPercentage ?? discountPct
      discountLabel = discountPct > 0 ? `${discountPct}% off (${windowCheck.label})` : undefined
    }
  }

  const finalFare = roundToStep(
    baseResolution.baseFare * (1 - discountPct / 100),
    rule.roundingStep ?? 1,
  )
  const discountAmount = Math.max(0, roundToStep(baseResolution.baseFare - finalFare, 0.01))
  const validityNote =
    typeof rule.conditions?.validityNote === 'string' ? rule.conditions.validityNote : undefined
  const officialPolicy =
    typeof rule.conditions?.officialPolicy === 'string' ? rule.conditions.officialPolicy : undefined

  return {
    status: 'ok',
    originStationId: origin.id,
    destinationStationId: destination.id,
    productCode: product.code,
    productCategory: product.category,
    productName: product.name,
    baseFare: baseResolution.baseFare,
    discountPercentage: discountPct,
    discountAmount,
    finalFare,
    currency: 'INR',
    fareVersionId: activeVersion.id,
    fareVersion: activeVersion.version,
    source: baseResolution.source,
    sourceUrl: activeVersion.sourceUrl,
    effectiveFrom: rule.effectiveFrom,
    lastVerifiedAt: activeVersion.verifiedAt ?? activeVersion.retrievedAt,
    isEstimated: true,
    isStale: staleCheck.isStale,
    staleReason: staleCheck.reason,
    hasSourceConflict: baseResolution.hasConflict,
    conflictNote: baseResolution.conflictNote,
    discountLabel,
    conditions: [
      ...(validityNote ? [validityNote] : []),
      ...(officialPolicy ? [officialPolicy] : []),
    ],
    calculatedAt,
  }
}

const VALID_FARE_CATEGORIES = new Set(['TOKEN', 'QR', 'SMART_CARD', 'GROUP', 'DAY_PASS', 'OTHER'])

export function validateMetroFareCatalog(data: unknown): MetroFareCatalog {
  if (!data || typeof data !== 'object') {
    throw new Error('Metro fare catalog must be an object')
  }
  const candidate = data as Partial<MetroFareCatalog>
  if (
    candidate.schema !== 1 ||
    typeof candidate.activeVersionId !== 'string' ||
    !candidate.activeVersionId ||
    !Array.isArray(candidate.versions) ||
    candidate.versions.length === 0 ||
    !Array.isArray(candidate.products) ||
    candidate.products.length === 0 ||
    !Array.isArray(candidate.rules) ||
    candidate.rules.length === 0
  ) {
    throw new Error('Unsupported Metro fare catalog schema')
  }
  const hasActiveVersion = candidate.versions.some(
    (v) => v && v.id === candidate.activeVersionId && v.status === 'ACTIVE',
  )
  if (!hasActiveVersion) {
    throw new Error('Metro fare catalog has no valid ACTIVE version')
  }
  for (const product of candidate.products) {
    if (!product?.id || !product?.code || !VALID_FARE_CATEGORIES.has(product.category)) {
      throw new Error(`Invalid Metro fare product configuration: ${product?.code ?? 'unknown'}`)
    }
  }
  for (const rule of candidate.rules) {
    if (!rule?.id || !rule?.fareProductId || !rule?.effectiveFrom) {
      throw new Error(`Invalid Metro fare rule configuration: ${rule?.id ?? 'unknown'}`)
    }
    if (rule.baseFare !== undefined && (!Number.isFinite(rule.baseFare) || rule.baseFare < 0)) {
      throw new Error(`Invalid negative or non-numeric fare on rule ${rule.id}`)
    }
  }
  return candidate as MetroFareCatalog
}

export function validateMetroFareMetadata(data: unknown): FareCatalogMetadata | undefined {
  if (!data || typeof data !== 'object') return undefined
  const candidate = data as Partial<FareCatalogMetadata>
  if (candidate.schema !== 1 || !candidate.activeVersionId || !Array.isArray(candidate.versions)) {
    return undefined
  }
  return candidate as FareCatalogMetadata
}

export function validateGtfsFaresSnapshot(data: unknown): GtfsFaresSnapshot {
  if (!data || typeof data !== 'object') {
    throw new Error('Metro GTFS fares payload must be an object')
  }
  const candidate = data as Partial<GtfsFaresSnapshot>
  if (candidate.schema !== 1 || !candidate.attributes || !candidate.rulesMatrix) {
    throw new Error('Unsupported Metro GTFS fares schema')
  }
  return candidate as GtfsFaresSnapshot
}

async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { signal })
  if (!response.ok) {
    throw new Error(`Metro fare request failed (${response.status}): ${url}`)
  }
  return response.json()
}

export async function loadMetroFareCatalog(signal?: AbortSignal): Promise<MetroFareCatalog> {
  if (cachedCatalog) return cachedCatalog
  if (!pendingCatalog || signal) {
    const request = fetchJson('/data/metro/fares.json', signal)
      .then((raw) => {
        const validated = validateMetroFareCatalog(raw)
        cachedCatalog = validated
        return validated
      })
      .finally(() => {
        if (pendingCatalog === request) pendingCatalog = undefined
      })
    if (!signal) pendingCatalog = request
    return request
  }
  return pendingCatalog
}

export async function loadMetroGtfsFares(signal?: AbortSignal): Promise<GtfsFaresSnapshot> {
  if (cachedGtfsFares) return cachedGtfsFares
  if (!pendingGtfsFares || signal) {
    const request = fetchJson('/data/metro/fares-gtfs.json', signal)
      .then((raw) => {
        const validated = validateGtfsFaresSnapshot(raw)
        cachedGtfsFares = validated
        return validated
      })
      .finally(() => {
        if (pendingGtfsFares === request) pendingGtfsFares = undefined
      })
    if (!signal) pendingGtfsFares = request
    return request
  }
  return pendingGtfsFares
}

export async function loadMetroFareMetadata(
  signal?: AbortSignal,
): Promise<FareCatalogMetadata | undefined> {
  if (cachedMetadata) return cachedMetadata
  if (!pendingMetadata || signal) {
    const request = fetch('/data/metro/fares/metadata.json', { signal })
      .then(async (response) => {
        if (!response.ok) return undefined
        const parsed = validateMetroFareMetadata(await response.json())
        if (parsed) cachedMetadata = parsed
        return parsed
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') throw error
        return undefined
      })
      .finally(() => {
        if (pendingMetadata === request) pendingMetadata = undefined
      })
    if (!signal) pendingMetadata = request
    return request
  }
  return pendingMetadata
}
