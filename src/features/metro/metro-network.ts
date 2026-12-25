import type { MetroInfrastructureSnapshot } from './metro-infrastructure.types.ts'
import type {
  MetroLine,
  MetroLineRenderStyle,
  MetroLineSegment,
  MetroLineStatus,
  MetroNetworkFilterCategory,
  MetroNetworkSnapshot,
  MetroPlannedNetworkSnapshot,
  MetroScheduleSnapshot,
  MetroShapesMap,
  MetroStation,
} from './metro.types.ts'

const JOURNEY_ELIGIBLE_STATUSES = new Set<MetroLineStatus>(['OPERATIONAL', 'PARTIALLY_OPERATIONAL'])

const VISIBLE_ELIGIBLE_STATUSES = new Set<MetroLineStatus>([
  'OPERATIONAL',
  'PARTIALLY_OPERATIONAL',
  'UNDER_CONSTRUCTION',
  'APPROVED',
  'PLANNED',
  'PROPOSED',
  'TEMPORARILY_SUSPENDED',
])

const STATUS_MESSAGES: Record<MetroLineStatus, string> = {
  OPERATIONAL: 'This line is available for journey planning.',
  PARTIALLY_OPERATIONAL: 'Only the operational section is available for journeys.',
  UNDER_CONSTRUCTION: 'This line is under construction and is not available for journeys yet.',
  APPROVED: 'This line is approved but not built yet, so it is not available for journeys.',
  PLANNED: 'This line is planned and still needs approval. It is not available for journeys.',
  PROPOSED: 'This line is only being studied. It is not approved or available for journeys.',
  TEMPORARILY_SUSPENDED: 'Service on this section is temporarily unavailable.',
  INACTIVE: 'This line is currently inactive and unavailable for journeys.',
  DATA_UNAVAILABLE: 'Verified operational data is unavailable for this line.',
}

const STATUS_LABELS: Record<MetroLineStatus, string> = {
  OPERATIONAL: 'Operational',
  PARTIALLY_OPERATIONAL: 'Partially operational',
  UNDER_CONSTRUCTION: 'Under construction',
  APPROVED: 'Approved',
  PLANNED: 'Planned',
  PROPOSED: 'Proposed',
  TEMPORARILY_SUSPENDED: 'Temporarily suspended',
  INACTIVE: 'Inactive',
  DATA_UNAVAILABLE: 'Data unavailable',
}

export const METRO_NETWORK_FILTERS: {
  id: MetroNetworkFilterCategory
  label: string
  renderStyle: MetroLineRenderStyle
}[] = [
  { id: 'OPERATIONAL', label: 'Operational', renderStyle: 'operational' },
  { id: 'UNDER_CONSTRUCTION', label: 'Under construction', renderStyle: 'under_construction' },
  { id: 'APPROVED', label: 'Approved', renderStyle: 'approved' },
  { id: 'PLANNED', label: 'Planned', renderStyle: 'planned' },
  { id: 'PROPOSED', label: 'Proposed', renderStyle: 'proposed' },
]

export const DEFAULT_METRO_FILTERS: MetroNetworkFilterCategory[] = ['OPERATIONAL']

let cachedNetwork: MetroNetworkSnapshot | undefined
let pendingNetwork: Promise<MetroNetworkSnapshot> | undefined
let cachedShapes: MetroShapesMap | undefined
let pendingShapes: Promise<MetroShapesMap> | undefined
let cachedSchedules: MetroScheduleSnapshot | undefined
let pendingSchedules: Promise<MetroScheduleSnapshot> | undefined
let cachedPlannedNetwork: MetroPlannedNetworkSnapshot | undefined
let pendingPlannedNetwork: Promise<MetroPlannedNetworkSnapshot> | undefined
let cachedInfrastructure: MetroInfrastructureSnapshot | undefined
let pendingInfrastructure: Promise<MetroInfrastructureSnapshot> | undefined

