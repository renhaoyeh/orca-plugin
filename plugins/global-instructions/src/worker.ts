import type { OrcaWorkerApi } from 'orca/worker'
import { createInstructionStore } from './instructions.ts'
import { isMcpToolAction, isMcpToolId, launchToolAgent, readMcpServers, readToolStatus, readToolVersions, testMcpTool } from './mcp-tools.ts'

export default function activate(orca: OrcaWorkerApi) {
  const instructions = createInstructionStore()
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
  orca.panels.handle('tools.versions', () => readToolVersions())
  orca.panels.handle('tools.manage', async ({ toolId, action }) => {
    if (!isMcpToolId(toolId) || !isMcpToolAction(action)) throw Error('Choose a tool to install.')
    if (!orca.grantedCapabilities.includes('agent:launch')) throw Error('Allow Agent launch in this plugin\'s access review first.')
    const workspaceId = (await orca.host.call('workspace.readContext', {}))?.workspaceId
    if (!workspaceId) throw Error('Open a workspace before launching an Agent.')
    await launchToolAgent({ toolId, action, workspaceId })
    return { started: true }
  })
}
