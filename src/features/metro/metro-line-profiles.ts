/**
 * Sourced facts about each operational line: history, trains and the values the motion
 * simulation runs on. Nothing here is BMRCL telemetry. `assumed` marks simulation inputs that no
 * reliable source publishes for that line.
 */
export type MetroFactConfidence = 'published' | 'reported' | 'assumed'

export type MetroFact = {
  label: string
  value: string
  confidence: MetroFactConfidence
  sourceUrl?: string
}

/** Train families that look different; the 3D bodies are drawn from photos, not from drawings. */
export type MetroTrainVariant = 'rotem' | 'crrc' | 'beml'

export type MetroMotionSpec = {
  /** Highest speed the simulation may reach on this line. */
  maxSpeedKmh: number
  /** Limit while any part of the train is alongside the platform it will stop at. */
  platformEntryKmh?: number
  /** Curve limits never go below this. */
  minCurveKmh: number
  accelMps2: number
  brakeMps2: number
  /** Jerk when pulling away; switching straight from braking to power reaches twice this. */
  jerkMps3: number
  /** Station stop the simulation aims for; shorter where the timetable leaves less time. */
  dwellSec: number
}

export type MetroConsistSpec = { cars: number; carLengthMeters: number; variant: MetroTrainVariant }

export type MetroLineProfile = {
  lineId: string
  asOf: string
  history: { date: string; event: string }[]
  historySourceUrl: string
  trains: { name: string; facts: MetroFact[] }[]
  consist: MetroConsistSpec
  motion: MetroMotionSpec
  motionFacts: MetroFact[]
}

const WIKI = 'https://en.wikipedia.org/wiki/'
const SRC = {
  purple: `${WIKI}Purple_Line_(Namma_Metro)`,
  green: `${WIKI}Green_Line_(Namma_Metro)`,
  yellow: `${WIKI}Yellow_Line_(Namma_Metro)`,
  pinkOpening:
    'https://www.jica.go.jp/english/overseas/india/information/press/2026/1587234_70871.html',
  pinkTrains:
    'https://rollingstockworld.com/lrv/first-driverless-metro-trains-from-indias-beml-enter-service/',
  dtgOnGreen:
    'https://www.deccanherald.com/india/karnataka/bengaluru/bengaluru-metro-overcrowding-to-ease-cmrs-gives-nod-for-new-dtg-trains-4134603',
  speedLimits2013: 'https://www.deccanherald.com/content/334060/rdso-no-hurry-allow-metro.html',
  yellowCmrs:
    'https://blrpost.com/bangalore-metros-yellow-line-cmrs-restricts-train-speed-at-60-km-per-hour/',
} as const

const CAR_LENGTH_METERS = 20.8

/** Phase 3 DPR design values, the only published figures for a BMRCL standard-gauge train. */
const DPR_MOTION = {
  minCurveKmh: 35,
  accelMps2: 1.0,
  brakeMps2: 0.95,
  jerkMps3: 0.8,
  dwellSec: 30,
}

const SHARED_MOTION_FACTS: MetroFact[] = [
  {
    label: 'Acceleration / braking',
    value: '1.0 / 0.95 m/s², Phase 3 design values applied to this line',
    confidence: 'assumed',
  },
  {
    label: 'Curve limits',
    value: 'Estimated from the mapped route shape, never below 35 km/h',
    confidence: 'assumed',
  },
]

const ROTEM_FACTS: MetroFact[] = [
  {
    label: 'Builder',
    value: 'BEML – Hyundai Rotem',
    confidence: 'reported',
    sourceUrl: SRC.purple,
  },
  {
    label: 'Train',
    value: 'Six cars, each 20.8 m long, 2.88 m wide and 3.8 m high',
    confidence: 'reported',
    sourceUrl: SRC.purple,
  },
  { label: 'Top speed', value: '80 km/h', confidence: 'reported', sourceUrl: SRC.purple },
  { label: 'Power', value: '750 V DC third rail', confidence: 'reported', sourceUrl: SRC.purple },
]

