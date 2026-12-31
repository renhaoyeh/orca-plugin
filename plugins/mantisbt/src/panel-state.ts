import type { PluginRequestArgs, PluginRequestOutput, PluginRequests } from 'orca/host'
import type { ConnectionState, EditorIssue, FieldLayout, FieldOption, Project, Page, Issue, IssueDetail, SidebarIssue } from './protocol'
import { isStandardGroupKey, type GroupKey } from './protocol'
import type { SearchCatalog, SearchQuery } from './search-types'
import { pmPriorityRank } from './fields'
import { displayChoices, withoutSort } from './search-panel'

export type { GroupKey } from './protocol'

export function groupValue(issue: Issue, key: GroupKey) {
  if (isStandardGroupKey(key)) return issue[key]?.trim() ?? ''
  return issue.customFields?.find(field => field.id === key.slice(7))?.displayValue.trim() ?? ''
}

export type Filters = Omit<SearchQuery, 'search' | 'full'> & { customSortId?: string; groupBy?: GroupKey }

function sortCustom(issues: Issue[], id: string, descending: boolean) {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  const keyed = issues.map(issue => {
    const field = issue.customFields?.find(item => item.id === id)
    return { issue, value: field?.displayValue.trim() ?? '', type: field?.type, rank: field && pmPriorityRank(field.name, field.displayValue, descending) }
  })
  keyed.sort((a, b) => {
    if (!a.value || !b.value) return Number(!a.value) - Number(!b.value)
    if (a.rank !== undefined && b.rank !== undefined) return a.rank - b.rank
    const numeric = a.type === 'float' || a.type === 'numeric' || a.type === 'integer'
    const diff = numeric ? Number(a.value) - Number(b.value) : NaN
    const order = Number.isFinite(diff) ? diff : collator.compare(a.value, b.value)
    return descending ? -order : order
  })
  return keyed.map(item => item.issue)
}

type GroupOrderOption = { id: string; name: string }

function orderGroups<T extends { id: string }>(groups: T[], order?: string[]) {
  if (!order?.length) return
  const ranks = new Map(order.map((id, index) => [id, index]))
  groups.sort((a, b) => (ranks.get(a.id) ?? ranks.size) - (ranks.get(b.id) ?? ranks.size))
}

function arrange(rows: Issue[], filters: Filters, orders: { projectDefault?: string[]; override?: string[] }) {
  const { customSortId, direction, groupBy } = filters
  const ordered = customSortId ? sortCustom(rows, customSortId, direction === 'DESC') : rows
  const counts = new Map<string, number>()
  if (!groupBy) return { items: ordered, counts, groupOrderOptions: [] }
  const groups = new Map<string, Issue[]>()
  for (const issue of ordered) {
    const value = groupValue(issue, groupBy)
    const group = groups.get(value)
    if (group) group.push(issue)
    else groups.set(value, [issue])
  }
  for (const [value, group] of groups) counts.set(value, group.length)
  // Sort representatives so the order inside each group remains stable.
  const first = Array.from(groups.values(), group => group[0])
  const heads = groupBy.startsWith('custom:')
    ? sortCustom(first, groupBy.slice(7), groupBy === 'custom:' + customSortId && direction === 'DESC')
    : first.sort((a, b) => {
      const x = groupValue(a, groupBy), y = groupValue(b, groupBy)
      if (!x || !y) return Number(!x) - Number(!y)
      if (groupBy === filters.sort) return 0 // Preserve the server's group order.
      if (groupBy === 'status' && a.statusId && b.statusId) return a.statusId - b.statusId
      if (groupBy === 'priority' && a.priorityId && b.priorityId) return b.priorityId - a.priorityId
      return x.localeCompare(y, undefined, { numeric: true })
    })
  const keyed = heads.map(issue => {
    const value = groupValue(issue, groupBy)
    const id = groupBy === 'status' && issue.statusId ? String(issue.statusId) : value
    const name = groupBy === 'status' ? issue.section || issue.status || value : value
    return { id, name, value }
  })
  orderGroups(keyed, orders.projectDefault)
  const groupOrderOptions = keyed.map(({ id, name }) => ({ id, name }))
  orderGroups(keyed, orders.override)
  const items = keyed.flatMap(({ value }) => groups.get(value) ?? [])
  return { items, counts, groupOrderOptions }
}

