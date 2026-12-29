import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { HostMethods } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import { validId, type ConnectionState, type EditorTask, type FileRead, type Issue, type IssueDetail, type Page, type Project } from './protocol'
import { requestCache } from './request-cache'
import { deletionMessage } from './confirm-delete.ts'
import { asanaClient, type DeleteRequest } from './client.ts'
import { connection, type TaskWrite } from './transport.ts'
import { installedAgents, launchAgent, runOrcaCli, workspaceSelector } from './agent-launch.ts'
import { record } from './json.ts'
import { openLocalPath } from './open-local-path.ts'
import { parseBindings } from './schema.ts'
import { connectEditorSidebar } from './editor-sidebar.ts'
function scopePath(value: string) {
  return value.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
}
async function cwdPath(value: string) {
  if (process.platform === 'darwin') {
    // process.cwd() is physical, while Orca may retain /var or a workspace alias.
    return isAbsolute(value) ? realpath(value).catch(() => value.replace(/\/+$/, '') || '/') : value
  }
  const path = scopePath(value)
  return globalThis.process?.platform === 'win32' ? path.toLowerCase() : path
}
function scopeOf(row: { hostId?: string | null; path: string }, project: { hostId?: string | null; path: string } | undefined) {
  return JSON.stringify([project?.hostId || row.hostId || 'local', scopePath(project?.path || row.path)])
}
type Workspace = HostMethods['workspace.list']['result']['workspaces'][number]

// Orca can report repoId::path at launch while workspace.list uses identity:wt2:...
function resolveWorkspace(rows: Workspace[], id: string) {
  const direct = rows.find(row => row.id === id)
  if (direct) return direct
  const separator = id.indexOf('::')
  if (separator <= 0) return
  const project = id.slice(0, separator)
  const path = scopePath(id.slice(separator + 2))
  const windows = /^[A-Za-z]:\//.test(path) || path.startsWith('//')
  if (!windows && !path.startsWith('/')) return
  const matches = rows.filter(row => {
    if (row.kind !== 'worktree' || row.projectId !== project) return false
    const candidate = scopePath(row.path)
    return windows ? candidate.toLowerCase() === path.toLowerCase() : candidate === path
  })
  return matches.length === 1 ? matches[0] : undefined
}

async function workspaceSnapshot(orca: OrcaWorkerApi, workspaceId: string) {
  const { workspaces, truncated } = await orca.host.call('workspace.list', {})
  if (truncated) throw Error('Workspace list is incomplete. Cannot safely bind an Asana project.')
  const row = resolveWorkspace(workspaces, workspaceId)
  if (!row) return null
  const list = await orca.host.call('project.list', {})
  if (list.truncated) throw Error('Project list is incomplete. Cannot safely bind an Asana project.')
  const project = list.projects.find(project => project.id === row.projectId)
  if (row.projectId && !project) return null
  return { workspaceId: row.id, scope: scopeOf(row, project) }
}
async function focusedWorkspace(orca: OrcaWorkerApi, readScope?: (orca: OrcaWorkerApi) => Promise<string>) {
  // The focused context and workspace list can change between the two host calls.
  for (let attempt = 0; attempt < 2; attempt++) {
    const context = await orca.host.call('workspace.readContext', {})
    if (readScope) return { workspaceId: context?.workspaceId ?? null, scope: await readScope(orca) }
    if (!context?.workspaceId) return { workspaceId: null, scope: 'source:asana' }
    const snapshot = await workspaceSnapshot(orca, context.workspaceId)
    if (snapshot) return snapshot
  }
  // Focus can belong to a different host with no listing in this worker.
  return { workspaceId: null, scope: undefined }
}
type AttachmentFile = Awaited<ReturnType<ReturnType<typeof asanaClient>['attachmentFile']>>
type AsanaClient = Pick<ReturnType<typeof asanaClient>, 'browseProjects' | 'browseTasks' | 'write' | 'deletionPreview' | 'remove' | 'image' | 'attachmentFile'> & {
  projects(cursor: null, query: string): Promise<Page<Project>>
  projectInfo(id: string): Promise<Project>
  issues(project: string, cursor: string | null, scope: 'mine' | 'all'): Promise<Page<Issue>>
  detail(id: string, project?: string | null, options?: { includeAllComments?: boolean; includeImages?: boolean; includeAuthorPhotos?: boolean }): Promise<IssueDetail>
  subtasks(id: string): Promise<Issue[]>
}
export type McpCaller = { cwd: string; workspaceId?: string }
type McpRequest =
  | (DeleteRequest & { signal: AbortSignal; confirm: (message: string, signal: AbortSignal) => Promise<boolean> })
  | TaskWrite
  | { method: 'current' }
  | { method: 'projects'; input: { query: string; workspace_gid?: string; cursor?: string } }
  | { method: 'tasks'; input: { project_gid?: string; workspace_gid?: string; cursor?: string; assigned_to_me: boolean; include_completed: boolean } }
  | { method: 'detail'; input: { task_gid: string } }
