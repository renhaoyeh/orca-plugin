export function today(): string {
  const now = new Date()
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
}

// Date-only ISO strings parse at UTC midnight. Keep calendar arithmetic in UTC across DST changes.
export function shiftDays(day: string, offset: number): string {
  const date = new Date(day)
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}

export function shiftMonths(day: string, offset: number): string {
  const date = new Date(day)
  const originalDay = date.getUTCDate()
  date.setUTCMonth(date.getUTCMonth() + offset + 1, 0)
  date.setUTCDate(Math.min(originalDay, date.getUTCDate()))
  return date.toISOString().slice(0, 10)
}

export function monthDays(day: string): string[] {
  const first = day.slice(0, 8) + '01'
  const weekday = new Date(first).getUTCDay()
  return Array.from({ length: 42 }, (_, index) => shiftDays(first, index - weekday))
}
