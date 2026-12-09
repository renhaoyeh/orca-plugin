import { assert, test } from 'orca/testing'
import { displayPercent, readRoster } from './usage'
import { renderUsagePanel } from './panel-view'
import type { UsageReadResult } from './protocol'

const weekly = (usedPercent: number) => ({ usedPercent, windowMinutes: 10080, resetsAt: 1795608000000 })
const snapshot = {
  codex: {
    activeAccountId: 'work',
    accounts: [
      { id: 'work', displayName: 'Work', email: 'work@example.test', workspaceLabel: 'Team' },
      { id: 'personal', displayName: 'Personal' },
      { id: 'new', displayName: 'Recent login' },
    ],
  },
  rateLimits: {
    codex: { status: 'ok', planType: 'team', weekly: weekly(75), usageMetadata: { readingAccount: { accountId: 'work' } } },
    inactiveCodexAccounts: [{ accountId: 'personal', rateLimits: { weekly: weekly(20), planType: 'prolite' } }],
  },
}
const panelResult = (value: unknown): UsageReadResult => {
  const evaluation = { code: 'disabled' as const, checkedAt: 0, lastAttemptAt: 0, lastSwitchAt: 0 }
  return {
    rows: readRoster(value),
    balance: { settings: { enabled: false, accountIds: [] as string[] }, accounts: [], currentAccountId: '', next: evaluation, evaluation },
  }
}

test('keeps active, inactive, and unmeasured accounts in a single roster', () => {
  const roster = readRoster(snapshot)
  assert.deepEqual(roster.map(account => [account.key, account.active, account.windows[0]?.used]), [
    ['codex:work', true, 75], ['codex:personal', false, 20], ['codex:new', false, undefined],
  ])
  assert.equal(roster[2].status, 'unavailable')
})

const view = (snapshot: UsageReadResult, options: Partial<Parameters<typeof renderUsagePanel>[0]> = {}) =>
  renderUsagePanel({
    snapshot, mode: 'used', theme: 'dark', highlighted: '', refreshing: false,
    saving: false, loadError: '', saveError: '', rulesOpen: false, locale: 'en-US', ...options,
  })

test('highlights only the exact Codex card and keeps the cards in place', () => {
  const result = panelResult({
    ...snapshot,
    claude: { activeAccountId: 'work', accounts: [{ id: 'work', displayName: 'Claude account' }] },
    rateLimits: { ...snapshot.rateLimits, claude: { status: 'ok', weekly: weekly(10) } },
  })
  const html = view(result, { highlighted: 'codex:work' })
  assert.match(html, /class="card highlight">\s*<header[^>]*><div[^>]*><strong>Work<\/strong>/)
  assert.match(html, /<strong>Work<\/strong>[\s\S]+<strong>Personal<\/strong>[\s\S]+<strong>Claude account<\/strong>/)
  assert.equal(html.match(/class="card highlight"/g)?.length, 1)
  assert.match(html, />Highlighted<\/span>/)
})

test('shows native, named checkboxes even for eligible accounts awaiting usage', () => {
  const result = panelResult(snapshot)
  result.balance.accounts = [
    { id: 'work', label: 'Work', active: true, needsSignIn: false },
    { id: 'new', label: 'Recent login', active: false, needsSignIn: false },
  ]
  result.balance.settings.accountIds = ['work']
  result.balance.currentAccountId = 'work'
  result.balance.next = { ...result.balance.next, code: 'switching', targetAccountId: 'new', currentScore: 25, targetScore: 80 }
  const html = view(result, { highlighted: 'codex:work', locale: 'zh-Hant-TW' })
  assert.match(html, /id="current" data-highlight="codex:work" aria-pressed="true"/)
  assert.match(html, /id="next" data-highlight="codex:new" aria-pressed="false"/)
  assert.match(html, /type="checkbox" id="pool-codex:work"\s+data-account="work" aria-label="讓 Work 參與自動切換"\s+checked/)
  assert.match(html, /type="checkbox" id="pool-codex:new"\s+data-account="new" aria-label="讓 Recent login 參與自動切換"/)
  assert.match(html, /Orca 尚未回報用量。/)
  assert.equal(html.includes('id="pool-codex:personal"'), false)
})

test('localizes the quota toggle and keeps the measurement mode and warning tone aligned', () => {
  const result = panelResult(snapshot)
  assert.match(view(result), /aria-label="Weekly · 75% used"/)
  const html = view(result, { mode: 'remaining', locale: 'zh-Hant-TW' })
  assert.match(html, /aria-label="每週 · 剩餘 25%"/)
  assert.match(html, /title="顯示已用用量"/)
  result.rows[0].windows[0].used = 89.5
  assert.match(view(result, { mode: 'remaining' }), /class="value danger">10%/)
})

test('treats account names and IDs as text in the HTML frame', () => {
  const id = 'work" onclick="test'
  const label = '<script>untrusted()</script>'
  const result = panelResult({
    codex: { accounts: [{ id, label }], activeAccountId: id },
    rateLimits: { codex: { status: 'ok', weekly: weekly(75) } },
  })
  result.balance.accounts = [{ id, label, active: true, needsSignIn: false }]
  const html = view(result)
  assert.match(html, /<strong>&lt;script&gt;untrusted\(\)&lt;\/script&gt;<\/strong>/)
  assert.match(html, /data-account="work&quot; onclick=&quot;test"/)
  assert.equal(html.includes('<script>untrusted()</script>'), false)
})

test('never assigns a verified reading to a different selected account', () => {
  const roster = readRoster({
    ...snapshot,
    codex: { ...snapshot.codex, activeAccountId: 'new', systemDefault: { hasAuth: true } },
  })
  assert.equal(roster.find(row => row.key === 'codex:new')?.status, 'unavailable')
  assert.equal(roster.find(row => row.key === 'codex:work')?.windows[0]?.used, 75)
  assert.equal(roster.find(row => row.key === 'codex:system')?.system, true)
})

test('includes model pools and configured meters, and keeps unrelated provider data private', () => {
  const roster = readRoster({
    antigravity: { accounts: [{ id: 'project', email: 'project@example.test' }] },
    rateLimits: {
      cursorAuthConfigured: true,
      antigravityAccounts: [{ accountId: 'project', active: true, rateLimits: {
        buckets: [{ ...weekly(55), name: 'Gemini' }], error: 'private vendor response',
      } }],
      gemini: { status: 'unavailable' },
    },
  })
  assert.deepEqual(roster.map(row => row.provider), ['antigravity', 'cursor'])
  assert.equal(roster[0].windows[0].label, 'Gemini')
  assert.equal(roster[1].status, 'unavailable')
  assert.ok(!JSON.stringify(roster).includes('private vendor response'))
})

test('keeps clamped raw readings in the roster and rounds once for used and left displays', () => {
  const roster = readRoster({
    codex: { activeAccountId: 'work', accounts: [{ id: 'work' }] },
    rateLimits: { codex: { status: 'ok', weekly: weekly(79.49), usageMetadata: { readingAccount: { accountId: 'work' } } } },
  })
  const raw = roster[0].windows[0].used
  assert.equal(raw, 79.49)
  assert.equal(displayPercent(raw, 'used'), 79)
  assert.equal(displayPercent(raw, 'remaining'), 21)
  assert.equal(displayPercent(79.5, 'used'), 80)
  assert.equal(displayPercent(79.5, 'remaining'), 20)
  assert.equal(displayPercent(-1, 'used'), 0)
  assert.equal(displayPercent(101, 'remaining'), 0)
})
