import type { TrackingSource, TrackingStatus } from '../../core/tracking.ts'

export type MetroTrainQuality = 'live' | 'estimated'

export type MetroFeedSourceLabel = 'Live' | 'Scheduled / Estimated'

export type MetroTrainStatus = Exclude<TrackingStatus, 'UPCOMING' | 'COMPLETED'>

export type MetroTrainTrackRole = 'go' | 'return' | 'crossover'

export type MetroTrainReversalPhase =
  | 'platform_dwell'
  | 'crossover_out'
  | 'reversing_pause'
  | 'crossover_in'
  | 'return_dwell'

export type MetroTrainConsistCarPose = {
  lat: number
  lon: number
  bearing: number
  lineId: string
}

export type MetroLiveTrainRecord = {
  /** Stable identifier across updates (e.g. trip ID or cyclic trainset ID). */
  id: string
  tripId: string
  patternId: string
  lineId: string
  direction: string
  headsign: string
  shapeId: string
  serviceId: string
  serviceDate: string
  lat: number
  lon: number
  bearing: number
  speedKmh: number
  status: MetroTrainStatus
  currentStationId?: string
  previousStationId?: string
  nextStationId?: string
  nextStopDistanceMeters?: number
  /** Exact cumulative distance along this record's canonical directional track polyline (m). */
  trackDistMeters?: number
  progressPercentage: number
  tripStartSec: number
  tripEndSec: number
  /** Active directional track assignment or crossover during terminal reversal. */
  trackRole?: MetroTrainTrackRole
  /** True while the train is executing a terminal dwell, crossover, or cab-changeover sequence. */
  isReversing?: boolean
  /** Current phase of the terminal turnaround sequence when `isReversing` is true. */
  reversalPhase?: MetroTrainReversalPhase
  /** Terminal station ID where the train is currently reversing. */
  reversalTerminalId?: string
  /** Normalized progress [0..1] across the complete terminal turnaround sequence. */
  reversalProgress?: number
  /** Completed GO -> RETURN -> GO cycle count (0 on initial cycle). */
  cycleIndex?: number
  /** Optional explicit 3-car consist poses computed from canonical crossover/tail geometry. */
  consistCars?: MetroTrainConsistCarPose[]
  /** Timestamp (epoch ms) at which this train position was evaluated or observed. */
  observedAtMs: number
  /** True only when sourced from an authorized live telemetry provider. */
  isLiveSource: boolean
  quality: MetroTrainQuality
  trackingSource: TrackingSource
  sourceLabel: MetroFeedSourceLabel
}

export type MetroFeedDiagnostic = {
  code:
    | 'INVALID_SHAPE'
    | 'INVALID_PATTERN'
    | 'INVALID_TIMES'
    | 'MISSING_FREQUENCY'
    | 'DUPLICATE_TRAIN'
    | 'INVALID_RECORD'
    | 'PROVIDER_ERROR'
  message: string
  tripId?: string
  patternId?: string
  shapeId?: string
}

export type MetroTrainFeedResult = {
  status: 'ok' | 'error'
  trains: MetroLiveTrainRecord[]
  evaluatedAtMs: number
  serviceDate: string
  serviceTimeSec: number
  /** Seconds-of-day (IST) of the first departure on the evaluated service date, when known. */
  serviceStartSec?: number
  /** Seconds-of-day (IST) of the last arrival on the evaluated service date, when known. */
  serviceEndSec?: number
  activeServiceIds: string[]
  isLiveSource: boolean
  quality: MetroTrainQuality
  sourceLabel: MetroFeedSourceLabel
  skippedCount: number
  diagnostics: MetroFeedDiagnostic[]
  errorMessage?: string
}

export type MetroTrainFeedProvider = {
  readonly id: string
  readonly isLiveSource: boolean
  readonly quality: MetroTrainQuality
  readonly sourceLabel: MetroFeedSourceLabel
  getTrainsAt: (nowMs?: number) => MetroTrainFeedResult | Promise<MetroTrainFeedResult>
}

