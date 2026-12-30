import { isRecord, record, type RecordValue } from './json.ts'
import type { Issue, Page } from './protocol.ts'
import { requestCache } from './request-cache.ts'
import { historicalUsers } from './historical-users.ts'
import { parseConfig, parseProjects } from './schema.ts'
import type { Option, SearchCatalog, SearchQuery, UserOption } from './search-types.ts'
import { issueUrl } from './source.ts'
import { client, type Connection, type Fetch } from './transport.ts'

async function loadSoap(config: Connection, request: Fetch) {
  const { createSoapSearch } = await import('../mcp/search-soap.ts')
  return createSoapSearch(config, request)
}
type Soap = Awaited<ReturnType<typeof loadSoap>>
const validId = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))
const positive = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const text = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : ''
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const strings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim())
const ids = (value: unknown) => Array.isArray(value) && value.every(positive)
const oneOf = (...choices: string[]) => (value: unknown) => typeof value === 'string' && choices.includes(value)
const date = (value: unknown) => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value

const validators = {
  search: value => typeof value === 'string',
  scope: oneOf('open', 'resolved', 'all'),
  statusIds: ids, severityIds: ids, priorityIds: ids, resolutionIds: ids,
  reporterIds: value => Array.isArray(value) && value.every(id => id === -1 || positive(id)),
  handlerIds: value => Array.isArray(value) && value.every(id => id === -1 || id === -2 || positive(id)),
  categories: strings, versions: strings, targetVersions: strings, fixedVersions: strings,
  createdFrom: date, createdTo: date, updatedFrom: date, updatedTo: date,
  customFields: value => Array.isArray(value) && value.every(item => isRecord(item) && validId(item.id) &&
    Array.isArray(item.values) && item.values.length && strings(item.values)) && new Set(value.map(item => item.id)).size === value.length,
  sort: oneOf('id', 'last_updated', 'date_submitted', 'priority', 'severity', 'status'),
  direction: oneOf('ASC', 'DESC'),
  savedFilterId: validId,
  full: value => typeof value === 'boolean',
} satisfies Record<keyof SearchQuery, (value: unknown) => boolean>
const checks = new Map(Object.entries(validators))

function validate(project: string, query: SearchQuery) {
  if (!validId(project)) throw Error('Invalid MantisBT project ID.')
  if (!isRecord(query)) throw Error('Invalid MantisBT search query.')
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue
    if (!checks.get(key)?.(value)) throw Error('Invalid MantisBT search field: ' + key)
    if (query.savedFilterId && key !== 'savedFilterId' && key !== 'full') throw Error('A saved filter cannot be combined with other search options.')
  }
  if (query.direction && !query.sort) throw Error('Invalid sort direction without a sort field.')
  if (query.statusIds?.length && query.scope && query.scope !== 'all') throw Error('Invalid scope with explicit statuses.')
  if ((query.createdFrom && query.createdTo && query.createdFrom > query.createdTo) ||
      (query.updatedFrom && query.updatedTo && query.updatedFrom > query.updatedTo)) throw Error('Invalid MantisBT date range.')
}

function enumOptions(value: unknown) {
  const entries = typeof value === 'string' ? value.split(',') : list(value)
  return entries.map(entry => {
    const match = typeof entry === 'string' && /^\s*(\d+)\s*:(.+)$/.exec(entry)
    const id = match ? match[1] : text(record(entry).id)
    const rawName = (match ? match[2] : text(record(entry).name)).trim()
    const name = text(record(entry).label).trim() || rawName
    if (!validId(id) || !name) throw Error('Invalid MantisBT enumeration.')
    return { id, name, rawName }
  })
}

function options(value: unknown): Option[] {
  return enumOptions(value).map(({ id, name }) => ({ id, name }))
}

