import { isRecord, record } from './json.ts'
import type { FieldLayout, FieldOption, FieldPreference, FieldSurface, PriorityColor } from './protocol'
import { builtInFilterFields, isBuiltInFilterKey, isGroupKey, type GroupKey } from './protocol'

const fieldSurfaces = ['list', 'detail'] as const
const standardFields: FieldOption[] = [
  { id: 'id', name: 'Issue number' },
  { id: 'status', name: 'Status' }, { id: 'projectName', name: 'Project' },
  { id: 'assignee', name: 'Assignee' }, { id: 'due', name: 'Due date' },
  { id: 'priority', name: 'Priority' }, { id: 'severity', name: 'Severity' },
  { id: 'category', name: 'Category' }, { id: 'resolution', name: 'Resolution' },
  { id: 'version', name: 'Version' }, { id: 'targetVersion', name: 'Target version' },
  { id: 'fixedVersion', name: 'Fixed in version' },
  { id: 'reproducibility', name: 'Reproducibility' }, { id: 'reporter', name: 'Reporter' },
  { id: 'viewStatus', name: 'Visibility' }, { id: 'createdAt', name: 'Created' },
  { id: 'updatedAt', name: 'Updated' }, { id: 'noteCount', name: 'Notes' },
  { id: 'attachmentCount', name: 'Attachments' }, { id: 'tags', name: 'Tags' },
  { id: 'subtasks', name: 'Subtasks' },
]
const defaultDetailFields = [
  'id', 'projectName', 'category', 'viewStatus', 'createdAt', 'updatedAt', 'reporter', 'assignee',
  'priority', 'severity', 'reproducibility', 'status', 'version', 'targetVersion', 'fixedVersion',
]
const defaultPriorityField = 'pm priority for cc4 & ic8'
const numberedPriorities = [
  ['未分類', '#596779'], ['待討論', '#7653a6'], ['緊急 (Urgent)', '#b42318'],
  ['高 (High)', '#a44a10'], ['中 (Normal)', '#3b62a5'],
  ['Release 前修改完成 (Fix before Release)', '#876000'], ['時間允許再修改 (Fix if available)', '#39704f'],
  ['保留 or 下版處理', '#596779'], ['FAQ or Help', '#236b78'], ['不處理', '#596779'],
  ['Content', '#236b78'], ['字串商品化', '#7653a6'], ['功能開發', '#3b62a5'],
] as const

export const pmPriorityOptions = numberedPriorities.map(([name], index) => `${String(index).padStart(2, '0')}. ${name}`)

export function isPmPriority(field: FieldOption) {
  return field.name.trim().toLowerCase() === defaultPriorityField
}

// These projects use different codes for Release, deferred work and non-priority categories.
const priorityOrders = new Map([
  [defaultPriorityField, { active: [2, 3, 5, 4, 6, 7], tail: [1, 0, 8, 10, 11, 12, 9] }],
  ['pm priority for actorcore', { active: [2, 3, 4, 5], tail: [1, 0, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 7] }],
])

export function pmPriorityOrder(name: string) {
  return priorityOrders.get(name.trim().toLowerCase())
}

export function pmPriorityRank(name: string, value: string, descending: boolean) {
  const order = pmPriorityOrder(name)
  if (!order) return
  const code = Number(/^(\d{1,2})(?:[.．、]|$)/.exec(value.trim())?.[1])
  const index = order.active.indexOf(code)
  if (index >= 0) return descending ? order.active.length - 1 - index : index
  const tail = order.tail.indexOf(code)
  return tail < 0 ? Number.MAX_SAFE_INTEGER : order.active.length + tail
}

export function priorityKey(value: string) {
  const normalized = value.trim().toLowerCase()
  const code = /^(\d{1,2})(?:[.．、]|$)/.exec(normalized)?.[1]
  return code !== undefined && Number(code) < numberedPriorities.length ? code.padStart(2, '0') : normalized
}

export function priorityLabel(value: string) {
  const trimmed = value.trim()
  return /^\d{1,2}$/.test(trimmed) ? pmPriorityOptions[Number(trimmed)] ?? trimmed : trimmed
}

