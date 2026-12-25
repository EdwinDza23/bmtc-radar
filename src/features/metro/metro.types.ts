export type MetroLineStatus =
  | 'OPERATIONAL'
  | 'PARTIALLY_OPERATIONAL'
  | 'UNDER_CONSTRUCTION'
  | 'APPROVED'
  | 'PLANNED'
  | 'PROPOSED'
  | 'TEMPORARILY_SUSPENDED'
  | 'INACTIVE'
  | 'DATA_UNAVAILABLE'

export type MetroNetworkFilterCategory =
  'OPERATIONAL' | 'UNDER_CONSTRUCTION' | 'APPROVED' | 'PLANNED' | 'PROPOSED'

export type MetroLineRenderStyle =
  | 'operational'
  | 'under_construction'
  | 'approved'
  | 'planned'
  | 'proposed'
  | 'suspended'
  | 'hidden'

export type MetroAgency = {
  id: string
  name: string
  url: string
  timezone: string
  lang: string
}

export type MetroFeedInfo = {
  publisherName?: string
  publisherUrl?: string
  lang?: string
  startDate?: string
  endDate?: string
  version?: string
  contactUrl?: string
}

export type MetroLineDirection = {
  direction: string
  headsign: string
  shapeId: string
  stationIds: string[]
}

/**
 * A station that is not open. Deliberately not a MetroStation, so it cannot reach routing, search,
 * fares or interchanges.
 */
export type MetroPlannedStation = {
  id: string
  name: string
  lat: number
  lon: number
  /** Closest operational station within walking distance. */
  nearby?: { stationId: string; meters: number }
}

export type MetroPlannedSegment = {
  id: string
  lineId: string
  name: string
  corridor?: string
  status: MetroLineStatus
  operationalNote?: string
  lengthKm?: number
  structure?: string
  expectedOpening?: string | null
  coordinates?: [number, number][][] | null
  stations: MetroPlannedStation[]
  isVisible: boolean
  isJourneyEnabled: boolean
  source: string
  sourceUrl: string
  lastVerifiedAt: string
}

export type MetroLine = {
  id: string
  name: string
  shortName: string
  color: string
  textColor: string
  status: MetroLineStatus
  operationalNote?: string
  corridor?: string
  verifiedStationCount?: number | null
  expectedOpening?: string | null
  coordinates?: [number, number][][] | null
  lengthKm?: number
  structure?: string
  plannedStations?: MetroPlannedStation[]
  dataOrigin?: 'gtfs' | 'planned'
  plannedSegments?: MetroPlannedSegment[]
  gtfsRouteIds: string[]
  shapeIds: string[]
  stationIds: string[]
  directions: MetroLineDirection[]
  isVisible: boolean
  isJourneyEnabled: boolean
  source: string
  sourceUrl: string
  lastVerifiedAt: string
}

export type MetroLineSegment = {
  id: string
  lineId: string
  startStationId: string
  endStationId: string
  stationIds: string[]
  shapeIds: string[]
  status: MetroLineStatus
  isVisible: boolean
  isJourneyEnabled: boolean
  source: string
  sourceUrl: string
  lastVerifiedAt: string
}

export type MetroStation = {
  id: string
  name: string
  lat: number
  lon: number
  zoneId: string
  platformStopIds: string[]
  lineIds: string[]
  isInterchange: boolean
  status: MetroLineStatus
  isVisible: boolean
  isJourneyEnabled: boolean
  translations: Record<string, string>
  source: string
  lastVerifiedAt: string
}

export type MetroTransfer = {
  fromStopId: string
  toStopId: string
  fromStationId: string
  toStationId: string
  transferType: number
  minTransferTimeSec: number
}

export type MetroCalendar = {
  serviceId: string
  days: [boolean, boolean, boolean, boolean, boolean, boolean, boolean]
  startDate: string
  endDate: string
}

export type MetroCalendarDate = {
  serviceId: string
  date: string
  exceptionType: 1 | 2
}

export type MetroNetworkCounts = {
  lines: number
  segments: number
  stations: number
  interchangeStations: number
  rawStops: number
  patterns: number
  trips: number
  shapes: number
  transfers: number
  fareAttributes: number
  fareRules: number
}

export type MetroValidationSummary = {
  warningCount: number
  presentFiles: string[]
  missingOptionalFiles: string[]
}

export type MetroNetworkSnapshot = {
  schema: number
  mode: 'metro'
  builtAt: string
  source: string
  sourceSha256: string
  feedInfo: MetroFeedInfo
  agencies: MetroAgency[]
  lines: MetroLine[]
  segments: MetroLineSegment[]
  stations: MetroStation[]
  transfers: MetroTransfer[]
  calendars: MetroCalendar[]
  calendarDates: MetroCalendarDate[]
  counts: MetroNetworkCounts
  validation: MetroValidationSummary
}

export type MetroPlannedLine = {
  id: string
  name: string
  shortName: string
  color: string
  textColor: string
  status: MetroLineStatus
  operationalNote?: string
  corridor?: string
  verifiedStationCount?: number | null
  expectedOpening?: string | null
  lengthKm?: number
  structure?: string
  coordinates?: [number, number][][] | null
  stations: MetroPlannedStation[]
  isVisible: boolean
  isJourneyEnabled: boolean
  source: string
  sourceUrl: string
  lastVerifiedAt: string
}

export type MetroPlannedNetworkSnapshot = {
  schema: number
  source: string
  sourceUrl: string
  lastVerifiedAt: string
  lines: MetroPlannedLine[]
  segments: MetroPlannedSegment[]
}

export type MetroPattern = {
  id: string
  lineId: string
  routeId: string
  direction: string
  headsign: string
  shapeId: string
  stationIds: string[]
}

export type MetroFrequency = {
  startSec: number
  endSec: number
  headwaySecs: number
  exactTimes: number
}

export type MetroTrip = {
  id: string
  patternId: string
  lineId: string
  serviceId: string
  times: [number | null, number | null][]
  frequencies?: MetroFrequency[]
}

export type MetroScheduleSnapshot = {
  schema: number
  builtAt: string
  sourceSha256: string
  patterns: MetroPattern[]
  trips: MetroTrip[]
}

export type MetroShapesMap = Record<string, string>
