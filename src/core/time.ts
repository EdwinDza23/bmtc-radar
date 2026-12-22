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
