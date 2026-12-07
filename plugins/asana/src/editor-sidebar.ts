import type { OrcaWorkerApi } from 'orca/worker'
import { record } from './json.ts'
import { validId, type ConnectionState, type EditorSidebar } from './protocol.ts'

export function connectEditorSidebar(
  orca: OrcaWorkerApi,
  activeConnection: () => Promise<ConnectionState>,
  runCli: (args: string[], signal?: AbortSignal) => Promise<unknown>,
) {
  type Editor = { workspaceId: string; project: string | null; renew: () => void }
  type Reveal = 'opened' | 'superseded' | 'unavailable'
  const editors = new Map<string, Editor>()
  const selections = new Map<string, NonNullable<EditorSidebar['task']>>()
  const read = (workspaceId: string): EditorSidebar | null => {
    const selected = selections.get(workspaceId)
    let editorIsOpen = false
    for (const editor of editors.values()) {
      if (editor.workspaceId !== workspaceId) continue
      if (selected && editor.project === selected.project) return { workspaceId, task: selected }
      editorIsOpen = true
    }
    return editorIsOpen ? { workspaceId, task: null } : null
  }
  const notify = (workspaceId: string) => orca.panels.post('sidebar.changed', { workspaceId })

  async function reveal(workspaceId: string, current: () => boolean, signal: AbortSignal): Promise<Reveal> {
    const { plugins } = record(await runCli(['plugin', 'list', '--environment', 'local', '--json'], signal))
    if (!current()) return 'superseded'
    if (!Array.isArray(plugins)) return 'unavailable'
    const keys = plugins.map(plugin => record(plugin).pluginKey)
      .filter((key): key is string => typeof key === 'string' && key.endsWith('.asana'))
    const [key, duplicate] = keys
    if (!key || duplicate) return 'unavailable'
    const context = await orca.host.call('workspace.readContext', {})
    if (!current() || context?.workspaceId !== workspaceId) return 'superseded'
    await runCli(['plugin', 'open', key, '--panel', 'issues', '--environment', 'local', '--json'], signal)
    return 'opened'
  }

  orca.panels.handle('sidebar.watchEditor', ({ workspaceId, project }, { panel, signal }) => {
    if (panel.surface !== 'editor' || !workspaceId || (project !== null && !validId(project))) return null
    signal.throwIfAborted()
    return new Promise<null>(resolve => {
      const previous = editors.get(panel.id)
      const sameWorkspace = previous?.workspaceId === workspaceId
      const sameProject = sameWorkspace && previous.project === project
      const stop = () => {
        signal.removeEventListener('abort', stop)
        if (editors.get(panel.id) === editor) {
          editors.delete(panel.id)
          notify(workspaceId)
        }
        resolve(null)
      }
      const editor: Editor = { workspaceId, project, renew: stop }
      if (sameWorkspace && !sameProject) selections.delete(workspaceId)
      editors.set(panel.id, editor)
      previous?.renew()
      signal.addEventListener('abort', stop, { once: true })
      if (previous && !sameWorkspace) notify(previous.workspaceId)
      if (!sameProject) notify(workspaceId)
    })
  })
  orca.panels.handle('sidebar.read', ({ workspaceId }) => read(workspaceId))
  let latestClick = 0
  orca.panels.handle('sidebar.select', async ({ workspaceId, project, id }, { panel, signal }) => {
    if (panel.surface !== 'editor' || !validId(id) || !validId(project)) return { opened: false }
    const click = ++latestClick
    const connection = await activeConnection()
    signal.throwIfAborted()
    if (click !== latestClick) return { opened: true }
    const editor = editors.get(panel.id)
    if (!connection.configured || connection.workspaceId !== workspaceId || connection.binding?.id !== project
      || editor?.workspaceId !== workspaceId || editor.project !== project) return { opened: false }
    const selected = { id, project }
    selections.set(workspaceId, selected)
    notify(workspaceId)
    const current = () => !signal.aborted && click === latestClick && selections.get(workspaceId) === selected
      && editors.get(panel.id)?.workspaceId === workspaceId
    const result = await reveal(workspaceId, current, signal).catch((): Reveal => current() ? 'unavailable' : 'superseded')
    if (result === 'unavailable' && selections.get(workspaceId) === selected) {
      selections.delete(workspaceId)
      notify(workspaceId)
    }
    return { opened: result !== 'unavailable' || click !== latestClick }
  })
  orca.panels.handle('sidebar.clear', ({ workspaceId, project, id }, { panel }) => {
    const task = read(workspaceId)?.task
    if (panel.surface === 'panel' && task?.project === project && task.id === id) {
      selections.delete(workspaceId)
      notify(workspaceId)
    }
    return null
  })
  return read
}
