import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { HostMethods } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import { commentFileChunkLength, commentFileLimit, commentFileLimitBytes, isGroupKey, validIssueId, type CommentFile, type ConnectionState, type EditorIssue, type FieldOption, type Issue, type IssueChange, type IssueDetail, type IssueTarget, type Page, type Project } from './protocol'
import { issueUrl } from './source.ts'
import { readView } from './view-preferences.ts'
import { storageKey } from './storage-key.ts'
import { record } from './json.ts'
import { openLocalPath } from './open-local-path.ts'
import { parseBindings } from './schema.ts'
import { normalizeGroupOrder, normalizeLayout } from './fields'
import { installedAgents, launchAgent, runOrcaCli } from './agent-launch.ts'
import { requestCache } from './request-cache'
import { mantisClient } from './client.ts'
import { connection, normalizeServer } from './transport.ts'
import { registerEditorSidebar } from './editor-sidebar.ts'
export type McpCaller = { cwd: string; workspaceId?: string }
export type PrepareIssueWork = (caller: McpCaller, issueId: string, signal: AbortSignal) => Promise<{
  issue: IssueDetail
  agents: Awaited<ReturnType<typeof installedAgents>>
  launch: (agent: string, prompt: string) => ReturnType<typeof launchAgent>
}>
function readChange(raw: unknown): IssueChange {
  const { kind, text, uploadId } = record(raw)
  const comment = typeof text === 'string' ? text.trim() : ''
  if (kind !== 'comment' || !comment || comment.length > 16000 || (uploadId !== undefined && !validRevision(uploadId))) {
    throw Error('Invalid MantisBT issue change.')
  }
  return { kind, text: comment, uploadId }
}
function readCommentFiles(raw: string): CommentFile[] {
  let files: unknown
  try { files = JSON.parse(raw) } catch { throw Error('Invalid comment attachment.') }
  if (!Array.isArray(files) || !files.length) throw Error('Invalid comment attachment.')
  if (files.length > commentFileLimit) throw Error('Comment attachments exceed the upload limit.')
  const attachments: CommentFile[] = []
  let bytes = 0
  for (const file of files) {
    const { name, content } = record(file)
    if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\\/\x00-\x1f\x7f]/.test(name) ||
        typeof content !== 'string' || !content.length) throw Error('Invalid comment attachment.')
    if (content.length > Math.ceil((commentFileLimitBytes - bytes) / 3) * 4) throw Error('Comment attachments exceed the upload limit.')
    const decoded = Buffer.from(content, 'base64')
    if (!decoded.length || decoded.toString('base64') !== content) throw Error('Invalid comment attachment.')
    bytes += decoded.length
    if (bytes > commentFileLimitBytes) throw Error('Comment attachments exceed the upload limit.')
    attachments.push({ name, content })
  }
  return attachments
}
type StagedCommentFiles = { id: string; target: string; token: string; chunks: string[]; length: number; timer: ReturnType<typeof setTimeout> }
const commentStageMaxLength = Math.ceil(commentFileLimitBytes / 3) * 4 + 32 * 1024
function commentTargetKey({ id, project, scope, url }: IssueTarget) {
  return JSON.stringify([id, project, scope, url])
}
function validRevision(value: unknown): value is string { return typeof value === 'string' && /^[\w-]{1,64}$/.test(value) }
function serverFingerprint(url: string) { return createHash('sha256').update(url).digest('hex') }
function readIssueSelection(value: unknown): { id: string | null; revision?: string } {
  const { id, revision } = record(value)
  if (validIssueId(id) && validRevision(revision)) return { id, revision }
  return { id: validIssueId(value) ? value : null }
}
async function normalizedPath(value: string) {
  if (process.platform === 'darwin') {
    // process.cwd() is physical, while Orca may retain /var or a workspace alias.
    return isAbsolute(value) ? realpath(value).catch(() => value.replace(/\/+$/, '') || '/') : value
  }
  const path = value.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  return process.platform === 'win32' ? path.toLowerCase() : path
}
type Workspace = HostMethods['workspace.list']['result']['workspaces'][number]

