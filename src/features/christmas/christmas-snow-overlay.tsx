import { useCallback, useEffect, useMemo, useState } from 'react'
import { Particles, ParticlesProvider } from '@tsparticles/react'
import type { Engine, ISourceOptions } from '@tsparticles/engine'
import { loadSlim } from '@tsparticles/slim'
import {
  CHRISTMAS_SNOW_2D_MAX_PARTICLES,
  CHRISTMAS_SNOW_2D_REDUCED_PARTICLES,
  prefersReducedMotion,
} from './christmas-config.ts'

export type ChristmasSnowOverlayProps = {
  /** Renders the 2D tsParticles snowfall overlay when `true`. */
  active: boolean
  /** Current map theme for subtle snow flake contrast tuning. */
  mapTheme: 'light' | 'dark'
  /** Optional override for reduced-motion detection. */
  reducedMotion?: boolean
}

function useReducedMotionPreference(override?: boolean): boolean {
  const [systemReduced, setSystemReduced] = useState<boolean>(() => prefersReducedMotion())

  useEffect(() => {
    if (override !== undefined || typeof window === 'undefined' || !window.matchMedia) return
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = (event: MediaQueryListEvent) => setSystemReduced(event.matches)
    setSystemReduced(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [override])

  return override ?? systemReduced
}

export function buildChristmas2DSnowOptions(
  mapTheme: 'light' | 'dark',
  reducedMotion: boolean,
): ISourceOptions {
  const isDark = mapTheme === 'dark'
  return {
    fullScreen: { enable: false },
    fpsLimit: reducedMotion ? 30 : 60,
    detectRetina: true,
    pauseOnBlur: true,
    pauseOnOutsideViewport: true,
    background: {
      color: { value: 'transparent' },
    },
    particles: {
      number: {
        value: reducedMotion
          ? CHRISTMAS_SNOW_2D_REDUCED_PARTICLES
          : CHRISTMAS_SNOW_2D_MAX_PARTICLES,
        density: {
          enable: true,
        },
      },
      paint: {
        fill: {
          enable: true,
          // White flakes vanish on the near-white light map
          color: { value: isDark ? '#eaf4ff' : '#6f9cc4' },
        },
      },
      shape: {
        type: 'circle',
      },
      opacity: {
        value: isDark ? { min: 0.35, max: 0.8 } : { min: 0.45, max: 0.9 },
      },
      size: {
        value: { min: 1.5, max: 4.0 },
      },
      move: {
        enable: true,
        direction: 'bottom',
        speed: reducedMotion ? 0.45 : 1.6,
        straight: false,
        random: true,
        outModes: {
          default: 'out',
        },
      },
      wobble: {
        enable: !reducedMotion,
        distance: 8,
        speed: 4,
      },
    },
    interactivity: {
      events: {
        onHover: { enable: false },
        onClick: { enable: false },
      },
    },
  }
}

/**
 * Lightweight 2D tsParticles snowfall overlay for non-3D map views.
 * Never interferes with map pan/zoom (`pointer-events: none`).
 */
export function ChristmasSnowOverlay({
  active,
  mapTheme,
  reducedMotion: reducedMotionOverride,
}: ChristmasSnowOverlayProps) {
  const reducedMotion = useReducedMotionPreference(reducedMotionOverride)
  const initEngine = useCallback(async (engine: Engine) => {
    await loadSlim(engine)
  }, [])

  const options = useMemo(
    () => buildChristmas2DSnowOptions(mapTheme, reducedMotion),
    [mapTheme, reducedMotion],
  )

  if (!active) return null

  return (
    <div
      className="christmas-snow-overlay"
      aria-hidden="true"
      data-christmas-snow="2d"
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 2,
        overflow: 'hidden',
      }}
    >
      <ParticlesProvider init={initEngine}>
        <Particles
          id="christmas-snow-2d"
          options={options}
          style={{ width: '100%', height: '100%', pointerEvents: 'none' }}
        />
      </ParticlesProvider>
    </div>
  )
}

export default ChristmasSnowOverlay
