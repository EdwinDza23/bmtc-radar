import {
  isLineJourneyEnabled,
  isSegmentJourneyEnabled,
  isStationJourneyEnabled,
  validateMetroStationPair,
} from './metro-network.ts'
import type {
  MetroLine,
  MetroLineSegment,
  MetroNetworkSnapshot,
  MetroPattern,
  MetroScheduleSnapshot,
  MetroStation,
  MetroTransfer,
  MetroTrip,
} from './metro.types.ts'

export type MetroRouteCategory = 'fastest' | 'fewest_interchanges' | 'alternative'

export type MetroRouteLeg = {
  lineId: string
  patternId: string
  direction: string
  headsign: string
  shapeId: string
  stationIds: string[]
  boardStationId: string
  alightStationId: string
  tripId?: string
  departureSec?: number
  arrivalSec?: number
  rideDurationSec: number
  waitDurationSec: number
  isScheduleExact: boolean
  frequencyHeadwaySec?: number
}

export type MetroInterchangeInfo = {
  stationId: string
  stationName: string
  fromLineId: string
  toLineId: string
  transferSec: number
  isEstimated: boolean
}

export type MetroJourneyOption = {
  id: string
  category: MetroRouteCategory
  label: string
  originStationId: string
  destinationStationId: string
  legs: MetroRouteLeg[]
  interchanges: MetroInterchangeInfo[]
  orderedStationIds: string[]
  lineIds: string[]
  stationCount: number
  interchangeCount: number
  totalDurationSec: number
  rideDurationSec: number
  waitDurationSec: number
  transferDurationSec: number
  departureSec?: number
  arrivalSec?: number
  isDurationEstimated: boolean
  serviceStatus: 'AVAILABLE' | 'FREQUENCY_ESTIMATED' | 'NO_SERVICE'
  serviceNote: string
}

export type MetroRouteSearchOptions = {
  departureTimeMs?: number
  dateStr?: string
  timeSec?: number
  fallbackTransferSec?: number
  maxAlternatives?: number
}

export type MetroRouteSearchResult = {
  status: 'ok' | 'invalid_stations' | 'no_service' | 'no_route'
  message?: string
  dateStr: string
  timeSec: number
  activeServiceIds: string[]
  routes: MetroJourneyOption[]
}

const DEFAULT_TRANSFER_SEC = 240
const MAX_INTERCHANGES = 4

export function getIstDateAndTimeSec(timestampMs = Date.now()): {
  dateStr: string
  timeSec: number
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(timestampMs)
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  const hour = Number(map.hour) % 24
  const minute = Number(map.minute)
  const second = Number(map.second)
  return {
    dateStr: `${map.year}${map.month}${map.day}`,
    timeSec: hour * 3600 + minute * 60 + second,
  }
}