export function clearMetroNetworkCache(): void {
  cachedNetwork = undefined
  pendingNetwork = undefined
  cachedShapes = undefined
  pendingShapes = undefined
  cachedSchedules = undefined
  pendingSchedules = undefined
  cachedPlannedNetwork = undefined
  pendingPlannedNetwork = undefined
  cachedInfrastructure = undefined
  pendingInfrastructure = undefined
}

export function getLineStatusMessage(status: MetroLineStatus): string {
  return STATUS_MESSAGES[status]
}

export function getLineStatusLabel(status: MetroLineStatus): string {
  return STATUS_LABELS[status]
}

export function getLineRenderStyle(status: MetroLineStatus): MetroLineRenderStyle {
  switch (status) {
    case 'OPERATIONAL':
    case 'PARTIALLY_OPERATIONAL':
      return 'operational'
    case 'UNDER_CONSTRUCTION':
      return 'under_construction'
    case 'APPROVED':
      return 'approved'
    case 'PLANNED':
      return 'planned'
    case 'PROPOSED':
      return 'proposed'
    case 'TEMPORARILY_SUSPENDED':
      return 'suspended'
    default:
      return 'hidden'
  }
}

export function matchesMetroNetworkFilter(
  status: MetroLineStatus,
  activeFilters: readonly MetroNetworkFilterCategory[],
): boolean {
  if (activeFilters.length === 0) return false
  if (
    activeFilters.includes('OPERATIONAL') &&
    (status === 'OPERATIONAL' ||
      status === 'PARTIALLY_OPERATIONAL' ||
      status === 'TEMPORARILY_SUSPENDED')
  ) {
    return true
  }
  if (
    activeFilters.includes('UNDER_CONSTRUCTION') &&
    (status === 'UNDER_CONSTRUCTION' || status === 'PARTIALLY_OPERATIONAL')
  ) {
    return true
  }
  if (activeFilters.includes('APPROVED') && status === 'APPROVED') {
    return true
  }
  if (activeFilters.includes('PLANNED') && status === 'PLANNED') {
    return true
  }
  if (activeFilters.includes('PROPOSED') && status === 'PROPOSED') {
    return true
  }
  return false
}

export function isLineVisible(line: Pick<MetroLine, 'status' | 'isVisible'>): boolean {
  return line.isVisible && VISIBLE_ELIGIBLE_STATUSES.has(line.status)
}

export function isLineJourneyEnabled(
  line: Pick<MetroLine, 'status' | 'isJourneyEnabled'>,
): boolean {
  return line.isJourneyEnabled && JOURNEY_ELIGIBLE_STATUSES.has(line.status)
}

export function isSegmentJourneyEnabled(
  segment: Pick<MetroLineSegment, 'status' | 'isJourneyEnabled'>,
): boolean {
  return segment.isJourneyEnabled && JOURNEY_ELIGIBLE_STATUSES.has(segment.status)
}

export function isStationJourneyEnabled(
  station:
    | Pick<MetroStation, 'id' | 'status' | 'isJourneyEnabled' | 'lineIds'>
    | Pick<MetroStation, 'status' | 'isJourneyEnabled' | 'lineIds'>,
  linesById?: Map<string, MetroLine>,
  segments?: readonly MetroLineSegment[],
): boolean {
  if (!station.isJourneyEnabled || !JOURNEY_ELIGIBLE_STATUSES.has(station.status)) return false
  if (!linesById) return true
  const stationId = 'id' in station ? station.id : undefined
  return station.lineIds.some((lineId) => {
    const line = linesById.get(lineId)
    if (!line || !isLineJourneyEnabled(line)) return false
    if (!segments || !stationId) return true
    const lineSegments = segments.filter((segment) => segment.lineId === lineId)
    if (lineSegments.length === 0) return true
    return lineSegments.some(
      (segment) => isSegmentJourneyEnabled(segment) && segment.stationIds.includes(stationId),
    )
  })
}