export type MetroLiveFleetSnapshot = {
  providerId: string
  status: 'ok' | 'error'
  trains: MetroLiveTrainRecord[]
  trainCount: number
  trainsById: Map<string, MetroLiveTrainRecord>
  evaluatedAtMs: number
  serviceDate: string
  serviceTimeSec: number
  serviceStartSec?: number
  serviceEndSec?: number
  activeServiceIds: string[]
  isLiveSource: boolean
  quality: MetroTrainQuality
  sourceLabel: MetroFeedSourceLabel
  skippedCount: number
  staleRemovedCount: number
  diagnostics: MetroFeedDiagnostic[]
  errorMessage?: string
}

export type MetroLiveFleetOptions = {
  provider: MetroTrainFeedProvider
  /**
   * Records older than `staleAfterMs` relative to the evaluation timestamp are dropped.
   * Defaults to 120_000 ms (2 minutes).
   */
  staleAfterMs?: number
}

export type MetroLiveFleet = {
  getSnapshot: () => MetroLiveFleetSnapshot
  update: (nowMs?: number) => Promise<MetroLiveFleetSnapshot>
  clear: () => void
}

const DEFAULT_STALE_AFTER_MS = 120_000

function isValidCoordinate(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  )
}

function normalizeRecordForProvider(
  record: MetroLiveTrainRecord,
  provider: MetroTrainFeedProvider,
): MetroLiveTrainRecord | null {
  if (!record.id || !record.tripId || !record.lineId) return null
  if (!isValidCoordinate(record.lat, record.lon)) return null
  if (!Number.isFinite(record.observedAtMs)) return null

  // Enforce provider-level source-quality contract so non-live providers can never emit live records.
  const isLiveSource = provider.isLiveSource && record.isLiveSource
  const quality: MetroTrainQuality = isLiveSource ? 'live' : 'estimated'
  const sourceLabel: MetroFeedSourceLabel = isLiveSource ? 'Live' : 'Scheduled / Estimated'
  const trackingSource: TrackingSource = isLiveSource ? 'LIVE' : 'ESTIMATED'

  return {
    ...record,
    isLiveSource,
    quality,
    sourceLabel,
    trackingSource,
  }
}

function createEmptySnapshot(provider: MetroTrainFeedProvider, nowMs = 0): MetroLiveFleetSnapshot {
  return {
    providerId: provider.id,
    status: 'ok',
    trains: [],
    trainCount: 0,
    trainsById: new Map(),
    evaluatedAtMs: nowMs,
    serviceDate: '',
    serviceTimeSec: 0,
    activeServiceIds: [],
    isLiveSource: provider.isLiveSource,
    quality: provider.isLiveSource ? provider.quality : 'estimated',
    sourceLabel: provider.isLiveSource ? provider.sourceLabel : 'Scheduled / Estimated',
    skippedCount: 0,
    staleRemovedCount: 0,
    diagnostics: [],
  }
}

