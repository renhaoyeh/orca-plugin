import { isRecord, type RecordValue } from './json'
import type { Filters } from './panel-state'
import type { IssueView } from './protocol'
import { groupFields } from './search-panel'

function plain(value: unknown): value is RecordValue {
  if (!isRecord(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const id = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))
const positive = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const list = (check: (item: unknown) => boolean) => (value: unknown) =>
  Array.isArray(value) && value.length > 0 && Array.from(value).every(check)
const ids = list(positive)
const strings = list(item => typeof item === 'string' && !!item.trim())
const date = (value: unknown) => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value

function customFields(value: unknown) {
  if (!Array.isArray(value) || !value.length) return false
  const seen = new Set<string>()
  for (const field of value) {
    if (!plain(field) || Reflect.ownKeys(field).length !== 2 || !id(field.id) || seen.has(field.id) || !strings(field.values)) return false
    seen.add(field.id)
  }
  return true
}

const validators = {
  scope: value => value === 'all' || value === 'open' || value === 'resolved',
  statusIds: ids, severityIds: ids, priorityIds: ids, resolutionIds: ids,
  reporterIds: list(item => item === -1 || positive(item)),
  handlerIds: list(item => item === -2 || item === -1 || positive(item)),
  categories: strings, versions: strings, targetVersions: strings, fixedVersions: strings,
  createdFrom: date, createdTo: date, updatedFrom: date, updatedTo: date,
  customFields, savedFilterId: id, customSortId: id,
  sort: value => typeof value === 'string' && ['id', 'last_updated', 'date_submitted', 'priority', 'severity', 'status'].includes(value),
  direction: value => value === 'ASC' || value === 'DESC',
  groupBy: value => typeof value === 'string' && (Object.hasOwn(groupFields, value) || (value.startsWith('custom:') && id(value.slice(7)))),
} satisfies Record<keyof Filters, (value: unknown) => boolean>
const checks = new Map(Object.entries(validators))

function isFilters(value: unknown): value is Filters {
  return plain(value) && Reflect.ownKeys(value).every(key => typeof key === 'string' && checks.get(key)?.(value[key]))
}

export function readView(value: unknown): IssueView | undefined {
  if (!plain(value) || !Reflect.ownKeys(value).every(key => key === 'filters' || key === 'query' || key === 'collapsedSections')) return
  const { filters, query } = value
  if (!isFilters(filters) || typeof query !== 'string') return
  if (filters.savedFilterId && (query || Reflect.ownKeys(filters).length !== 1)) return
  if (filters.statusIds && filters.scope && filters.scope !== 'all') return
  if (filters.sort && filters.customSortId) return
  if (filters.direction && !filters.sort && !filters.customSortId) return
  if (filters.createdFrom && filters.createdTo && filters.createdFrom > filters.createdTo) return
  if (filters.updatedFrom && filters.updatedTo && filters.updatedFrom > filters.updatedTo) return
  if (!Object.hasOwn(value, 'collapsedSections')) return { filters, query }
  const { collapsedSections } = value
  if (!Array.isArray(collapsedSections)) return
  const sections = Array.from(collapsedSections)
  if (!sections.every((section: unknown): section is string => typeof section === 'string' && !!section.trim())) return
  return { filters, query, collapsedSections: sections }
}