export function getVisibleMetroLines(network: MetroNetworkSnapshot): MetroLine[] {
  return network.lines.filter(isLineVisible)
}

export function getJourneyEnabledMetroStations(network: MetroNetworkSnapshot): MetroStation[] {
  const linesById = new Map(network.lines.map((line) => [line.id, line]))
  return network.stations.filter((station) =>
    isStationJourneyEnabled(station, linesById, network.segments),
  )
}

export function getInterchangeMetroStations(network: MetroNetworkSnapshot): MetroStation[] {
  return network.stations.filter((station) => station.isInterchange)
}

export function validateMetroStationPair(
  network: MetroNetworkSnapshot,
  originStationId: string,
  destinationStationId: string,
):
  | { valid: true; origin: MetroStation; destination: MetroStation }
  | { valid: false; reason: string } {
  if (!originStationId || !destinationStationId) {
    return { valid: false, reason: 'Select both origin and destination stations.' }
  }
  if (originStationId === destinationStationId) {
    return { valid: false, reason: 'Origin and destination stations must be different.' }
  }
  const stationsById = new Map(network.stations.map((station) => [station.id, station]))
  const linesById = new Map(network.lines.map((line) => [line.id, line]))
  const origin = stationsById.get(originStationId)
  const destination = stationsById.get(destinationStationId)
  if (!origin || !destination) {
    return { valid: false, reason: 'Selected Metro station could not be found.' }
  }
  if (!isStationJourneyEnabled(origin, linesById, network.segments)) {
    return { valid: false, reason: `${origin.name} is not currently available for journeys.` }
  }
  if (!isStationJourneyEnabled(destination, linesById, network.segments)) {
    return {
      valid: false,
      reason: `${destination.name} is not currently available for journeys.`,
    }
  }
  return { valid: true, origin, destination }
}

export function validateSavedMetroJourneySelection(
  network: MetroNetworkSnapshot,
  selection: { originStationId?: string; destinationStationId?: string },
): {
  originStationId: string
  destinationStationId: string
  invalidatedReason?: string
} {
  const linesById = new Map(network.lines.map((line) => [line.id, line]))
  const stationsById = new Map(network.stations.map((station) => [station.id, station]))
  const reasons: string[] = []

  const checkEndpoint = (id?: string) => {
    if (!id) return ''
    const station = stationsById.get(id)
    if (!station) {
      reasons.push(`Saved station "${id}" no longer exists in the Metro dataset.`)
      return ''
    }
    if (!isStationJourneyEnabled(station, linesById, network.segments)) {
      reasons.push(`${station.name} is unavailable for journeys.`)
      return ''
    }
    return station.id
  }

  const originStationId = checkEndpoint(selection.originStationId)
  const destinationStationId = checkEndpoint(selection.destinationStationId)

  return {
    originStationId,
    destinationStationId,
    invalidatedReason: reasons.length ? reasons.join(' ') : undefined,
  }
}

export function searchMetroStations(
  network: MetroNetworkSnapshot,
  query: string,
  options?: { journeyOnly?: boolean; excludeStationId?: string; limit?: number },
): MetroStation[] {
  const normalized = query.trim().toLocaleLowerCase()
  const linesById = new Map(network.lines.map((line) => [line.id, line]))
  const pool = options?.journeyOnly
    ? getJourneyEnabledMetroStations(network)
    : network.stations.filter((station) => station.isVisible)

  const seen = new Set<string>()
  const scored: { station: MetroStation; rank: number }[] = []

  for (const station of pool) {
    if (seen.has(station.id)) continue
    if (options?.excludeStationId && station.id === options.excludeStationId) continue
    seen.add(station.id)

    if (!normalized) {
      scored.push({ station, rank: 0 })
      continue
    }

    const nameLower = station.name.toLocaleLowerCase()
    const lineNames = station.lineIds
      .map((lineId) => linesById.get(lineId)?.name ?? lineId)
      .join(' ')
    const translations = Object.values(station.translations ?? {}).join(' ')
    const haystack = `${nameLower} ${station.id} ${lineNames} ${translations}`.toLocaleLowerCase()

    if (!haystack.includes(normalized)) continue

    let rank = 4
    if (nameLower === normalized) rank = 0
    else if (nameLower.startsWith(normalized)) rank = 1
    else if (nameLower.split(/[\s\-–]+/).some((word) => word.startsWith(normalized))) rank = 2
    else if (nameLower.includes(normalized)) rank = 3

    scored.push({ station, rank })
  }

  if (normalized) {
    scored.sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(b.station.isInterchange) - Number(a.station.isInterchange) ||
        a.station.name.localeCompare(b.station.name),
    )
  }

  return scored.slice(0, options?.limit ?? 30).map((item) => item.station)
}

