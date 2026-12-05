import {
  atom, read, set, env, plugin, type PanelContext, Stack, Row, Heading, Text,
  Button, IconButton, Box, Badge, Image, Progress, RelativeTime, Skeleton, Callout, EmptyState, Switch, Checkbox, Collapsible, Tabs, Tab,
} from 'orca'
import { providers, type BalanceView, type Provider, type UsageReadResult, type UsageRow, type UsageWindow } from './protocol'
import { displayPercent } from './usage'
import { translate } from './i18n'
import { InstructionsPanel, openInstructions, resetInstructions } from './instructions-panel'
import { ProviderIcon } from './provider-icon'

const data = atom<UsageReadResult | null>(null)
const busy = atom(false)
const error = atom('')
const balanceSaving = atom(false)
const balanceError = atom('')
const balanceUpdate = atom<BalanceView | null>(null)
const activeTab = atom<'usage' | 'instructions'>('usage')
const quotaDisplay = atom<'remaining' | 'used'>('quota-display.v1', 'used', { persist: 'plugin' })
const USAGE_REFRESH_INTERVAL_MS = 15 * 60 * 1000
let panelSignal: AbortSignal | undefined

async function load() {
  if (read(busy) || panelSignal?.aborted) return
  set(busy, true)
  set(error, '')
  const signal = panelSignal
  try {
    const result = await plugin.request('usage.read', undefined, { signal })
    if (!signal?.aborted) {
      set(data, result)
      set(balanceUpdate, result.balance)
    }
  } catch (cause) {
    if (!signal?.aborted) {
      set(error, cause instanceof Error && cause.message === 'Orca did not return usage data.'
        ? cause.message : 'Could not read usage from the Orca CLI.')
    }
  } finally {
    if (!signal?.aborted) set(busy, false)
  }
}

export function setup(ctx: PanelContext) {
  const signal = ctx.signal
  panelSignal = signal
  resetInstructions()
  set(activeTab, 'usage')
  void load()
  const changed = plugin.on('usage.balance.changed', update => {
    if (!signal.aborted && panelSignal === signal) {
      set(data, update)
      set(balanceUpdate, update.balance)
    }
  })
  const refreshInterval = setInterval(() => {
    if (!signal.aborted && panelSignal === signal && read(ctx.visible)) void load()
  }, USAGE_REFRESH_INTERVAL_MS)
  let disposed = false
  const cleanup = () => {
    if (disposed) return
    disposed = true
    clearInterval(refreshInterval)
    changed.dispose()
    signal.removeEventListener('abort', cleanup)
    if (panelSignal === signal) panelSignal = undefined
  }
  signal.addEventListener('abort', cleanup, { once: true })
  return cleanup
}

function nameOf(row: UsageRow, index: number, total: number, t: (label: string) => string) {
  if (row.system) return t('System default')
  return row.label || (total > 1 ? `${providers[row.provider]} ${index + 1}` : providers[row.provider])
}

function nameOfWindow(window: UsageWindow, t: (label: string) => string) {
  if (window.kind === 'bucket') return window.label || t('Usage window')
  if (window.kind === 'weekly') return t('Weekly')
  if (window.kind === 'fableWeekly') return t('Fable weekly')
  if (window.kind === 'monthly') return t('Monthly')
  if (window.minutes === 300) return t('5 hours')
  if (window.minutes === 1440) return t('Daily')
  return t('Session')
}

function shortWindow(window: UsageWindow, name: string) {
  if (window.kind === 'bucket' || window.kind === 'fableWeekly') return name
  if (window.minutes === 300) return '5h'
  if (window.minutes === 1440) return '24h'
  if (window.minutes === 10080) return '7d'
  if (window.minutes === 43200) return '30d'
  return name
}

function planLabel(value: string) {
  if (value.toLowerCase() === 'prolite') return 'Pro Lite'
  return value.replace(/[_-]+/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase())
}

const balanceMessages = {
  disabled: 'Automatic switching is off.', waiting: 'Waiting for the next usage check.',
  'pool-too-small': 'Select at least two host-managed accounts.',
  'current-outside-pool': 'The current account is outside the selected pool.',
  'current-unavailable': 'The current account has no fresh, attributable usage.',
  'no-alternative': 'No other selected account has fresh usage.',
  'not-better': 'The best account is less than 10 percentage points ahead.',
  cooldown: 'Cooling down after the last account switch attempt.', switching: 'Checking the best account.',
  switched: 'The account switch was confirmed.',
  'switch-unconfirmed': 'Selection could not be confirmed; no retry until the cooldown ends.',
  error: 'The latest account snapshot is unavailable.',
} as const

async function saveBalance(next: { enabled: boolean; accountIds: string[] }) {
  if (read(balanceSaving) || panelSignal?.aborted) return
  set(balanceSaving, true)
  set(balanceError, '')
  const signal = panelSignal
  try {
    const result = await plugin.request('usage.balance.write', next, { signal })
    if (!signal?.aborted) set(balanceUpdate, result)
  } catch {
    if (!signal?.aborted) set(balanceError, 'Could not save automatic switching settings.')
  } finally {
    if (!signal?.aborted) set(balanceSaving, false)
  }
}