export const METRO_LINE_PROFILES: Record<string, MetroLineProfile> = {
  purple: {
    lineId: 'purple',
    asOf: '2026-12-25',
    historySourceUrl: SRC.purple,
    history: [
      { date: '2011-10-20', event: 'Baiyappanahalli – MG Road, the first metro line in Bengaluru' },
      { date: '2015-11-16', event: 'Magadi Road – Mysuru Road' },
      { date: '2016-04-30', event: 'MG Road – Magadi Road, the first underground section' },
      { date: '2021-08-30', event: 'Mysuru Road – Kengeri' },
      { date: '2023-03-26', event: 'KR Pura – Whitefield (Kadugodi)' },
      { date: '2023-10-09', event: 'Baiyappanahalli – KR Pura and Kengeri – Challaghatta' },
    ],
    trains: [{ name: 'Phase 1 trains', facts: ROTEM_FACTS }],
    consist: { cars: 6, carLengthMeters: CAR_LENGTH_METERS, variant: 'rotem' },
    motion: { ...DPR_MOTION, maxSpeedKmh: 80, platformEntryKmh: 45 },
    motionFacts: [
      {
        label: 'Entering stations',
        value: '45 km/h, published in 2013 for the first section',
        confidence: 'reported',
        sourceUrl: SRC.speedLimits2013,
      },
      { label: 'Station stop', value: 'About 30 seconds', confidence: 'assumed' },
      ...SHARED_MOTION_FACTS,
    ],
  },
  green: {
    lineId: 'green',
    asOf: '2026-12-25',
    historySourceUrl: SRC.green,
    history: [
      { date: '2014-03-01', event: 'Sampige Road – Peenya Industry' },
      { date: '2015-05-01', event: 'Peenya Industry – Nagasandra' },
      { date: '2017-06-18', event: 'Sampige Road – Yelachenahalli' },
      { date: '2021-01-15', event: 'Yelachenahalli – Silk Institute' },
      { date: '2024-11-07', event: 'Nagasandra – Madavara' },
    ],
    trains: [
      { name: 'Phase 1 trains', facts: ROTEM_FACTS },
      {
        name: 'New trains, joining since September 2026',
        facts: [
          {
            label: 'Builder',
            value: 'CRRC – Titagarh, six cars',
            confidence: 'reported',
            sourceUrl: SRC.dtgOnGreen,
          },
        ],
      },
    ],
    // Mixed fleet: the simulation draws the Phase 1 train, still the larger part of the fleet.
    consist: { cars: 6, carLengthMeters: CAR_LENGTH_METERS, variant: 'rotem' },
    motion: { ...DPR_MOTION, maxSpeedKmh: 80, platformEntryKmh: 45 },
    motionFacts: [
      {
        label: 'Entering stations',
        value: '45 km/h, published in 2013 for the Purple Line',
        confidence: 'assumed',
        sourceUrl: SRC.speedLimits2013,
      },
      {
        label: 'Station stop',
        value: 'About 30 seconds',
        confidence: 'reported',
        sourceUrl: SRC.green,
      },
      ...SHARED_MOTION_FACTS,
    ],
  },
  yellow: {
    lineId: 'yellow',
    asOf: '2026-12-25',
    historySourceUrl: SRC.yellow,
    history: [
      { date: '2025-08-10', event: 'Inaugurated: RV Road – Delta Electronics Bommasandra' },
      { date: '2025-08-11', event: 'Opened to passengers' },
    ],
    trains: [
      {
        name: 'Yellow Line trains',
        facts: [
          {
            label: 'Builder',
            value: 'CRRC Nanjing Puzhen – Titagarh, six cars',
            confidence: 'reported',
            sourceUrl: SRC.yellow,
          },
          {
            label: 'Speed',
            value: '90 km/h design, 70 km/h operating (Titagarh annual report 2024–25)',
            confidence: 'published',
          },
          {
            label: 'Car length',
            value: '20.8 m, taken from the Phase 1 trains',
            confidence: 'assumed',
          },
        ],
      },
    ],
    consist: { cars: 6, carLengthMeters: CAR_LENGTH_METERS, variant: 'crrc' },
    motion: { ...DPR_MOTION, maxSpeedKmh: 70, platformEntryKmh: 60 },
    motionFacts: [
      {
        label: 'Entering stations',
        value: '60 km/h',
        confidence: 'reported',
        sourceUrl: SRC.yellowCmrs,
      },
      { label: 'Station stop', value: 'About 30 seconds', confidence: 'assumed' },
      ...SHARED_MOTION_FACTS,
    ],
  },
  pink: {
    lineId: 'pink',
    asOf: '2026-12-25',
    historySourceUrl: SRC.pinkOpening,
    history: [
      { date: '2026-11-13', event: 'Inaugurated: Kalena Agrahara – SG Palya (elevated section)' },
      { date: '2026-11-14', event: 'Opened to passengers' },
    ],
    trains: [
      {
        name: 'Pink Line trains',
        facts: [
          {
            label: 'Builder',
            value: 'BEML, model 5RS-DM, six stainless-steel cars',
            confidence: 'reported',
            sourceUrl: SRC.pinkTrains,
          },
          {
            label: 'Capacity',
            value: 'Up to 2,000 passengers, 286 seats',
            confidence: 'reported',
            sourceUrl: SRC.pinkTrains,
          },
          {
            label: 'Top speed',
            value: '80 km/h',
            confidence: 'reported',
            sourceUrl: SRC.pinkTrains,
          },
          {
            label: 'Driving',
            value: 'Built for driverless running; a driver is on board today',
            confidence: 'reported',
            sourceUrl: SRC.pinkTrains,
          },
          {
            label: 'Car length',
            value: '20.8 m, taken from the Phase 1 trains',
            confidence: 'assumed',
          },
        ],
      },
    ],
    consist: { cars: 6, carLengthMeters: CAR_LENGTH_METERS, variant: 'beml' },
    motion: { ...DPR_MOTION, maxSpeedKmh: 80 },
    motionFacts: [
      { label: 'Station stop', value: 'About 30 seconds', confidence: 'assumed' },
      ...SHARED_MOTION_FACTS,
    ],
  },
}

const DEFAULT_CONSIST: MetroConsistSpec = METRO_LINE_PROFILES.purple!.consist
const DEFAULT_MOTION: MetroMotionSpec = { ...DPR_MOTION, maxSpeedKmh: 80 }

export function getMetroMotionSpec(lineId: string): MetroMotionSpec {
  return METRO_LINE_PROFILES[lineId]?.motion ?? DEFAULT_MOTION
}

export function getMetroConsistSpec(lineId: string): MetroConsistSpec {
  return METRO_LINE_PROFILES[lineId]?.consist ?? DEFAULT_CONSIST
}

/** Offsets of each car centre from the middle of the train, leading car first. */
export function getMetroCarOffsets(lineId: string): number[] {
  const { cars, carLengthMeters } = getMetroConsistSpec(lineId)
  return Array.from({ length: cars }, (_, i) => ((cars - 1) / 2 - i) * carLengthMeters)
}