export function getDuplicateStationNameIds(stations: readonly MetroStation[]): Set<string> {
  const counts = new Map<string, number>()
  for (const station of stations) {
    const key = station.name.trim().toLocaleLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const duplicates = new Set<string>()
  for (const station of stations) {
    if ((counts.get(station.name.trim().toLocaleLowerCase()) ?? 0) > 1) {
      duplicates.add(station.id)
    }
  }
  return duplicates
}

export function searchMetroLines(
  lines: readonly MetroLine[],
  query: string,
  limit = 20,
): MetroLine[] {
  const normalized = query.trim().toLocaleLowerCase()
  const visible = lines.filter(isLineVisible)
  if (!normalized) return visible.slice(0, limit)
  return visible
    .filter((line) => {
      const haystack =
        `${line.name} ${line.shortName} ${line.corridor ?? ''} ${line.id}`.toLocaleLowerCase()
      return haystack.includes(normalized)
    })
    .slice(0, limit)
}

export function buildMetroDisplayLines(
  operational: MetroNetworkSnapshot,
  planned?: MetroPlannedNetworkSnapshot,
): MetroLine[] {
  const plannedSegmentsByLine = new Map<string, MetroPlannedNetworkSnapshot['segments']>()
  for (const seg of planned?.segments ?? []) {
    const safeSeg = {
      ...seg,
      isJourneyEnabled: JOURNEY_ELIGIBLE_STATUSES.has(seg.status) ? seg.isJourneyEnabled : false,
    }
    const list = plannedSegmentsByLine.get(seg.lineId) ?? []
    list.push(safeSeg)
    plannedSegmentsByLine.set(seg.lineId, list)
  }

  const baseLines: MetroLine[] = operational.lines.map((line) => ({
    ...line,
    dataOrigin: 'gtfs',
    verifiedStationCount: line.stationIds.length,
    plannedSegments: plannedSegmentsByLine.get(line.id) ?? [],
  }))
  const existingIds = new Set(baseLines.map((line) => line.id))

  const futureLines: MetroLine[] = (planned?.lines ?? [])
    .filter((line) => !existingIds.has(line.id))
    .map((line) => ({
      id: line.id,
      name: line.name,
      shortName: line.shortName,
      color: line.color,
      textColor: line.textColor,
      status: line.status,
      operationalNote: line.operationalNote,
      corridor: line.corridor,
      verifiedStationCount: line.verifiedStationCount ?? null,
      expectedOpening: line.expectedOpening ?? null,
      lengthKm: line.lengthKm,
      structure: line.structure,
      coordinates: line.coordinates ?? null,
      plannedStations: line.stations,
      dataOrigin: 'planned',
      plannedSegments: plannedSegmentsByLine.get(line.id) ?? [],
      gtfsRouteIds: [],
      shapeIds: [],
      stationIds: [],
      directions: [],
      isVisible: line.isVisible,
      // Enforce non-operational planned lines can never expose journey planning.
      isJourneyEnabled: JOURNEY_ELIGIBLE_STATUSES.has(line.status) ? line.isJourneyEnabled : false,
      source: line.source,
      sourceUrl: line.sourceUrl,
      lastVerifiedAt: line.lastVerifiedAt,
    }))

  return [...baseLines, ...futureLines]
}

export function validateMetroNetworkSnapshot(data: unknown): MetroNetworkSnapshot {
  if (!data || typeof data !== 'object') {
    throw new Error('Metro network payload must be an object')
  }
  const candidate = data as Partial<MetroNetworkSnapshot>
  if (candidate.schema !== 1 || candidate.mode !== 'metro') {
    throw new Error('Unsupported Metro network snapshot schema')
  }
  if (!Array.isArray(candidate.lines) || !Array.isArray(candidate.stations)) {
    throw new Error('Metro network snapshot is missing lines or stations')
  }
  if (candidate.lines.length === 0 || candidate.stations.length === 0) {
    throw new Error('Metro network snapshot contains no lines or stations')
  }
  for (const station of candidate.stations) {
    if (
      !station.id ||
      !station.name ||
      typeof station.lat !== 'number' ||
      typeof station.lon !== 'number' ||
      station.lat < -90 ||
      station.lat > 90 ||
      station.lon < -180 ||
      station.lon > 180
    ) {
      throw new Error(`Invalid Metro station record: ${String(station?.id)}`)
    }
  }
  return candidate as MetroNetworkSnapshot
}

export function validateMetroPlannedSnapshot(data: unknown): MetroPlannedNetworkSnapshot {
  if (!data || typeof data !== 'object') {
    throw new Error('Metro planned network payload must be an object')
  }
  const candidate = data as Partial<MetroPlannedNetworkSnapshot>
  if (candidate.schema !== 1 || !Array.isArray(candidate.lines)) {
    throw new Error('Unsupported Metro planned network snapshot schema')
  }
  return {
    schema: 1,
    source: typeof candidate.source === 'string' ? candidate.source : 'BMRCL Official',
    sourceUrl: typeof candidate.sourceUrl === 'string' ? candidate.sourceUrl : '',
    lastVerifiedAt: typeof candidate.lastVerifiedAt === 'string' ? candidate.lastVerifiedAt : '',
    lines: candidate.lines.map((line) => ({
      ...line,
      stations: Array.isArray(line.stations) ? line.stations : [],
      isJourneyEnabled: JOURNEY_ELIGIBLE_STATUSES.has(line.status) ? line.isJourneyEnabled : false,
    })),
    segments: Array.isArray(candidate.segments)
      ? candidate.segments.map((segment) => ({
          ...segment,
          stations: Array.isArray(segment.stations) ? segment.stations : [],
          isJourneyEnabled: JOURNEY_ELIGIBLE_STATUSES.has(segment.status)
            ? segment.isJourneyEnabled
            : false,
        }))
      : [],
  }
}

export function validateMetroScheduleSnapshot(data: unknown): MetroScheduleSnapshot {
  if (!data || typeof data !== 'object') {
    throw new Error('Metro schedule payload must be an object')
  }
  const candidate = data as Partial<MetroScheduleSnapshot>
  if (
    candidate.schema !== 1 ||
    !Array.isArray(candidate.patterns) ||
    !Array.isArray(candidate.trips)
  ) {
    throw new Error('Invalid Metro schedule snapshot format')
  }
  return candidate as MetroScheduleSnapshot
}

async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { signal })
  if (!response.ok) {
    throw new Error(`Metro data request failed (${response.status}): ${url}`)
  }
  return response.json()
}

