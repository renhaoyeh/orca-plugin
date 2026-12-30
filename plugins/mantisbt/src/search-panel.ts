import { fieldOptions, pmPriorityOrder } from './fields'
import type { FieldOption, FieldLayout } from './protocol'
import { builtInFilterFields, groupFields, isBuiltInFilterKey } from './protocol'
export { groupFields } from './protocol'
import type { Option, SearchCatalog, UserOption } from './search-types'
import type { Filters } from './panel-state'

export const dates = {
  createdFrom: 'Created from', createdTo: 'Created through', updatedFrom: 'Updated from', updatedTo: 'Updated through',
} as const

const sorts = {
  last_updated: true, date_submitted: true, id: true, priority: true, severity: true, status: true,
} satisfies Record<NonNullable<Filters['sort']>, true>

export function displayChoices(custom: FieldOption[], layout: FieldLayout, t: (key: string) => string) {
  const group: { key: string; label: string }[] = []
  const sort: typeof group = []
  for (const { id, name, visible } of fieldOptions('list', custom, layout.list)) {
    if (!visible) continue
    if (id.startsWith('custom:')) {
      if (/^For (PM|RD|QA)$/i.test(name.trim())) continue
      const choice = { key: id, label: pmPriorityOrder(name) ? 'PM Priority' : name }
      group.push(choice)
      sort.push(choice)
    } else {
      if (Object.hasOwn(groupFields, id)) group.push({ key: id, label: t(name) })
      const key = id === 'updatedAt' ? 'last_updated' : id === 'createdAt' ? 'date_submitted' : id
      if (isSort(key)) sort.push({ key, label: t(name) })
    }
  }
  return { group, sort }
}

export function withoutSort(filters: Filters): Filters {
  const { sort, customSortId, direction, ...rest } = filters
  return rest
}

export function cycleSort(filters: Filters, key: string): Filters {
  const next = withoutSort(filters)
  const custom = key.startsWith('custom:')
  const first = custom ? 'ASC' : 'DESC'
  const active = custom ? filters.customSortId === key.slice(7) : filters.sort === key
  if (active && filters.direction !== first) return next
  if (custom) next.customSortId = key.slice(7)
  else if (isSort(key)) next.sort = key
  else return next
  next.direction = active ? (first === 'ASC' ? 'DESC' : 'ASC') : first
  return next
}

function isSort(value: string): value is keyof typeof sorts {
  return Object.hasOwn(sorts, value)
}

type NumericKey = 'statusIds' | 'handlerIds' | 'reporterIds' | 'priorityIds' | 'severityIds' | 'resolutionIds'
type TextKey = 'categories' | 'versions' | 'targetVersions' | 'fixedVersions'

export function searchFields(catalog: SearchCatalog, filters: Filters, t: (key: string) => string) {
  function numeric(key: NumericKey, options: Option[]) {
    return {
      key, label: t(builtInFilterFields[key]), options, selected: filters[key]?.map(String) ?? [],
      change(values: string[]) {
        const next = { ...filters }
        if (values.length) next[key] = values.map(Number)
        else delete next[key]
        if (key === 'statusIds') {
          if (values.length) delete next.scope
          else next.scope = 'all'
        }
        return next
      },
    }
  }
  function text(key: TextKey, options: string[]) {
    return {
      key, label: t(builtInFilterFields[key]), options: options.map(name => ({ id: name, name })), selected: filters[key] ?? [],
      change(values: string[]) {
        const next = { ...filters }
        if (values.length) next[key] = values
        else delete next[key]
        return next
      },
    }
  }
  const me = { id: '-1', name: t('Me') }
  const person = ({ id, name, login }: UserOption) => ({ id, name: login && login !== name ? `${name} (${login})` : name })
  return [
    numeric('statusIds', catalog.statuses),
    numeric('handlerIds', [me, { id: '-2', name: t('Unassigned') }, ...catalog.users.map(person)]),
    numeric('reporterIds', [me, ...catalog.reporters.map(person)]),
    text('categories', catalog.categories),
    numeric('priorityIds', catalog.priorities),
    numeric('severityIds', catalog.severities),
    numeric('resolutionIds', catalog.resolutions),
    text('versions', catalog.versions),
    text('targetVersions', catalog.versions),
    text('fixedVersions', catalog.versions),
    ...catalog.customFields.map(({ id, name, choices, type }) => ({
      key: `custom:${id}`, label: name, type, options: (type === 'date' ? [] : choices).map(name => ({ id: name, name })),
      selected: filters.customFields?.find(field => field.id === id)?.values ?? [],
      change(values: string[]) {
        const next = { ...filters }
        const fields = filters.customFields?.filter(field => field.id !== id) ?? []
        if (values.length) fields.push({ id, values })
        if (fields.length) next.customFields = fields
        else delete next.customFields
        return next
      },
    })),
  ]
}

export function filterGridFields(fields: ReturnType<typeof searchFields>, hidden?: FieldLayout['hiddenFilterFields']) {
  if (!hidden?.length) return fields
  return fields.filter(({ key }) => !isBuiltInFilterKey(key) || !hidden.includes(key))
}
