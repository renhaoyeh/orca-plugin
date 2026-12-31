export type InstructionTarget = {
  id: 'codex' | 'claude'
  path: string
  exists: boolean | null
  state: 'connected' | 'unconnected' | 'migration' | 'overridden' | 'unavailable'
}
export type InstructionsView = { common: string; commonPath: string; commonRevision: string; commonExists: boolean; targets: InstructionTarget[] }
export type InstructionPreview = { targetId: InstructionTarget['id']; revision: string; path: string; addition: string; removePath?: string }
export const agentSkillIds = ['mantis-triage', 'mantis-resolve', 'mantis-update', 'mantis-link'] as const
export type AgentSkillId = typeof agentSkillIds[number]
export type AgentSkillStatus = { id: AgentSkillId; state: 'missing' | 'installed' | 'modified' | 'unavailable' }

declare module 'orca' {
  interface PluginRequests {
    'instructions.read': { output: InstructionsView }
    'instructions.save-common': { input: { content: string; revision: string }; output: InstructionsView }
    'instructions.preview': { input: { targetId: InstructionTarget['id'] }; output: InstructionPreview }
    'instructions.apply': { input: { targetId: InstructionTarget['id']; revision: string }; output: InstructionsView }
    'tools.status': { output: McpToolStatus[] }
    'skills.status': { output: AgentSkillStatus[] }
    'skills.manage': { input: { id: AgentSkillStatus['id']; action: 'install' | 'uninstall' }; output: AgentSkillStatus[] }
    'windows-tools.available': { output: boolean }
    'tools.versions': { output: McpToolVersion[] }
    'tools.manage': { input: { toolId: McpToolId; action: McpToolAction }; output: LaunchedAgent }
    'tools.test': { input: { toolId: McpToolId }; output: McpToolTest }
    'mcp.servers': { output: McpServerView[] }
    'plugin.version': { output: PluginUpdate }
    'plugin.upgrade': { output: LaunchedAgent }
  }
}

/** The tab of the agent session a panel button started; its status events carry `paneKey` `<tabId>:<leafId>`. `null` when Orca did not report it. */
export type LaunchedAgent = { tabId: string | null }

export type PluginUpdate = { kind: 'current'; installed: string | undefined } | { kind: 'newer'; installed: string; latest: string }

export type McpToolId = 'vs-mcp' | 'rl-devtools'
export type McpToolVersion = { id: McpToolId; version: string; updateAvailable: boolean }
export type McpToolAction = 'install' | 'update' | 'uninstall'
export type McpToolTest =
  | { connected: true; server: string; version: string }
  | { connected: false; reason: 'not-installed' | 'no-response' | 'invalid-response' }
export type McpServerView = {
  name: string
  plugin: string | undefined
  pluginStatus: string | undefined
  state: 'on' | 'partial' | 'off'
  agentsOff: string[]
}
export type McpToolStatus = { id: McpToolId; state: 'installed' | 'partial' | 'missing' | 'unsupported' }