function preset(tab: 'mine' | 'all'): Filters {
  return tab === 'mine' ? { scope: 'open', handlerIds: [-1] } : { scope: 'all' }
}

export function needsFullList(layout: FieldLayout) {
  // The default layout shows PM Priority and due dates, which SOAP headers omit.
  if (!layout.list) return true
  return layout.list.some(({ id, visible }) => visible &&
    (id.startsWith('custom:') || ['due', 'createdAt', 'reproducibility', 'tags', 'subtasks',
      'version', 'targetVersion', 'fixedVersion'].includes(id)))
}

type Request = <K extends keyof PluginRequests>(name: K, ...args: PluginRequestArgs<K>) => Promise<PluginRequestOutput<K>>

const batchSize = 50

function issueCache(project: string, query: SearchQuery) {
  return {
    project, query, rows: new Map<string, Issue>(), visited: new Set<string | null>(),
    cursor: null as string | null, ahead: new Map<string, Page<Issue>>(), ids: new Set<string>(),
    dense: !query.savedFilterId && !query.customFields?.length,
    sorted: undefined as ReturnType<typeof arrange> & { key: string } | undefined,
  }
}

export function createPanelState(request: Request, changed: () => void, { surface = 'sidebar', projectSearchChanged = changed, pageSize = 50 }: {
  surface?: 'sidebar' | 'editor'
  projectSearchChanged?: () => void
  pageSize?: number
} = {}) {
  const editor = surface === 'editor'
  const state = {
    config: null as ConnectionState | null, settings: false, busy: false, problem: '', status: '',
    server: '', token: '', projects: [] as Project[], project: null as Project | null, picker: false, projectQuery: '',
    projectLoading: false, projectProblem: '',
    issues: [] as Issue[], next: null as string | null, query: '', tab: 'mine' as 'mine' | 'all',
    detailId: '', detail: null as IssueDetail | null, detailLoading: false, children: [] as Issue[],
    history: [] as { detail: IssueDetail; children: Issue[] }[],
    groupCounts: new Map<string, number>(),
    groupOrderOptions: [] as GroupOrderOption[],
    collapsedSections: new Set<string>(),
    filters: preset('mine'), filtersOpen: editor, catalog: null as SearchCatalog | null, catalogProblem: '',
    listLoading: false, listProblem: '', sortProgress: 0,
    page: 1, pageSize,
    total: null as number | null, counting: false, countProblem: '',
    fieldEditor: false, fieldLayout: {} as FieldLayout, fieldCatalog: null as FieldOption[] | null,
  }
  let listVersion = 0
  let catalogVersion = 0
  let cache: ReturnType<typeof issueCache> | undefined
  let target = { page: 1, size: pageSize }
  let issueTimer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let workspace: string | null | undefined
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let projectSearchVersion = 0
  let workspaceChanged = false
  let pendingSidebarIssue: SidebarIssue | undefined
  let connectionChanged = false

  function patch(values: Partial<typeof state>, notify = changed) {
    Object.assign(state, values)
    notify()
  }

  async function run(action: (current: () => boolean) => Promise<void>) {
    if (state.busy) return
    const active = ++generation
    const current = () => active === generation
    patch({ busy: true, problem: '' })
    try {
      await action(current)
    } catch (error) {
      if (current()) patch({ problem: error instanceof Error ? error.message : String(error) })
    } finally {
      if (current()) {
        patch({ busy: false })
        const issue = pendingSidebarIssue
        pendingSidebarIssue = undefined
        if (workspaceChanged && !state.settings) await reload()
        else if (issue) await followSidebarIssue(issue)
      }
    }
  }

  function cancelProjectSearch() {
    clearTimeout(searchTimer)
    return ++projectSearchVersion
  }

  function searchProjects(query: string, immediate = false) {
    if (!state.picker) return
    const version = cancelProjectSearch()
    patch({ projectQuery: query, projects: [], projectLoading: true, projectProblem: '' }, projectSearchChanged)
    const search = async () => {
      try {
        const page = await request('projects.list', { cursor: null, query })
        if (version === projectSearchVersion) patch({ projects: page.items, projectLoading: false }, projectSearchChanged)
      } catch (error) {
        if (version === projectSearchVersion) {
          patch({ projectLoading: false, projectProblem: error instanceof Error ? error.message : String(error) }, projectSearchChanged)
        }
      }
    }
    if (immediate) return search()
    searchTimer = setTimeout(search, 350)
  }

  function closeProjectPicker() {
    if (!state.picker) return
    cancelProjectSearch()
    patch({ picker: false, projectLoading: false, projectProblem: '' })
  }

  function clearList() {
    clearTimeout(issueTimer)
    listVersion++
    cache = undefined
    patch({
      issues: [], groupOrderOptions: [], page: 1, next: null, total: null, counting: false, countProblem: '',
      listLoading: false, listProblem: '', sortProgress: 0,
    })
  }

  function resetSearch(tab = state.tab) {
    clearList()
    catalogVersion++
    catalogPending = false
    patch({
      tab, filters: preset(tab), query: '', filtersOpen: editor, catalog: null, catalogProblem: '',
      collapsedSections: new Set(),
    })
  }

  let catalogPending = false
  async function loadCatalog() {
    const project = state.project?.id
    if (!project || catalogPending) return
    const version = ++catalogVersion
    catalogPending = true
    patch({ catalogProblem: '' })
    try {
      const catalog = await request('issues.catalog', { project })
      if (version === catalogVersion) patch({ catalog })
    } catch (error) {
      if (version === catalogVersion) patch({ catalogProblem: error instanceof Error ? error.message : String(error) })
    } finally {
      if (version === catalogVersion) catalogPending = false
    }
  }

  function currentQuery() {
    const { customSortId, groupBy, ...query } = state.filters
    const result: SearchQuery = query
    if (state.query.trim()) result.search = state.query.trim()
    if (customSortId) delete result.direction
    if (customSortId || groupBy || needsFullList(state.fieldLayout)) result.full = true
    return result
  }

  async function countMatches() {
    const list = cache
    if (!list?.cursor || state.counting || state.total !== null) return
    patch({ counting: true, countProblem: '' })
    try {
      const total = await request('issues.count', { project: list.project, query: list.query })
      if (cache !== list || !list.cursor) return
      const matches = Math.max(total, list.rows.size)
      patch({ total: matches, counting: false, next: matches <= state.page * state.pageSize ? null : state.next })
    } catch (error) {
      if (cache === list && list.cursor) patch({ counting: false, countProblem: error instanceof Error ? error.message : String(error) })
    }
  }

  function loadIssues(page = 1) {
    clearList()
    if (!state.project) return
    cache = issueCache(state.project.id, currentQuery())
    return navigate(page)
  }

  async function navigate(destination: number, size = state.pageSize) {
    const list = cache
    if (!list) return
    if (state.total !== null) destination = Math.min(destination, Math.max(1, Math.ceil(state.total / size)))
    const version = ++listVersion
    target = { page: destination, size }
    const { project, query, rows, visited, ahead, ids } = list
    const end = destination * size
    const start = end - size
    const { customSortId, direction, groupBy } = state.filters
    const collect = customSortId || groupBy
    patch({ listLoading: true, listProblem: '', sortProgress: rows.size })

    const read = async (cursor: string | null) => {
      const saved = cursor && ahead.get(cursor)
      if (saved) return saved
      const batch = await request('issues.search', { project, cursor, query })
      if (version !== listVersion) return
      if (batch.next && (batch.next === cursor || visited.has(batch.next))) throw Error('MantisBT returned a repeated page. Try refreshing.')
      if (batch.next && batch.items.length !== batchSize) list.dense = false
      for (const issue of batch.items) {
        if (ids.has(issue.id)) list.dense = false
        ids.add(issue.id)
      }
      if (cursor) ahead.set(cursor, batch)
      return batch
    }

    try {
      // Only unfiltered, full SOAP batches have a predictable offset.
      const total = state.total
      if (!collect && list.dense && list.cursor && total !== null && start < total && start >= rows.size + batchSize) {
        const items: Issue[] = []
        const offset = Math.floor(start / batchSize) * batchSize
        for (let pos = offset; pos < Math.min(end, total); pos += batchSize) {
          const batch = await read(String(pos / batchSize + 1))
          if (!batch || version !== listVersion) return
          if (batch.items.length !== Math.min(batchSize, total - pos) || (!batch.next && pos + batchSize < total)) list.dense = false
          if (!list.dense) break
          items.push(...batch.items)
        }
        if (list.dense) {
          patch({ page: destination, pageSize: size, issues: items.slice(start - offset, end - offset),
            next: end < total ? String(destination + 1) : null })
          return
        }
      }

      // Mantis 2.18 can silently ignore custom ordering. Sort all matches before slicing.
      while ((!visited.size || list.cursor) && (collect || rows.size < end)) {
        const cursor = list.cursor
        const batch = await read(cursor)
        if (!batch || version !== listVersion) return
        visited.add(cursor)
        if (cursor) ahead.delete(cursor)
        for (const issue of batch.items) rows.set(issue.id, issue)
        list.cursor = batch.next
        if (collect) patch({ sortProgress: rows.size })
      }
      const page = Math.min(destination, Math.max(1, Math.ceil(rows.size / size)))
      const last = page * size
      const groupOrder = groupBy ? state.fieldLayout.groupOrders?.[groupBy] : undefined
      const defaultGroupOrder = groupBy === 'status' ? state.fieldLayout.defaultStatusGroupOrder : undefined
      const key = JSON.stringify([customSortId, direction, groupBy, defaultGroupOrder, groupOrder])
      if (collect && list.sorted?.key !== key) {
        list.sorted = { key, ...arrange([...rows.values()], state.filters, { projectDefault: defaultGroupOrder, override: groupOrder }) }
      }
      const arranged = collect ? list.sorted : undefined
      const issues = arranged?.items ?? [...rows.values()]
      const next = rows.size > last ? String(page + 1) : list.cursor
      patch({
        page, pageSize: size, groupCounts: arranged?.counts ?? new Map(), issues: issues.slice(last - size, last),
        groupOrderOptions: arranged?.groupOrderOptions ?? [],
        next: state.total !== null && state.total <= last && rows.size <= last ? null : next,
        ...(!list.cursor ? { total: rows.size, counting: false, countProblem: '' } : {}),
      })
      if (page === 1 && !state.countProblem) void countMatches()
    } catch (error) {
      if (version === listVersion) patch({ listProblem: error instanceof Error ? error.message : String(error) })
    } finally {
      if (version === listVersion) patch({ listLoading: false })
    }
  }

  function rememberView() {
    const context = selectionContext()
    if (!editor || !context) return
    const { tab, filters, query, collapsedSections } = state
    void request('view.remember', { ...context, tab, view: { filters, query, collapsedSections: [...collapsedSections] } })
      .catch(error => console.warn('Could not save MantisBT view', error))
  }

  async function restoreView(tab: typeof state.tab, current: () => boolean) {
    const context = selectionContext()
    if (!editor || !context) return
    const { filters, query } = state
    const view = await request('view.read', { ...context, tab }).catch(error => {
      console.warn('Could not restore MantisBT view', error)
      return null
    })
    if (!current() || filters !== state.filters || query !== state.query) return
    patch({ tab, filters: view?.filters ?? preset(tab), query: view?.query ?? query, collapsedSections: new Set(view?.collapsedSections) })
  }

  function setQuery(query: string, defer = false) {
    if (state.filters.savedFilterId) return
    patch({ query })
    rememberView()
    if (!defer) return loadIssues()
    clearList()
    patch({ listLoading: true })
    issueTimer = setTimeout(() => void loadIssues(), 350)
  }

  function applyFilters(filters: Filters) {
    const wasCustom = state.filters.customSortId || state.filters.groupBy
    if (filters.savedFilterId) patch({ query: '', filters: { savedFilterId: filters.savedFilterId } })
    else patch({ filters })
    rememberView()
    if ((wasCustom || filters.customSortId || filters.groupBy) && cache && JSON.stringify(cache.query) === JSON.stringify(currentQuery())) {
      return navigate(1)
    }
    return loadIssues()
  }

  function fieldProject() {
    return state.project && state.config ? { project: state.project.id, url: state.config.url } : null
  }

  async function loadFieldLayout(current: () => boolean) {
    const input = fieldProject()
    if (!input) return
    const fieldLayout = await request('fields.read', input)
    if (current()) patch({ fieldLayout })
  }

  async function loadProject(current: () => boolean) {
    if (state.filtersOpen && !state.catalog && !catalogPending) void loadCatalog()
    await loadFieldLayout(current)
    if (current()) await loadIssues()
  }

  function selectionContext() {
    const scope = state.config?.scope
    return state.project && scope ? { scope, project: state.project.id } : null
  }

  // Null denotes a view that did not select or restore the shared issue. Legacy selections have no revision.
  let selectionRevision: string | null | undefined = null
  async function saveSelection(id: string | null, expectedId?: string) {
    const context = selectionContext()
    if (!context || (expectedId && selectionRevision === null)) return
    const expectedRevision = expectedId ? selectionRevision : undefined
    selectionRevision = id ? Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('') : null
    try {
      await request('issues.selection.save', {
        ...context, id,
        ...(selectionRevision ? { revision: selectionRevision } : {}),
        ...(expectedId ? { expectedId } : {}),
        ...(expectedRevision ? { expectedRevision } : {}),
      })
    }
    catch (error) {
      if (state.config?.scope === context.scope && state.project?.id === context.project && state.detailId === (id ?? '')) {
        patch({ problem: error instanceof Error ? error.message : String(error) })
      }
    }
  }

  async function restoreProject(current: () => boolean, issueId?: string) {
    const context = selectionContext()
    if (editor && !issueId) await restoreView(state.tab, current)
    const selection = !editor && context ? await request('issues.selection.read', context) : { id: null }
    if (!current()) return
    const id = issueId ?? selection.id
    selectionRevision = selection.id ? selection.revision : null
    if (!id) return loadProject(current)
    const results = await Promise.allSettled([loadSelectedIssue(current, id), loadFieldLayout(current)])
    if (!current()) return
    if (!state.detailId) await loadIssues()
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }

  async function loadSelectedIssue(current: () => boolean, id: string) {
    patch({ detailId: id })
    try {
      await loadDetail(current, id)
    } catch (error) {
      if (!current()) return
      if (!(error instanceof Error) || error.message !== 'This issue was resolved or deleted in MantisBT.') throw error
      patch({ detailId: '', problem: error.message })
      await saveSelection(null, id)
    }
  }

  function followSidebarIssue(issue: SidebarIssue) {
    const { workspaceId, scope, project } = issue
    if (editor || workspaceChanged || (workspace !== undefined && workspace !== workspaceId)) return
    if (state.busy) {
      pendingSidebarIssue = issue
      return
    }
    if (state.config?.workspaceId !== workspaceId) return
    if (state.config?.scope !== scope || state.project?.id !== project) return reload()
    return run(async current => {
      const selection = await request('issues.selection.read', { scope, project })
      if (!current() || !selection.id || pendingSidebarIssue || workspaceChanged) return
      selectionRevision = selection.revision
      if (state.detail?.id === selection.id && !state.settings && !state.fieldEditor) return
      closeProjectPicker()
      patch({ detail: null, children: [], history: [], settings: false, fieldEditor: false, token: '', status: '' })
      await loadSelectedIssue(current, selection.id)
      if (current() && !state.detailId && !cache && !state.listLoading) await loadProject(current)
    })
  }

  function openFields() {
    return run(async current => {
      const input = fieldProject()
      if (!input) return
      closeProjectPicker()
      patch({ fieldEditor: true })
      if (state.fieldCatalog) return
      const fieldCatalog = await request('fields.catalog', input)
      if (current()) patch({ fieldCatalog })
    })
  }

  function chooseProject() {
    patch({ picker: true })
    return searchProjects('', true)
  }

  function bindProject(project: Project) {
    if (state.busy) return
    if (state.project?.id === project.id) return closeProjectPicker()
    return run(async current => {
      const scope = state.config?.scope
      if (!scope) return
      const saved = await request('project.bind', { scope, id: project.id })
      if (!current()) return
      closeProjectPicker()
      const cleared = state.detailId ? saveSelection(null, state.detailId) : undefined
      resetSearch()
      patch({
        project: saved,
        detailId: '', detail: null, detailLoading: false, children: [], history: [], fieldLayout: {}, fieldCatalog: null,
      })
      await Promise.all([restoreProject(current), cleared])
    })
  }

  function selectTab(tab: typeof state.tab) {
    return run(async current => {
      if (state.tab === tab) return
      await request('view.save', { tab })
      if (!current()) return
      await restoreView(tab, current)
      if (!current()) return
      if (state.tab !== tab) patch({ tab, filters: preset(tab), collapsedSections: new Set() })
      await loadIssues()
    })
  }

  async function loadDetail(current: () => boolean, id: string, prefetched?: IssueDetail) {
    const source = state.config?.editorSource
    patch({ detailLoading: true })
    try {
      const detail = prefetched ?? await request('issues.detail', { id, project: state.project?.id, ...(source ? { source } : {}) })
      if (!current()) return
      patch({ detail })
      if (!detail.relationships && detail.subtasks) {
        const children = await request('issues.subtasks', { id, ...(source ? { source } : {}) })
        if (current()) patch({ children })
      }
    } finally {
      if (current()) patch({ detailLoading: false })
    }
  }

  function openTask(id: string, { fromList = false, fromLink = false } = {}) {
    if (id === state.detailId && state.detail) return
    return run(async current => {
      let prefetched: IssueDetail | undefined
      if (fromLink) {
        const project = state.project?.id
        const source = state.config?.editorSource
        prefetched = await request('issues.detail', { id, project, ...(source ? { source } : {}) })
        if (!current()) return
        if (!project || prefetched.projectId !== project) throw Error('The issue belongs to a different MantisBT project.')
      }
      closeProjectPicker()
      const { detail, children, history } = state
      patch({
        detailId: id, detail: null, children: [],
        history: fromList ? [] : detail ? [...history.slice(-29), { detail, children }] : history,
      })
      const saved = saveSelection(id)
      await loadDetail(current, id, prefetched)
      await saved
    })
  }

  async function back(toList = false) {
    const previousId = state.detailId
    const previous = toList ? undefined : state.history.at(-1)
    // Stop applying results from the task that just left the screen.
    generation++
    pendingSidebarIssue = undefined
    patch({
      busy: false, problem: '', history: toList ? [] : state.history.slice(0, -1),
      detailId: previous?.detail.id ?? '', detail: previous?.detail ?? null, detailLoading: false, children: previous?.children ?? [],
    })
    const saved = previousId ? saveSelection(previous?.detail.id ?? null, previousId) : undefined
    if (workspaceChanged) await reload()
    else if (previousId && !previous && state.project && !cache && !state.listLoading) await run(loadProject)
    await saved
  }

  async function saveToken() {
    const url = state.server.trim()
    const token = state.token
    if (!url || !token.trim()) return
    await run(async current => {
      const saved = await request('connection.save', { url, token })
      if (!current()) return
      resetSearch(saved.tab ?? 'mine')
      connectionChanged = true
      patch({
        config: saved, server: saved.url, token: '', status: 'Saved', project: saved.binding ?? null,
        detailId: '', detail: null, detailLoading: false, children: [], history: [], fieldEditor: false, fieldLayout: {}, fieldCatalog: null,
      })
      if (!state.settings) await loadConnection(current)
    })
  }

  function editToken(value: string) {
    patch({ token: value, status: '', problem: '' })
  }

  function editServer(server: string) {
    patch({ server, status: '', problem: '' })
  }

  function loadCurrent(current: () => boolean) {
    if (state.detailId) return loadDetail(current, state.detailId)
    if (!state.project) return state.picker ? searchProjects(state.projectQuery, true) : loadConnection(current)
    return loadProject(current)
  }

  async function loadConnection(current: () => boolean, issueId?: string) {
    if (state.project) return restoreProject(current, issueId)
    if (state.config?.scope) void chooseProject()
  }

  function reload(issue?: EditorIssue) {
    return run(async current => {
      workspaceChanged = false
      const requestedWorkspace = workspace
      const saved = await request('connection.read')
      if (!current()) return
      if (workspace !== requestedWorkspace && saved.workspaceId !== workspace) {
        workspaceChanged = true
        return
      }
      if (saved.workspaceId !== undefined) workspace = saved.workspaceId
      if (!issue && state.config?.scope === saved.scope && state.config?.configured === saved.configured
        && state.project?.id === saved.binding?.id && state.tab === (saved.tab ?? 'mine')) {
        patch({ config: saved })
        return
      }
      closeProjectPicker()
      resetSearch(saved.tab ?? 'mine')
      patch({
        config: saved, server: saved.url, settings: !saved.configured, token: '', status: '', project: saved.binding ?? null,
        detailId: '', detail: null, detailLoading: false, children: [], history: [],
        fieldEditor: false, fieldLayout: {}, fieldCatalog: null,
      })
      const issueId = issue && issue.source === saved.editorSource && issue.project === saved.binding?.id ? issue.id : undefined
      if (saved.configured) await loadConnection(current, issueId)
      if (issue && !issueId && current()) patch({ problem: 'The issue belongs to another MantisBT server or project.' })
    })
  }

  function onWorkspace(id: string | null) {
    if (workspace === id) return
    if (workspace !== undefined) workspaceChanged = true
    workspace = id
    if (!editor && !state.settings) {
      generation++
      pendingSidebarIssue = undefined
      selectionRevision = null
      resetSearch()
      closeProjectPicker()
      patch({ config: null, busy: false, project: null, detailId: '', detail: null, detailLoading: false, children: [], history: [] })
      return reload()
    }
    if (workspaceChanged && !state.settings) {
      closeProjectPicker()
      void reload()
    }
  }

  function toggleSettings() {
    if (!state.settings) {
      closeProjectPicker()
      patch({ settings: true, problem: '' })
      return
    }
    if (!state.config?.configured) return
    patch({ settings: false, server: state.config?.url ?? '', token: '', status: '', problem: '' })
    const reloadContent = connectionChanged
    connectionChanged = false
    if (workspaceChanged) return reload()
    if (reloadContent) return run(loadConnection)
    if (!state.project && state.config.scope) return chooseProject()
  }

  function disconnect() {
    return run(async current => {
      const saved = await request('connection.remove')
      if (!current()) return
      resetSearch(saved.tab ?? 'mine')
      patch({
        config: saved, server: saved.url, token: '', status: 'Token cleared', project: null,
        detailId: '', detail: null, detailLoading: false, children: [], history: [],
        fieldEditor: false, fieldLayout: {}, fieldCatalog: null,
      })
    })
  }

  return {
    state, reload, onWorkspace, chooseProject, closeProjectPicker, bindProject, searchProjects, selectTab, openTask, followSidebarIssue, back,
    toggleSettings, editServer, editToken, saveToken, disconnect,
    setQuery, applyFilters, loadCatalog, countMatches,
    toggleFilters() {
      patch({ filtersOpen: !state.filtersOpen })
      if (state.filtersOpen && !state.catalog && !catalogPending) return loadCatalog()
    },
    clearFilters() {
      patch({ query: '' })
      return applyFilters(preset(state.tab))
    },
    openFields,
    closeFields: () => patch({ fieldEditor: false, problem: '' }),
    saveGroupOrder: (groupBy: GroupKey, order: string[]) => run(async current => {
      const input = fieldProject()
      if (!input) return
      const fieldLayout = await request('fields.groupOrder.save', { ...input, groupBy, order })
      if (!current()) return
      patch({ fieldLayout })
      if (state.filters.groupBy === groupBy) await navigate(state.page, state.pageSize)
    }),
    saveFields: (layout: FieldLayout) => run(async current => {
      const input = fieldProject()
      if (!input) return
      const fieldLayout = await request('fields.save', { ...input, layout })
      if (!current()) return
      const reloadList = needsFullList(state.fieldLayout) !== needsFullList(fieldLayout)
      const choices = displayChoices(state.catalog?.customFields ?? state.fieldCatalog ?? [], fieldLayout, key => key)
      const { groupBy, customSortId, sort } = state.filters
      const order = customSortId ? 'custom:' + customSortId : sort
      const removeSort = order && !choices.sort.some(item => item.key === order)
      const removeGroup = groupBy && !choices.group.some(item => item.key === groupBy)
      patch({ fieldLayout, fieldEditor: false })
      if (removeSort || removeGroup) {
        const next = removeSort ? withoutSort(state.filters) : { ...state.filters }
        if (removeGroup) delete next.groupBy
        return applyFilters(next)
      }
      if (cache && reloadList) await loadIssues()
    }),
    toggleSection(section: string) {
      if (state.busy) return
      if (!state.collapsedSections.delete(section)) state.collapsedSections.add(section)
      rememberView()
      changed()
    },
    refresh: ({ includeList = false } = {}) => run(async current => {
      await request('data.refresh')
      if (!current()) return
      const refreshCatalog = state.filtersOpen || !!state.catalog
      catalogVersion++
      catalogPending = false
      patch({ fieldCatalog: null, catalogProblem: '' })
      if (refreshCatalog) void loadCatalog()
      const results = await Promise.allSettled([
        loadCurrent(current), includeList && state.detailId ? loadProject(current) : undefined,
        state.picker && state.project ? searchProjects(state.projectQuery, true) : undefined,
      ])
      for (const result of results) if (result.status === 'rejected') throw result.reason
    }),
    goToPage(page: number) {
      if (Number.isSafeInteger(page) && page > 0) return navigate(page)
    },
    setPageSize(size: number) {
      if (!Number.isSafeInteger(size) || size <= 0) return
      if (!cache) patch({ pageSize: size })
      else return navigate(1, size)
    },
    retry: () => navigate(target.page, target.size),
    reloadAfterChange: (entry: IssueDetail) => run(async current => {
      if (state.detail !== entry) return
      // Re-evaluate membership and ordering when a change moves an issue out of this view.
      const list = cache ? loadIssues(state.page) : undefined
      const results = await Promise.allSettled([loadDetail(current, entry.id), list])
      for (const result of results) if (result.status === 'rejected') throw result.reason
    }),
    dispose() {
      clearTimeout(issueTimer)
      listVersion++
      cache = undefined
      catalogVersion++
      cancelProjectSearch()
      pendingSidebarIssue = undefined
      state.server = state.config?.url ?? ''
      state.token = ''
      generation++
    },
  }
}