export function formatSecondsOfDay(seconds: number): string {
  const wrapped = ((Math.round(seconds) % 86400) + 86400) % 86400
  const hrs = Math.floor(wrapped / 3600)
  const mins = Math.floor((wrapped % 3600) / 60)
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}`
}

export function formatDurationMinutes(seconds: number): string {
  const mins = Math.max(1, Math.round(seconds / 60))
  if (mins < 60) return `${mins} min`
  const hrs = Math.floor(mins / 60)
  const rem = mins % 60
  return rem ? `${hrs}h ${rem}m` : `${hrs}h`
}

function gtfsWeekdayIndex(dateStr: string): number {
  const year = Number(dateStr.slice(0, 4))
  const month = Number(dateStr.slice(4, 6)) - 1
  const day = Number(dateStr.slice(6, 8))
  const utcDay = new Date(Date.UTC(year, month, day)).getUTCDay()
  // GTFS calendar.days is [Mon, Tue, Wed, Thu, Fri, Sat, Sun]
  return utcDay === 0 ? 6 : utcDay - 1
}

export function getActiveMetroServiceIds(
  network: Pick<MetroNetworkSnapshot, 'calendars' | 'calendarDates'>,
  dateStr: string,
): Set<string> {
  const active = new Set<string>()
  const dayIdx = gtfsWeekdayIndex(dateStr)

  for (const cal of network.calendars) {
    if (dateStr >= cal.startDate && dateStr <= cal.endDate && cal.days[dayIdx]) {
      active.add(cal.serviceId)
    }
  }

  for (const exc of network.calendarDates) {
    if (exc.date !== dateStr) continue
    if (exc.exceptionType === 1) active.add(exc.serviceId)
    else if (exc.exceptionType === 2) active.delete(exc.serviceId)
  }

  return active
}

type EnabledPatternRun = {
  pattern: MetroPattern
  startIdx: number
  endIdx: number
  stationIndex: Map<string, number>
}

function buildEnabledPatternRuns(
  network: MetroNetworkSnapshot,
  patterns: readonly MetroPattern[],
): EnabledPatternRun[] {
  const linesById = new Map<string, MetroLine>(network.lines.map((line) => [line.id, line]))
  const stationsById = new Map<string, MetroStation>(
    network.stations.map((station) => [station.id, station]),
  )
  const segmentsByLine = new Map<string, MetroLineSegment[]>()
  for (const seg of network.segments) {
    const list = segmentsByLine.get(seg.lineId) ?? []
    list.push(seg)
    segmentsByLine.set(seg.lineId, list)
  }

  const runs: EnabledPatternRun[] = []

  for (const pattern of patterns) {
    const line = linesById.get(pattern.lineId)
    if (!line || !isLineJourneyEnabled(line)) continue

    const lineSegments = segmentsByLine.get(line.id) ?? []
    const enabledPairs = new Set<string>()
    if (lineSegments.length > 0) {
      for (const seg of lineSegments) {
        if (!isSegmentJourneyEnabled(seg)) continue
        for (let i = 0; i < seg.stationIds.length - 1; i++) {
          enabledPairs.add(`${seg.stationIds[i]}->${seg.stationIds[i + 1]}`)
          enabledPairs.add(`${seg.stationIds[i + 1]}->${seg.stationIds[i]}`)
        }
      }
    }

    const isEdgeAllowed = (a: string, b: string): boolean => {
      const stationA = stationsById.get(a)
      const stationB = stationsById.get(b)
      if (!stationA || !stationB) return false
      if (
        !isStationJourneyEnabled(stationA, linesById, network.segments) ||
        !isStationJourneyEnabled(stationB, linesById, network.segments)
      ) {
        return false
      }
      if (lineSegments.length > 0 && !enabledPairs.has(`${a}->${b}`)) {
        return false
      }
      return true
    }

    let runStart = -1
    for (let i = 0; i < pattern.stationIds.length - 1; i++) {
      const a = pattern.stationIds[i]!
      const b = pattern.stationIds[i + 1]!
      if (isEdgeAllowed(a, b)) {
        if (runStart === -1) runStart = i
      } else if (runStart !== -1) {
        pushRun(runs, pattern, runStart, i)
        runStart = -1
      }
    }
    if (runStart !== -1) {
      pushRun(runs, pattern, runStart, pattern.stationIds.length - 1)
    }
  }

  return runs
}

function pushRun(
  runs: EnabledPatternRun[],
  pattern: MetroPattern,
  startIdx: number,
  endIdx: number,
): void {
  if (endIdx <= startIdx) return
  const stationIndex = new Map<string, number>()
  for (let i = startIdx; i <= endIdx; i++) {
    stationIndex.set(pattern.stationIds[i]!, i)
  }
  runs.push({ pattern, startIdx, endIdx, stationIndex })
}

type LegTiming = {
  tripId: string
  departureSec: number
  arrivalSec: number
  waitDurationSec: number
  rideDurationSec: number
  isScheduleExact: boolean
  frequencyHeadwaySec?: number
}

function findBestLegTiming(
  trips: readonly MetroTrip[],
  boardIdx: number,
  alightIdx: number,
  earliestDepSec: number,
): LegTiming | null {
  let best: LegTiming | null = null

  for (const trip of trips) {
    const boardPair = trip.times[boardIdx]
    const alightPair = trip.times[alightIdx]
    if (!boardPair || !alightPair) continue
    const templateDep = boardPair[1] ?? boardPair[0]
    const templateArr = alightPair[0] ?? alightPair[1]
    if (templateDep === null || templateArr === null || templateArr < templateDep) continue

    if (trip.frequencies && trip.frequencies.length > 0) {
      const originDep = trip.times[0]?.[1] ?? trip.times[0]?.[0]
      if (originDep === null || originDep === undefined) continue
      const offsetSec = templateDep - originDep
      const rideDurationSec = templateArr - templateDep

      for (const freq of trip.frequencies) {
        if (freq.headwaySecs <= 0) continue
        const windowStart = freq.startSec + offsetSec
        const windowEnd = freq.endSec + offsetSec
        if (earliestDepSec > windowEnd) continue

        let depSec: number
        let waitDurationSec: number
        if (earliestDepSec <= windowStart) {
          depSec = windowStart
          waitDurationSec = windowStart - earliestDepSec
        } else {
          const remaining = windowEnd - earliestDepSec
          const avgWait = freq.exactTimes === 1 ? 0 : Math.round(freq.headwaySecs / 2)
          waitDurationSec = Math.min(avgWait, remaining)
          depSec = earliestDepSec + waitDurationSec
        }

        const arrivalSec = depSec + rideDurationSec
        if (!best || arrivalSec < best.arrivalSec) {
          best = {
            tripId: trip.id,
            departureSec: depSec,
            arrivalSec,
            waitDurationSec,
            rideDurationSec,
            isScheduleExact: false,
            frequencyHeadwaySec: freq.headwaySecs,
          }
        }
      }
      continue
    }

    if (templateDep < earliestDepSec) continue
    const waitDurationSec = templateDep - earliestDepSec
    const rideDurationSec = templateArr - templateDep
    if (!best || templateArr < best.arrivalSec) {
      best = {
        tripId: trip.id,
        departureSec: templateDep,
        arrivalSec: templateArr,
        waitDurationSec,
        rideDurationSec,
        isScheduleExact: true,
      }
    }
  }

  return best
}

function resolveTransfer(
  transfers: readonly MetroTransfer[],
  stationId: string,
  fromLineId: string,
  toLineId: string,
  fallbackTransferSec: number,
): { allowed: boolean; transferSec: number; isEstimated: boolean } {
  const matchesLine = (stopId: string, lineId: string) =>
    stopId === `${stationId}:${lineId}` || stopId.endsWith(`:${lineId}`)

  const specific = transfers.find(
    (t) =>
      t.fromStationId === stationId &&
      t.toStationId === stationId &&
      matchesLine(t.fromStopId, fromLineId) &&
      matchesLine(t.toStopId, toLineId),
  )
  const generic =
    specific ?? transfers.find((t) => t.fromStationId === stationId && t.toStationId === stationId)

  if (generic) {
    if (generic.transferType === 3) {
      return { allowed: false, transferSec: 0, isEstimated: false }
    }
    if (generic.minTransferTimeSec > 0) {
      return { allowed: true, transferSec: generic.minTransferTimeSec, isEstimated: false }
    }
  }

  return { allowed: true, transferSec: fallbackTransferSec, isEstimated: true }
}

type SearchCandidate = {
  legs: MetroRouteLeg[]
  interchanges: MetroInterchangeInfo[]
  totalDurationSec: number
  rideDurationSec: number
  waitDurationSec: number
  transferDurationSec: number
  departureSec?: number
  arrivalSec: number
}

function buildOptionFromCandidate(
  candidate: SearchCandidate,
  originStationId: string,
  destinationStationId: string,
  category: MetroRouteCategory,
  label: string,
): MetroJourneyOption {
  const orderedStationIds: string[] = []
  for (const leg of candidate.legs) {
    for (let i = 0; i < leg.stationIds.length; i++) {
      const sid = leg.stationIds[i]!
      if (orderedStationIds.at(-1) !== sid) orderedStationIds.push(sid)
    }
  }

  const lineIds: string[] = []
  for (const leg of candidate.legs) {
    if (!lineIds.includes(leg.lineId)) lineIds.push(leg.lineId)
  }

  const hasEstimatedLeg = candidate.legs.some((leg) => !leg.isScheduleExact)
  const hasEstimatedTransfer = candidate.interchanges.some((ix) => ix.isEstimated)
  const isDurationEstimated = hasEstimatedLeg || hasEstimatedTransfer

  return {
    id: `${category}-${candidate.legs.map((l) => `${l.lineId}:${l.boardStationId}->${l.alightStationId}`).join('__')}`,
    category,
    label,
    originStationId,
    destinationStationId,
    legs: candidate.legs,
    interchanges: candidate.interchanges,
    orderedStationIds,
    lineIds,
    stationCount: orderedStationIds.length,
    interchangeCount: candidate.interchanges.length,
    totalDurationSec: candidate.totalDurationSec,
    rideDurationSec: candidate.rideDurationSec,
    waitDurationSec: candidate.waitDurationSec,
    transferDurationSec: candidate.transferDurationSec,
    departureSec: candidate.departureSec,
    arrivalSec: candidate.arrivalSec,
    isDurationEstimated,
    serviceStatus: hasEstimatedLeg ? 'FREQUENCY_ESTIMATED' : 'AVAILABLE',
    serviceNote: hasEstimatedLeg
      ? 'Includes frequency-based service estimates and transfer times.'
      : hasEstimatedTransfer
        ? 'Scheduled train times with estimated interchange transfer time.'
        : 'Based on active Metro timetable and GTFS transfer rules.',
  }
}

export function calculateMetroRoutes(
  network: MetroNetworkSnapshot,
  schedules: MetroScheduleSnapshot,
  originStationId: string,
  destinationStationId: string,
  options?: MetroRouteSearchOptions,
): MetroRouteSearchResult {
  const istNow = getIstDateAndTimeSec(options?.departureTimeMs)
  const dateStr = options?.dateStr ?? istNow.dateStr
  const timeSec = options?.timeSec ?? istNow.timeSec
  const fallbackTransferSec = options?.fallbackTransferSec ?? DEFAULT_TRANSFER_SEC
  const maxAlternatives = options?.maxAlternatives ?? 3

  const validation = validateMetroStationPair(network, originStationId, destinationStationId)
  if (!validation.valid) {
    return {
      status: 'invalid_stations',
      message: validation.reason,
      dateStr,
      timeSec,
      activeServiceIds: [],
      routes: [],
    }
  }

  const activeServiceIds = getActiveMetroServiceIds(network, dateStr)
  if (activeServiceIds.size === 0) {
    return {
      status: 'no_service',
      message: 'No Metro service calendars are active on the selected date.',
      dateStr,
      timeSec,
      activeServiceIds: [],
      routes: [],
    }
  }

  const activeTripsByPattern = new Map<string, MetroTrip[]>()
  for (const trip of schedules.trips) {
    if (!activeServiceIds.has(trip.serviceId)) continue
    const list = activeTripsByPattern.get(trip.patternId) ?? []
    list.push(trip)
    activeTripsByPattern.set(trip.patternId, list)
  }

  const enabledRuns = buildEnabledPatternRuns(network, schedules.patterns)
  const runsWithService = enabledRuns.filter(
    (run) => (activeTripsByPattern.get(run.pattern.id)?.length ?? 0) > 0,
  )
  if (runsWithService.length === 0) {
    return {
      status: 'no_service',
      message: 'No scheduled Metro trips are operating on the selected date.',
      dateStr,
      timeSec,
      activeServiceIds: [...activeServiceIds],
      routes: [],
    }
  }

  const stationsById = new Map(network.stations.map((station) => [station.id, station]))
  const transferableIds = new Set<string>()
  for (const station of network.stations) {
    if (station.isInterchange || station.lineIds.length > 1) {
      transferableIds.add(station.id)
    }
  }
  for (const transfer of network.transfers) {
    if (transfer.transferType !== 3) {
      transferableIds.add(transfer.fromStationId)
    }
  }

  type QueueState = {
    stationId: string
    currentLineId: string | null
    arrivalSec: number
    legs: MetroRouteLeg[]
    interchanges: MetroInterchangeInfo[]
    usedLineIds: Set<string>
    visitedStations: Set<string>
  }

  const queue: QueueState[] = [
    {
      stationId: originStationId,
      currentLineId: null,
      arrivalSec: timeSec,
      legs: [],
      interchanges: [],
      usedLineIds: new Set(),
      visitedStations: new Set([originStationId]),
    },
  ]

  const bestArrivalByNode = new Map<string, number>()
  const completed: SearchCandidate[] = []

  while (queue.length > 0) {
    queue.sort(
      (a, b) => a.arrivalSec - b.arrivalSec || a.interchanges.length - b.interchanges.length,
    )
    const state = queue.shift()!

    if (state.stationId === destinationStationId && state.legs.length > 0) {
      const firstDep = state.legs[0]?.departureSec
      const rideDurationSec = state.legs.reduce((sum, leg) => sum + leg.rideDurationSec, 0)
      const waitDurationSec = state.legs.reduce((sum, leg) => sum + leg.waitDurationSec, 0)
      const transferDurationSec = state.interchanges.reduce((sum, ix) => sum + ix.transferSec, 0)
      completed.push({
        legs: state.legs,
        interchanges: state.interchanges,
        totalDurationSec: state.arrivalSec - timeSec,
        rideDurationSec,
        waitDurationSec,
        transferDurationSec,
        departureSec: firstDep,
        arrivalSec: state.arrivalSec,
      })
      continue
    }

    if (state.interchanges.length >= MAX_INTERCHANGES) continue

    for (const run of runsWithService) {
      const boardIdx = run.stationIndex.get(state.stationId)
      if (boardIdx === undefined || boardIdx >= run.endIdx) continue
      if (state.usedLineIds.has(run.pattern.lineId)) continue

      let transferInfo: MetroInterchangeInfo | undefined
      let earliestBoardSec = state.arrivalSec

      if (state.currentLineId !== null) {
        const resolved = resolveTransfer(
          network.transfers,
          state.stationId,
          state.currentLineId,
          run.pattern.lineId,
          fallbackTransferSec,
        )
        if (!resolved.allowed) continue
        earliestBoardSec += resolved.transferSec
        transferInfo = {
          stationId: state.stationId,
          stationName: stationsById.get(state.stationId)?.name ?? state.stationId,
          fromLineId: state.currentLineId,
          toLineId: run.pattern.lineId,
          transferSec: resolved.transferSec,
          isEstimated: resolved.isEstimated,
        }
      }

      const trips = activeTripsByPattern.get(run.pattern.id) ?? []

      const targetIndices: number[] = []
      const destIdx = run.stationIndex.get(destinationStationId)
      if (destIdx !== undefined && destIdx > boardIdx) {
        targetIndices.push(destIdx)
      }
      for (let j = boardIdx + 1; j <= run.endIdx; j++) {
        const candidateSid = run.pattern.stationIds[j]!
        if (candidateSid === destinationStationId) continue
        if (transferableIds.has(candidateSid) && !state.visitedStations.has(candidateSid)) {
          targetIndices.push(j)
        }
      }

      for (const alightIdx of targetIndices) {
        const alightSid = run.pattern.stationIds[alightIdx]!
        if (state.visitedStations.has(alightSid)) continue

        const timing = findBestLegTiming(trips, boardIdx, alightIdx, earliestBoardSec)
        if (!timing) continue

        const legStations = run.pattern.stationIds.slice(boardIdx, alightIdx + 1)
        const nextLeg: MetroRouteLeg = {
          lineId: run.pattern.lineId,
          patternId: run.pattern.id,
          direction: run.pattern.direction,
          headsign: run.pattern.headsign,
          shapeId: run.pattern.shapeId,
          stationIds: legStations,
          boardStationId: state.stationId,
          alightStationId: alightSid,
          tripId: timing.tripId,
          departureSec: timing.departureSec,
          arrivalSec: timing.arrivalSec,
          rideDurationSec: timing.rideDurationSec,
          waitDurationSec: timing.waitDurationSec,
          isScheduleExact: timing.isScheduleExact,
          frequencyHeadwaySec: timing.frequencyHeadwaySec,
        }

        const nextInterchanges = transferInfo
          ? [...state.interchanges, transferInfo]
          : state.interchanges

        const stateKey = `${alightSid}|${run.pattern.lineId}|${nextInterchanges.length}`
        const prevBest = bestArrivalByNode.get(stateKey)
        if (prevBest !== undefined && prevBest <= timing.arrivalSec) {
          continue
        }
        bestArrivalByNode.set(stateKey, timing.arrivalSec)

        const nextUsedLines = new Set(state.usedLineIds)
        nextUsedLines.add(run.pattern.lineId)
        const nextVisited = new Set(state.visitedStations)
        for (const sid of legStations) nextVisited.add(sid)

        queue.push({
          stationId: alightSid,
          currentLineId: run.pattern.lineId,
          arrivalSec: timing.arrivalSec,
          legs: [...state.legs, nextLeg],
          interchanges: nextInterchanges,
          usedLineIds: nextUsedLines,
          visitedStations: nextVisited,
        })
      }
    }

    // Also support cross-station walking transfers defined explicitly in transfers.txt.
    if (state.currentLineId !== null) {
      for (const transfer of network.transfers) {
        if (
          transfer.fromStationId !== state.stationId ||
          transfer.toStationId === state.stationId ||
          transfer.transferType === 3 ||
          state.visitedStations.has(transfer.toStationId)
        ) {
          continue
        }
        const toStation = stationsById.get(transfer.toStationId)
        if (!toStation || !isStationJourneyEnabled(toStation)) continue
        const transferSec =
          transfer.minTransferTimeSec > 0 ? transfer.minTransferTimeSec : fallbackTransferSec
        const walkArrival = state.arrivalSec + transferSec
        for (const run of runsWithService) {
          const boardIdx = run.stationIndex.get(transfer.toStationId)
          if (boardIdx === undefined || boardIdx >= run.endIdx) continue
          if (state.usedLineIds.has(run.pattern.lineId)) continue
          const trips = activeTripsByPattern.get(run.pattern.id) ?? []
          const destIdx = run.stationIndex.get(destinationStationId)
          const candidates: number[] = []
          if (destIdx !== undefined && destIdx > boardIdx) candidates.push(destIdx)
          for (let j = boardIdx + 1; j <= run.endIdx; j++) {
            const sid = run.pattern.stationIds[j]!
            if (sid !== destinationStationId && transferableIds.has(sid)) candidates.push(j)
          }
          for (const alightIdx of candidates) {
            const alightSid = run.pattern.stationIds[alightIdx]!
            if (state.visitedStations.has(alightSid)) continue
            const timing = findBestLegTiming(trips, boardIdx, alightIdx, walkArrival)
            if (!timing) continue
            const legStations = run.pattern.stationIds.slice(boardIdx, alightIdx + 1)
            const nextInterchanges: MetroInterchangeInfo[] = [
              ...state.interchanges,
              {
                stationId: transfer.toStationId,
                stationName: `${stationsById.get(state.stationId)?.name ?? state.stationId} → ${toStation.name}`,
                fromLineId: state.currentLineId,
                toLineId: run.pattern.lineId,
                transferSec,
                isEstimated: transfer.minTransferTimeSec <= 0,
              },
            ]
            const stateKey = `${alightSid}|${run.pattern.lineId}|${nextInterchanges.length}`
            const prevBest = bestArrivalByNode.get(stateKey)
            if (prevBest !== undefined && prevBest <= timing.arrivalSec) continue
            bestArrivalByNode.set(stateKey, timing.arrivalSec)

            const nextUsedLines = new Set(state.usedLineIds)
            nextUsedLines.add(run.pattern.lineId)
            const nextVisited = new Set(state.visitedStations)
            nextVisited.add(transfer.toStationId)
            for (const sid of legStations) nextVisited.add(sid)

            queue.push({
              stationId: alightSid,
              currentLineId: run.pattern.lineId,
              arrivalSec: timing.arrivalSec,
              legs: [
                ...state.legs,
                {
                  lineId: run.pattern.lineId,
                  patternId: run.pattern.id,
                  direction: run.pattern.direction,
                  headsign: run.pattern.headsign,
                  shapeId: run.pattern.shapeId,
                  stationIds: legStations,
                  boardStationId: transfer.toStationId,
                  alightStationId: alightSid,
                  tripId: timing.tripId,
                  departureSec: timing.departureSec,
                  arrivalSec: timing.arrivalSec,
                  rideDurationSec: timing.rideDurationSec,
                  waitDurationSec: timing.waitDurationSec,
                  isScheduleExact: timing.isScheduleExact,
                  frequencyHeadwaySec: timing.frequencyHeadwaySec,
                },
              ],
              interchanges: nextInterchanges,
              usedLineIds: nextUsedLines,
              visitedStations: nextVisited,
            })
          }
        }
      }
    }
  }

  if (completed.length === 0) {
    // Distinguish "service ended for the day" vs "no structural connection".
    const anytimeReachable = hasStructuralConnection(
      runsWithService,
      originStationId,
      destinationStationId,
    )
    if (anytimeReachable) {
      return {
        status: 'no_service',
        message: `No remaining Metro departures after ${formatSecondsOfDay(timeSec)} IST on this service day.`,
        dateStr,
        timeSec,
        activeServiceIds: [...activeServiceIds],
        routes: [],
      }
    }
    return {
      status: 'no_route',
      message: 'No operational Metro route connects these stations.',
      dateStr,
      timeSec,
      activeServiceIds: [...activeServiceIds],
      routes: [],
    }
  }

  // Deduplicate by structural line+transfer signature, keeping the fastest timing per path.
  const deduped = new Map<string, SearchCandidate>()
  for (const cand of completed) {
    const key = cand.legs
      .map((l) => `${l.lineId}:${l.boardStationId}->${l.alightStationId}`)
      .join('|')
    const existing = deduped.get(key)
    if (!existing || cand.totalDurationSec < existing.totalDurationSec) {
      deduped.set(key, cand)
    }
  }

  const uniqueCandidates = [...deduped.values()]
  const byFastest = [...uniqueCandidates].sort(
    (a, b) =>
      a.totalDurationSec - b.totalDurationSec ||
      a.interchanges.length - b.interchanges.length ||
      a.legs.reduce((s, l) => s + l.stationIds.length, 0) -
        b.legs.reduce((s, l) => s + l.stationIds.length, 0),
  )
  const byFewestInterchanges = [...uniqueCandidates].sort(
    (a, b) =>
      a.interchanges.length - b.interchanges.length || a.totalDurationSec - b.totalDurationSec,
  )

  const selected: MetroJourneyOption[] = []
  const pickedKeys = new Set<string>()
  const pathKey = (cand: SearchCandidate) =>
    cand.legs.map((l) => `${l.lineId}:${l.boardStationId}->${l.alightStationId}`).join('|')

  const fastest = byFastest[0]!
  pickedKeys.add(pathKey(fastest))
  const minInterchanges = byFewestInterchanges[0]!.interchanges.length
  selected.push(
    buildOptionFromCandidate(
      fastest,
      originStationId,
      destinationStationId,
      'fastest',
      fastest.interchanges.length === minInterchanges ? 'Fastest · Fewest interchanges' : 'Fastest',
    ),
  )

  const fewest = byFewestInterchanges[0]!
  if (!pickedKeys.has(pathKey(fewest)) && selected.length < maxAlternatives) {
    pickedKeys.add(pathKey(fewest))
    selected.push(
      buildOptionFromCandidate(
        fewest,
        originStationId,
        destinationStationId,
        'fewest_interchanges',
        'Fewest interchanges',
      ),
    )
  }

  for (const cand of byFastest) {
    if (selected.length >= maxAlternatives) break
    const key = pathKey(cand)
    if (pickedKeys.has(key)) continue
    if (cand.totalDurationSec > fastest.totalDurationSec * 2 + 600) continue
    pickedKeys.add(key)
    selected.push(
      buildOptionFromCandidate(
        cand,
        originStationId,
        destinationStationId,
        'alternative',
        'Alternative route',
      ),
    )
  }

  return {
    status: 'ok',
    dateStr,
    timeSec,
    activeServiceIds: [...activeServiceIds],
    routes: selected,
  }
}

function hasStructuralConnection(
  runs: readonly EnabledPatternRun[],
  originStationId: string,
  destinationStationId: string,
): boolean {
  const adj = new Map<string, Set<string>>()
  for (const run of runs) {
    for (let i = run.startIdx; i < run.endIdx; i++) {
      const a = run.pattern.stationIds[i]!
      const b = run.pattern.stationIds[i + 1]!
      const set = adj.get(a) ?? new Set<string>()
      set.add(b)
      adj.set(a, set)
    }
  }
  const visited = new Set<string>([originStationId])
  const queue = [originStationId]
  while (queue.length > 0) {
    const cur = queue.shift()!
    if (cur === destinationStationId) return true
    for (const next of adj.get(cur) ?? []) {
      if (!visited.has(next)) {
        visited.add(next)
        queue.push(next)
      }
    }
  }
  return false
}
