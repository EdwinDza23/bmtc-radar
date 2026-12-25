import type { RideLightingMode } from '../../core/tracking.ts'

/** Christmas Mode is strictly disabled by default. */
export const CHRISTMAS_MODE_DEFAULT = false

/** Browser storage keys, next to `bmtcradar-theme`. */
export const CHRISTMAS_STORAGE_KEY = 'bmtcradar-christmas'
export const CHRISTMAS_GREETING_STORAGE_KEY = 'bmtcradar-christmas-greeting'

/** Default upper bound for GPU 3D snowfall particles (performance-friendly). */
export const CHRISTMAS_SNOW_3D_MAX_PARTICLES = 2800

/** Reduced particle count when `prefers-reduced-motion: reduce` is active. */
export const CHRISTMAS_SNOW_3D_REDUCED_PARTICLES = 450

/** Phase 2 track snow heightfield resolution (texels per side; toroidal sliding window). */
export const CHRISTMAS_TRACK_SNOW_FIELD_SIZE = 256
export const CHRISTMAS_TRACK_SNOW_FIELD_SIZE_COMPACT = 128

/** World-space meter span covered by the sliding displacement window centered on the focus origin. */
export const CHRISTMAS_TRACK_SNOW_WINDOW_METERS = 220

/** The heightfield is recovered, stamped, and uploaded at 20 Hz: at most 1.1m of travel per step. */
export const CHRISTMAS_TRACK_SNOW_FIELD_STEP_SEC = 1 / 20

/** Snow ribbons are drawn this far from the train, matching the culling range of the track itself. */
export const CHRISTMAS_TRACK_SNOW_VISIBLE_METERS = 1500
export const CHRISTMAS_TRACK_SNOW_VISIBLE_COMPACT_METERS = 1100
/** Length of one culling unit along a snow ribbon. */
export const CHRISTMAS_TRACK_SNOW_CHUNK_METERS = 400

/** Track snow accumulation & recovery timing (seconds) while snowfall is active. */
export const CHRISTMAS_TRACK_SNOW_ACCUMULATE_SEC = 24
export const CHRISTMAS_TRACK_SNOW_RECOVERY_SEC = 22
export const CHRISTMAS_TRACK_SNOW_BERM_RECOVERY_SEC = 26
export const CHRISTMAS_TRACK_SNOW_WAKE_DECAY_SEC = 5.5

/** Maximum GPU particles for train-driven snow displacement scatter plumes. */
export const CHRISTMAS_TRACK_SNOW_SCATTER_MAX_PARTICLES = 480
export const CHRISTMAS_TRACK_SNOW_SCATTER_COMPACT_PARTICLES = 180
export const CHRISTMAS_TRACK_SNOW_SCATTER_REDUCED_PARTICLES = 110

/** Physical car footprint constants matching Namma Metro 3-car consist geometry (meters). */
export const CHRISTMAS_TRAIN_CAR_HALF_WIDTH_METERS = 1.48
export const CHRISTMAS_TRAIN_CAR_HALF_LENGTH_METERS = 8.45
export const CHRISTMAS_TRAIN_PLOW_LEAD_METERS = 1.25
/** Outer berm radius kept under 2.4m so parallel track centers (4.2m apart) remain independent. */
export const CHRISTMAS_TRAIN_BERM_OUTER_RADIUS_METERS = 2.35

/** Track snow lighting presets aligned with Metro 3D lighting modes. */
export type ChristmasTrackSnowLightingPreset = {
  snowColor: string
  shadowTint: string
  sparkleColor: string
  opacity: number
  sparkleIntensity: number
}

export const CHRISTMAS_TRACK_SNOW_LIGHTING: Record<
  RideLightingMode,
  ChristmasTrackSnowLightingPreset