function projectData(body: unknown, project: string) {
  const data = record(body)
  const raw = record(list(data.projects).find(item => text(record(item).id) === project) ?? data.project)
  const item = parseProjects({ project: raw }).project
  if (!item || String(item.id) !== project) throw Error('MantisBT project not found.')
  const categories = list(raw.categories).map(value => text(record(value).name) || text(value)).filter(Boolean)
  const versions = list(raw.versions).map(value => text(record(value).version) || text(record(value).name) || text(value)).filter(Boolean)
  const customFields = (item.custom_fields ?? []).flatMap(field => {
    const id = text(field.field?.id ?? field.id)
    const name = field.field?.name || field.name || 'Custom field'
    const possible = field.possible_values ?? field.field?.possible_values
    const choices = (typeof possible === 'string' ? possible.split('|') : possible ?? []).map(choice => choice.trim()).filter(Boolean)
    return validId(id) ? [{ id, name, type: field.type || 'text', choices }] : []
  })
  return { projectName: item.name ?? '', categories, versions, customFields }
}

const ref = (value: unknown) => text(record(value).id) || text(value)
const name = (value: unknown) => text(record(value).real_name) || text(record(value).label) || text(record(value).name)
const label = (value: unknown, choices: Option[]) => {
  const id = ref(value)
  return choices.find(choice => choice.id === id)?.name || name(value) || id
}
type StatusPolicy = Pick<SearchCatalog, 'statuses' | 'resolvedThreshold'> & { statusColors: Map<number, string> }
type Metadata = Omit<SearchCatalog, 'filters' | 'users'> & StatusPolicy & { projectName: string }

