export const providers = {
  codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity',
  gemini: 'Gemini', opencodeGo: 'OpenCode Go', kimi: 'Kimi Code', minimax: 'MiniMax',
  grok: 'Grok', cursor: 'Cursor', zcode: 'ZCode / GLM', muse: 'Muse Code',
  opencode: 'OpenCode', devin: 'Devin',
} as const

export type Provider = keyof typeof providers
export type UsageWindow = {
  kind: 'session' | 'weekly' | 'fableWeekly' | 'monthly' | 'bucket'
  label: string
  minutes: number
  used: number
  resetsAt: number
}
export type UsageRow = {
  key: string
  provider: Provider
  label: string
  detail: string
  system: boolean
  active: boolean
  plan: string
  status: 'available' | 'unavailable' | 'loading' | 'sign-in' | 'error'
  checkedAt: number
  windows: UsageWindow[]
}

export const balanceStatusCodes = [
  'disabled', 'waiting', 'pool-too-small', 'current-outside-pool', 'current-unavailable',
  'no-alternative', 'not-better', 'cooldown', 'switching', 'switched', 'switch-unconfirmed', 'error',
] as const
export type BalanceStatusCode = typeof balanceStatusCodes[number]
export type BalanceSettings = { enabled: boolean; accountIds: string[] }
export type BalanceAccount = { id: string; label: string; active: boolean; needsSignIn: boolean }
export type BalanceEvaluation = {
  code: BalanceStatusCode
  checkedAt: number
  currentAccountId?: string
  currentScore?: number
  targetAccountId?: string
  targetScore?: number
  lastAttemptAt: number
  lastSwitchAt: number
}
export type BalanceView = {
  settings: BalanceSettings
  accounts: BalanceAccount[]
  currentAccountId: string
  next: BalanceEvaluation
  nextCheckAt?: number
  lastSwitchFromId?: string
  lastSwitchToId?: string
  evaluation: BalanceEvaluation
}
export type UsageReadResult = { rows: UsageRow[]; balance: BalanceView }

declare module 'orca' {
  interface PluginRequests {
    'usage.read': { output: UsageReadResult }
    'usage.balance.write': { input: BalanceSettings; output: BalanceView }
    'instructions.read': { output: InstructionsView }
    'instructions.save-common': { input: { content: string; revision: string }; output: InstructionsView }
    'instructions.preview': { input: { targetId: InstructionTarget['id'] }; output: InstructionPreview }
    'instructions.apply': { input: { targetId: InstructionTarget['id']; revision: string }; output: InstructionsView }
  }
  interface PluginPanelEvents {
    'usage.balance.changed': UsageReadResult
  }
}

export type InstructionTarget = {
  id: 'codex' | 'claude'
  path: string
  exists: boolean | null
  state: 'connected' | 'unconnected' | 'migration' | 'overridden' | 'unavailable'
}
export type InstructionsView = { common: string; commonPath: string; commonRevision: string; commonExists: boolean; targets: InstructionTarget[] }
export type InstructionPreview = { targetId: InstructionTarget['id']; revision: string; path: string; addition: string; removePath?: string }
