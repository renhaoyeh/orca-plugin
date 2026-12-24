import { randomUUID } from 'node:crypto'
import { posix, win32 } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { configKey, isAccountId, isId, isKey, isLabel, isModel, parseConfig, record, type Config } from './config'
import { planLaunch } from './launch'
import type { ActiveProject, ManagerState } from './protocol'


// Orca 1.4 can send a legacy repoId::absolutePath in agent.launch.before
// while workspace.list returns the durable identity:wt2:... identifier.
// Match both the exact project ID and full absolute path; never use focus.
type Workspace = { id: string; projectId?: string | null; path: string; hostId: string | null; kind: 'worktree' | 'folder' }

function comparablePath(path: string): string | undefined {
  if (/[\x00-\x1f]/.test(path)) return undefined
  const windows = /^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\]/.test(path)
  const parts = path.split(windows ? /[\\/]/ : '/')
  if (parts.some(part => part === '.' || part === '..')) return undefined
  if (windows) return win32.normalize(path).toLowerCase()
  return posix.isAbsolute(path) ? posix.normalize(path) : undefined
}

export function resolveLaunchWorkspace(workspaces: Workspace[], workspaceId: string, kind: 'worktree' | 'folder' | null): Workspace | undefined {
  const direct = workspaces.filter(row => row.id === workspaceId)
  if (direct.length) return direct.length === 1 ? direct[0] : undefined
  if (kind !== 'worktree') return undefined
  const separator = workspaceId.indexOf('::')
  if (separator <= 0) return undefined
  const projectId = workspaceId.slice(0, separator)
  const path = comparablePath(workspaceId.slice(separator + 2))
  if (!path) return undefined
  const matches = workspaces.filter(row => row.kind === 'worktree' && row.projectId === projectId && comparablePath(row.path) === path)
  return matches.length === 1 ? matches[0] : undefined
}