> = {
  day: {
    snowColor: '#f5f9ff',
    shadowTint: '#c8d9ec',
    sparkleColor: '#ffffff',
    opacity: 0.9,
    sparkleIntensity: 0.28,
  },
  sunset: {
    snowColor: '#ffeedc',
    shadowTint: '#c7b0bd',
    sparkleColor: '#fff5e0',
    opacity: 0.92,
    sparkleIntensity: 0.34,
  },
  night: {
    snowColor: '#cfe2f7',
    shadowTint: '#6f89a8',
    sparkleColor: '#e8f4ff',
    opacity: 0.92,
    sparkleIntensity: 0.42,
  },
}

/** Phase 3 sleigh: storybook scale so the team still reads next to a 50m consist. */
export const CHRISTMAS_SLEIGH_SCALE = 1.7
/** Cruise height above the rails: clears station canopies, stays under the Chase camera horizon. */
export const CHRISTMAS_SLEIGH_ALTITUDE_METERS = 12
/** Seconds for one flypast, then the quiet gap before Santa returns. */
export const CHRISTMAS_SLEIGH_PASS_SEC = 32
export const CHRISTMAS_SLEIGH_GAP_SEC = 6
/** Flypast range along the track, relative to the focused train (metres, + is ahead). */
export const CHRISTMAS_SLEIGH_PASS_START_METERS = -140
export const CHRISTMAS_SLEIGH_PASS_END_METERS = 280
/** Fixed distance ahead of the train while `prefers-reduced-motion: reduce` is active. */
export const CHRISTMAS_SLEIGH_REDUCED_AHEAD_METERS = 62
/** Portrait screens see little track ahead in Chase, so the whole pass shifts back this far. */
export const CHRISTMAS_SLEIGH_PORTRAIT_SHIFT_METERS = -52
export const CHRISTMAS_SLEIGH_TRAIL_PARTICLES = 150
export const CHRISTMAS_SLEIGH_TRAIL_COMPACT_PARTICLES = 60

/** Cars that can carry decorations at once (instances, not draw calls). */
export const CHRISTMAS_TRAIN_DECOR_MAX_CARS = 96
/** Garlands and wreaths are skipped beyond this range; the bulbs stay. */
export const CHRISTMAS_TRAIN_GARLAND_RADIUS_METERS = 200

/** City cells (~205m) whose center is within this range of the train get decorations. */
export const CHRISTMAS_CITY_RADIUS_METERS = 460
export const CHRISTMAS_CITY_COMPACT_RADIUS_METERS = 300
export const CHRISTMAS_CITY_MAX_LIGHTS_PER_CELL = 520
export const CHRISTMAS_CITY_COMPACT_MAX_LIGHTS_PER_CELL = 200

export type ChristmasFestiveLightingPreset = {
  /** Brightness of the bulb itself. */
  core: number
  /** Strength of the soft glow around each bulb. */
  halo: number
  /** Self-illumination of solid props so they stay readable after dark. */
  lift: number
  /** Extra emission of glowing parts such as star lanterns. */
  glow: number
}

export const CHRISTMAS_FESTIVE_LIGHTING: Record<RideLightingMode, ChristmasFestiveLightingPreset> =
  {
    day: { core: 0.96, halo: 0.12, lift: 0.05, glow: 0.35 },
    sunset: { core: 1, halo: 0.48, lift: 0.16, glow: 0.8 },
    night: { core: 1, halo: 0.75, lift: 0.34, glow: 1.15 },
  }

/** Default upper bound for 2D tsParticles snowfall overlay in non-3D map mode. */
export const CHRISTMAS_SNOW_2D_MAX_PARTICLES = 90

/** Reduced particle count for 2D snowfall when `prefers-reduced-motion: reduce` is active. */
export const CHRISTMAS_SNOW_2D_REDUCED_PARTICLES = 28

/** World-space local meter bounding box [widthX, depthY, heightZ] centered on the active frame origin. */
export const CHRISTMAS_SNOW_3D_VOLUME: readonly [number, number, number] = [280, 280, 120]

