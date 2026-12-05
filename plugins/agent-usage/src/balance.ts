import type { BalanceAccount, BalanceEvaluation, BalanceSettings } from './protocol'

type RecordValue = Record<string, unknown>
const record = (value: unknown): RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {}
const array = (value: unknown) => Array.isArray(value) ? value.map(record) : []
const text = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 240) : ''
const WINDOW_KINDS = ['session', 'weekly', 'fableWeekly', 'monthly'] as const
export const AUTO_SWITCH_INTERVAL_MS = 15 * 60 * 1000
const MAX_AGE_MS = 30 * 60 * 1000
const ADVANTAGE_PERCENT = 10

export function normalizeSettings(value: unknown): BalanceSettings & { lastAttemptAt: number; lastSwitchAt: number } {
  const input = record(value)
  const accountIds = [...new Set(Array.isArray(input.accountIds)
    ? input.accountIds.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 240)
    : [])].slice(0, 100)
  const timestamp = (candidate: unknown) => typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate >= 0 ? candidate : 0
  return {
    enabled: input.enabled === true && accountIds.length >= 2,
    accountIds,
    lastAttemptAt: timestamp(input.lastAttemptAt),
    lastSwitchAt: timestamp(input.lastSwitchAt),
  }
}

export function hostSelection(snapshot: unknown) {
  const selected = record(record(record(snapshot).codex).activeAccountIdsByRuntime).host
  return selected === null ? 'system' : text(selected)
}

function hostAccounts(snapshot: unknown): { accounts: BalanceAccount[]; source: Map<string, RecordValue> } {
  const root = record(snapshot)
  const codex = record(root.codex)
  const activeId = hostSelection(snapshot)
  const source = new Map<string, RecordValue>()
  const accounts = array(codex.accounts).flatMap(account => {
    const id = text(account.id)
    // Only managed host accounts are selectable; system/default, WSL and remote targets stay out.
    if (!id || id === 'system' || id.startsWith('system:') || account.managedHomeRuntime !== 'host' || text(account.wslDistro)) return []
    if (source.has(id)) return []
    source.set(id, account)
    return [{
      id,
      label: text(account.displayName) || text(account.email) || text(account.workspaceLabel) || 'Codex account',
      active: id === activeId,
      needsSignIn: account.needsSignIn === true,
    }]
  })
  return { accounts, source }
}

function scoreAccount(snapshot: unknown, accountId: string, now: number): number | undefined {
  const root = record(snapshot)
  const limits = record(root.rateLimits)
  const target = record(limits.codexTarget)
  if (target.runtime !== 'host' || (target.provider !== undefined && target.provider !== 'codex')) return
  const { source } = hostAccounts(snapshot)
  const account = source.get(accountId)
  if (!account || account.needsSignIn === true) return

  const selectedId = hostSelection(snapshot)
  let meter: RecordValue
  let checkedAt: unknown
  if (accountId === selectedId) {
    meter = record(limits.codex)
    const reading = record(record(meter.usageMetadata).readingAccount)
    if (meter.provider !== 'codex' || meter.status !== 'ok' || reading.runtime !== 'host' || text(reading.accountId) !== accountId) return
    checkedAt = meter.updatedAt
  } else {
    const inactive = array(limits.inactiveCodexAccounts).find(entry => text(entry.accountId) === accountId)
    if (!inactive || inactive.isFetching === true) return
    meter = record(inactive.rateLimits)
    const reading = record(record(meter.usageMetadata).readingAccount)
    if (meter.provider !== 'codex' || meter.status !== 'ok' || reading.runtime !== 'host' || text(reading.accountId) !== accountId) return
    checkedAt = typeof meter.updatedAt === 'number' ? meter.updatedAt : inactive.updatedAt
  }
  if (typeof checkedAt !== 'number' || !Number.isFinite(checkedAt) || checkedAt > now || now - checkedAt > MAX_AGE_MS) return

  let found = false
  let score = 100
  for (const kind of WINDOW_KINDS) {
    const window = record(meter[kind])
    if (!Object.keys(window).length) continue
    if (typeof window.usedPercent !== 'number' || !Number.isFinite(window.usedPercent) || typeof window.resetsAt !== 'number' || !Number.isFinite(window.resetsAt) || window.resetsAt <= now) return
    found = true
    score = Math.min(score, 100 - Math.min(100, Math.max(0, window.usedPercent)))
  }
  return found ? score : undefined
}

export function listBalanceAccounts(snapshot: unknown) {
  return hostAccounts(snapshot).accounts
}

export type BalanceDecision = {
  evaluation: BalanceEvaluation
  targetAccountId?: string
}

export function evaluateBalance(snapshot: unknown, settingsValue: unknown, now = Date.now()): BalanceDecision {
  const settings = normalizeSettings(settingsValue)
  const currentId = hostSelection(snapshot)
  const base: BalanceEvaluation = {
    code: 'waiting', checkedAt: now, ...(currentId ? { currentAccountId: currentId } : {}),
    lastAttemptAt: settings.lastAttemptAt, lastSwitchAt: settings.lastSwitchAt,
  }
  if (!settings.enabled) return { evaluation: { ...base, code: 'disabled' } }
  if (settings.accountIds.length < 2) return { evaluation: { ...base, code: 'pool-too-small' } }
  if (!currentId || !settings.accountIds.includes(currentId)) return { evaluation: { ...base, code: 'current-outside-pool' } }
  if (settings.lastAttemptAt && now - settings.lastAttemptAt < AUTO_SWITCH_INTERVAL_MS) return { evaluation: { ...base, code: 'cooldown' } }

  const currentScore = scoreAccount(snapshot, currentId, now)
  if (currentScore === undefined) return { evaluation: { ...base, code: 'current-unavailable' } }
  const scores = settings.accountIds.filter(id => id !== currentId)
    .map(id => ({ id, score: scoreAccount(snapshot, id, now) }))
    .filter((item): item is { id: string; score: number } => item.score !== undefined)
    .sort((a, b) => b.score - a.score)
  const best = scores[0]
  const evaluation = { ...base, currentScore, ...(best ? { targetAccountId: best.id, targetScore: best.score } : {}) }
  if (!best) return { evaluation: { ...evaluation, code: 'no-alternative' } }
  if (best.score <= 0) return { evaluation: { ...evaluation, code: 'no-alternative' } }
  if (best.score < currentScore + ADVANTAGE_PERCENT) return { evaluation: { ...evaluation, code: 'not-better' } }
  return { evaluation: { ...evaluation, code: 'switching' }, targetAccountId: best.id }
}