function fieldValue(value: unknown, type: string) {
  const display = Array.isArray(value) ? value.join(', ') : text(value)
  if (type !== 'date' || !/^\d+$/.test(display)) return display
  const date = new Date(Number(display) * 1000)
  if (!Number.isFinite(date.getTime())) return display
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

function normalize(config: Connection, row: RecordValue, meta: Metadata): Issue {
  const id = text(row.id)
  const statusId = Number(ref(row.status))
  if (!positive(statusId)) throw Error('Invalid MantisBT issue status.')
  const status = label(row.status, meta.statuses)
  const handler = ref(row.handler)
  const due = text(row.due_date)
  const relationships = list(row.relationships).map(record)
  const parent = relationships.find(item => name(item.type) === 'child-of')
  const parentId = text(parent?.target_id)
  return {
    id, title: text(row.summary) || 'Issue #' + id, url: issueUrl(config, id),
    status, statusId, statusName: name(row.status) || status,
    statusColor: text(record(row.status).color) || meta.statusColors.get(statusId) || '',
    completed: statusId >= meta.resolvedThreshold,
    projectName: name(row.project) || meta.projectName,
    assignee: handler === '0' ? '' : name(row.handler) || label(row.handler, meta.reporters),
    ...(validId(handler) ? { assigneeId: handler } : {}),
    reporter: name(row.reporter) || label(row.reporter, meta.reporters),
    category: name(row.category) || text(row.category),
    version: text(row.version), targetVersion: text(row.target_version), fixedVersion: text(row.fixed_in_version),
    priority: label(row.priority, meta.priorities), priorityId: Number(ref(row.priority)) || 0,
    severity: label(row.severity, meta.severities), resolution: label(row.resolution, meta.resolutions),
    reproducibility: name(row.reproducibility) || text(row.reproducibility),
    viewStatus: name(row.view_state) || text(row.view_state),
    createdAt: text(row.date_submitted), updatedAt: text(row.last_updated),
    due: due.startsWith('1970-01-01') ? '' : due.slice(0, 10),
    noteCount: Array.isArray(row.notes) ? row.notes.length : Number(row.notes_count) || 0,
    attachmentCount: Array.isArray(row.attachments) ? row.attachments.length : Number(row.attachments_count) || 0,
    tags: list(row.tags).map(tag => name(tag) || text(tag)).filter(Boolean),
    subtasks: relationships.filter(item => name(item.type) === 'parent-of').length,
    parent: validId(parentId) ? { id: parentId, title: 'Issue #' + parentId } : null,
    customFields: list(row.custom_fields).map(record).map(entry => {
      const id = ref(entry.field)
      const definition = meta.customFields.find(field => field.id === id)
      const type = definition?.type || 'text'
      return { id, name: name(entry.field) || definition?.name || 'Custom field', type, displayValue: fieldValue(entry.value, type) }
    }),
  }
}

// Mantis 2.18 can treat "0" and separator-only choices as unrestricted.
// Keep other predicates on the server and check these against the actual values.
function splitFilters(input: SearchQuery) {
  const fields = input.customFields ?? []
  const local = fields.filter(field => field.values.some(value => value === '0' || /^=+$/.test(value)))
  if (!local.length) return { query: input, matches: undefined }
  const query = { ...input, customFields: fields.filter(field => !local.includes(field)) }
  function matches(row: RecordValue) {
    const entries = list(row.custom_fields).map(record)
    return local.every(({ id, values }) => entries.some(entry => {
      if (ref(entry.field) !== id) return false
      const actual = Array.isArray(entry.value) ? entry.value : [entry.value]
      return actual.some(value => values.includes(text(value)))
    }))
  }
  return { query, matches }
}

export function createSearch(config: Connection, request: Fetch, backend?: Soap) {
  const rest = client(config, request)
  const historical = historicalUsers(rest.read)
  let pending: Promise<Soap> | undefined
  async function soap() {
    if (backend) return backend
    return pending ??= loadSoap(config, request)
  }

  const policies = requestCache<StatusPolicy>()
  const metadata = requestCache<Metadata>()
  const catalogs = requestCache<SearchCatalog>()
  const filters = requestCache<Option[]>()
  const users = requestCache<UserOption[]>()
  const previousPages = requestCache<Set<string>>(60_000)

  async function setting(project: string, option: string) {
    const body = parseConfig(await rest.read('/config', { option, project_id: project }))
    return body.configs?.find(entry => entry.option === option)?.value
  }

  async function threshold(project: string, option: string) {
    const value = Number(await setting(project, option))
    if (!positive(value)) throw Error('Invalid MantisBT setting: ' + option)
    return value
  }

  function policy(project: string) {
    return policies.load(project, async () => {
      const [entries, resolvedThreshold, colors] = await Promise.all([
        setting(project, 'status_enum_string').then(enumOptions), threshold(project, 'bug_resolved_status_threshold'),
        setting(project, 'status_colors').catch(() => undefined).then(record),
      ])
      const statuses = entries.map(({ id, name }) => ({ id, name }))
      if (!statuses.length || new Set(statuses.map(item => item.id)).size !== statuses.length) throw Error('Invalid MantisBT status list.')
      const statusColors = new Map<number, string>()
      for (const { id, rawName } of entries) {
        const color = text(colors[rawName]).trim()
        if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color)) statusColors.set(Number(id), color)
      }
      return { statuses, resolvedThreshold, statusColors }
    })
  }

  function accounts(project: string, access: number) {
    return users.load(project + '/' + access, async () => {
      const entries = await (await soap()).users(project, access)
      return entries.map(user => ({ id: user.id, name: user.real_name || user.name, login: user.name }))
    })
  }

  function details(project: string) {
    return metadata.load(project, async () => {
      const [status, data, severities, priorities, resolutions, reporters] = await Promise.all([
        policy(project), rest.read('/projects/' + project).then(body => projectData(body, project)),
        setting(project, 'severity_enum_string').then(options), setting(project, 'priority_enum_string').then(options),
        setting(project, 'resolution_enum_string').then(options), accounts(project, 10),
      ])
      return { ...status, ...data, severities, priorities, resolutions, reporters }
    })
  }

  async function savedFilters(project: string) {
    if (!validId(project)) throw Error('Invalid MantisBT project ID.')
    return filters.load(project, async () => (await soap()).filters(project))
  }

  async function searchCatalog(project: string): Promise<SearchCatalog> {
    if (!validId(project)) throw Error('Invalid MantisBT project ID.')
    return catalogs.load(project, async () => {
      const [{ projectName, statusColors, ...data }, handlers, saved] = await Promise.all([
        details(project), threshold(project, 'handle_bug_threshold').then(access => accounts(project, access)), savedFilters(project),
      ])
      return { ...data, users: handlers, filters: saved }
    })
  }

  async function resolve(project: string, query: SearchQuery) {
    validate(project, query)
    if (query.savedFilterId) {
      if (!(await savedFilters(project)).some(filter => filter.id === query.savedFilterId)) {
        throw Error('Saved filter not found in this project.')
      }
      return query
    }
    const resolved = { ...query }
    if (query.customFields?.length) {
      const { customFields } = await details(project)
      resolved.customFields = query.customFields.map(field => {
        const definition = customFields.find(item => item.id === field.id)
        if (!definition) throw Error('Custom field not found in this project.')
        if (definition.type !== 'date') return field
        const [day] = field.values
        if (field.values.length !== 1 || !date(day)) throw Error('Use one YYYY-MM-DD value for a custom date field.')
        // Mantis 2.18 CUSTOM_FIELD_DATE_ON takes inclusive local-day Unix timestamps.
        const start = new Date(day + 'T00:00:00')
        const end = new Date(start)
        end.setDate(start.getDate() + 1)
        return { id: field.id, values: ['5', String(start.getTime() / 1000), String(end.getTime() / 1000 - 1)] }
      })
    }
    const scope = query.scope ?? (query.statusIds?.length ? 'all' : 'open')
    if (scope !== 'all') {
      const { statuses, resolvedThreshold } = await policy(project)
      resolved.statusIds = statuses.map(item => Number(item.id)).filter(id =>
        scope === 'open' ? id < resolvedThreshold : id >= resolvedThreshold)
      // An empty SOAP status list means all statuses.
      if (!resolved.statusIds.length) return null
    }
    if (query.handlerIds?.includes(-1) || query.reporterIds?.includes(-1)) {
      const me = await (await soap()).me()
      const resolveSelf = (ids: number[]) => [...new Set(ids.map(id => id === -1 ? Number(me.id) : id))]
      if (query.handlerIds) resolved.handlerIds = resolveSelf(query.handlerIds)
      if (query.reporterIds) resolved.reporterIds = resolveSelf(query.reporterIds)
    }
    return resolved
  }

  async function searchIssues(project: string, cursor: string | null, input: SearchQuery): Promise<Page<Issue>> {
    if (cursor !== null && (!validId(cursor) || Number(cursor) > 2_147_483_647)) throw Error('Invalid issues cursor.')
    const resolved = await resolve(project, input)
    if (!resolved) return { items: [], next: null }
    const { query, matches } = splitFilters(resolved)
    const page = Number(cursor ?? 1), size = 50
    const service = await soap()
    const kind = query.full || matches ? 'full' : 'headers'
    const key = (n: number) => JSON.stringify([project, query, n])
    const read = (n: number) => service.rows(project, query, n, size, kind)
    // Mantis 2.18 clamps out-of-range page numbers to the last page, even if it was full.
    const [rows, previous, meta] = await Promise.all([
      read(page),
      page === 1 ? new Set<string>() : previousPages.load(key(page - 1), async () => new Set((await read(page - 1)).map(row => text(row.id)))),
      details(project),
    ])
    const seen = new Set<string>()
    const labels = { ...meta, reporters: await historical(project, rows, meta.reporters) }
    const items: Issue[] = []
    for (const row of rows) {
      const id = text(row.id)
      if (seen.has(id)) continue
      seen.add(id)
      if (!previous.has(id) && ref(row.project) === project && (!matches || matches(row))) items.push(normalize(config, row, labels))
    }
    previousPages.forget(key(page))
    await previousPages.load(key(page), async () => seen)
    const more = rows.length === size && [...seen].some(id => !previous.has(id))
    return { items, next: more ? String(page + 1) : null }
  }

  async function countIssues(project: string, input: SearchQuery) {
    const resolved = await resolve(project, input)
    if (!resolved) return 0
    const { query, matches } = splitFilters(resolved)
    const service = await soap()
    // 2.18 advanced searches with an explicit project exclude children. Saved filters
    // can include subprojects, so only count their headers after checking membership.
    const kind = matches ? 'full' : query.savedFilterId ? 'headers' : 'ids'
    const size = matches ? 50 : 500
    const seen = new Set<string>()
    let count = 0
    for (let page = 1; ; page++) {
      const start = seen.size
      const rows = await service.rows(project, query, page, size, kind)
      for (const row of rows) {
        const id = text(row.id)
        if (seen.has(id)) continue
        seen.add(id)
        if (matches && !matches(row)) continue
        if (row.project === undefined ? kind === 'ids' : ref(row.project) === project) count++
      }
      if (rows.length < size || seen.size === start) return count
    }
  }

  return { searchIssues, searchCatalog, countIssues, savedFilters }
}