export type ChristmasSnowLightingPreset = {
  color: string
  opacity: number
  pointSizeScale: number
}

export const CHRISTMAS_SNOW_LIGHTING: Record<RideLightingMode, ChristmasSnowLightingPreset> = {
  day: {
    color: '#ffffff',
    opacity: 0.72,
    pointSizeScale: 1.0,
  },
  sunset: {
    color: '#fff1e0',
    opacity: 0.8,
    pointSizeScale: 1.05,
  },
  night: {
    color: '#dceeff',
    opacity: 0.88,
    pointSizeScale: 1.12,
  },
}

/**
 * Evaluates whether the build-time environment flag enables Christmas Mode.
 * Returns `false` unless explicitly set to `'true'` or `true`.
 */
export function isChristmasModeEnvEnabled(envValue?: string | boolean): boolean {
  if (typeof envValue === 'boolean') return envValue
  if (typeof envValue !== 'string') return CHRISTMAS_MODE_DEFAULT
  return envValue.trim().toLowerCase() === 'true'
}

function readSavedChristmasMode(): string | null {
  try {
    return localStorage.getItem(CHRISTMAS_STORAGE_KEY)
  } catch {
    return null
  }
}

/**
 * Saves the user's own choice. A leftover `?christmas=` query is dropped, or it would override
 * that choice on the next reload.
 */
export function saveChristmasMode(enabled: boolean): void {
  try {
    localStorage.setItem(CHRISTMAS_STORAGE_KEY, enabled ? 'on' : 'off')
  } catch {
    // Christmas Mode still works for this tab if storage is unavailable.
  }
  const url = new URL(window.location.href)
  if (!url.searchParams.has('christmas')) return
  url.searchParams.delete('christmas')
  window.history.replaceState(window.history.state, '', url)
}

/**
 * Resolves the initial runtime feature flag state: URL query, then the saved choice, then the
 * `VITE_CHRISTMAS_MODE` build flag. Defaults to `false`.
 */
export function resolveInitialChristmasMode(options?: {
  envValue?: string | boolean
  search?: string
  saved?: string | null
}): boolean {
  const envEnabled = isChristmasModeEnvEnabled(
    options?.envValue !== undefined ? options.envValue : import.meta.env?.VITE_CHRISTMAS_MODE,
  )
  const search =
    options?.search !== undefined
      ? options.search
      : typeof window !== 'undefined'
        ? window.location.search
        : ''
  if (search) {
    const params = new URLSearchParams(search)
    const raw = params.get('christmas')?.trim().toLowerCase()
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
  }
  const saved = options?.saved !== undefined ? options.saved : readSavedChristmasMode()
  if (saved === 'on') return true
  if (saved === 'off') return false
  return envEnabled
}

export type SnowParticleBudget = {
  maxCount: number
  activeCount: number
  speedMultiplier: number
  driftMultiplier: number
  fpsLimit: number
}

/**
 * Computes a clamped, performance-friendly snow particle budget honoring `prefers-reduced-motion`.
 */
export function resolveSnowParticleBudget(
  reducedMotion: boolean,
  requestedMax3d = CHRISTMAS_SNOW_3D_MAX_PARTICLES,
): SnowParticleBudget {
  const maxCount = Math.max(
    1,
    Math.min(CHRISTMAS_SNOW_3D_MAX_PARTICLES, Math.floor(requestedMax3d)),
  )
  if (reducedMotion) {
    return {
      maxCount,
      activeCount: Math.min(maxCount, CHRISTMAS_SNOW_3D_REDUCED_PARTICLES),
      speedMultiplier: 0.28,
      driftMultiplier: 0.2,
      fpsLimit: 30,
    }
  }
  return {
    maxCount,
    activeCount: maxCount,
    speedMultiplier: 1.0,
    driftMultiplier: 1.0,
    fpsLimit: 60,
  }
}

/**
 * Detects `prefers-reduced-motion: reduce` safely in both browser and headless Node environments.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