export type McpHandler = (caller: McpCaller, request: McpRequest) => Promise<
  IssueDetail | null | { deleted: false; gid: string } | Awaited<ReturnType<AsanaClient['remove'] | AsanaClient['write'] | AsanaClient['browseProjects'] | AsanaClient['browseTasks']>>>

const mcpDetailOptions = { includeAllComments: true, includeImages: false, includeAuthorPhotos: false }
async function mcpSelectionKey(workspaceId: string, scope: string, project: string) {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([workspaceId, scope, project])))
  const binary = String.fromCharCode(...new Uint8Array(bytes))
  const hash = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `current-task.v1.${hash}`
}
function selectionQueueKey(workspaceId: string, scope: string, project: string) { return `${workspaceId}\0${scope}\0${project}` }
function validRevision(value: unknown): value is string { return typeof value === 'string' && /^[\w-]{1,64}$/.test(value) }
function readTaskSelection(value: unknown) {
  const { id, revision } = record(value)
  if (validId(id) && validRevision(revision)) return { id, revision }
  return { id: typeof value === 'string' && value ? value : null, revision: undefined }
}
function parseSelection(input: unknown) {
  const { workspaceId, scope, project, id, revision, expectedId, expectedRevision } = record(input)
  if (typeof workspaceId !== 'string' || typeof scope !== 'string' || !validId(project)
    || (id !== null && !validId(id)) || (expectedId != null && !validId(expectedId))
    || (revision !== undefined && !validRevision(revision))
    || (expectedRevision !== undefined && !validRevision(expectedRevision))) throw Error('Invalid Asana task selection.')
  return { workspaceId, scope, project, id, revision, expectedId, expectedRevision }
}
function parseLaunch(input: unknown) {
  const { workspaceId, agent, prompt } = record(input)
  if (typeof workspaceId !== 'string' || typeof agent !== 'string' || typeof prompt !== 'string' || !prompt.trim()) throw Error('Choose an Agent and review its task prompt.')
  return { workspaceId, agent, prompt }
}

