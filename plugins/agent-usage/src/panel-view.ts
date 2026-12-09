import { providers, type Provider, type UsageReadResult, type UsageRow, type UsageWindow } from './protocol'
import { displayPercent } from './usage'
import { translate } from './i18n'

function escape(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

const balanceMessages = {
  disabled: 'Automatic switching is off.',
  waiting: 'Waiting for the next usage check.',
  'pool-too-small': 'Select at least two host-managed accounts.',
  'current-outside-pool': 'The current account is outside the selected pool.',
  'current-unavailable': 'The current account has no fresh, attributable usage.',
  'no-alternative': 'No other selected account has fresh usage.',
  'not-better': 'The best account is less than 10 percentage points ahead.',
  cooldown: 'Cooling down after the last account switch attempt.',
  switching: 'Checking the best account.',
  switched: 'The account switch was confirmed.',
  'switch-unconfirmed': 'Selection could not be confirmed; no retry until the cooldown ends.',
  error: 'The latest account snapshot is unavailable.',
}

const statusText = {
  unavailable: 'No usage reported yet.',
  loading: 'Orca is checking usage…',
  error: 'Usage is unavailable.',
  'sign-in': 'Sign in again in Orca Accounts.',
}

export function relativeTime(at: number, countdown: Intl.RelativeTimeFormat) {
  const minutes = (at - Date.now()) / 60000
  if (Math.abs(minutes) < 60) return countdown.format(Math.round(minutes), 'minute')
  const hours = minutes / 60
  if (Math.abs(hours) < 24) return countdown.format(Math.round(hours), 'hour')
  return countdown.format(Math.round(hours / 24), 'day')
}

type UsagePanelView = {
  snapshot: UsageReadResult | undefined
  mode: 'used' | 'remaining'
  theme: 'dark' | 'light'
  highlighted: string
  refreshing: boolean
  saving: boolean
  loadError: string
  saveError: string
  rulesOpen: boolean
  locale: string
}

export function renderUsagePanel({ snapshot, mode, theme, highlighted, refreshing, saving, loadError, saveError, rulesOpen, locale }: UsagePanelView) {
  const t = (key: string) => translate(key, locale)
  const percentage = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 })
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const countdown = new Intl.RelativeTimeFormat(locale, { style: 'short', numeric: 'auto' })

  const text = (key: string) => escape(t(key))
  const format = (key: string, field: string, value: string) => escape(t(key).replace(field, value))
  const badge = (key: string) => `<span class="badge">${text(key)}</span>`
  const codexKey = (id: string) => `codex:${id}`

  function providerIcon(provider: Provider) {
    const base = provider === 'opencodeGo' ? 'opencode' : provider
    const suffix = ['cursor', 'grok', 'opencode', 'zcode'].includes(base) ? `-${theme}` : ''
    return `<img class="group-icon" src="../assets/${base}${suffix}.png" alt="">`
  }

  function windowName(window: UsageWindow) {
    if (window.kind === 'bucket') return window.label || t('Usage window')
    if (window.kind === 'weekly') return t('Weekly')
    if (window.kind === 'fableWeekly') return t('Fable weekly')
    if (window.kind === 'monthly') return t('Monthly')
    if (window.minutes === 300) return t('5 hours')
    if (window.minutes === 1440) return t('Daily')
    return t('Session')
  }

  function quota(window: UsageWindow) {
    const name = windowName(window)
    const long = window.kind === 'bucket' || window.kind === 'fableWeekly'
    const short = new Map([[300, '5h'], [1440, '24h'], [10080, '7d'], [43200, '30d']]).get(window.minutes) ?? name
    const used = displayPercent(window.used, 'used')
    const value = displayPercent(window.used, mode)
    const amount = percentage.format(value / 100)
    const tone = used >= 90 ? 'danger' : used >= 80 ? 'warning' : ''
    const label = mode === 'used' ? t('used') : t('left')
    const accessibleAmount = locale.toLowerCase().startsWith('zh') ? `${label} ${amount}` : `${amount} ${label}`
    return `${long ? `<p class="label">${escape(name)}</p>` : ''}<div class="quota">
      ${long ? '' : `<span class="window" title="${escape(name)}">${escape(short)}</span>`}
      <span class="meter" role="meter" aria-label="${escape(`${name} · ${accessibleAmount}`)}"
        aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value}"><span style="width:${value}%"></span></span>
      <span class="value ${tone}">${escape(amount)}</span>
      <span class="reset"${window.resetsAt > 0 ? ` data-at="${window.resetsAt}"` : ''}>${window.resetsAt > 0 ? escape(relativeTime(window.resetsAt, countdown)) : '—'}</span>
    </div>`
  }

  function planName(plan: string) {
    return plan.toLowerCase() === 'prolite' ? 'Pro Lite' : plan.replace(/[_-]+/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase())
  }

  const balance = snapshot?.balance
  const accounts = new Map(balance?.accounts.map(account => [codexKey(account.id), account]))
  const selected = new Set(balance?.settings.accountIds.filter(id => accounts.has(codexKey(id))))
  const groups = new Map<Provider, UsageRow[]>()
  for (const row of snapshot?.rows ?? []) {
    if (!row.windows.length && !accounts.has(row.key)) continue
    const group = groups.get(row.provider) ?? []
    group.push(row)
    groups.set(row.provider, group)
  }
  const accountName = (id?: string) => id === 'system' ? t('System default') : id ? accounts.get(codexKey(id))?.label : undefined
  const codexRow = (id?: string) => id ? groups.get('codex')?.find(row => row.key === codexKey(id)) : undefined
  const current = codexRow(balance?.currentAccountId)
  const nextId = balance?.next.code === 'switching' ? balance.next.targetAccountId : undefined
  const next = codexRow(nextId)
  const currentScore = balance?.next.currentScore
  const nextScore = nextId ? balance?.next.targetScore : undefined
  const quotaLeft = (score: number) => format('Lowest remaining quota is {value}%', '{value}', number.format(score))
  const accountLink = (id: string, row: UsageRow | undefined, name: string) => row
    ? `<button type="button" class="account" id="${id}" data-highlight="${escape(row.key)}" aria-pressed="${highlighted === row.key}">${escape(name)} <span aria-hidden="true">↓</span></button>`
    : `<p class="account-name">${escape(name)}</p>`

  let summary = ''
  if (balance) {
    const currentName = accountName(balance.currentAccountId) || current?.label || t('Account unavailable')
    const nextAction = nextId ? t('Tentative switch to {account}').replace('{account}', accountName(nextId) || t('Account unavailable'))
      : balance.settings.enabled ? t('Keep current account') : t('Automatic switching is off.')
    const reason = nextScore !== undefined && currentScore !== undefined
      ? `${quotaLeft(nextScore)} · ${format('{value} percentage points more than current', '{value}', number.format(nextScore - currentScore))}`
      : balance.settings.enabled ? text(balanceMessages[balance.next.code]) : ''
    const nextCheck = balance.nextCheckAt ? new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(balance.nextCheckAt) : ''
    const lastSwitchAt = balance.evaluation.lastSwitchAt
    const lastFrom = accountName(balance.lastSwitchFromId)
    const lastTo = accountName(balance.lastSwitchToId)
    const lastSwitchTime = lastSwitchAt > 0 && lastSwitchAt <= 8.64e15
      ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(lastSwitchAt) : ''
    const lastSwitch = [lastFrom && lastTo ? `${lastFrom} → ${lastTo}` : lastTo, lastSwitchTime].filter(Boolean).join(' · ')
    summary = `<section class="summary" aria-label="${text('Automatic switching')}">
      <div class="row"><strong>${text('Automatic switching')}</strong>
        <label class="scope"><input type="checkbox" id="enabled" role="switch" aria-label="${text('Automatic Codex switching')}"
          ${balance.settings.enabled ? 'checked' : ''}
          ${saving || (!balance.settings.enabled && selected.size < 2) ? 'disabled' : ''}> Codex</label>
      </div>
      <div><p class="label">${text('Current Codex host account')}</p>
        ${accountLink('current', current, currentName)}
        ${currentScore !== undefined ? `<p class="score">${quotaLeft(currentScore)}</p>` : ''}
      </div>
      <div><p class="label">${nextCheck ? format('Next check at {time}', '{time}', nextCheck) : text('Next step')}</p>
        ${accountLink('next', next, nextAction)}
        ${reason ? `<p class="score">${reason}</p>` : ''}
      </div>
      ${saveError ? `<p class="danger" role="alert">${text(saveError)}</p>` : ''}
      <p class="score">${format('Accounts selected: {count}', '{count}', number.format(selected.size))}</p>
      ${!balance.settings.enabled && selected.size < 2 ? `<p class="score">${text('Select at least two Codex cards below to enable switching.')}</p>` : ''}
      <details ${rulesOpen ? 'open' : ''}><summary id="rules" class="label">${text('Switching rules')}</summary>
        ${balance.evaluation.code === 'switch-unconfirmed' ? `<p class="score">${text(balanceMessages['switch-unconfirmed'])}</p>` : ''}
        <p class="score">${text('Last account switch')} · ${lastSwitch ? escape(lastSwitch) : text('No account switch yet.')}</p>
        <p class="score">${text('Score = lowest remaining percentage across quota windows. A candidate must lead by at least 10 percentage points.')}</p>
      </details>
    </section>`
  }

  const providerOrder = [...groups.keys()]
  // Keep the list anchored under its summary without changing the order on selection.
  if (groups.has('codex')) {
    providerOrder.splice(providerOrder.indexOf('codex'), 1)
    providerOrder.unshift('codex')
  }
  const cards = providerOrder.map(provider => {
    const rows = groups.get(provider) ?? []
    const column = provider === 'codex' && accounts.size > 0 ? text('Automatic switching pool')
      : provider === 'claude' && balance ? text('Usage only') : ''
    const details = rows.map((row, index) => {
      const account = accounts.get(row.key)
      const label = row.system ? t('System default') : row.label || account?.label ||
        (rows.length > 1 ? `${providers[provider]} ${index + 1}` : providers[provider])
      const plan = planName(row.plan)
      const planNames = [row.plan.toLowerCase(), plan.toLowerCase()]
      const detail = [row.system ? row.label : '', ...row.detail.split(' · ')]
        .filter(item => item && !planNames.includes(item.toLowerCase())).join(' · ')
      const isHighlighted = highlighted === row.key
      const toggle = account ? `<label class="membership"><input type="checkbox" id="pool-${escape(row.key)}"
        data-account="${escape(account.id)}" aria-label="${format('Include {account} in automatic switching', '{account}', label)}"
        ${selected.has(account.id) ? 'checked' : ''} ${saving ? 'disabled' : ''}></label>` : ''
      return `<article class="card${isHighlighted ? ' highlight' : ''}">
        <header class="card-head"><div class="identity"><strong>${escape(label)}</strong>
        ${plan ? `<span class="plan">${escape(plan)}</span>` : ''}
        ${row.active ? badge('Active') : row === next ? badge('Next candidate') : ''}
        ${isHighlighted ? badge('Highlighted') : ''}</div>${toggle}</header>
        ${detail ? `<p class="label">${escape(detail)}</p>` : ''}
        ${row.status !== 'available' ? `<p class="label">${text(statusText[row.status])}</p>` : ''}
        ${row.windows.map(quota).join('')}
        ${row.checkedAt > 0 && row.status !== 'available' ? `<p class="label">${text('Last checked')} <span data-at="${row.checkedAt}">${escape(relativeTime(row.checkedAt, countdown))}</span></p>` : ''}
      </article>`
    }).join('')
    return `<section aria-label="${providers[provider]}"><header class="list-head">
      <h2>${providerIcon(provider)}${providers[provider]}</h2>${column ? `<span class="column-label">${column}</span>` : ''}
    </header><div class="cards">${details}</div></section>`
  }).join('')

  return `<header class="panel-head"><h1>${text('Agent Usage')}</h1>
    <div class="header-actions">
      <button type="button" class="toolbar-button" id="mode" title="${text(mode === 'used' ? 'Show remaining usage' : 'Show used usage')}">
        ${text(mode === 'used' ? 'Used' : 'Left')} ⇅
      </button>
      <button type="button" class="toolbar-button" id="refresh" aria-label="${text('Refresh usage')}" title="${text('Refresh usage')}" ${refreshing ? 'disabled' : ''}>↻</button>
    </div>
  </header>
  ${loadError ? `<p class="message danger" role="alert">${text(loadError)}</p>` : ''}
  ${refreshing && !snapshot ? `<p class="message label" role="status">${text('Loading account usage')}</p>` : ''}
  ${summary}${cards}
  ${!refreshing && !loadError && !groups.size ? `<p class="message label">${text('No account usage available')}</p>` : ''}`
}
