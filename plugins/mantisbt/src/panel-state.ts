import type { PluginRequestArgs, PluginRequestOutput, PluginRequests } from 'orca/host'
import type { ConnectionState, EditorIssue, FieldLayout, FieldOption, Project, Issue, IssueDetail, Page, SidebarIssue } from './protocol'

export const filterFields = {
  reporter: 'Reporter', assignee: 'Assignee', status: 'Status', category: 'Category', priority: 'Priority', severity: 'Severity',
} as const
export type FilterKey = keyof typeof filterFields
type Filters = Partial<Record<FilterKey, string[]>>
export function filterValue(issue: Issue, key: FilterKey) {
  return (key === 'status' ? issue.section || issue.status : issue[key]) || ''
}

type Request = <K extends keyof PluginRequests>(name: K, ...args: PluginRequestArgs<K>) => Promise<PluginRequestOutput<K>>

export function createPanelState(request: Request, changed: () => void, { editor = false, projectSearchChanged = changed } = {}) {
  const state = {
    config: null as ConnectionState | null, settings: false, busy: false, problem: '', paginationFailed: false, status: '',
    server: '', token: '', projects: [] as Project[], project: null as Project | null, picker: false, projectQuery: '',
    projectLoading: false, projectProblem: '',
    issues: [] as Issue[], next: null as string | null, query: '', tab: 'mine' as 'mine' | 'all',
    detailId: '', detail: null as IssueDetail | null, detailLoading: false, children: [] as Issue[],
    history: [] as { detail: IssueDetail; children: Issue[] }[],
    collapsedSections: new Set<string>(),
    filters: {} as Filters, filtersOpen: false,
    fieldEditor: false, fieldLayout: {} as FieldLayout, fieldCatalog: null as FieldOption[] | null,
    fetchingAll: false, fetchPages: 0,
  }
  const cache = new Map<string, Page<Issue>>()
  let generation = 0
  let workspace: string | null | undefined
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let projectSearchVersion = 0
  let workspaceChanged = false
  let pendingSidebarIssue: SidebarIssue | undefined
  let connectionChanged = false
  let stopFetching = false
  const pageKey = (project: string) => JSON.stringify([project, state.tab])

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

  async function loadIssues(current: () => boolean, more = false) {
    const project = state.project?.id
    if (!project) return
    const key = pageKey(project)
    const cached = cache.get(key)
    if (!more && cached) {
      patch({ issues: cached.items, next: cached.next })
      return
    }
    const page = await request('issues.list', { project, cursor: more ? state.next : null, tab: state.tab })
    if (!current()) return
    const items = more ? [...new Map([...state.issues, ...page.items].map(issue => [issue.id, issue])).values()] : page.items
    cache.set(key, { items, next: page.next })
    patch({ issues: items, next: page.next })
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
    const results = await Promise.allSettled([loadIssues(current), loadFieldLayout(current)])
    for (const result of results) if (result.status === 'rejected') throw result.reason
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
    const selection = !editor && context ? await request('issues.selection.read', context) : { id: null }
    if (!current()) return
    const id = issueId ?? selection.id
    selectionRevision = selection.id ? selection.revision : null
    if (!id) {
      if (editor) await loadProject(current)
      return
    }
    return loadSelectedIssue(current, id)
  }

  async function loadSelectedIssue(current: () => boolean, id: string) {
    patch({ detailId: id })
    const [detail, layout] = await Promise.allSettled([loadDetail(current, id), loadFieldLayout(current)])
    if (!current()) return
    if (detail.status === 'rejected') {
      const reason = detail.reason
      if (!(reason instanceof Error) || reason.message !== 'This issue was resolved or deleted in MantisBT.') throw reason
      patch({ detailId: '' })
      await Promise.all([saveSelection(null, id), editor ? loadIssues(current) : undefined])
      if (current()) patch({ problem: reason.message })
    }
    if (layout.status === 'rejected') throw layout.reason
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
      patch({
        project: saved, query: '', issues: [], next: null, paginationFailed: false, collapsedSections: new Set(), filters: {},
        detailId: '', detail: null, children: [], history: [], fieldLayout: {}, fieldCatalog: null,
      })
      await Promise.all([restoreProject(current), cleared])
    })
  }

  function selectTab(tab: typeof state.tab) {
    if (state.tab === tab) return
    return run(async current => {
      await request('view.save', { tab })
      if (!current()) return
      patch({ tab, issues: [], next: null })
      await loadIssues(current)
    })
  }

  async function loadDetail(current: () => boolean, id: string) {
    const source = state.config?.editorSource
    patch({ detailLoading: true })
    try {
      const detail = await request('issues.detail', { id, project: state.project?.id, ...(source ? { source } : {}) })
      if (!current()) return
      patch({ detail })
      if (detail.subtasks) {
        const children = await request('issues.subtasks', { id, ...(source ? { source } : {}) })
        if (current()) patch({ children })
      }
    } finally {
      if (current()) patch({ detailLoading: false })
    }
  }

  function openTask(id: string, { fromList = false } = {}) {
    if (id === state.detailId) return
    return run(async current => {
      closeProjectPicker()
      const { detail, children, history } = state
      patch({
        detailId: id, detail: null, children: [],
        history: fromList ? [] : detail ? [...history.slice(-29), { detail, children }] : history,
      })
      const saved = saveSelection(id)
      await loadDetail(current, id)
      await saved
    })
  }

  async function back(toList = false) {
    const previousId = state.detailId
    const previous = toList ? undefined : state.history.at(-1)
    // Stop applying results from the task that just left the screen.
    generation++
    patch({
      busy: false, problem: '', history: toList ? [] : state.history.slice(0, -1),
      detailId: previous?.detail.id ?? '', detail: previous?.detail ?? null, detailLoading: false, children: previous?.children ?? [],
    })
    const saved = previousId ? saveSelection(previous?.detail.id ?? null, previousId) : undefined
    if (workspaceChanged) await reload()
    else if (editor && previousId && !previous && state.project && !cache.has(pageKey(state.project.id))) await run(loadProject)
    await saved
  }

  async function saveToken() {
    const url = state.server.trim()
    const token = state.token
    if (!url || !token.trim()) return
    await run(async current => {
      const saved = await request('connection.save', { url, token })
      if (!current()) return
      cache.clear()
      connectionChanged = true
      patch({
        config: saved, server: saved.url, token: '', status: 'Saved', project: saved.binding ?? null,
        query: '', issues: [], next: null,
        detailId: '', detail: null, children: [], history: [], collapsedSections: new Set(), filters: {}, fieldEditor: false, fieldLayout: {}, fieldCatalog: null,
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
    if (!editor) return
    if (!state.project) return state.picker ? searchProjects(state.projectQuery, true) : chooseProject()
    return loadProject(current)
  }

  async function loadConnection(current: () => boolean, issueId?: string) {
    if (state.project) return restoreProject(current, issueId)
    if (editor) void chooseProject()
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
      cache.clear()
      patch({
        config: saved, server: saved.url, settings: editor && !saved.configured, token: '', status: '', project: saved.binding ?? null,
        tab: saved.tab ?? 'mine',
        detailId: '', detail: null, issues: [], next: null, query: '', children: [], history: [], collapsedSections: new Set(),
        filters: {}, fieldEditor: false, fieldLayout: {}, fieldCatalog: null,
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
      patch({ config: null, busy: false, project: null, detailId: '', detail: null, detailLoading: false, children: [], history: [] })
      return reload()
    }
    if (workspaceChanged && state.fetchingAll) stopFetching = true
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
    if (editor && !state.config?.configured) return
    patch({ settings: false, server: state.config?.url ?? '', token: '', status: '', problem: '' })
    const reloadContent = connectionChanged
    connectionChanged = false
    if (workspaceChanged) return reload()
    if (reloadContent) return run(loadConnection)
    if (editor && !state.project) return chooseProject()
  }

  function disconnect() {
    return run(async current => {
      const saved = await request('connection.remove')
      if (!current()) return
      cache.clear()
      patch({
        config: saved, server: saved.url, token: '', status: 'Token cleared', project: null, issues: [], next: null,
        detailId: '', detail: null, children: [], history: [], query: '',
        filters: {}, fieldEditor: false, fieldLayout: {}, fieldCatalog: null,
      })
    })
  }

  function fetchAll() {
    if (state.tab !== 'all' || !state.project || !state.next) return
    return run(async current => {
      stopFetching = false
      patch({ fetchingAll: true, fetchPages: 0 })
      const visited = new Set<string>()
      try {
        while (current() && !stopFetching && state.next) {
          if (visited.has(state.next)) throw Error('MantisBT returned a repeated page. Try refreshing.')
          visited.add(state.next)
          await loadIssues(() => current() && !stopFetching, true)
          if (current() && !stopFetching) patch({ fetchPages: state.fetchPages + 1 })
        }
      } catch (error) {
        if (!stopFetching) throw error
      } finally {
        if (current()) patch({ fetchingAll: false })
      }
    })
  }

  return {
    state, reload, onWorkspace, chooseProject, closeProjectPicker, bindProject, searchProjects, selectTab, openTask, followSidebarIssue, back,
    toggleSettings, editServer, editToken, saveToken, disconnect,
    setQuery: (query: string) => patch({ query }),
    toggleFilters: () => patch({ filtersOpen: !state.filtersOpen }),
    clearFilters: () => patch({ filters: {} }),
    toggleFilter(key: FilterKey, value: string) {
      const selected = new Set(state.filters[key])
      if (!selected.delete(value)) selected.add(value)
      patch({ filters: { ...state.filters, [key]: [...selected] } })
    },
    openFields,
    closeFields: () => patch({ fieldEditor: false, problem: '' }),
    saveFields: (layout: FieldLayout) => run(async current => {
      const input = fieldProject()
      if (!input) return
      const fieldLayout = await request('fields.save', { ...input, layout })
      if (current()) patch({ fieldLayout, fieldEditor: false })
    }),
    toggleSection(section: string) {
      if (!state.collapsedSections.delete(section)) state.collapsedSections.add(section)
      changed()
    },
    refresh: ({ includeList = false } = {}) => run(async current => {
      await request('data.refresh')
      if (!current()) return
      cache.clear()
      patch({ fieldCatalog: null, paginationFailed: false })
      const results = await Promise.allSettled([
        loadCurrent(current), includeList && state.detailId ? loadProject(current) : undefined,
        state.picker && state.project ? searchProjects(state.projectQuery, true) : undefined,
      ])
      for (const result of results) if (result.status === 'rejected') throw result.reason
    }),
    more: () => run(async current => {
      patch({ paginationFailed: false })
      try { await loadIssues(current, true) }
      catch (error) { patch({ paginationFailed: true }); throw error }
    }),
    fetchAll,
    stopFetchAll: () => { stopFetching = true },
    dispose() {
      cancelProjectSearch()
      pendingSidebarIssue = undefined
      state.server = state.config?.url ?? ''
      state.token = ''
      generation++
    },
  }
}