export function createWorker(
  makeClient: (config: ReturnType<typeof connection>) => AsanaClient = asanaClient,
  readScope?: (orca: OrcaWorkerApi) => Promise<string>,
  runCli: (args: string[], signal?: AbortSignal) => Promise<unknown> = runOrcaCli,
  startBridge?: (dispatch: McpHandler) => Promise<() => Promise<void>>,
) {
  return async function activate(orca: OrcaWorkerApi) {
    async function agentWorkspace(expectedWorkspaceId?: string) {
      const context = await orca.host.call('workspace.readContext', {})
      const workspaceId = context?.workspaceId
      if (!workspaceId) throw Error('Open a workspace before launching an Agent.')
      const list = await orca.host.call('workspace.list', {})
      if (list.truncated) throw Error('Workspace list is incomplete. Cannot safely launch an Agent.')
      const workspace = resolveWorkspace(list.workspaces, workspaceId)
      if (!workspace || (expectedWorkspaceId !== undefined && workspace.id !== expectedWorkspaceId)) throw Error('Workspace changed. Reopen Asana before launching an Agent.')
      return workspace.id
    }
    async function readBindings() {
      return parseBindings((await orca.host.call('storage.get', { key: 'bindings.v1' })).value)
    }
    let saving = false
    let deleting = false
    const maxAge = 2 * 60_000
    const projects = requestCache<Page<Project>>(maxAge, 32)
    const issues = requestCache<Page<Issue>>(maxAge, 24)
    const details = requestCache<IssueDetail>(maxAge)
    const subtasks = requestCache<Issue[]>(maxAge)
    const imageFiles = requestCache<{ data: string }>(30_000, 4)
    const attachmentFiles = requestCache<AttachmentFile>(30_000, 4)
    // Leave room for metadata and the JSON envelope in Orca's 1 MiB reply.
    const fileChunkSize = 768 * 1024
    const selectionWrites = new Map<string, Promise<unknown>>()
    function clearRequests() {
      projects.clear(); issues.clear(); details.clear(); subtasks.clear()
      imageFiles.clear(); attachmentFiles.clear()
    }
    async function saved() {
      const { value } = await orca.host.call('secrets.get', { key: 'connection.v1' })
      if (!value) return null
      try { return connection(JSON.parse(value)) } catch { throw Error('Saved connection is invalid. Replace the token in Settings.') }
    }
    async function api() {
      const config = await saved()
      if (!config) throw Error('Connect an API token first.')
      return makeClient(config)
    }
    async function fileChunk<T extends { data: string }>(
      input: FileRead,
      cache: ReturnType<typeof requestCache<T>>,
      download: (client: AsanaClient, id: string) => Promise<T>,
    ) {
      const { id, offset } = record(input)
      if (!validId(id)) throw Error('Invalid Asana attachment ID.')
      if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset % fileChunkSize !== 0) {
        throw Error('Invalid attachment offset.')
      }
      const config = await saved()
      if (!config) throw Error('Connect an API token first.')
      const key = JSON.stringify([config.token, id])
      const file = await cache.load(key, () => download(makeClient(config), id), file => file.data.length > fileChunkSize)
      if (offset > 0 && offset >= file.data.length) throw Error('Invalid attachment offset.')
      const end = offset + fileChunkSize
      const next = end < file.data.length ? end : null
      if (next === null && offset > 0) cache.forget(key)
      return { ...file, data: file.data.slice(offset, end), next }
    }
    async function state(): Promise<ConnectionState> {
      const [config, { workspaceId, scope }] = await Promise.all([saved(), focusedWorkspace(orca, readScope)])
      const bindings = await readBindings()
      const tab = (await orca.host.call('storage.get', { key: 'tab' })).value === 'all' ? 'all' : 'mine'
      const showSubtasks = (await orca.host.call('storage.get', { key: 'showSubtasks.v1' })).value !== false
      const editorSidebar = workspaceId ? readEditorSidebar(workspaceId) : null
      return { configured: !!config, url: config?.url ?? '', workspaceId, ...(scope ? { scope } : {}), binding: scope ? bindings[scope] ?? null : null, tab, showSubtasks,
        ...(editorSidebar ? { editorSidebar } : {}) }
    }
    const readEditorSidebar = connectEditorSidebar(orca, state, runCli)
    orca.panels.handle('connection.read', state)
    async function openEditor({ workspaceId, task, signal }: { workspaceId?: string; task?: EditorTask; signal?: AbortSignal } = {}) {
      const targetId = workspaceId ?? (await orca.host.call('workspace.readContext', {}))?.workspaceId
      if (!targetId) throw Error('Open a local workspace before opening this in the editor.')
      const { workspaces, truncated } = await orca.host.call('workspace.list', {})
      if (truncated) throw Error('Workspace list is incomplete. Cannot safely bind an Asana project.')
      const workspace = resolveWorkspace(workspaces, targetId)
      if (!workspace || (workspace.hostId && workspace.hostId !== 'local')
        || !isAbsolute(workspace.path) || /^[\\/]{2}wsl(?:\.localhost|\$)[\\/]/i.test(workspace.path)) {
        throw Error('Open a local workspace before opening this in the editor.')
      }
      const directory = join(workspace.path, '.orca')
      await mkdir(directory).catch(error => {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      })
      if (!(await lstat(directory)).isDirectory()) throw Error('The workspace .orca path must be a directory.')
      const homeFile = '.orca/Asana'
      const legacyFile = '.orca/Asana.asana-view'
      let file = task ? `.orca/Asana Task ${task.id} (${task.project}).asana-view` : homeFile
      const content = `${JSON.stringify(task ?? {})}\n`
      for (;;) {
        const launcher = join(workspace.path, file)
        try {
          await writeFile(launcher, content, { flag: 'wx' })
          break
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
          const entry = await lstat(launcher)
          if (entry.isFile()) {
            // Older short-name launchers may be empty. The panel opens those in the home view.
            if (!task && (file === legacyFile || entry.size === 0)) break
            if (entry.size === Buffer.byteLength(content) && await readFile(launcher, 'utf8') === content) break
          }
          if (file === homeFile) {
            file = legacyFile
            continue
          }
          if (!entry.isFile()) throw Error('The editor launcher must be a regular file.')
          throw Error('The editor launcher no longer matches this task.')
        }
      }
      signal?.throwIfAborted()
      return orca.host.call('editor.open', { workspaceId: workspace.id, path: file })
    }
    orca.panels.handle('paths.open', (input, { signal }) => openLocalPath({
      input,
      signal,
      async workspacePath() {
        const id = (await orca.host.call('workspace.readContext', {}))?.workspaceId
        if (!id) return
        const { workspaces, truncated } = await orca.host.call('workspace.list', {})
        if (truncated) return
        const workspace = resolveWorkspace(workspaces, id)
        if (workspace && (!workspace.hostId || workspace.hostId === 'local') &&
          !/^[\\/]{2}wsl(?:\.localhost|\$)[\\/]/i.test(workspace.path)) return workspace.path
      },
    }))
    orca.panels.handle('view.openEditor', async (input, { signal }) => {
      if (input == null) return openEditor({ signal })
      const { id, project, workspaceId, fromLinkedTask } = record(input)
      if (!validId(id) || !validId(project) || typeof workspaceId !== 'string') throw Error('Invalid Asana task selection.')
      const current = await state()
      if (current.workspaceId !== workspaceId || (current.binding?.id !== project && fromLinkedTask !== true)) {
        throw Error('Workspace or project changed. Reopen the task.')
      }
      if (current.binding?.id !== project) await (await api()).projectInfo(project)
      return openEditor({ workspaceId, task: { id, project }, signal })
    })
    orca.commands.register('issues.open-in-editor', async input => {
      if (input == null) {
        await openEditor()
        return
      }
      if (typeof input !== 'object' || !('workspaceId' in input) || typeof input.workspaceId !== 'string') {
        throw Error('No workspace was selected for opening the editor.')
      }
      await openEditor({ workspaceId: input.workspaceId })
    })
    orca.panels.handle('data.refresh', () => { clearRequests(); return { ok: true as const } })
    orca.panels.handle('connection.save', async input => {
      if (saving) throw Error('Settings are being saved. Please wait.')
      saving = true
      try {
        const previous = await saved()
        const config = connection({ token: input.token || previous?.token })
        // Original AsanaSource saves a nonempty token; API reads report authentication errors.
        await orca.host.call('secrets.set', { key: 'connection.v1', value: JSON.stringify(config) })
        clearRequests()
        return await state()
      } finally { saving = false }
    })
    orca.panels.handle('connection.remove', async () => {
      if (saving) throw Error('Settings are being saved. Please wait.')
      saving = true
      try { await orca.host.call('secrets.delete', { key: 'connection.v1' }); clearRequests(); return await state() }
      finally { saving = false }
    })
    orca.panels.handle('project.read', async input => {
      const { id } = record(input)
      if (!validId(id)) throw Error('Invalid Asana project ID.')
      return (await api()).projectInfo(id)
    })
    orca.panels.handle('project.bind', async input => {
      if (saving) throw Error('Settings are being saved. Please wait.')
      if (!input.scope) throw Error('Workspace changed. Choose the project again.')
      saving = true
      try {
        if ((await focusedWorkspace(orca, readScope)).scope !== input.scope) throw Error('Workspace changed. Choose the project again.')
        const project = await (await api()).projectInfo(input.id)
        if ((await focusedWorkspace(orca, readScope)).scope !== input.scope) throw Error('Workspace changed. Choose the project again.')
        const bindings = await readBindings()
        await orca.host.call('storage.set', { key: 'bindings.v1', value: { ...bindings, [input.scope]: project } })
        return project
      } finally { saving = false }
    })
    orca.panels.handle('view.save', async input => {
      if (!['mine', 'all'].includes(input.tab)) throw Error('Invalid Asana view.')
      await orca.host.call('storage.set', { key: 'tab', value: input.tab })
      return { ok: true as const }
    })
    orca.panels.handle('subtasks.preference.save', async input => {
      const { enabled } = record(input)
      if (typeof enabled !== 'boolean') throw Error('Invalid Show subtasks preference.')
      await orca.host.call('storage.set', { key: 'showSubtasks.v1', value: enabled })
      return { ok: true as const }
    })
    orca.panels.handle('projects.list', input => {
      const query = input?.query ?? ''
      return projects.load(query, async () => (await api()).projects(null, query))
    })
    orca.panels.handle('issues.subtasks', input => subtasks.load(input.id, async () => (await api()).subtasks(input.id)))
    orca.panels.handle('issues.detail', input => details.load(JSON.stringify([input.project, input.id]),
      async () => (await api()).detail(input.id, input.project, { includeAuthorPhotos: true }), detail => !detail.commentsError && !detail.images?.length))
    orca.panels.handle('tasks.selection.save', async raw => {
      const input = parseSelection(raw)
      const queueKey = selectionQueueKey(input.workspaceId, input.scope, input.project)
      const previous = selectionWrites.get(queueKey) ?? Promise.resolve()
      const write = previous.catch(() => {}).then(async () => {
        const active = await focusedWorkspace(orca)
        if (active.workspaceId !== input.workspaceId || active.scope !== input.scope) throw Error('Workspace changed. Ignore this stale task selection.')
        if ((await readBindings())[input.scope]?.id !== input.project) throw Error('Project binding changed. Ignore this stale task selection.')
        const key = await mcpSelectionKey(input.workspaceId, input.scope, input.project)
        if (input.expectedId !== undefined) {
          const { id, revision } = readTaskSelection((await orca.host.call('storage.get', { key })).value)
          if (id !== input.expectedId || revision !== input.expectedRevision) return
        }
        const value = input.id && input.revision ? { id: input.id, revision: input.revision } : input.id
        await orca.host.call('storage.set', { key, value })
      })
      selectionWrites.set(queueKey, write)
      try { await write } finally { if (selectionWrites.get(queueKey) === write) selectionWrites.delete(queueKey) }
      return { ok: true as const }
    })
    orca.panels.handle('images.preview', input => fileChunk(input, imageFiles, async (client, id) => ({ data: await client.image(id) })))
    orca.panels.handle('attachments.download', input => fileChunk(input, attachmentFiles, (client, id) => client.attachmentFile(id)))
    orca.panels.handle('attachments.play', async (raw, { signal }) => {
      const { id, workspaceId } = record(raw)
      if (!validId(id)) throw Error('Invalid Asana attachment ID.')
      const active = await focusedWorkspace(orca, readScope)
      if (!active.workspaceId || active.workspaceId !== workspaceId) throw Error('Workspace changed. Open the Asana video again.')
      const url = `https://app.asana.com/app/asana/-/get_asset?asset_id=${id}`
      signal.throwIfAborted()
      await runCli(['tab', 'create', '--worktree', workspaceSelector(active.workspaceId), '--url', url, '--focus', '--json'], signal)
      return { opened: true } satisfies { opened: true }
    })
    orca.panels.handle('issues.list', input => {
      const { project, cursor = null, tab = 'mine' } = input
      return issues.load(JSON.stringify([project, cursor, tab]), async () => (await api()).issues(project, cursor, tab))
    })
    orca.panels.handle('agent.options', async () => {
      if (!orca.grantedCapabilities.includes('agent:launch')) throw Error('Allow Agent launch in this plugin\'s access review first.')
      const workspaceId = await agentWorkspace()
      return { workspaceId, agents: await installedAgents(runCli, workspaceId) }
    })
    orca.panels.handle('agent.launch', async raw => {
      if (!orca.grantedCapabilities.includes('agent:launch')) throw Error('Allow Agent launch in this plugin\'s access review first.')
      const input = parseLaunch(raw)
      return launchAgent(runCli, await agentWorkspace(input.workspaceId), input.agent, input.prompt)
    })
    if (startBridge) {
      orca.hooks.on('agent.launch.before', (event, next) => event.workspaceId
        ? next({ ...event, env: { ...event.env, ASANA_ORCA_WORKSPACE_ID: event.workspaceId } }) : next(event))
      return startBridge(async (caller, request) => {
        const { workspaces, truncated } = await orca.host.call('workspace.list', {})
        if (truncated) throw Error('Workspace list is incomplete. Cannot safely access Asana from this Agent.')
        const cwd = await cwdPath(caller.cwd)
        const local = workspaces.filter(row => !row.hostId || row.hostId === 'local')
        const matches = (await Promise.all(local.map(async row => (await cwdPath(row.path)) === cwd ? row : null))).filter(row => row !== null)
        const workspace = caller.workspaceId !== undefined
          ? resolveWorkspace(matches, caller.workspaceId)
          : matches.length === 1 ? matches[0] : undefined
        if (caller.workspaceId !== undefined && !workspace) throw Error('The specified Orca workspace does not match this Agent directory.')
        if (!workspace) throw Error('Open this Agent in an unambiguous Orca workspace on the same host to access Asana.')
        if (request.method !== 'current') {
          const config = await saved()
          if (!config) throw Error('Connect an Asana API token first.')
          const client = makeClient(config)
          let result
          switch (request.method) {
            case 'delete_task':
            case 'delete_comment': {
              if (deleting) throw Error('Another Asana deletion is awaiting confirmation.')
              deleting = true
              try {
                const preview = await client.deletionPreview(request)
                request.signal.throwIfAborted()
                if (await request.confirm(deletionMessage(preview), request.signal) !== true) return { deleted: false, gid: preview.gid }
                request.signal.throwIfAborted()
                const current = await client.deletionPreview(request)
                if (JSON.stringify(current) !== JSON.stringify(preview) || (await saved())?.token !== config.token) {
                  throw Error('Asana item or connection changed. Nothing was deleted.')
                }
                request.signal.throwIfAborted()
                try { return await client.remove(preview.kind, preview.gid) }
                finally { clearRequests() }
              } finally { deleting = false }
            }
            case 'add_comment':
            case 'create_subtask':
            case 'update_task':
              try { return await client.write(request) }
              finally { clearRequests() }
            case 'projects': result = await client.browseProjects(request.input); break
            case 'tasks': result = await client.browseTasks(request.input); break
            case 'detail': result = await client.detail(request.input.task_gid, null, mcpDetailOptions); break
          }
          const latest = await saved()
          if (!latest || latest.token !== config.token) throw Error('Asana connection changed while reading. Retry the request.')
          return result
        }
        const list = await orca.host.call('project.list', {})
        if (list.truncated) throw Error('Project list is incomplete. Cannot safely read the selected Asana task.')
        const project = list.projects.find(item => item.id === workspace.projectId)
        if (workspace.projectId && !project) throw Error('Workspace project is unavailable. Reopen Asana.')
        const scope = scopeOf(workspace, project)
        const bound = (await readBindings())[scope]
        if (!bound) return null
        const queueKey = selectionQueueKey(workspace.id, scope, bound.id)
        await selectionWrites.get(queueKey)?.catch(() => {})
        const key = await mcpSelectionKey(workspace.id, scope, bound.id)
        const { id, revision } = readTaskSelection((await orca.host.call('storage.get', { key })).value)
        if (!id) return null
        if (!validId(id) || !validId(bound.id)) throw Error('The saved Asana task or project ID is invalid.')
        const config = await saved()
        if (!config) throw Error('Connect an Asana API token first.')
        const detail = await makeClient(config).detail(id, bound.id, mcpDetailOptions)
        await selectionWrites.get(queueKey)?.catch(() => {})
        const [latest, currentBindings, currentConfig] = await Promise.all([
          orca.host.call('storage.get', { key }), readBindings(), saved(),
        ])
        const current = readTaskSelection(latest.value)
        if (current.id !== id || current.revision !== revision || currentBindings[scope]?.id !== bound.id
          || !currentConfig || currentConfig.token !== config.token) throw Error('Asana selection, project binding, or connection changed while reading. Retry the request.')
        return detail
      })
    }
  }
}
let closeBridge: (() => Promise<void>) | undefined
export default async function activate(orca: OrcaWorkerApi) {
  closeBridge = await createWorker(undefined, undefined, undefined, async dispatch => {
    try { const { startMcpBridge } = await import('../mcp/bridge.mjs'); return await startMcpBridge(dispatch) }
    catch (cause) { const failure = record(cause); const reason = 'code' in failure ? String(failure.code) : 'bridge startup failed'; orca.log(`Asana MCP could not start (${reason}). Check MCP dependencies and reload the plugin.`); return async () => {} }
  })(orca)
}
export async function deactivate() { await closeBridge?.() }