export default function activate(orca: OrcaWorkerApi) {
  async function config(): Promise<Config> {
    const { value } = await orca.host.call('secrets.get', { key: configKey })
    try { return parseConfig(value) } catch { throw Error('Saved configuration is invalid. No API key was injected.') }
  }
  async function activeProject(current: Config): Promise<ActiveProject> {
    const context = await orca.host.call('workspace.readContext', {})
    const workspaceId = context?.workspaceId
    if (!workspaceId) return { kind: 'unavailable', reason: 'Select a project in the sidebar.' }
    const [workspaces, projects] = await Promise.all([
      orca.host.call('workspace.list', {}), orca.host.call('project.list', {}),
    ])
    if (workspaces.truncated || projects.truncated) return { kind: 'unavailable', reason: 'Project list is incomplete. Refresh to retry.' }
    const workspace = workspaces.workspaces.find(row => row.id === workspaceId)
    if (!workspace || workspace.hostId !== 'local' || !workspace.projectId) return { kind: 'unavailable', reason: 'Select a registered local project.' }
    const project = projects.projects.find(row => row.id === workspace.projectId && row.hostId === 'local')
    if (!project) return { kind: 'unavailable', reason: 'The selected local project is unavailable.' }
    const { id, name, path, kind, hidden } = project
    const binding = current.bindings.find(row => row.projectId === id) ?? null
    return { kind: 'project', workspaceId, project: { id, name, path, kind, ...(hidden ? { hidden } : {}) }, binding }
  }
  async function state(): Promise<ManagerState> {
    const [current, protection] = await Promise.all([config(), orca.host.call('secrets.protection', {})])
    return {
      accounts: current.accounts.map(({ id, label }) => ({ id, label })),
      active: await activeProject(current),
      protectedStorage: protection.status === 'os-keyring',
    }
  }

  // Keep credentials and bindings in one encrypted record so deleting an
  // account and its bindings cannot leave a partially saved configuration.
  // Serialize panel writes; never return API keys to the panel.
  let writeQueue: Promise<unknown> = Promise.resolve()
  function mutate(change: (current: Config) => Promise<Config> | Config): Promise<ManagerState> {
    const operation = writeQueue.then(async () => {
      const protection = await orca.host.call('secrets.protection', {})
      if (protection.status !== 'os-keyring') throw Error('Encrypted storage is unavailable on this computer.')
      const next = await change(await config())
      try { await orca.host.call('secrets.set', { key: configKey, value: JSON.stringify(next) }) }
      catch { throw Error('Could not save encrypted configuration.') }
      return state()
    })
    writeQueue = operation.catch(() => undefined)
    return operation
  }
  orca.panels.handle('manager.state', () => state())
  orca.panels.handle('account.save', raw => {
    const { id, label, key } = record(raw)
    if (id !== undefined && !isAccountId(id)) throw Error('Invalid account.')
    if (!isLabel(label) || typeof key !== 'string') throw Error('Enter a valid account name and API key.')
    if (key && !isKey(key.trim())) throw Error('Enter a valid OpenAI API key.')
    return mutate(current => {
      const previous = id === undefined ? undefined : current.accounts.find(account => account.id === id)
      if (id !== undefined && !previous) throw Error('Account no longer exists.')
      const savedKey = key.trim() || previous?.key
      if (!savedKey) throw Error('Enter an OpenAI API key.')
      const name = label.trim()
      if (current.accounts.some(account => account.id !== id && account.label.toLowerCase() === name.toLowerCase())) throw Error('That account name is already used.')
      const saved = { id: previous?.id ?? randomUUID(), label: name, key: savedKey }
      return { ...current, accounts: previous ? current.accounts.map(account => account.id === saved.id ? saved : account) : [...current.accounts, saved] }
    })
  })
  orca.panels.handle('account.remove', raw => {
    const { id } = record(raw)
    if (!isAccountId(id)) throw Error('Invalid account.')
    return mutate(current => ({
      accounts: current.accounts.filter(account => account.id !== id),
      bindings: current.bindings.filter(binding => binding.accountId !== id),
    }))
  })
  orca.panels.handle('project.bind', raw => {
    const { projectId, accountId, model } = record(raw)
    if (!isId(projectId) || (accountId !== null && !isAccountId(accountId)) || !isModel(model)) throw Error('Invalid project assignment.')
    return mutate(async current => {
      const active = await activeProject(current)
      if (active.kind !== 'project' || active.project.id !== projectId) throw Error('Selected project changed or is unavailable. Refresh the panel.')
      if (accountId === null) return { ...current, bindings: current.bindings.filter(binding => binding.projectId !== projectId) }
      if (!current.accounts.some(account => account.id === accountId)) throw Error('Account no longer exists.')
      return { ...current, bindings: [...current.bindings.filter(binding => binding.projectId !== projectId), { projectId, accountId, model }] }
    })
  })
  orca.hooks.on('agent.launch.before', async (event, next) => {
    if (event.agent !== 'pi' || !event.workspaceId) return next(event)
    try {
      // No binding means no change. Do not infer from the focused tab, path
      // substring, folder name, or a remote host using the same project ID.
      const [current, list] = await Promise.all([config(), orca.host.call('workspace.list', {})])
      if (list.truncated) { orca.log('Pi API Manager: launch skipped (workspace list incomplete)'); return next(event) }
      const workspace = resolveLaunchWorkspace(list.workspaces, event.workspaceId, event.workspaceKind)
      if (!workspace || workspace.hostId !== 'local' || !workspace.projectId) { orca.log('Pi API Manager: launch skipped (workspace identity unavailable)'); return next(event) }
      const binding = current.bindings.find(item => item.projectId === workspace.projectId)
      if (!binding) { orca.log('Pi API Manager: launch skipped (project not bound)'); return next(event) }
      const account = current.accounts.find(item => item.id === binding.accountId)
      if (!account) return { deny: 'Pi API Manager: the assigned account is unavailable.' }
      const decision = planLaunch({ event, account, binding })
      orca.log(`Pi API Manager: launch decision ${decision.kind}`)
      if (decision.kind === 'deny') return { deny: decision.reason }
      return next(decision.kind === 'inject' ? decision.event : event)
    } catch {
      orca.log('Pi API Manager: launch skipped (configuration or host request failed)')
      // Never leak a token through an error or log. On unknown identity or
      // storage failure, pass untouched rather than inject under uncertainty.
      return next(event)
    }
  })
}
