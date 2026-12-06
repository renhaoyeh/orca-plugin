export type InstructionTarget = {
  id: 'codex' | 'claude'
  path: string
  exists: boolean | null
  state: 'connected' | 'unconnected' | 'migration' | 'overridden' | 'unavailable'
}
export type InstructionsView = { common: string; commonPath: string; commonRevision: string; commonExists: boolean; targets: InstructionTarget[] }
export type InstructionPreview = { targetId: InstructionTarget['id']; revision: string; path: string; addition: string; removePath?: string }

declare module 'orca' {
  interface PluginRequests {
    'instructions.read': { output: InstructionsView }
    'instructions.save-common': { input: { content: string; revision: string }; output: InstructionsView }
    'instructions.preview': { input: { targetId: InstructionTarget['id'] }; output: InstructionPreview }
    'instructions.apply': { input: { targetId: InstructionTarget['id']; revision: string }; output: InstructionsView }
  }
}