export async function loadMetroNetwork(signal?: AbortSignal): Promise<MetroNetworkSnapshot> {
  if (cachedNetwork) return cachedNetwork
  if (!pendingNetwork || signal) {
    const request = fetchJson('/data/metro/network.json', signal)
      .then((raw) => {
        const validated = validateMetroNetworkSnapshot(raw)
        cachedNetwork = validated
        return validated
      })
      .finally(() => {
        if (pendingNetwork === request) pendingNetwork = undefined
      })
    if (!signal) pendingNetwork = request
    return request
  }
  return pendingNetwork
}

export async function loadMetroPlannedNetwork(
  signal?: AbortSignal,
): Promise<MetroPlannedNetworkSnapshot> {
  if (cachedPlannedNetwork) return cachedPlannedNetwork
  if (!pendingPlannedNetwork || signal) {
    const request = fetchJson('/data/metro/planned-network.json', signal)
      .then((raw) => {
        const validated = validateMetroPlannedSnapshot(raw)
        cachedPlannedNetwork = validated
        return validated
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') throw error
        return {
          schema: 1,
          source: 'BMRCL Official',
          sourceUrl: 'https://english.bmrc.co.in/',
          lastVerifiedAt: '',
          lines: [],
          segments: [],
        } satisfies MetroPlannedNetworkSnapshot
      })
      .finally(() => {
        if (pendingPlannedNetwork === request) pendingPlannedNetwork = undefined
      })
    if (!signal) pendingPlannedNetwork = request
    return request
  }
  return pendingPlannedNetwork
}

