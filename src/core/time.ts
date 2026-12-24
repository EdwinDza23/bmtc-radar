import type { RideLightingMode } from './tracking.ts'

export function istDayStart(timestamp: number): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(timestamp)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)) - 330 * 60_000
}

export function getIstHourFloat(timestamp: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(timestamp)
  const hourRaw = Number(parts.find((part) => part.type === 'hour')?.value ?? '0')
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0')
  const hour = Number.isFinite(hourRaw) ? hourRaw % 24 : 0
  return hour + (Number.isFinite(minute) ? minute : 0) / 60
}

/**
 * Maps Bengaluru local time (IST / Asia/Kolkata) to Day, Evening (sunset), or Night.
 * - Day: 06:00–16:59 IST
 * - Evening: 17:00–18:59 IST
 * - Night: 19:00–05:59 IST
 */
export function getBengaluruLightingMode(timestamp: number): RideLightingMode {
  const hour = getIstHourFloat(timestamp)
  if (hour >= 6 && hour < 17) return 'day'
  if (hour >= 17 && hour < 19) return 'sunset'
  return 'night'
}

export function getLightingModeLabel(mode: RideLightingMode): string {
  if (mode === 'day') return 'Day'
  if (mode === 'sunset') return 'Evening'
  return 'Night'
}

export function formatIstTime(timestamp: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(timestamp)
}

export function formatIstDate(timestamp: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(timestamp)
}

export function ago(seconds: number): string {
  if (seconds < 8) return 'just now'
  if (seconds < 60) return `${Math.floor(seconds)} sec ago`
  const minutes = Math.floor(seconds / 60)
  return `${minutes} min ago`
}
