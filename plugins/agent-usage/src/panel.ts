import type {} from 'orca/frame'
import { quotaDisplayKey, type BalanceSettings, type QuotaDisplay, type UsageReadResult } from './protocol'
import { relativeTime, renderUsagePanel } from './panel-view'

const frame = window.orca
const app = document.querySelector('main') ?? document.body
const locale = frame.locale
document.documentElement.lang = locale
const countdown = new Intl.RelativeTimeFormat(locale, { style: 'short', numeric: 'auto' })
const refreshIntervalMs = 15 * 60 * 1000
const lifecycle = new AbortController()

let snapshot: UsageReadResult | undefined
let mode: QuotaDisplay = 'used'
let modeChanged = false
let highlighted = ''
let refreshing = false
let saving = false
let loadError = ''
let saveError = ''
let eventRevision = 0
let theme: 'dark' | 'light' = document.documentElement.classList.contains('dark') ? 'dark' : 'light'

function render() {
  const active = document.activeElement
  const focusId = active instanceof HTMLElement ? active.id : ''
  const rulesOpen = app.querySelector('details')?.open ?? false
  app.innerHTML = renderUsagePanel({ snapshot, mode, theme, highlighted, refreshing, saving, loadError, saveError, rulesOpen, locale })
  if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true })
}

async function refresh() {
  if (refreshing || lifecycle.signal.aborted) return
  refreshing = true
  loadError = ''
  const revision = eventRevision
  render()
  try {
    const result = await frame.plugin.request('usage.read', undefined, { signal: lifecycle.signal })
    if (revision === eventRevision) snapshot = result
  } catch (cause) {
    loadError = cause instanceof Error && cause.message === 'Orca did not return usage data.'
      ? cause.message : 'Could not read usage from the Orca CLI.'
  } finally {
    refreshing = false
    if (!lifecycle.signal.aborted) render()
  }
}

async function save(settings: BalanceSettings, sourceId: string) {
  if (saving || !snapshot || lifecycle.signal.aborted) return
  saving = true
  saveError = ''
  const revision = eventRevision
  render()
  try {
    const balance = await frame.plugin.request('usage.balance.write', settings, { signal: lifecycle.signal })
    if (revision === eventRevision) {
      eventRevision++
      snapshot = { rows: snapshot.rows, balance }
    }
  } catch {
    saveError = 'Could not save automatic switching settings.'
  } finally {
    saving = false
    if (!lifecycle.signal.aborted) {
      const focused = document.activeElement
      render()
      if (!focused || focused === document.body) document.getElementById(sourceId)?.focus({ preventScroll: true })
    }
  }
}

app.addEventListener('click', event => {
  if (!(event.target instanceof Element)) return
  const button = event.target.closest('button')
  if (!button) return
  const key = button.dataset.highlight
  if (key) {
    highlighted = highlighted === key ? '' : key
    render()
  } else if (button.id === 'mode') {
    modeChanged = true
    mode = mode === 'used' ? 'remaining' : 'used'
    render()
    void frame.storage.set(quotaDisplayKey, mode).catch(() => {})
  }
})

app.addEventListener('change', event => {
  const input = event.target
  if (!(input instanceof HTMLInputElement) || !snapshot) return
  const { settings, accounts } = snapshot.balance
  const accountIds = settings.accountIds.filter(id => accounts.some(account => account.id === id))
  if (input.id === 'enabled') {
    void save({ enabled: input.checked, accountIds }, input.id)
  } else if (input.dataset.account) {
    const id = input.dataset.account
    const next = input.checked ? [...accountIds, id] : accountIds.filter(accountId => accountId !== id)
    void save({ enabled: settings.enabled && next.length >= 2, accountIds: next }, input.id)
  }
})

const changed = frame.plugin.on('usage.balance.changed', result => {
  eventRevision++
  snapshot = result
  render()
})
const themeChange = frame.on('theme', value => { theme = value.colorScheme; render() })
// HTML frames can stay mounted after their sidebar tab stops being visible.
let intersecting = false
const visibility = new IntersectionObserver(entries => {
  intersecting = entries.some(entry => entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0)
})
visibility.observe(app)
const isVisible = () => !document.hidden && intersecting
const timer = setInterval(() => { if (isVisible()) void refresh() }, refreshIntervalMs)
const countdownTimer = setInterval(() => {
  if (!isVisible()) return
  app.querySelectorAll<HTMLElement>('[data-at]').forEach(item => {
    item.textContent = relativeTime(Number(item.dataset.at), countdown)
  })
}, 60_000)

// Usage changes while the person works elsewhere, so reload it when they come back.
window.addEventListener('focus', () => void refresh())
window.addEventListener('pagehide', () => {
  lifecycle.abort()
  changed.dispose()
  themeChange.dispose()
  visibility.disconnect()
  clearInterval(timer)
  clearInterval(countdownTimer)
}, { once: true })

void frame.plugin.request('usage.quotaDisplay.read', undefined, { signal: lifecycle.signal }).then(saved => {
  if (!lifecycle.signal.aborted && !modeChanged && saved === 'remaining') {
    mode = saved
    render()
  }
}).catch(() => {})
void refresh()
