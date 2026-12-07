import type { PluginRequestArgs, PluginRequestOutput, PluginRequests } from 'orca/host'
import type { ConnectionState, EditorSidebar, EditorTask, Project, Issue, IssueDetail, Page } from './protocol'

type Request = <K extends keyof PluginRequests>(name: K, ...args: PluginRequestArgs<K>) => Promise<PluginRequestOutput<K>>

function sameSidebar(left: EditorSidebar | null, right: EditorSidebar | null) {
  return left?.workspaceId === right?.workspaceId && left?.task?.id === right?.task?.id
    && left?.task?.project === right?.task?.project
}

export function createPanelState(request: Request, changed: () => void, { editor = false, editorSidebarOnly = false } = {}) {
  const state = {
    config: null as ConnectionState | null, settings: false, busy: false, problem: '', paginationFailed: false, status: '',
    token: '', projects: [] as Project[], project: null as Project | null, picker: true,
    projectQuery: '', projectProblem: '', projectLoading: false,
    issues: [] as Issue[], next: null as string | null, query: '', tab: 'mine' as 'mine' | 'all',
    showSubtasks: true, subtasks: new Map<string, Issue[]>(), subtasksLoading: new Set<string>(), subtasksErrors: new Map<string, string>(),
    detailId: '', detail: null as IssueDetail | null, children: [] as Issue[],
    editorSidebar: null as EditorSidebar | null,
    history: [] as { detail: IssueDetail; children: Issue[] }[],
    collapsedSections: new Set<string>(),
  }
  const cache = new Map<string, Page<Issue>>()
  let generation = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let projectSearchVersion = 0
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let pendingSearch = false
  let pendingSave = false
  let workspaceChanged = false
  let sidebarDestination: { workspaceId: string | null } | undefined
  let openedFromEditorLink = false
  let bindingProject = false
  let editorTask: EditorTask | undefined
  const selectionRevisions = new Map<string, string>()
  let preferenceWrite = 0
  let savedShowSubtasks = true
  let preferencePending = false
  let preferenceQueue = Promise.resolve()
  let subtaskEpoch = 0
  let activeSubtaskLoads = 0
  const subtaskQueue: { id: string; project: string; epoch: number; resolve: () => void }[] = []
  const subtaskInflight = new Map<string, Promise<void>>()
  function clearSubtaskState() {
    subtaskEpoch++
    for (const job of subtaskQueue.splice(0)) {
      subtaskInflight.delete(`${job.epoch}\0${job.project}\0${job.id}`)
      job.resolve()
    }
    state.subtasks.clear()
    state.subtasksLoading.clear()
    state.subtasksErrors.clear()
    changed()
  }
  function pumpSubtasks() {
    while (activeSubtaskLoads < 4 && subtaskQueue.length) {
      const job = subtaskQueue.shift()!
      if (job.epoch !== subtaskEpoch || job.project !== state.project?.id) continue
      activeSubtaskLoads++
      const key = `${job.epoch}\0${job.project}\0${job.id}`
      void (async () => {
        let changedCurrent = false
        try {
          const items = await request('issues.subtasks', { id: job.id })
          if (job.epoch === subtaskEpoch && job.project === state.project?.id) { state.subtasks.set(job.id, items); changedCurrent = true }
        } catch (error) {
          if (job.epoch === subtaskEpoch && job.project === state.project?.id) { state.subtasksErrors.set(job.id, error instanceof Error ? error.message : 'Could not load subtasks.'); changedCurrent = true }
        } finally {
          if (job.epoch === subtaskEpoch && job.project === state.project?.id) { state.subtasksLoading.delete(job.id); changedCurrent = true }
          activeSubtaskLoads--
          subtaskInflight.delete(key)
          job.resolve()
          if (changedCurrent) changed()
          pumpSubtasks()
        }
      })()
    }
  }
  function loadSubtasks(id: string, retry = false) {
    const project = state.project?.id
    if ((!editor && !state.showSubtasks) || !project || state.subtasks.has(id)) return Promise.resolve()
    const key = `${subtaskEpoch}\0${project}\0${id}`
    const existing = subtaskInflight.get(key)
    if (existing) return existing
    if (state.subtasksErrors.has(id) && !retry) return Promise.resolve()
    if (retry) state.subtasksErrors.delete(id)
    state.subtasksLoading.add(id)
    changed()
    let resolve!: () => void
    const pending = new Promise<void>(done => { resolve = done })
    subtaskInflight.set(key, pending)
    subtaskQueue.push({ id, project, epoch: subtaskEpoch, resolve })
    pumpSubtasks()
    return pending
  }
  function persistSelection(id: string | null, expectedId?: string | null) {
    const { workspaceId, scope, binding } = state.config || {}
    const project = state.project?.id
    if (workspaceId && scope && binding?.id === project && project) {
      const key = JSON.stringify([workspaceId, scope, project])
      const ownedRevision = selectionRevisions.get(key)
      if (typeof expectedId === 'string' && !ownedRevision) return
      const expectedRevision = expectedId ? ownedRevision : undefined
      // A passive claim may be refused. Keep the revision already owned in that workspace.
      const revision = id
        ? (expectedId === null ? ownedRevision : undefined)
          ?? Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('')
        : undefined
      if (revision) selectionRevisions.set(key, revision)
      else selectionRevisions.delete(key)
      return request('tasks.selection.save', {
        workspaceId, scope, project, id,
        ...(revision ? { revision } : {}),
        ...(expectedId !== undefined ? { expectedId } : {}),
        ...(expectedRevision ? { expectedRevision } : {}),
      }).catch(() => {})
    }
  }

  function patch(values: Partial<typeof state>) {
    Object.assign(state, values)
    changed()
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
        if (workspaceChanged && !state.settings) await reload()
        else if (pendingSave) { pendingSave = false; await saveToken() }
        else if (pendingSearch && canSearchProjects()) {
          pendingSearch = false
          await run(loadProjects)
        }
      }
    }
  }

  function canSearchProjects() {
    return !state.settings && state.picker
  }

  async function loadProjects(current: () => boolean) {
    const query = state.projectQuery
    try {
      const page = await request('projects.list', { cursor: null, query })
      if (current() && query === state.projectQuery) patch({ projects: page.items, projectProblem: '' })
    } catch (error) {
      if (!editor) throw error
      if (current() && query === state.projectQuery) patch({ projects: [], projectProblem: error instanceof Error ? error.message : String(error) })
    }
  }

  function cancelProjectSearch() {
    clearTimeout(searchTimer)
    pendingSearch = false
    projectSearchVersion++
  }

  function searchEditorProjects() {
    const version = ++projectSearchVersion
    const current = () => version === projectSearchVersion
    patch({ projectLoading: true })
    return loadProjects(current).finally(() => {
      if (current()) patch({ projectLoading: false })
    })
  }

  function searchProjects(value: string, immediate = false) {
    patch({ projectQuery: value })
    clearTimeout(searchTimer)
    const search = () => {
      if (!canSearchProjects()) return
      if (editor) void searchEditorProjects()
      else if (state.busy) pendingSearch = true
      else void run(loadProjects)
    }
    if (immediate) search()
    else searchTimer = setTimeout(search, 350)
  }

  async function loadIssues(current: () => boolean, more = false) {
    const project = state.project?.id
    if (!project) return
    const key = JSON.stringify([project, state.tab])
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

  function chooseProject() {
    if (editor) {
      if (state.busy) return
      patch({ picker: true, projectQuery: '', projects: [], projectProblem: '' })
      return searchEditorProjects()
    }
    return run(async current => {
      patch({ picker: true, projectQuery: '', projects: [], projectProblem: '' })
      await loadProjects(current)
    })
  }

  function closeProjectPicker() {
    if (!state.picker || bindingProject) return
    cancelProjectSearch()
    patch({ picker: false, projectLoading: false, projectProblem: '' })
  }

  function bindProject(project: Project) {
    if (state.project?.id === project.id) {
      if (editor && state.picker) closeProjectPicker()
      else if (state.detailId) back(true)
      else patch({ picker: false })
      return
    }
    clearSubtaskState()
    return run(async current => {
      bindingProject = true
      cancelProjectSearch()
      patch({ projectLoading: false, projectProblem: '' })
      const previous = state.detailId
      const clearSelection = previous ? persistSelection(null, previous) : undefined
      let saved: Project
      try {
        await clearSelection
        saved = await request('project.bind', { scope: state.config?.scope || 'source:asana', id: project.id })
      } catch (error) {
        if (clearSelection && current()) void persistSelection(previous, null)
        if (editor && state.picker) {
          if (current()) patch({ projectProblem: error instanceof Error ? error.message : String(error) })
          return
        }
        throw error
      } finally {
        bindingProject = false
      }
      if (!current()) return
      openedFromEditorLink = false
      patch({ config: state.config ? { ...state.config, binding: saved } : state.config, project: saved, picker: false, query: '', issues: [], next: null, paginationFailed: false,
        detailId: '', detail: null, children: [], history: [], collapsedSections: new Set() })
      await loadIssues(current)
    })
  }

  function selectTab(tab: typeof state.tab) {
    if (state.tab === tab) return
    return run(async current => {
      await request('view.save', { tab })
      if (!current()) return
      patch({ tab, issues: [], next: null, paginationFailed: false })
      await loadIssues(current)
    })
  }

  async function loadDetail(current: () => boolean, id: string) {
    const detail = await request('issues.detail', { id, project: state.project?.id })
    if (!current()) return
    patch({ detail })
    if (detail.subtasks) {
      const children = await request('issues.subtasks', { id })
      if (current()) patch({ children })
    }
  }

  function openTask(id: string) {
    if (id === state.detailId) return
    return run(async current => {
      openedFromEditorLink = false
      persistSelection(id)
      const { detail, children, history } = state
      patch({
        detailId: id, detail: null, children: [],
        history: detail ? [...history.slice(-29), { detail, children }] : history,
      })
      await loadDetail(current, id)
    })
  }

  function back(toList = false) {
    if (bindingProject) return
    const previous = toList ? undefined : state.history.at(-1)
    const wasInDetail = Boolean(state.detailId)
    // Stop applying results from the task that just left the screen.
    generation++
    if (state.detailId) persistSelection(previous?.detail.id ?? null, state.detailId)
    patch({
      picker: false, busy: false, problem: '', history: toList ? [] : state.history.slice(0, -1),
      detailId: previous?.detail.id ?? '', detail: previous?.detail ?? null, children: previous?.children ?? [],
    })
    if (workspaceChanged) void reload()
    else if (wasInDetail && !previous && !editorSidebarOnly && !state.editorSidebar && state.project && !cache.has(JSON.stringify([state.project.id, state.tab]))) void run(loadIssues)
  }

  async function saveToken() {
    clearTimeout(saveTimer)
    if (!state.token.trim()) return
    if (state.busy) { pendingSave = true; return }
    await run(async current => {
      const oldConfig = state.config
      const saved = await request('connection.save', { url: '', token: state.token })
      if (!current()) return
      cancelProjectSearch()
      clearSubtaskState()
      cache.clear()
      const settings = !!oldConfig?.configured && state.settings
      if (state.detailId) persistSelection(null, state.detailId)
      patch({
        config: saved, token: '', status: 'Saved', settings, project: saved.binding ?? null,
        picker: !saved.binding, projects: [], projectQuery: '', projectProblem: '', projectLoading: false,
        issues: [], next: null, paginationFailed: false, detailId: '', detail: null, children: [], history: [], editorSidebar: null,
      })
      if (!settings) await loadCurrent(current)
    })
  }

  function editToken(value: string) {
    patch({ token: value, status: '' })
    clearTimeout(saveTimer)
    if (value.trim()) saveTimer = setTimeout(() => { void saveToken() }, 650)
  }

  async function loadCurrent(current: () => boolean) {
    if (state.detailId) {
      if (!editor || editorTask) return loadDetail(current, state.detailId)
      const results = await Promise.allSettled([loadIssues(current), loadDetail(current, state.detailId)])
      for (const result of results) if (result.status === 'rejected') throw result.reason
      return
    }
    if (editorSidebarOnly || state.editorSidebar) return
    if (state.picker) {
      if (!editor) return loadProjects(current)
      void searchEditorProjects()
    }
    return loadIssues(current)
  }

  function reload(task = editorTask) {
    editorTask = task
    clearSubtaskState()
    return run(async current => {
      workspaceChanged = false
      const preferenceVersion = preferenceWrite
      const preferencePendingAtStart = preferencePending
      const saved = await request('connection.read')
      if (!current()) return
      const editorSidebar = editor || !saved.configured ? null : saved.editorSidebar ?? null
      const preservePreference = preferencePendingAtStart || preferenceWrite !== preferenceVersion
      const showSubtasks = preservePreference ? state.showSubtasks : saved.showSubtasks !== false
      if (!preservePreference) savedShowSubtasks = showSubtasks
      if (!sidebarDestination && !task && state.config?.scope === saved.scope && state.config?.configured === saved.configured
        && state.project?.id === saved.binding?.id && state.tab === (saved.tab ?? 'mine')
        && sameSidebar(state.editorSidebar, editorSidebar)) {
        const workspaceId = state.config?.workspaceId
        patch({ config: saved, showSubtasks })
        // A task already selected in the destination workspace takes precedence.
        if (!openedFromEditorLink && state.detailId && workspaceId !== saved.workspaceId) persistSelection(state.detailId, null)
        return
      }
      cancelProjectSearch()
      cache.clear()
      const project = task && saved.configured && task.project !== saved.binding?.id
        ? await request('project.read', { id: task.project })
        : saved.binding ?? null
      if (!current()) return
      const requested = task ?? editorSidebar?.task
      const detailId = requested && saved.configured && requested.project === project?.id ? requested.id : ''
      openedFromEditorLink = Boolean(task && detailId)
      sidebarDestination = undefined
      patch({
        config: saved, settings: !saved.configured && !editorSidebarOnly, token: '', status: '', project,
        tab: saved.tab ?? 'mine', showSubtasks, picker: !project, projects: [], projectQuery: '', projectProblem: '', projectLoading: false,
        detailId, detail: null, editorSidebar, issues: [], next: null, paginationFailed: false, query: '', children: [], history: [], collapsedSections: new Set(),
      })
      if (detailId && editorSidebar) persistSelection(detailId)
      if (saved.configured) await loadCurrent(current)
      if (task && !detailId && current()) patch({ problem: 'The task belongs to another Asana project.' })
    })
  }

  function followEditor(editorSidebar: EditorSidebar | null) {
    if (sameSidebar(state.editorSidebar, editorSidebar) || workspaceChanged || sidebarDestination
      || (editorSidebar && editorSidebar.workspaceId !== state.config?.workspaceId)) return
    const task = editorSidebar?.task
    if (!task && state.detailId) persistSelection(null, state.detailId)
    generation++
    if (task && (!state.config?.configured || task.project !== state.project?.id)) {
      patch({ busy: false })
      return reload()
    }
    patch({ editorSidebar, detailId: task?.id ?? '', detail: null, children: [], history: [], busy: false,
      problem: '', ...(task ? { settings: false } : {}) })
    if (task) persistSelection(task.id)
    if (state.config?.configured && !state.settings) return run(loadCurrent)
  }

  function onWorkspace(id: string | null) {
    if (sidebarDestination ? sidebarDestination.workspaceId === id : state.config?.workspaceId === id) return
    if (editorSidebarOnly && state.config && !state.settings) {
      const destination = { workspaceId: id }
      sidebarDestination = destination
      generation++
      patch({ editorSidebar: null, detailId: '', detail: null, history: [], children: [], busy: false })
      return reload().finally(() => {
        if (sidebarDestination === destination) sidebarDestination = undefined
      })
    }
    if (state.config) workspaceChanged = true
    if (workspaceChanged && !state.settings) return reload()
  }

  function toggleSettings() {
    if (!state.settings) { patch({ settings: true, problem: '' }); return }
    if (!state.config?.configured && !editorSidebarOnly) return
    patch({ settings: false })
    if (state.token.trim()) return saveToken()
    if (workspaceChanged) return reload()
    if (!state.status && (state.detailId || state.editorSidebar || state.issues.length || state.projects.length)) return
    return run(loadCurrent)
  }

  function disconnect() {
    clearSubtaskState()
    return run(async current => {
      if (state.detailId) persistSelection(null, state.detailId)
      clearTimeout(saveTimer)
      const saved = await request('connection.remove')
      if (!current()) return
      cancelProjectSearch()
      cache.clear()
      patch({
        config: saved, token: '', status: 'Token cleared', project: null, projects: [], issues: [], next: null,
        detailId: '', detail: null, children: [], history: [], editorSidebar: null, query: '', projectQuery: '', projectProblem: '', projectLoading: false, paginationFailed: false, picker: true,
      })
    })
  }

  return {
    state, reload, onWorkspace, chooseProject, closeProjectPicker, bindProject, searchProjects, selectTab, openTask, back, followEditor,
    toggleSettings, editToken, saveToken, disconnect,
    setQuery: (query: string) => patch({ query }),
    loadSubtasks,
    retrySubtasks: (id: string) => loadSubtasks(id, true),
    toggleShowSubtasks() {
      const enabled = !state.showSubtasks
      const write = ++preferenceWrite
      preferencePending = true
      if (!enabled) clearSubtaskState()
      patch({ showSubtasks: enabled })
      preferenceQueue = preferenceQueue.catch(() => {}).then(async () => {
        await request('subtasks.preference.save', { enabled })
        savedShowSubtasks = enabled
        if (write === preferenceWrite) preferencePending = false
      }).catch(error => {
        if (write !== preferenceWrite) return
        preferencePending = false
        if (!savedShowSubtasks) clearSubtaskState()
        patch({ showSubtasks: savedShowSubtasks, problem: error instanceof Error ? error.message : 'Could not save the Show subtasks preference.' })
      })
    },
    toggleSection(section: string) {
      if (!state.collapsedSections.delete(section)) state.collapsedSections.add(section)
      changed()
    },
    refresh: () => { clearSubtaskState(); return run(async current => {
      await request('data.refresh')
      if (!current()) return
      cache.clear()
      patch({ paginationFailed: false })
      await loadCurrent(current)
    }) },
    more: () => run(async current => {
      patch({ paginationFailed: false })
      try { await loadIssues(current, true) }
      catch (error) { if (current()) patch({ paginationFailed: true }); throw error }
    }),
    dispose() {
      cancelProjectSearch()
      clearTimeout(saveTimer)
      pendingSave = false
      clearSubtaskState()
      if (state.token.trim() && !state.busy) void request('connection.save', { url: '', token: state.token }).catch(() => {})
      generation++
    },
  }
}
