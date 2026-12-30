import type { ActivityOrder } from './protocol'

export function sortActivities<T extends { at?: string | null; kind: 'upload' | 'note' }>(
  activities: T[], order: ActivityOrder,
): T[] {
  const direction = order === 'newest' ? -1 : 1
  return [...activities].sort((a, b) => direction * ((Date.parse(a.at || '') || 0) - (Date.parse(b.at || '') || 0)) ||
    (a.kind === b.kind ? 0 : a.kind === 'upload' ? -1 : 1))
}