const statusText = {
  unavailable: 'No usage reported yet.',
  loading: 'Orca is checking usage…',
  error: 'Usage is unavailable.',
  'sign-in': 'Sign in again in Orca Accounts.',
} as const

export default function Panel() {
  const t = (key: string) => translate(key, env.locale)
  const tab = read(activeTab)
  return <Tabs label={t('Agent Usage')} value={tab} onChange={value => {
    if (value === 'usage' || value === 'instructions') set(activeTab, value)
    if (value === 'instructions') openInstructions(panelSignal)
  }}>
    <Tab value="usage" label={t('Usage')} icon="gauge"><UsagePanel /></Tab>
    <Tab value="instructions" label={t('Global instructions')} icon="book">
      <InstructionsPanel t={t} signal={panelSignal} />
    </Tab>
  </Tabs>
}

function UsagePanel() {
  const locale = env.locale
  const t = (key: string) => translate(key, locale)
  const percentage = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 })
  const result = read(data)
  const rows = (result?.rows || []).filter(row => row.windows.length > 0)
  const balance = read(balanceUpdate) || result?.balance
  const pending = read(busy)
  const mode = read(quotaDisplay)
  const modeLabel = t(mode === 'used' ? 'Used' : 'Left')
  const groups = new Map<Provider, UsageRow[]>()
  for (const row of rows) {
    const group = groups.get(row.provider) || []
    group.push(row)
    groups.set(row.provider, group)
  }
  const scoreFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const accountName = (id?: string) => id === 'system' ? t('System default') : balance?.accounts.find(account => account.id === id)?.label
  const nextId = balance?.next.code === 'switching' ? balance.next.targetAccountId : undefined
  const currentScore = balance?.next.currentScore
  const nextScore = nextId ? balance?.next.targetScore : undefined
  const quotaLeft = (score: number) => t('{value}% remaining').replace('{value}', scoreFormat.format(score))
  const nextCheck = balance?.nextCheckAt ? new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(balance.nextCheckAt) : ''
  const nextAction = nextId ? t('Switch to {account} if the lead holds').replace('{account}', accountName(nextId) || t('Account unavailable'))
    : balance?.settings.enabled ? t('Keep current account') : t('Automatic switching is off.')
  const nextReason = nextScore !== undefined && currentScore !== undefined
    ? `${quotaLeft(nextScore)} · ${t('{value} percentage points more than current').replace('{value}', scoreFormat.format(nextScore - currentScore))}`
    : balance?.settings.enabled ? t(balanceMessages[balance.next.code]) : ''
  const lastSwitchAt = balance?.evaluation.lastSwitchAt ?? 0
  const lastFrom = accountName(balance?.lastSwitchFromId)
  const lastTo = accountName(balance?.lastSwitchToId)
  const lastSwitchTime = lastSwitchAt > 0 && lastSwitchAt <= 8.64e15
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(lastSwitchAt) : ''
  const lastSwitch = [lastFrom && lastTo ? `${lastFrom} → ${lastTo}` : lastTo, lastSwitchTime].filter(Boolean).join(' · ')
  const savePool = (id: string, selected: boolean) => {
    if (!balance) return
    const accountIds = selected
      ? [...balance.settings.accountIds, id]
      : balance.settings.accountIds.filter(accountId => accountId !== id)
    void saveBalance({ enabled: balance.settings.enabled && accountIds.length >= 2, accountIds })
  }
  return <Stack gap="md">
    <Row align="center" justify="between" gap="sm" wrap>
      <Heading level={2}>{t('Agent Usage')}</Heading>
      <Row align="center" gap="xs">
        <Button size="sm" variant="outline" tooltip={t(mode === 'used' ? 'Show remaining usage' : 'Show used usage')}
          onPress={() => set(quotaDisplay, read(quotaDisplay) === 'used' ? 'remaining' : 'used')}>
          {`${modeLabel} ⇅`}
        </Button>
        <IconButton icon="refresh" label={t('Refresh usage')} variant="ghost" disabled={pending} onPress={load} />
      </Row>
    </Row>
    {read(error) && <Callout tone="danger">{t(read(error))}</Callout>}
    {pending && !read(data) && <Skeleton label={t('Loading account usage')} lines={5} />}
    {balance && <Box direction="column" padding="md" gap="sm" background="muted" border radius="lg">
      <Switch label={t('Automatic Codex switching')} checked={balance.settings.enabled}
        disabled={read(balanceSaving) || (!balance.settings.enabled && (balance.accounts.length < 2 || balance.settings.accountIds.length < 2))}
        onChange={enabled => void saveBalance({ ...balance.settings, enabled })} />
      <Stack gap="none">
        <Text size="xs" muted>{t('Currently using')}</Text>
        <Text weight="semibold">{accountName(balance.currentAccountId) || t('Account unavailable')}</Text>
        {currentScore !== undefined && <Text size="xs" muted>{quotaLeft(currentScore)}</Text>}
      </Stack>
      <Stack gap="none">
        <Text size="xs" muted>{nextCheck ? t('Next check at {time}').replace('{time}', nextCheck) : t('Next step')}</Text>
        <Text weight="semibold" tone={nextId ? 'accent' : 'neutral'}>{nextAction}</Text>
        {nextReason && <Text size="xs" muted>{nextReason}</Text>}
      </Stack>
      {read(balanceError) && <Callout tone="danger">{t(read(balanceError))}</Callout>}
      {!balance.settings.enabled && balance.settings.accountIds.length < 2 &&
        <Text size="xs" muted>{t('Choose at least two accounts below to enable automatic switching.')}</Text>}
      <Collapsible title={t('Accounts and switching rules')} defaultOpen={false}>
        <Stack gap="xs">
          {balance.accounts.map(account => <Checkbox key={account.id} label={account.label}
            description={account.needsSignIn ? t('Sign-in required') : undefined}
            checked={balance.settings.accountIds.includes(account.id)} disabled={read(balanceSaving)}
            onChange={checked => savePool(account.id, checked)} />)}
          {balance.evaluation.code === 'switch-unconfirmed' && <Text size="xs" muted>{t(balanceMessages['switch-unconfirmed'])}</Text>}
          <Text size="xs" muted>{`${t('Last account switch')}: ${lastSwitch || t('No account switch yet.')}`}</Text>
          <Text size="xs" muted>{t('Score = lowest remaining percentage across quota windows. A candidate must lead by at least 10 percentage points.')}</Text>
        </Stack>
      </Collapsible>
    </Box>}
    {!pending && !read(error) && !rows.length && <EmptyState icon="gauge" title={t('No account usage available')} />}
    {[...groups].map(([provider, accounts]) => (
      <Stack key={provider} gap="sm">
        <Row align="center" gap="sm">
          <ProviderIcon provider={provider} />
          <Heading level={3}>{providers[provider]}</Heading>
        </Row>
        {accounts.map((row, index) => {
          const label = nameOf(row, index, accounts.length, t)
          const plan = planLabel(row.plan)
          const planNames = new Set([row.plan.toLowerCase(), plan.toLowerCase()])
          const detail = [row.system ? row.label : '', ...row.detail.split(' · ')]
            .filter(item => item && !planNames.has(item.toLowerCase())).join(' · ')
          return <Box key={row.key} padding="sm" paddingX="md" background="card" border radius="lg" gap="sm">
            <Box direction="row" align="center" justify="between" gap="sm">
              <Box minWidth={0} grow>
                <Box direction="row" align="center" justify="start" gap="sm">
                  <Text size="sm" weight="semibold" truncate>{label}</Text>
                  {plan && <Box maxWidth={80} shrink={false}><Text size="xs" muted truncate>{plan}</Text></Box>}
                </Box>
                {detail && <Text size="xs" muted truncate>{detail}</Text>}
              </Box>
              {row.active && <Badge tone="accent">{t('Active')}</Badge>}
            </Box>
            <Stack gap="xs">
              {row.status !== 'available' && <Text size="xs" muted>{t(statusText[row.status])}</Text>}
              {row.windows.map((window, index) => {
                const name = nameOfWindow(window, t)
                const used = displayPercent(window.used, 'used')
                const value = mode === 'used' ? used : displayPercent(window.used, 'remaining')
                const amount = percentage.format(value / 100)
                const tone = used >= 90 ? 'danger' : used >= 80 ? 'warning' : 'neutral'
                const valueLabel = locale.toLowerCase().startsWith('zh')
                  ? `${t(mode === 'used' ? 'used' : 'left')} ${amount}`
                  : `${amount} ${t(mode === 'used' ? 'used' : 'left')}`
                const longLabel = window.kind === 'bucket' || window.kind === 'fableWeekly'
                return <Stack key={`${name}:${index}`} gap="none">
                  {longLabel && <Text size="xs" muted>{name}</Text>}
                  <Row align="center" gap="xs">
                    {!longLabel && <Box width={34} shrink={false}><Text size="xs" muted truncate>{shortWindow(window, name)}</Text></Box>}
                    <Box grow minWidth={20}>
                      <Progress label={`${name} · ${valueLabel}`} labelHidden value={value} />
                    </Box>
                    <Box width={44} shrink={false} align="end"><Text size="xs" weight="semibold" tone={tone}>{amount}</Text></Box>
                    <Box width={63} shrink={false} align="end">
                      <Text size="xs" muted truncate>{window.resetsAt > 0 ? <RelativeTime at={window.resetsAt} format="short" /> : '—'}</Text>
                    </Box>
                  </Row>
                </Stack>
              })}
              {row.checkedAt > 0 && row.status !== 'available' &&
                <Text size="xs" muted>{t('Last checked')} <RelativeTime at={row.checkedAt} format="short" /></Text>}
            </Stack>
          </Box>
        })}
      </Stack>
    ))}
  </Stack>
}