export function priorityColor(value: string, overrides: readonly PriorityColor[] = []) {
  const level = priorityKey(value)
  const override = overrides.find(entry => entry.value === level)
  if (override) return override.color
  if (/^\d{2}$/.test(level) && Number(level) < numberedPriorities.length) return numberedPriorities[Number(level)][1]
  if (/^(?:p0|urgent|critical|blocker|immediate)\b/.test(level) || /^(?:緊急|紧急|阻擋|阻挡)$/.test(level)) return '#b42318'
  if (/^(?:p1|high|major)\b/.test(level) || /^(?:高|重要|嚴重|严重)$/.test(level)) return '#a44a10'
  if (/^(?:p2|medium|normal)\b/.test(level) || /^(?:中|一般|普通)$/.test(level)) return '#3b62a5'
  if (/^(?:p[3-9]|low|minor)\b/.test(level) || /^(?:低|次要)$/.test(level)) return '#39704f'
  return '#596779'
}

export function fieldOptions(surface: FieldSurface, custom: FieldOption[], saved: FieldPreference[] = []) {
  const customFields = custom.map(field => ({ ...field, id: `custom:${field.id}` }))
  const defaults = surface === 'list'
    ? ['id', ...customFields.filter(isPmPriority).map(field => field.id), 'status', 'due', 'assignee']
    : [...defaultDetailFields, ...customFields.map(field => field.id)]
  const fields = new Map([...standardFields, ...customFields].map(field => [field.id, field]))
  const preferences = new Map(saved.map(field => [field.id, field.visible]))
  const order = new Set([
    ...(surface === 'detail' && !preferences.has('id') ? ['id'] : []),
    ...preferences.keys(), ...defaults, ...fields.keys(),
  ])
  return Array.from(order).flatMap(id => {
    const field = fields.get(id)
    return field ? [{ ...field, visible: preferences.get(id) ?? defaults.includes(id) }] : []
  })
}

export function resetFieldTab(layout: FieldLayout, tab: FieldSurface | 'custom'): FieldLayout {
  const result = { ...layout }
  const keepCustom = tab !== 'custom'
  for (const surface of fieldSurfaces) {
    if (tab !== 'custom' && tab !== surface) continue
    const remaining = layout[surface]?.filter(({ id }) => id.startsWith('custom:') === keepCustom)
    if (remaining?.length) result[surface] = remaining
    else delete result[surface]
  }
  return result
}

export function normalizeGroupOrder(key: GroupKey, order: unknown): string[] {
  if (!Array.isArray(order)) return []
  const ids = new Set<string>()
  for (const id of order) {
    if (typeof id !== 'string') continue
    if (key === 'status' && (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))) continue
    if (id === id.trim()) ids.add(id)
  }
  return [...ids]
}

export function normalizeLayout(value: unknown): FieldLayout {
  const result: FieldLayout = {}
  if (!isRecord(value)) return result
  if (Array.isArray(value.hiddenFilterFields)) {
    const hidden = new Set<unknown>(value.hiddenFilterFields)
    const keys = Object.keys(builtInFilterFields).filter(isBuiltInFilterKey).filter(key => hidden.has(key))
    if (keys.length) result.hiddenFilterFields = keys
  }
  for (const surface of fieldSurfaces) {
    const entries = value[surface]
    if (!Array.isArray(entries)) continue
    const unique = new Map<string, FieldPreference>()
    for (const entry of entries) {
      const { id, visible } = record(entry)
      if (typeof id === 'string' && typeof visible === 'boolean') unique.set(id, { id, visible })
    }
    result[surface] = [...unique.values()]
  }
  const colors = value.priorityColors
  if (Array.isArray(colors)) {
    const unique = new Map<string, string>()
    for (const entry of colors) {
      const { value: priority, color } = record(entry)
      if (typeof priority !== 'string' || typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)) continue
      const level = priorityKey(priority)
      if (level) unique.set(level, color.toLowerCase())
    }
    if (unique.size) result.priorityColors = Array.from(unique, ([value, color]) => ({ value, color }))
  }
  const stored = { status: value.statusGroupOrder, ...record(value.groupOrders) }
  const groupOrders: NonNullable<FieldLayout['groupOrders']> = {}
  for (const [key, order] of Object.entries(stored)) {
    if (!isGroupKey(key)) continue
    const ids = normalizeGroupOrder(key, order)
    if (ids.length) groupOrders[key] = ids
  }
  if (Object.keys(groupOrders).length) result.groupOrders = groupOrders
  const defaultStatusGroupOrder = normalizeGroupOrder('status', value.defaultStatusGroupOrder)
  if (defaultStatusGroupOrder.length) result.defaultStatusGroupOrder = defaultStatusGroupOrder
  return result
}