export async function loadMetroShapes(signal?: AbortSignal): Promise<MetroShapesMap> {
  if (cachedShapes) return cachedShapes
  if (!pendingShapes || signal) {
    const request = fetchJson('/data/metro/shapes.json', signal)
      .then((raw) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new Error('Invalid Metro shapes snapshot')
        }
        const validated = raw as MetroShapesMap
        cachedShapes = validated
        return validated
      })
      .finally(() => {
        if (pendingShapes === request) pendingShapes = undefined
      })
    if (!signal) pendingShapes = request
    return request
  }
  return pendingShapes
}

export async function loadMetroSchedules(signal?: AbortSignal): Promise<MetroScheduleSnapshot> {
  if (cachedSchedules) return cachedSchedules
  if (!pendingSchedules || signal) {
    const request = fetchJson('/data/metro/schedules.json', signal)
      .then((raw) => {
        const validated = validateMetroScheduleSnapshot(raw)
        cachedSchedules = validated
        return validated
      })
      .finally(() => {
        if (pendingSchedules === request) pendingSchedules = undefined
      })
    if (!signal) pendingSchedules = request
    return request
  }
  return pendingSchedules
}

export function validateMetroInfrastructureSnapshot(data: unknown): MetroInfrastructureSnapshot {
  if (!data || typeof data !== 'object') {
    throw new Error('Metro infrastructure payload must be an object')
  }
  const candidate = data as Partial<MetroInfrastructureSnapshot>
  if (candidate.schema !== 1 || !Array.isArray(candidate.corridors)) {
    throw new Error('Unsupported Metro infrastructure snapshot schema')
  }
  return {
    schema: 1,
    source: typeof candidate.source === 'string' ? candidate.source : 'BMRCL Official',
    lastVerifiedAt: typeof candidate.lastVerifiedAt === 'string' ? candidate.lastVerifiedAt : '',
    corridors: candidate.corridors,
  }
}

export async function loadMetroInfrastructure(
  signal?: AbortSignal,
): Promise<MetroInfrastructureSnapshot> {
  if (cachedInfrastructure) return cachedInfrastructure
  if (!pendingInfrastructure || signal) {
    const request = fetchJson('/data/metro/infrastructure.json', signal)
      .then((raw) => {
        const validated = validateMetroInfrastructureSnapshot(raw)
        cachedInfrastructure = validated
        return validated
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') throw error
        return {
          schema: 1,
          source: 'BMRCL Official',
          lastVerifiedAt: '',
          corridors: [],
        } satisfies MetroInfrastructureSnapshot
      })
      .finally(() => {
        if (pendingInfrastructure === request) pendingInfrastructure = undefined
      })
    if (!signal) pendingInfrastructure = request
    return request
  }
  return pendingInfrastructure
}
