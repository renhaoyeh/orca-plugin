import type { OrcaWorkerApi } from 'orca/worker'
import { readAccountSnapshot, selectCodexAccount } from './orca-cli.mjs'
import { AUTO_SWITCH_INTERVAL_MS, evaluateBalance, hostSelection, listBalanceAccounts, normalizeSettings } from './balance'
import { readRoster } from './usage'
import type { BalanceEvaluation, BalanceSettings, BalanceStatusCode, BalanceView, UsageReadResult } from './protocol'
import { createInstructionStore } from './instructions.mjs'

const STORAGE_KEY = 'codex-balance-mode.v1'
const codes: BalanceStatusCode[] = [
  'disabled', 'waiting', 'pool-too-small', 'current-outside-pool', 'current-unavailable',
  'no-alternative', 'not-better', 'cooldown', 'switching', 'switched', 'switch-unconfirmed', 'error',
]
type StoredSettings = BalanceSettings & {
  lastAttemptAt: number
  lastSwitchAt: number
  lastSwitchFromId?: string
  lastSwitchToId?: string
  evaluation: BalanceEvaluation
}
type WorkerDeps = {
  readSnapshot: typeof readAccountSnapshot
  selectAccount: typeof selectCodexAccount
  now: () => number
}
const defaultDeps: WorkerDeps = { readSnapshot: readAccountSnapshot, selectAccount: selectCodexAccount, now: Date.now }

function safeEvaluation(value: unknown, fallback: BalanceEvaluation): BalanceEvaluation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback
  const raw = value as Record<string, unknown>
  const code = codes.includes(raw.code as BalanceStatusCode) ? raw.code as BalanceStatusCode : fallback.code
  const n = (candidate: unknown) => typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0 ? candidate : undefined
  const id = (candidate: unknown) => typeof candidate === 'string' && candidate.length <= 240 ? candidate : undefined
  return {
    code, checkedAt: n(raw.checkedAt) ?? fallback.checkedAt,
    ...(id(raw.currentAccountId) ? { currentAccountId: id(raw.currentAccountId) } : {}),
    ...(n(raw.currentScore) !== undefined ? { currentScore: n(raw.currentScore) } : {}),
    ...(id(raw.targetAccountId) ? { targetAccountId: id(raw.targetAccountId) } : {}),
    ...(n(raw.targetScore) !== undefined ? { targetScore: n(raw.targetScore) } : {}),
    lastAttemptAt: n(raw.lastAttemptAt) ?? fallback.lastAttemptAt,
    lastSwitchAt: n(raw.lastSwitchAt) ?? fallback.lastSwitchAt,
  }
}

function stored(value: unknown, now: number): StoredSettings {
  const normalized = normalizeSettings(value)
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const fallback: BalanceEvaluation = {
    code: normalized.enabled ? 'waiting' : 'disabled', checkedAt: now,
    lastAttemptAt: normalized.lastAttemptAt, lastSwitchAt: normalized.lastSwitchAt,
  }
  const evaluation = safeEvaluation(raw.evaluation, fallback)
  const savedId = (value: unknown) => typeof value === 'string' && value.length <= 240 ? value : undefined
  const previousSwitch = normalized.lastSwitchAt > 0 && evaluation.code === 'switched'
  const lastSwitchFromId = savedId(raw.lastSwitchFromId) ?? (previousSwitch ? evaluation.currentAccountId : undefined)
  const lastSwitchToId = savedId(raw.lastSwitchToId) ?? (previousSwitch ? evaluation.targetAccountId : undefined)
  return {
    ...normalized, evaluation,
    ...(lastSwitchFromId ? { lastSwitchFromId } : {}),
    ...(lastSwitchToId ? { lastSwitchToId } : {}),
  }
}

