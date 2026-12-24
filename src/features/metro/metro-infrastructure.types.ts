export type CorridorStructureType =
  | 'elevated_standard'
  | 'double_decker'
  | 'at_grade'
  | 'underground'
  | 'interchange_hub'
  | 'neutral'

export type ElevationAnchor = {
  /** Station ID from MetroNetworkSnapshot where this control point is anchored. */
  stationId: string
  /** Signed offset in meters along the corridor's primary direction (+ahead, -behind). */
  offsetMeters?: number
  /** Rail-top / trackbed elevation in meters above ground (z = 0). */
  metroZ: number
  /** Road flyover surface elevation in meters above ground; omit or <= 0.1 when absent. */
  roadFlyoverZ?: number
  /** Structural cross-section typology at this control point. */
  structure: CorridorStructureType
  /** Road flyover deck total width in meters (e.g. 17.6m for 4-lane flyover). */
  roadWidthMeters?: number
  /** Metro viaduct deck total width in meters (e.g. 4.8m–5.4m). */
  viaductWidthMeters?: number
  /** Center-to-center concrete pillar spacing in meters (e.g. 28m). */
  pillarSpacingMeters?: number
}

export type RoadDeckSpec = {
  id: string
  corridorId: string
  role: 'ground_arterial' | 'flyover_main' | 'flyover_ramp'
  /** Geographic [lon, lat] centerline coordinates. */
  coords: [number, number][]
  /** Elevation in meters at each coordinate vertex (or [startZ, endZ] interpolated). */
  zProfileMeters: number[]
  /** Total deck width in meters. */
  widthMeters: number
  laneCount: number
  hasCrashBarrier: boolean
  hasPiers: boolean
  pillarSpacingMeters?: number
}

export type MetroTerminalInfraSpec = {
  /** Station ID of the terminal station. */
  stationId: string
  /** Optional explicit layout classification when surveyed infrastructure data exists. */
  layoutType?: 'scissors_crossover_tail' | 'explicit_crossover'
  /** Tail / reversing pocket length in meters beyond the terminal station platform. */
  tailLengthMeters?: number
  /** Crossover S-curve transition length in meters between GO and RETURN tracks. */
  crossoverLengthMeters?: number
  /** Terminal platform arrival dwell duration in seconds. */
  platformDwellSec?: number
  /** Reversing pocket cab-changeover pause duration in seconds. */
  reversingPauseSec?: number
  /** Optional explicit crossover polyline [lon, lat] coordinates for GO -> RETURN. */
  goToReturnCrossoverCoords?: [number, number][]
  /** Optional explicit crossover polyline [lon, lat] coordinates for RETURN -> GO. */
  returnToGoCrossoverCoords?: [number, number][]
}

export type MetroCorridorProfile = {
  lineId: string
  defaultMetroZ: number
  defaultViaductWidthMeters: number
  defaultPillarSpacingMeters: number
  /** Ordered control anchors along the line's primary GTFS direction (directions[0]). */
  anchors: ElevationAnchor[]
  /** Additional ground arterials or independent flyover ramps at major junctions. */
  roadDecks?: RoadDeckSpec[]
  /** Optional terminal crossover / turnaround infrastructure specifications. */
  terminals?: MetroTerminalInfraSpec[]
}

export type MetroInfrastructureSnapshot = {
  schema: 1
  source: string
  lastVerifiedAt: string
  corridors: MetroCorridorProfile[]
}