export function createMetroLiveFleet(options: MetroLiveFleetOptions): MetroLiveFleet {
  const { provider, staleAfterMs = DEFAULT_STALE_AFTER_MS } = options
  let snapshot = createEmptySnapshot(provider)

  const getSnapshot = (): MetroLiveFleetSnapshot => snapshot

  const clear = (): void => {
    snapshot = createEmptySnapshot(provider)
  }

  const update = async (nowMs = Date.now()): Promise<MetroLiveFleetSnapshot> => {
    let result: MetroTrainFeedResult
    try {
      result = await provider.getTrainsAt(nowMs)
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Metro feed provider failed.'
      const isLiveSource = provider.isLiveSource
      snapshot = {
        providerId: provider.id,
        status: 'error',
        trains: [],
        trainCount: 0,
        trainsById: new Map(),
        evaluatedAtMs: nowMs,
        serviceDate: '',
        serviceTimeSec: 0,
        activeServiceIds: [],
        isLiveSource,
        quality: isLiveSource ? provider.quality : 'estimated',
        sourceLabel: isLiveSource ? provider.sourceLabel : 'Scheduled / Estimated',
        skippedCount: 0,
        staleRemovedCount: snapshot.trainCount,
        diagnostics: [{ code: 'PROVIDER_ERROR', message: errorMessage }],
        errorMessage,
      }
      return snapshot
    }

    const effectiveLive = provider.isLiveSource && result.isLiveSource
    const quality: MetroTrainQuality = effectiveLive ? 'live' : 'estimated'
    const sourceLabel: MetroFeedSourceLabel = effectiveLive ? 'Live' : 'Scheduled / Estimated'

    if (result.status === 'error') {
      snapshot = {
        providerId: provider.id,
        status: 'error',
        trains: [],
        trainCount: 0,
        trainsById: new Map(),
        evaluatedAtMs: result.evaluatedAtMs,
        serviceDate: result.serviceDate,
        serviceTimeSec: result.serviceTimeSec,
        activeServiceIds: [...result.activeServiceIds],
        isLiveSource: effectiveLive,
        quality,
        sourceLabel,
        skippedCount: result.skippedCount,
        staleRemovedCount: snapshot.trainCount,
        diagnostics: [...result.diagnostics],
        errorMessage: result.errorMessage ?? 'Metro feed provider returned an error.',
      }
      return snapshot
    }

    const prevIds = new Set(snapshot.trainsById.keys())
    const diagnostics: MetroFeedDiagnostic[] = [...result.diagnostics]
    const trainsById = new Map<string, MetroLiveTrainRecord>()
    let skippedCount = result.skippedCount

    for (const rawRecord of result.trains) {
      const normalized = normalizeRecordForProvider(rawRecord, provider)
      if (!normalized) {
        skippedCount++
        diagnostics.push({
          code: 'INVALID_RECORD',
          message: `Skipped invalid train record: ${String(rawRecord?.id)}`,
          tripId: rawRecord?.tripId,
          patternId: rawRecord?.patternId,
          shapeId: rawRecord?.shapeId,
        })
        continue
      }

      if (result.evaluatedAtMs - normalized.observedAtMs > staleAfterMs) {
        skippedCount++
        continue
      }

      const existing = trainsById.get(normalized.id)
      if (existing) {
        if (normalized.observedAtMs > existing.observedAtMs) {
          trainsById.set(normalized.id, normalized)
        } else {
          skippedCount++
          diagnostics.push({
            code: 'DUPLICATE_TRAIN',
            message: `Skipped duplicate train ID: ${normalized.id}`,
            tripId: normalized.tripId,
            patternId: normalized.patternId,
            shapeId: normalized.shapeId,
          })
        }
        continue
      }

      trainsById.set(normalized.id, normalized)
    }

    let staleRemovedCount = 0
    for (const oldId of prevIds) {
      if (!trainsById.has(oldId)) staleRemovedCount++
    }

    const trains = [...trainsById.values()].sort(
      (a, b) => a.lineId.localeCompare(b.lineId) || a.id.localeCompare(b.id),
    )

    snapshot = {
      providerId: provider.id,
      status: 'ok',
      trains,
      trainCount: trains.length,
      trainsById,
      evaluatedAtMs: result.evaluatedAtMs,
      serviceDate: result.serviceDate,
      serviceTimeSec: result.serviceTimeSec,
      serviceStartSec: result.serviceStartSec,
      serviceEndSec: result.serviceEndSec,
      activeServiceIds: [...result.activeServiceIds],
      isLiveSource: effectiveLive,
      quality,
      sourceLabel,
      skippedCount,
      staleRemovedCount,
      diagnostics,
    }
    return snapshot
  }

  return { getSnapshot, update, clear }
}