export function createWorker(deps: WorkerDeps = defaultDeps, instructions = createInstructionStore()) {
  let timer: ReturnType<typeof setInterval> | undefined
  let nextCheckAt = 0
  let active = false
  let checking = false
  let snapshotPending: Promise<unknown> | undefined
  let latestSnapshot: unknown
  let serialize = Promise.resolve()
  let settingsRevision = 0
  let appliedRevision = 0
  let orcaRef: OrcaWorkerApi | undefined

  function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = serialize.then(operation, operation)
    serialize = result.then(() => undefined, () => undefined)
    return result
  }

  async function snapshot() {
    if (!snapshotPending) {
      snapshotPending = deps.readSnapshot().then(value => {
        latestSnapshot = value
        return value
      }).finally(() => { snapshotPending = undefined })
    }
    return snapshotPending
  }

  async function readStored(): Promise<StoredSettings> {
    if (!orcaRef) throw Error('Worker is not active.')
    return stored(await orcaRef.storage.get(STORAGE_KEY), deps.now())
  }

  async function writeStored(value: StoredSettings) {
    if (!orcaRef) throw Error('Worker is not active.')
    await orcaRef.storage.set(STORAGE_KEY, value)
  }

  function viewFor(value: unknown, settings: StoredSettings): BalanceView {
    const accounts = listBalanceAccounts(value)
    return {
      settings: { enabled: settings.enabled, accountIds: [...settings.accountIds] },
      accounts,
      currentAccountId: hostSelection(value),
      next: evaluateBalance(value, {
        ...settings,
        lastAttemptAt: nextCheckAt >= settings.lastAttemptAt + AUTO_SWITCH_INTERVAL_MS ? 0 : settings.lastAttemptAt,
      }, deps.now()).evaluation,
      ...(settings.enabled && nextCheckAt ? { nextCheckAt } : {}),
      ...(settings.lastSwitchFromId ? { lastSwitchFromId: settings.lastSwitchFromId } : {}),
      ...(settings.lastSwitchToId ? { lastSwitchToId: settings.lastSwitchToId } : {}),
      evaluation: settings.evaluation,
    }
  }

  async function postStatus() {
    if (!orcaRef || !active) return
    try {
      const settings = await readStored()
      if (active && latestSnapshot !== undefined) orcaRef?.panels.post('usage.balance.changed', {
        rows: readRoster(latestSnapshot), balance: viewFor(latestSnapshot, settings),
      })
    } catch {
      // A missing consented store never blocks the account usage panel.
    }
  }

  function stopTimer() {
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
    nextCheckAt = 0
  }

  function startTimer(evaluateNow = false) {
    if (!active || timer !== undefined) return
    nextCheckAt = deps.now() + AUTO_SWITCH_INTERVAL_MS
    timer = setInterval(() => {
      nextCheckAt = deps.now() + AUTO_SWITCH_INTERVAL_MS
      void checkBalance()
    }, AUTO_SWITCH_INTERVAL_MS)
    if (evaluateNow) void checkBalance()
  }

  function isCurrent(revision: number) {
    return active && revision === settingsRevision && revision === appliedRevision
  }

  async function saveEvaluation(evaluation: BalanceEvaluation, revision: number) {
    await exclusive(async () => {
      if (!isCurrent(revision)) return
      const current = await readStored()
      if (!isCurrent(revision) || !current.enabled) return
      const next = { ...current, evaluation: { ...evaluation, lastAttemptAt: current.lastAttemptAt, lastSwitchAt: current.lastSwitchAt } }
      await writeStored(next)
    })
    await postStatus()
  }

  async function checkBalance() {
    const revision = settingsRevision
    if (!isCurrent(revision) || checking) return
    checking = true
    try {
      const settings = await readStored()
      if (!isCurrent(revision) || !settings.enabled) return
      const value = await snapshot()
      if (!isCurrent(revision)) return
      const decision = evaluateBalance(value, settings, deps.now())
      if (!decision.targetAccountId) {
        await saveEvaluation(decision.evaluation, revision)
        return
      }
      // Snapshot I/O must not keep a settings write, such as turning off, waiting.
      const latest = await snapshot()
      if (!isCurrent(revision)) return
      const rechecked = evaluateBalance(latest, settings, deps.now())
      const target = rechecked.targetAccountId
      if (!target || target !== decision.targetAccountId || rechecked.evaluation.currentAccountId !== decision.evaluation.currentAccountId) {
        await saveEvaluation({ ...rechecked.evaluation, code: target ? 'waiting' : rechecked.evaluation.code }, revision)
        return
      }
      const attempt = await exclusive(async () => {
        if (!isCurrent(revision)) return
        const attemptedAt = deps.now()
        const evaluation: BalanceEvaluation = { ...rechecked.evaluation, code: 'switching', lastAttemptAt: attemptedAt }
        // Persist the cooldown before invoking an operation whose result could be ambiguous.
        await writeStored({ ...settings, lastAttemptAt: attemptedAt, evaluation })
        if (!isCurrent(revision)) return
        // Invoke immediately after the final guard. Settings writes may proceed during the CLI call.
        return { attemptedAt, operation: deps.selectAccount(target).catch(() => undefined) }
      })
      if (!attempt) return
      await attempt.operation
      if (!active) return
      const observed = await snapshot().catch(() => undefined)
      const changed = hostSelection(observed) === target
      await exclusive(async () => {
        if (!active) return
        const current = await readStored()
        if (!active) return
        const doneAt = deps.now()
        const evaluation: BalanceEvaluation = {
          ...rechecked.evaluation,
          code: changed ? 'switched' : 'switch-unconfirmed',
          checkedAt: doneAt,
          lastAttemptAt: attempt.attemptedAt,
          lastSwitchAt: changed ? doneAt : current.lastSwitchAt,
        }
        const from = rechecked.evaluation.currentAccountId
        await writeStored({ ...current, lastSwitchAt: evaluation.lastSwitchAt,
          ...(changed && from ? { lastSwitchFromId: from, lastSwitchToId: target } : {}),
          evaluation: isCurrent(revision) ? evaluation : { ...current.evaluation, lastSwitchAt: evaluation.lastSwitchAt } })
      })
      await postStatus()
    } catch {
      try {
        await saveEvaluation({ code: 'error', checkedAt: deps.now(), lastAttemptAt: 0, lastSwitchAt: 0 }, revision)
      } catch {
        // Keep the UI read-only if storage or the host CLI is unavailable.
      }
    } finally {
      checking = false
    }
  }

  async function activate(orca: OrcaWorkerApi) {
    orcaRef = orca
    active = true
    orca.panels.handle('usage.read', async (): Promise<UsageReadResult> => {
      const [value, settings] = await Promise.all([snapshot(), readStored()])
      return { rows: readRoster(value), balance: viewFor(value, settings) }
    })
    orca.panels.handle('instructions.read', instructions.read)
    orca.panels.handle('instructions.save-common', ({ content, revision }) => instructions.save(content, revision))
    orca.panels.handle('instructions.preview', ({ targetId }) => instructions.preview(targetId))
    orca.panels.handle('instructions.apply', ({ targetId, revision }) => instructions.apply(targetId, revision))
    orca.panels.handle('usage.balance.write', (input: BalanceSettings) => {
      if (typeof input?.enabled !== 'boolean' || !Array.isArray(input.accountIds)) throw Error('Invalid automatic switching settings.')
      // Cancel any pending decision as soon as a new intent arrives, even before storage writes settle.
      const revision = ++settingsRevision
      return exclusive(async () => {
        const previous = await readStored()
        const value = latestSnapshot ?? (input.enabled ? await snapshot() : undefined)
        const candidates = new Set(value === undefined ? previous.accountIds : listBalanceAccounts(value).map(account => account.id))
        const accountIds = [...new Set(input.accountIds.filter(id => typeof id === 'string' && candidates.has(id)))].slice(0, 100)
        const enabled = input.enabled && accountIds.length >= 2
        const next: StoredSettings = {
          ...previous, enabled, accountIds,
          evaluation: { code: enabled ? 'waiting' : 'disabled', checkedAt: 0, lastAttemptAt: previous.lastAttemptAt, lastSwitchAt: previous.lastSwitchAt },
        }
        await writeStored(next)
        appliedRevision = revision
        if (enabled) startTimer(!previous.enabled)
        else stopTimer()
        const response = viewFor(value, next)
        if (isCurrent(revision) && value !== undefined) orca.panels.post('usage.balance.changed', {
          rows: readRoster(value), balance: response,
        })
        return response
      })
    })
    let settings: StoredSettings
    try { settings = await readStored() } catch { settings = stored(null, deps.now()) }
    if (settings.enabled) startTimer()
  }

  async function deactivate() {
    active = false
    stopTimer()
    orcaRef = undefined
    await serialize
  }

  return { activate, deactivate }
}

const worker = createWorker()
export default worker.activate
export const deactivate = worker.deactivate
