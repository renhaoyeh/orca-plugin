import { randomUUID } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import { record } from './json.ts'
import { validIssueId, type ConnectionState, type SidebarIssue } from './protocol.ts'
import type { runOrcaCli } from './agent-launch.ts'

export function registerEditorSidebar(
  orca: OrcaWorkerApi,
  runCli: typeof runOrcaCli,
  readConnection: () => Promise<ConnectionState>,
  saveIssue: (selection: SidebarIssue & { revision: string }, current: () => boolean) => Promise<unknown>,
) {
  let pluginKey: string | undefined
  let discovery: Promise<string | undefined> | undefined
  function findSidebarPlugin() {
    if (pluginKey) return Promise.resolve(pluginKey)
    return discovery ??= runCli(['plugin', 'list', '--environment', 'local', '--json']).then(result => {
      const { plugins } = record(result)
      if (!Array.isArray(plugins)) return
      const [key, duplicate] = plugins.map(plugin => record(plugin).pluginKey)
        .filter((value): value is string => typeof value === 'string' && value.endsWith('.mantisbt'))
      if (!duplicate) pluginKey = key
      return pluginKey
    }).finally(() => { discovery = undefined })
  }

  let latestClick = 0
  orca.panels.handle('view.openSidebar', async (input, { panel, signal }) => {
    const { id, project, workspaceId, scope } = record(input)
    if (panel.surface !== 'editor' || !validIssueId(id) || id.length > 32 || !validIssueId(project) || project.length > 32
      || typeof workspaceId !== 'string' || !workspaceId || typeof scope !== 'string') return { opened: false }
    const click = ++latestClick
    const current = () => !signal.aborted && click === latestClick
    const connection = await readConnection()
    if (!current()) return { opened: true }
    if (!connection.configured || connection.workspaceId !== workspaceId || connection.scope !== scope
      || connection.binding?.id !== project) return { opened: false }

    let key: string | undefined
    try {
      const issue = { id, project, scope, workspaceId }
      await saveIssue({ ...issue, revision: randomUUID() }, current)
      // Save before revealing so a newly mounted sidebar can restore the same issue.
      if (!current()) return { opened: true }
      orca.panels.post('sidebar.issueSelected', issue)
      key = await findSidebarPlugin()
      if (!current()) return { opened: true }
      if (!key) return { opened: false }
      const context = await orca.host.call('workspace.readContext', {})
      if (!current() || context?.workspaceId !== workspaceId) return { opened: true }
      await runCli(['plugin', 'open', key, '--panel', 'issues', '--environment', 'local', '--json'], signal)
      return { opened: true }
    } catch {
      if (key && current() && pluginKey === key) pluginKey = undefined
      return { opened: !current() }
    }
  })

  orca.panels.handle('connection.read', (_input, { panel }) => {
    if (panel.surface === 'editor') void findSidebarPlugin().catch(() => {})
    return readConnection()
  })
}
