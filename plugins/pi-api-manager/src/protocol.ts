export const models = [
  'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna',
] as const
export type Model = typeof models[number]
export const defaultModel: Model = 'gpt-6.1-sol'

export type Account = { id: string; label: string }
export type Binding = { projectId: string; accountId: string; model: Model }
export type Project = { id: string; name: string; path: string; kind: 'git' | 'folder'; hidden?: boolean }
export type ActiveProject =
  | { kind: 'project'; project: Project; workspaceId: string; binding: Binding | null }
  | { kind: 'unavailable'; reason: string }
export type ManagerState = {
  accounts: Account[]
  active: ActiveProject
  protectedStorage: boolean
}

declare module 'orca' {
  interface PluginRequests {
    'manager.state': { output: ManagerState }
    'account.save': { input: { id?: string; label: string; key: string }; output: ManagerState }
    'account.remove': { input: { id: string }; output: ManagerState }
    'project.bind': { input: { projectId: string; accountId: string | null; model: Model }; output: ManagerState }
  }
}
