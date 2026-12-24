export type CorridorStructureType =
  | 'elevated_standard'
  | 'double_decker'
  | 'at_grade'
  | 'underground'
  | 'interchange_hub'
  | 'neutral'

export type MetroInfrastructureGradeType = 'elevated' | 'underground' | 'at-grade'

export type MetroStationInfraSpec = {
  /** Station ID from MetroNetworkSnapshot. */
  stationId: string
  /** Verified structural classification for this station. */
  infrastructureType: MetroInfrastructureGradeType
  /** Rail-top elevation relative to ground z = 0 (m). Negative for underground. */
  metroZ: number
  /** Vertical tier index for stacked interchanges (0 = upper underground, 1 = lower). */
  levelIndex?: number
  /** Platform arrangement; defaults to 'side' to match ±2.1m track pair unless surveyed. */
  platformLayout?: 'side' | 'island'
  /** True when platformLayout has been verified against authoritative station drawings. */
  platformLayoutVerified?: boolean
  /** Clear interior ceiling height above rail top for underground station boxes (m). */
  ceilingClearanceMeters?: number
  /** Optional verification source note. */
  source?: string
}

export type TunnelProfileSpec = {
  /** 'twin_arch' (shared arched double-track bore) or 'box' (cut-and-cover rectangular box). */
  crossSection: 'twin_arch' | 'box'
  /** Interior ceiling clearance above rail top (m). Car roof/HVAC top is ~4.11m. */
  interiorHeightMeters: number
  /** Clear interior half-width from corridor centerline (m). Encloses ±2.1m tracks. */
  interiorHalfWidthMeters: number
  /** Structural concrete wall/lining thickness (m). */
  wallThicknessMeters: number
  /** Longitudinal spacing of emergency LED tunnel light fixtures (m). */
  lightSpacingMeters: number
  /** Enable periodic center dividing piers between GO and RETURN tracks. */
  hasCenterDivider: boolean
  /** Portal headwall parapet height above ground z = 0 (m). */
  portalHeadwallHeightMeters: number
}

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
  /** Optional explicit per-station infrastructure classification & underground box metadata. */
  stations?: MetroStationInfraSpec[]
  /** Optional tunnel cross-section and lighting profile for underground sections. */
  tunnelProfile?: TunnelProfileSpec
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
