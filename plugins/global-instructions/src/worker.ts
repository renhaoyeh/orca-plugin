import type { OrcaWorkerApi } from 'orca/worker'
import { createAgentSkills } from './agent-skills.ts'
import { createInstructionStore } from './instructions.ts'
import { isMcpToolAction, isMcpToolId, launchToolAgent, readMcpServers, readToolStatus, readToolVersions, testMcpTool } from './mcp-tools.ts'
import { launchPluginUpdateAgent, readPluginUpdate } from './plugin-update.ts'
import type { LaunchedAgent } from './protocol.ts'

export default function activate(orca: OrcaWorkerApi) {
  const instructions = createInstructionStore()
  const skills = createAgentSkills()
  void skills.status()
  orca.panels.handle('skills.status', skills.status)
  orca.panels.handle('skills.manage', skills.manage)
  async function startAgent(launch: (workspaceId: string) => Promise<LaunchedAgent>): Promise<LaunchedAgent> {
    if (!orca.grantedCapabilities.includes('agent:launch')) throw Error('Allow Agent launch in this plugin\'s access review first.')
    const workspaceId = (await orca.host.call('workspace.readContext', {}))?.workspaceId
    if (!workspaceId) throw Error('Open a workspace before launching an Agent.')
    return launch(workspaceId)
  }
  orca.panels.handle('instructions.read', instructions.read)
  orca.panels.handle('instructions.save-common', ({ content, revision }) => instructions.save(content, revision))
  orca.panels.handle('instructions.preview', ({ targetId }) => instructions.preview(targetId))
  orca.panels.handle('instructions.apply', ({ targetId, revision }) => instructions.apply(targetId, revision))
  orca.panels.handle('tools.status', readToolStatus)
  orca.panels.handle('mcp.servers', readMcpServers)
  orca.panels.handle('tools.test', ({ toolId }) => {
    if (!isMcpToolId(toolId)) throw Error('Choose a tool to install.')
    return testMcpTool(toolId)
  })
  orca.panels.handle('windows-tools.available', () => process.platform === 'win32' && process.arch === 'x64')
  orca.panels.handle('tools.versions', () => readToolVersions())
  orca.panels.handle('plugin.version', readPluginUpdate)
  orca.panels.handle('plugin.upgrade', () => startAgent(launchPluginUpdateAgent))
  orca.panels.handle('tools.manage', ({ toolId, action }) => {
    if (!isMcpToolId(toolId) || !isMcpToolAction(action)) throw Error('Choose a tool to install.')
    return startAgent(workspaceId => launchToolAgent({ toolId, action, workspaceId }))
  })
}
