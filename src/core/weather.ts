import type { RideLightingMode } from './tracking.ts'

export type WeatherCondition = 'clear' | 'cloudy' | 'rain' | 'fog'

export type BengaluruWeather = {
  condition: WeatherCondition
  label: string
  temperatureC?: number
  weatherCode: number
  fetchedAtMs: number
}

const BENGALURU_WEATHER_URL =
  'https://api.open-meteo.com/v1/forecast?latitude=12.9716&longitude=77.5946&current=weather_code,temperature_2m,precipitation,cloud_cover&timezone=Asia%2FKolkata'

/**
 * Maps a WMO weather code (used by Open-Meteo) to a simplified visual weather condition.
 */
export function mapWmoCodeToCondition(code: number): WeatherCondition {
  if (code === 45 || code === 48) return 'fog'
  if (
    (code >= 51 && code <= 67) ||
    (code >= 71 && code <= 77) ||
    (code >= 80 && code <= 86) ||
    (code >= 95 && code <= 99)
  ) {
    return 'rain'
  }
  if (code >= 2 && code <= 3) return 'cloudy'
  return 'clear'
}

export function getWeatherLabel(condition: WeatherCondition): string {
  switch (condition) {
    case 'rain':
      return 'Rain'
    case 'fog':
      return 'Fog'
    case 'cloudy':
      return 'Cloudy'
    default:
      return 'Clear'
  }
}

export type WeatherAtmosphereAdjustment = {
  sunMultiplier: number
  hemiMultiplier: number
  veilOpacityAdd: number
  veilColor?: string
  skyOverride?: {
    sky: string
    horizon: string
    fog: string
  }
}

/**
 * Returns subtle visual adjustments layered on top of Day / Evening / Night lighting.
 */
export function getWeatherAtmosphere(
  lighting: RideLightingMode,
  condition: WeatherCondition,
): WeatherAtmosphereAdjustment {
  if (condition === 'clear') {
    return { sunMultiplier: 1, hemiMultiplier: 1, veilOpacityAdd: 0 }
  }
  if (condition === 'cloudy') {
    return {
      sunMultiplier: 0.72,
      hemiMultiplier: 0.96,
      veilOpacityAdd: lighting === 'night' ? 0.04 : 0.08,
      veilColor: lighting === 'night' ? '#131d2c' : lighting === 'sunset' ? '#6e5c62' : '#bcc8d4',
      skyOverride:
        lighting === 'day'
          ? { sky: '#8ea1b5', horizon: '#cbd6df', fog: '#cfd8e0' }
          : lighting === 'sunset'
            ? { sky: '#49506e', horizon: '#b88c7f', fog: '#a88c86' }
            : { sky: '#101827', horizon: '#2a3446', fog: '#202938' },
    }
  }
  if (condition === 'rain') {
    return {
      sunMultiplier: 0.52,
      hemiMultiplier: 0.88,
      veilOpacityAdd: lighting === 'night' ? 0.08 : 0.14,
      veilColor: lighting === 'night' ? '#0d1724' : lighting === 'sunset' ? '#3f4152' : '#738598',
      skyOverride:
        lighting === 'day'
          ? { sky: '#5c6f82', horizon: '#93a4b3', fog: '#8f9fad' }
          : lighting === 'sunset'
            ? { sky: '#2e3852', horizon: '#736570', fog: '#5b5868' }
            : { sky: '#070f1c', horizon: '#1b2638', fog: '#141e2e' },
    }
  }
  // fog
  return {
    sunMultiplier: 0.65,
    hemiMultiplier: 1.0,
    veilOpacityAdd: lighting === 'night' ? 0.12 : 0.2,
    veilColor: lighting === 'night' ? '#1d2838' : lighting === 'sunset' ? '#b8a090' : '#d6dfe6',
    skyOverride:
      lighting === 'day'
        ? { sky: '#bccad6', horizon: '#dce4ea', fog: '#d9e1e8' }
        : lighting === 'sunset'
          ? { sky: '#706b7d', horizon: '#bfa79a', fog: '#b5a299' }
          : { sky: '#162133', horizon: '#2e3b4e', fog: '#263344' },
  }
}

export async function fetchBengaluruWeather(
  signal?: AbortSignal,
): Promise<BengaluruWeather | undefined> {
  try {
    const response = await fetch(BENGALURU_WEATHER_URL, { signal })
    if (!response.ok) return undefined
    const data = (await response.json()) as {
      current?: {
        weather_code?: number
        temperature_2m?: number
        precipitation?: number
      }
    }
    const code = data.current?.weather_code
    if (typeof code !== 'number' || !Number.isFinite(code)) return undefined
    const precipitation = data.current?.precipitation
    const condition =
      typeof precipitation === 'number' && precipitation >= 0.2
        ? 'rain'
        : mapWmoCodeToCondition(code)
    const temp = data.current?.temperature_2m
    return {
      condition,
      label: getWeatherLabel(condition),
      temperatureC: typeof temp === 'number' && Number.isFinite(temp) ? Math.round(temp) : undefined,
      weatherCode: code,
      fetchedAtMs: Date.now(),
    }
  } catch {
    return undefined
  }
}