function workspacePath(value: string) {
  return value.replace(/\\/g, '/').replace(/\/+$/, '')
}

// Orca can supply repoId::path even when workspace.list uses identity:wt2:...
function resolveWorkspace(rows: Workspace[], id: string) {
  const direct = rows.find(row => row.id === id)
  if (direct) return direct
  const separator = id.indexOf('::')
  if (separator <= 0) return
  const project = id.slice(0, separator)
  const path = workspacePath(id.slice(separator + 2))
  const windows = /^[A-Za-z]:\//.test(path) || path.startsWith('//')
  if (!windows && !path.startsWith('/')) return
  const matches = rows.filter(row => {
    if (row.kind !== 'worktree' || row.projectId !== project) return false
    const candidate = workspacePath(row.path)
    return windows ? candidate.toLowerCase() === path.toLowerCase() : candidate === path
  })
  return matches.length === 1 ? matches[0] : undefined
}

async function workspaceRows(orca: OrcaWorkerApi) {
  const list = await orca.host.call('workspace.list', {})
  if (list.truncated) throw Error('Workspace list is incomplete. Cannot safely bind a MantisBT project.')
  return list.workspaces
}

async function callerWorkspace(rows: Workspace[], caller: McpCaller) {
  const cwd = await normalizedPath(caller.cwd)
  const local = rows.filter(row => !row.hostId || row.hostId === 'local')
  const matches = (await Promise.all(local.map(async row => (await normalizedPath(row.path)) === cwd ? row : null))).filter(row => row !== null)
  const row = caller.workspaceId !== undefined ? resolveWorkspace(matches, caller.workspaceId)
    : matches.length === 1 ? matches[0] : undefined
  if (!row) throw Error('Open this Agent in an Orca workspace on the same host to read the selected MantisBT issue.')
  return row
}

async function workspaceSnapshot(orca: OrcaWorkerApi, row: Workspace) {
  const projects = await orca.host.call('project.list', {})
  if (projects.truncated) throw Error('Project list is incomplete. Cannot safely bind a MantisBT project.')
  const project = projects.projects.find(project => project.id === row.projectId)
  if (row.projectId && !project) return null
  const scope = JSON.stringify([project?.hostId || row.hostId || 'local', workspacePath(project?.path || row.path)])
  return { workspaceId: row.id, scope }
}
export type MantisClient = Pick<ReturnType<typeof mantisClient>,
  'listAttachments' | 'readAttachment' | 'transitionForm' |
  'addIssueComment' | 'editIssueComment' | 'deleteIssueComment' | 'issueStatuses' | 'updateIssueStatus' |
  'addIssueRelationship' | 'deleteIssueRelationship' |
  'previewIssueEdit' | 'updateIssueFields' |
  'issueAssignees' | 'updateAssignee' | 'searchIssues' | 'countIssues' | 'searchCatalog' | 'savedFilters'> & {
  image(issueId: string, fileId: string): Promise<string>
  projects(cursor: null, query: string): Promise<Page<Project>>
  projectInfo(id: string): Promise<Project>
  projectFields(id: string): Promise<FieldOption[]>
  detail(id: string, options?: { includeResolved?: boolean }): Promise<IssueDetail>
  subtasks(id: string): Promise<Issue[]>
}

