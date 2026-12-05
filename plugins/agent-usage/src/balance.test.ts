import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { evaluateBalance } from './balance'
import { createWorker } from './worker'

const storageKey = 'codex-balance-mode.v1'
const now = 1_796_470_000_000
const enabled = { enabled: true, accountIds: ['work', 'personal'] }
const disabled = { ...enabled, enabled: false }

function sample(selected = 'work') {
  const alternative = selected === 'work' ? 'personal' : 'work'
  const meter = (id: string) => ({
    provider: 'codex', status: 'ok', updatedAt: now,
    weekly: { usedPercent: id === 'work' ? 50 : 20, resetsAt: now + 86_400_000 },
    usageMetadata: { readingAccount: { accountId: id, runtime: 'host' } },
  })
  return {
    codex: {
      accounts: enabled.accountIds.map(id => ({ id, displayName: id, managedHomeRuntime: 'host' })),
      activeAccountIdsByRuntime: { host: selected },
    },
    rateLimits: {
      codexTarget: { runtime: 'host' }, codex: meter(selected),
      inactiveCodexAccounts: [{ accountId: alternative, rateLimits: meter(alternative), isFetching: false }],
    },
  }
}

test('uses the tightest window and requires an advantage with fresh, attributable data', () => {
  const state = sample()
  const candidate = state.rateLimits.inactiveCodexAccounts[0]
  const original = candidate.rateLimits
  assert.equal(evaluateBalance(state, enabled, now).targetAccountId, 'personal')
  Object.assign(original, { session: { usedPercent: 80, resetsAt: now + 60_000 } })
  assert.equal(evaluateBalance(state, enabled, now).evaluation.code, 'not-better')
  Object.assign(original, { session: { usedPercent: 25, resetsAt: now - 1 } })
  assert.equal(evaluateBalance(state, enabled, now).evaluation.code, 'no-alternative')
  Object.assign(original, { session: null })
  original.weekly.usedPercent = 40
  assert.equal(evaluateBalance(state, enabled, now).targetAccountId, 'personal')
  original.weekly.usedPercent = 40.01
  assert.equal(evaluateBalance(state, enabled, now).evaluation.code, 'not-better')
  original.usageMetadata.readingAccount.accountId = 'work'
  assert.equal(evaluateBalance(state, enabled, now).evaluation.code, 'no-alternative')
  original.usageMetadata.readingAccount.accountId = 'personal'
  original.updatedAt = now - 31 * 60_000
  assert.equal(evaluateBalance(state, enabled, now).evaluation.code, 'no-alternative')
  state.rateLimits.codexTarget.runtime = 'wsl'
  assert.equal(evaluateBalance(state, enabled, now).evaluation.code, 'current-unavailable')
})

test('starts off and records a confirmed selection with a durable cooldown', async () => {
  let selected = 'work'
  const calls: string[] = []
  let reads = 0
  const fixture = createWorker({
    readSnapshot: async () => { reads++; return sample(selected) },
    selectAccount: async id => { calls.push(id); selected = id },
    now: () => now,
  })
  const host = mockHost({ capabilities: ['storage:own'] })
  const worker = await mountWorker({ default: fixture.activate, deactivate: fixture.deactivate }, { host })
  try {
    assert.equal(reads, 0)
    assert.equal((await worker.request('usage.read')).balance.settings.enabled, false)
    await worker.request('usage.balance.write', enabled)
    let view = (await worker.request('usage.read')).balance
    for (let i = 0; i < 20 && view.evaluation.code !== 'switched'; i++) {
      view = (await worker.request('usage.read')).balance
    }
    assert.deepEqual(calls, ['personal'])
    assert.equal(view.evaluation.code, 'switched')
    assert.equal(view.evaluation.lastAttemptAt, now)
    assert.equal(view.evaluation.lastSwitchAt, now)
    assert.equal(view.currentAccountId, 'personal')
    assert.equal(view.next.currentScore, 80)
    assert.equal(view.next.code, 'not-better')
    assert.equal(view.nextCheckAt, now + 15 * 60_000)
    assert.equal(view.lastSwitchFromId, 'work')
    assert.equal(view.lastSwitchToId, 'personal')
    assert.equal(evaluateBalance(sample('work'), { ...enabled, lastAttemptAt: now }, now + 60_000).evaluation.code, 'cooldown')
    const off = await worker.request('usage.balance.write', disabled)
    assert.equal(off.settings.enabled, false)
    assert.equal(off.nextCheckAt, undefined)
    assert.equal(off.evaluation.lastSwitchAt, now)
    assert.equal(off.lastSwitchToId, 'personal')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await fixture.deactivate()
    await worker.deactivate()
  }
})

test('turning off during the preflight snapshot cancels the pending selection', async () => {
  let reads = 0
  let beginPreflight!: () => void
  let finishPreflight!: () => void
  const preflightStarted = new Promise<void>(resolve => { beginPreflight = resolve })
  const preflightPending = new Promise<void>(resolve => { finishPreflight = resolve })
  const calls: string[] = []
  const fixture = createWorker({
    readSnapshot: async () => {
      if (++reads === 3) { beginPreflight(); await preflightPending }
      return sample()
    },
    selectAccount: async id => { calls.push(id) },
    now: () => now,
  })
  const host = mockHost({ capabilities: ['storage:own'] })
  const worker = await mountWorker({ default: fixture.activate, deactivate: fixture.deactivate }, { host })
  try {
    await worker.request('usage.read')
    await worker.request('usage.balance.write', enabled)
    await preflightStarted
    const write = worker.request('usage.balance.write', disabled)
    finishPreflight()
    const result = await write
    assert.equal(result.settings.enabled, false)
    assert.equal((await worker.request('usage.read')).balance.evaluation.code, 'disabled')
    assert.deepEqual(calls, [])
  } finally {
    finishPreflight()
    await fixture.deactivate()
    await worker.deactivate()
  }
})