export function createWorker(
  makeClient: (config: ReturnType<typeof connection>) => MantisClient = mantisClient,
  readScope?: (orca: OrcaWorkerApi) => Promise<string>,
  runCli: typeof runOrcaCli = runOrcaCli,
  startBridge?: (api: () => Promise<MantisClient>, currentIssue: (caller: McpCaller) => Promise<IssueDetail | null>,
    options: { prepareIssueWork: PrepareIssueWork }) => Promise<() => Promise<void>>,
) {
  return async function activate(orca: OrcaWorkerApi) {
    async function agentWorkspace(expectedWorkspaceId?: string) {
      const context = await orca.host.call('workspace.readContext', {})
      const workspaceId = context?.workspaceId
      if (!workspaceId) throw Error('Open a workspace before launching an Agent.')
      const workspace = resolveWorkspace(await workspaceRows(orca), workspaceId)
      if (!workspace || (expectedWorkspaceId !== undefined && workspace.id !== expectedWorkspaceId)) {
        throw Error('Workspace changed. Reopen MantisBT before launching an Agent.')
      }
      return workspace.id
    }
    async function readBindings() {
      return parseBindings((await orca.host.call('storage.get', { key: 'bindings.v1' })).value)
    }
    function requireAgentLaunchGrant() {
      if (!orca.grantedCapabilities.includes('agent:launch')) throw Error('Allow Agent launch in this plugin\'s access review first.')
    }
    const prepareIssueWork: PrepareIssueWork = async (caller, issueId, signal) => {
      async function snapshot() {
        requireAgentLaunchGrant()
        const { config, workspaceId, scope } = await connectionContext(caller)
        if (!workspaceId || !scope) throw Error('Open an Orca workspace before launching an Agent.')
        if (!config) throw Error('Connect an API token first.')
        const binding = (await readBindings())[scope]?.id
        signal.throwIfAborted()
        return { config, workspaceId, scope, binding }
      }
      const target = await snapshot()
      const agents = await installedAgents(args => runCli(args, signal), target.workspaceId)
      if (!agents.length) throw Error('No Agents are available in the calling workspace.')
      const issue = await clientFor(target.config).detail(issueId, { includeResolved: true })
      return {
        issue,
        agents,
        async launch(agent, prompt) {
          if (!agents.some(option => option.id === agent)) throw Error('Choose an available Agent.')
          const now = await snapshot()
          if (now.workspaceId !== target.workspaceId || now.scope !== target.scope || now.binding !== target.binding ||
              now.config.token !== target.config.token) {
            throw Error('The calling workspace binding or MantisBT connection changed. No Agent was launched.')
          }
          return launchAgent(runCli, target.workspaceId, agent, prompt)
        },
      }
    }
    let saving = false
    const maxAge = 2 * 60_000
    const issues = requestCache<Page<Issue>>(maxAge, 24)
    const issueCounts = requestCache<number>(maxAge, 24)
    const details = requestCache<IssueDetail>(maxAge)
    const subtasks = requestCache<Issue[]>(maxAge)
    const previews = requestCache<string>(30_000, 4)
    const storageWrites = new Map<string, Promise<unknown>>()
    async function queueWrite<T>(key: string, action: () => Promise<T>) {
      const previous = storageWrites.get(key) ?? Promise.resolve()
      const write = previous.catch(() => {}).then(action)
      storageWrites.set(key, write)
      try { return await write }
      finally { if (storageWrites.get(key) === write) storageWrites.delete(key) }
    }
    let active: { config: ReturnType<typeof connection>; client: MantisClient; expires: number } | undefined
    function clientFor(config: ReturnType<typeof connection>) {
      if (!active || active.config.url !== config.url || active.config.token !== config.token || active.expires <= Date.now()) {
        previews.clear()
        active = { config, client: makeClient(config), expires: Date.now() + maxAge }
      }
      return active.client
    }
    function clearRequests() {
      active = undefined
      issues.clear()
      issueCounts.clear()
      details.clear()
      subtasks.clear()
      previews.clear()
    }
    async function saved() {
      const { value } = await orca.host.call('secrets.get', { key: 'connection.v1' })
      if (!value) return null
      try { return connection(JSON.parse(value)) } catch { throw Error('Saved connection is invalid. Replace it in Settings.') }
    }
    async function activeWorkspace(caller?: McpCaller) {
      if (caller) {
        const row = await callerWorkspace(await workspaceRows(orca), caller)
        const snapshot = await workspaceSnapshot(orca, row)
        if (!snapshot) throw Error('Workspace project is unavailable. Reopen MantisBT.')
        return snapshot
      }
      // A focus change can race the host's workspace list. Read both again together.
      for (let attempt = 0; attempt < 2; attempt++) {
        const workspaceId = (await orca.host.call('workspace.readContext', {}))?.workspaceId ?? null
        if (readScope) return { workspaceId, scope: await readScope(orca) }
        if (!workspaceId) return { workspaceId: null, scope: 'source:mantisbt' }
        const row = resolveWorkspace(await workspaceRows(orca), workspaceId)
        const snapshot = row && await workspaceSnapshot(orca, row)
        if (snapshot) return snapshot
      }
      // A remote workspace can be focused without being listed on this host.
      return null
    }
    async function connectionContext(caller?: McpCaller) {
      const [workspace, config] = await Promise.all([activeWorkspace(caller), saved()])
      const scope = workspace && JSON.stringify([workspace.scope, config?.url || ''])
      return { config, workspaceId: workspace?.workspaceId ?? null, scope }
    }
    async function api(expectedSource?: string) {
      const config = await saved()
      if (!config) throw Error('Connect an API token first.')
      if (expectedSource !== undefined && expectedSource !== serverFingerprint(config.url)) {
        throw Error('The issue belongs to another MantisBT server or project.')
      }
      return clientFor(config)
    }
    async function fieldProject(input: { url: string; project: string }) {
      const config = await saved()
      if (!config || config.url !== input.url) throw Error('Workspace or server changed. Choose the project again.')
      if (!/^\d+$/.test(input.project)) throw Error('Invalid MantisBT ID.')
      return config
    }
    async function state(caller?: McpCaller): Promise<ConnectionState> {
      const { config, workspaceId, scope } = await connectionContext(caller)
      const bindings = await readBindings()
      const tab = (await orca.host.call('storage.get', { key: 'tab' })).value === 'all' ? 'all' : 'mine'
      const editorSource = config && serverFingerprint(config.url)
      return { configured: !!config, url: config?.url ?? '', workspaceId, ...(editorSource ? { editorSource } : {}), ...(scope ? { scope } : {}), binding: scope ? bindings[scope] ?? null : null, tab }
    }
    async function openEditor({ workspaceId, issue, signal }: { workspaceId?: string; issue?: EditorIssue; signal?: AbortSignal } = {}) {
      const targetId = workspaceId ?? (await orca.host.call('workspace.readContext', {}))?.workspaceId
      if (!targetId) throw Error('Open a local workspace before opening this in the editor.')
      const workspace = resolveWorkspace(await workspaceRows(orca), targetId)
      if (!workspace || (workspace.hostId && workspace.hostId !== 'local')
        || !isAbsolute(workspace.path) || /^[\\/]{2}wsl(?:\.localhost|\$)[\\/]/i.test(workspace.path)) {
        throw Error('Open a local workspace before opening this in the editor.')
      }
      const directory = join(workspace.path, '.orca')
      await mkdir(directory).catch(error => {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      })
      if (!(await lstat(directory)).isDirectory()) throw Error('The workspace .orca path must be a directory.')
      const homeFile = '.orca/MantisBT'
      const legacyFile = '.orca/MantisBT.mantisbt-view'
      let file = issue ? `.orca/MantisBT Issue ${issue.id} (${issue.project}-${issue.source.slice(0, 12)}).mantisbt-view` : homeFile
      const content = `${JSON.stringify(issue ?? {})}\n`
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
            if (!issue && (file === legacyFile || entry.size === 0)) break
            if (entry.size === Buffer.byteLength(content) && await readFile(launcher, 'utf8') === content) break
          }
          if (file === homeFile) {
            file = legacyFile
            continue
          }
          if (!entry.isFile()) throw Error('The editor launcher must be a regular file.')
          throw Error('The editor launcher no longer matches this issue.')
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
      const { id, project, scope, workspaceId } = record(input)
      if (!validIssueId(id) || id.length > 32 || !validIssueId(project) || project.length > 32 || typeof scope !== 'string' || typeof workspaceId !== 'string') throw Error('Invalid MantisBT ID.')
      const current = await state()
      if (current.workspaceId !== workspaceId || current.scope !== scope || current.binding?.id !== project || !current.editorSource) {
        throw Error('Workspace or project changed. Reopen the issue.')
      }
      return openEditor({ workspaceId, issue: { id, project, source: current.editorSource }, signal })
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
        const previous = await saved(), url = normalizeServer(input.url)
        const config = connection({ url, token: input.token || (previous?.url === url ? previous.token : '') })
        // Original source saves locally; later source reads surface offline/authentication errors.
        await orca.host.call('secrets.set', { key: 'connection.v1', value: JSON.stringify(config) })
        clearRequests()
        return await state()
      } finally { saving = false }
    })
    orca.panels.handle('connection.remove', async () => {
      if (saving) throw Error('Settings are being saved. Please wait.')
      saving = true
      try {
        await orca.host.call('secrets.delete', { key: 'connection.v1' })
        clearRequests()
        return await state()
      }
      finally { saving = false }
    })
    orca.panels.handle('project.bind', async input => {
      if (saving) throw Error('Settings are being saved. Please wait.')
      saving = true
      try {
        if (!input.scope || (await connectionContext()).scope !== input.scope) throw Error('Workspace or server changed. Choose the project again.')
        const project = await (await api()).projectInfo(input.id)
        if (!input.scope || (await connectionContext()).scope !== input.scope) throw Error('Workspace or server changed. Choose the project again.')
        const bindings = await readBindings()
        await orca.host.call('storage.set', { key: 'bindings.v1', value: { ...bindings, [input.scope]: project } })
        return project
      } finally { saving = false }
    })
    function viewKey({ scope, project, tab }: { scope: string; project: string; tab: string }) {
      if (!scope || !validIssueId(project) || !['mine', 'all'].includes(tab)) throw Error('Invalid MantisBT view.')
      return storageKey('issue-view', scope, project, tab)
    }
    orca.panels.handle('view.read', async input => {
      const key = viewKey(input)
      await storageWrites.get(key)?.catch(() => {})
      const { value } = await orca.host.call('storage.get', { key })
      return readView(value) ?? null
    })
    orca.panels.handle('view.remember', async input => {
      const key = viewKey(input)
      const value = readView(input.view)
      if (!value) throw Error('Invalid MantisBT view.')
      await queueWrite(key, async () => {
        await orca.host.call('storage.set', { key, value })
      })
      return { ok: true as const }
    })
    orca.panels.handle('view.save', async input => {
      if (!['mine', 'all'].includes(input.tab)) throw Error('Invalid MantisBT view.')
      await orca.host.call('storage.set', { key: 'tab', value: input.tab }); return { ok: true as const }
    })
    const activityOrderKey = 'activities.order.v1'
    orca.panels.handle('activities.order.read', async () => {
      await storageWrites.get(activityOrderKey)?.catch(() => {})
      const { value } = await orca.host.call('storage.get', { key: activityOrderKey })
      return value === 'newest' ? 'newest' : 'oldest'
    })
    orca.panels.handle('activities.order.save', async value => {
      if (value !== 'oldest' && value !== 'newest') throw Error('Invalid activity order.')
      await queueWrite(activityOrderKey, async () => {
        await orca.host.call('storage.set', { key: activityOrderKey, value })
      })
      return { ok: true as const }
    })
    orca.panels.handle('projects.list', async input => (await api()).projects(null, input?.query ?? ''))
    orca.panels.handle('fields.read', async input => {
      const config = await fieldProject(input)
      const key = storageKey('fields', config.url, input.project)
      await storageWrites.get(key)?.catch(() => {})
      const { value } = await orca.host.call('storage.get', { key })
      return normalizeLayout(value)
    })
    orca.panels.handle('fields.catalog', async input => clientFor(await fieldProject(input)).projectFields(input.project))
    const saveFieldLayout = async (input: { url: string; project: string }, update: (layout: ReturnType<typeof normalizeLayout>) => unknown) => {
      const config = await fieldProject(input)
      const key = storageKey('fields', config.url, input.project)
      return queueWrite(key, async () => {
        const { value } = await orca.host.call('storage.get', { key })
        const layout = normalizeLayout(update(normalizeLayout(value)))
        await orca.host.call('storage.set', { key, value: layout })
        return layout
      })
    }
    orca.panels.handle('fields.save', input => saveFieldLayout(input, ({ groupOrders, defaultStatusGroupOrder }) => ({
      ...input.layout, statusGroupOrder: undefined, groupOrders, defaultStatusGroupOrder,
    })))
    orca.panels.handle('fields.groupOrder.save', input => {
      const { groupBy, order } = input
      if (!isGroupKey(groupBy) || !Array.isArray(order)) throw Error('Invalid group order')
      return saveFieldLayout(input, layout => ({ ...layout, groupOrders: { ...layout.groupOrders, [groupBy]: order } }))
    })
    orca.panels.handle('fields.statusGroupOrder.default.save', input => {
      if (!Array.isArray(input.order)) throw Error('Invalid group order')
      const defaultStatusGroupOrder = normalizeGroupOrder('status', input.order)
      return saveFieldLayout(input, layout => {
        const groupOrders = { ...layout.groupOrders }
        const statusOrder = groupOrders.status
        if (defaultStatusGroupOrder.length && statusOrder?.length === defaultStatusGroupOrder.length &&
            defaultStatusGroupOrder.every((id, index) => id === statusOrder[index])) {
          delete groupOrders.status
        }
        return { ...layout, defaultStatusGroupOrder, groupOrders }
      })
    })
    async function readSelection(input: { scope: string; project: string }) {
      const key = storageKey('issue-selection', input.scope, input.project)
      await storageWrites.get(key)?.catch(() => {})
      const { value } = await orca.host.call('storage.get', { key })
      return readIssueSelection(value)
    }
    orca.panels.handle('issues.selection.read', readSelection)
    async function saveIssueSelection(raw: unknown, shouldWrite = () => true) {
      const { scope, project, id, revision, expectedId, expectedRevision } = record(raw)
      if (typeof scope !== 'string' || typeof project !== 'string'
        || (id !== null && !validIssueId(id)) || (expectedId !== undefined && !validIssueId(expectedId))
        || (revision !== undefined && !validRevision(revision))
        || (expectedRevision !== undefined && !validRevision(expectedRevision))) throw Error('Invalid MantisBT ID.')
      // Use the originating panel's scope even if the workspace has just changed.
      const key = storageKey('issue-selection', scope, project)
      await queueWrite(key, async () => {
        if (expectedId !== undefined) {
          const current = readIssueSelection((await orca.host.call('storage.get', { key })).value)
          if (current.id !== expectedId || current.revision !== expectedRevision) return
        }
        if (!shouldWrite()) return
        const value = id && revision ? { id, revision } : id
        await orca.host.call('storage.set', { key, value })
      })
      return { ok: true as const }
    }
    orca.panels.handle('issues.selection.save', raw => saveIssueSelection(raw))
    registerEditorSidebar(orca, runCli, state, saveIssueSelection)
    async function actionContext(target: IssueTarget) {
      if (!validIssueId(target.id) || !validIssueId(target.project)) throw Error('Invalid MantisBT ID.')
      const [{ config, scope }, bindings] = await Promise.all([connectionContext(), readBindings()])
      if (saving || !config || !scope || scope !== target.scope || bindings[scope]?.id !== target.project
        || issueUrl(config, target.id) !== target.url) {
        throw Error('Workspace or project changed. Reopen the issue.')
      }
      return config
    }
    async function statusPreview(client: MantisClient, target: IssueTarget) {
      const preview = await client.issueStatuses(target.id)
      if (preview.issue_id !== target.id || preview.project_id !== target.project) {
        throw Error('The issue belongs to another MantisBT server or project.')
      }
      return preview
    }
    const stagedFiles = new Map<string, StagedCommentFiles>()
    function forgetStagedFiles(panelId: string) {
      const upload = stagedFiles.get(panelId)
      if (upload) clearTimeout(upload.timer)
      stagedFiles.delete(panelId)
    }
    orca.panels.handle('issues.commentFiles.stage', async ({ target, uploadId, offset, chunk }, { panel, signal }) => {
      if (!validRevision(uploadId) || !Number.isSafeInteger(offset) || offset < 0 ||
          typeof chunk !== 'string' || !chunk.length || chunk.length > commentFileChunkLength ||
          (offset > 0 && offset % commentFileChunkLength !== 0) ||
          Buffer.byteLength(chunk) > 48 * 1024) throw Error('Invalid comment attachment.')
      const key = commentTargetKey(target)
      if (offset === 0) {
        const { token } = await actionContext(target)
        signal.throwIfAborted()
        forgetStagedFiles(panel.id)
        if (stagedFiles.size >= 4) throw Error('Too many comment uploads are in progress. Try again shortly.')
        const timer = setTimeout(() => forgetStagedFiles(panel.id), 120_000)
        timer.unref()
        stagedFiles.set(panel.id, { id: uploadId, target: key, token, chunks: [], length: 0, timer })
      }
      const upload = stagedFiles.get(panel.id)
      if (!upload || upload.id !== uploadId || upload.target !== key || upload.length !== offset) {
        throw Error('The attachment upload expired or changed. Try again.')
      }
      if (upload.length + chunk.length > commentStageMaxLength) {
        forgetStagedFiles(panel.id)
        throw Error('Comment attachments exceed the upload limit.')
      }
      upload.chunks.push(chunk)
      upload.length += chunk.length
      return { ok: true as const }
    })
    orca.panels.handle('issues.change', async (target, { panel, signal }) => {
      const change = readChange(target.change)
      const upload = change.uploadId ? stagedFiles.get(panel.id) : undefined
      if (change.uploadId && (!upload || upload.id !== change.uploadId || upload.target !== commentTargetKey(target))) {
        throw Error('The attachment upload expired or changed. Try again.')
      }
      if (upload) forgetStagedFiles(panel.id)
      const config = await actionContext(target)
      if (upload && upload.token !== config.token) throw Error('The MantisBT connection changed. No changes were sent.')
      const files = upload ? readCommentFiles(upload.chunks.join('')) : undefined
      const client = clientFor(config)
      signal.throwIfAborted()
      await statusPreview(client, target)
      if ((await actionContext(target)).token !== config.token) throw Error('The MantisBT connection changed. No changes were sent.')
      signal.throwIfAborted()
      const { status } = await client.addIssueComment({ issueId: target.id, text: change.text, expectedIssueUrl: target.url,
        ...(files ? { files } : {}) }).finally(clearRequests)
      return { status }
    })
    orca.panels.handle('issues.subtasks', ({ id, source }) => subtasks.load(JSON.stringify([id, source]), async () => (await api(source)).subtasks(id)))
    orca.panels.handle('issues.detail', ({ id, source }) => details.load(JSON.stringify([id, source]), async () => (await api(source)).detail(id, { includeResolved: true }), detail => !detail.commentsError))
    orca.panels.handle('images.preview', async ({ issueId, fileId, source, offset = 0 }) => {
      // Orca caps each JSON reply at 1 MiB, including the base64 expansion.
      const chunkSize = 768 * 1024
      if (!Number.isSafeInteger(offset) || offset < 0 || offset % chunkSize) throw Error('Invalid image offset.')
      const client = await api(source)
      const key = JSON.stringify([issueId, fileId])
      const url = await previews.load(key, () => client.image(issueId, fileId), data => data.length > chunkSize)
      if (offset >= url.length) throw Error('Invalid image offset.')
      const end = offset + chunkSize
      if (end >= url.length) previews.forget(key)
      return { data: url.slice(offset, end), next: end < url.length ? end : null }
    })
    orca.panels.handle('issues.search', ({ project, cursor, query }) =>
      issues.load(JSON.stringify([project, cursor, query]), async () => (await api()).searchIssues(project, cursor, query)))
    orca.panels.handle('issues.catalog', async ({ project }) => (await api()).searchCatalog(project))
    orca.panels.handle('issues.count', ({ project, query }) =>
      issueCounts.load(JSON.stringify([project, query]), async () => (await api()).countIssues(project, query)))
    orca.panels.handle('agent.options', async () => {
      requireAgentLaunchGrant()
      const workspaceId = await agentWorkspace()
      return { workspaceId, agents: await installedAgents(runCli, workspaceId) }
    })
    orca.panels.handle('agent.launch', async raw => {
      requireAgentLaunchGrant()
      const { workspaceId, agent, prompt } = record(raw)
      if (typeof workspaceId !== 'string' || typeof agent !== 'string' || typeof prompt !== 'string' || !prompt.trim()) throw Error('Choose an Agent and review its issue prompt.')
      return launchAgent(runCli, await agentWorkspace(workspaceId), agent, prompt)
    })
    if (startBridge) {
      // Orca keeps workers with a launch hook resident. Supply the workspace ID to disambiguate
      // terminal sessions whose workspaces share a directory; native chats can use their cwd.
      orca.hooks.on('agent.launch.before', (event, next) => event.workspaceId
        ? next({ ...event, env: { ...event.env, MANTISBT_ORCA_WORKSPACE_ID: event.workspaceId } })
        : next(event))
      return startBridge(async () => {
        const config = await saved()
        if (!config) throw Error('Connect an API token first.')
        const mantis = clientFor(config)
        async function checkConnection() {
          const current = await saved()
          if (current?.url !== config?.url || current?.token !== config?.token) {
            throw Error('The MantisBT connection changed. No changes were sent.')
          }
        }
        return {
          ...mantis,
          async updateAssignee(input) {
            await checkConnection()
            return mantis.updateAssignee(input).finally(clearRequests)
          },
          async updateIssueStatus(input) {
            await checkConnection()
            return mantis.updateIssueStatus(input).finally(clearRequests)
          },
          async updateIssueFields(input) {
            await checkConnection()
            return mantis.updateIssueFields(input).finally(clearRequests)
          },
          addIssueComment: input => mantis.addIssueComment(input).finally(clearRequests),
          editIssueComment: input => mantis.editIssueComment(input).finally(clearRequests),
          async deleteIssueComment(input) {
            await checkConnection()
            input.signal?.throwIfAborted()
            return mantis.deleteIssueComment(input).finally(clearRequests)
          },
          async addIssueRelationship(input) {
            await checkConnection()
            input.signal?.throwIfAborted()
            return mantis.addIssueRelationship(input).finally(clearRequests)
          },
          async deleteIssueRelationship(input) {
            await checkConnection()
            input.signal?.throwIfAborted()
            return mantis.deleteIssueRelationship(input).finally(clearRequests)
          },
        }
      }, async caller => {
        const { scope, binding } = await state(caller)
        if (!scope || !binding) return null
        const { id } = await readSelection({ scope, project: binding.id })
        if (!id) return null
        const config = await saved()
        if (!config || JSON.parse(scope)[1] !== config.url) throw Error('The MantisBT connection changed. Retry the request.')
        return clientFor(config).detail(id, { includeResolved: true })
      }, { prepareIssueWork })
    }
  }
}

let closeBridge: (() => Promise<void>) | undefined
export default async function activate(orca: OrcaWorkerApi) {
  closeBridge = await createWorker(undefined, undefined, undefined, async (api, currentIssue, options) => {
    try {
      const { startMcpBridge } = await import('../mcp/bridge.mjs')
      return await startMcpBridge(api, currentIssue, options)
    } catch (cause) {
      const failure = record(cause)
      const reason = 'code' in failure ? String(failure.code) : 'bridge startup failed'
      orca.log(`MantisBT MCP could not start (${reason}). Check the MCP dependencies and reload the plugin.`)
      return async () => {}
    }
  })(orca)
}

export async function deactivate() {
  await closeBridge?.()
}
