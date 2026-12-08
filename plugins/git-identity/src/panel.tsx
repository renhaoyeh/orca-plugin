import { env, atom, read, set, plugin, on, Stack, Row, Heading, Text, Button, IconButton, Box, Badge, Callout, Spinner, type PanelContext } from 'orca'
import { localeOf, translate } from './i18n'
import type { IdentityState, PushAccount } from './protocol'

type Author = { name: string; email: string }
type Profile = { kind: 'loaded'; author: Author } | { kind: 'failed' }

const state = atom<IdentityState | null>(null)
const busy = atom(false), error = atom(''), notice = atom('')
const accounts = atom<{ host: string; login: string; available: boolean }[]>([])
const profiles = atom<Record<string, Profile>>({})
const githubProblem = atom(''), accountsLoading = atom(false)
let revision = 0, accountRevision = 0
const accountKey = (account: PushAccount) => JSON.stringify([account.host, account.login])
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)
const setProfile = (account: PushAccount, profile: Profile) => set(profiles, { ...read(profiles), [accountKey(account)]: profile })
async function loadProfile({ host, login }: PushAccount, request: number) {
  try {
    const author = await plugin.request('github.author', { host, login })
    if (request === accountRevision) setProfile({ host, login }, { kind: 'loaded', author })
  } catch { if (request === accountRevision) setProfile({ host, login }, { kind: 'failed' }) }
}
async function refreshAccounts() {
  const request = ++accountRevision
  set(accountsLoading, true); set(githubProblem, ''); set(profiles, {})
  let rows
  try {
    rows = await plugin.request('github.accounts')
  } catch (cause) {
    if (request === accountRevision) { set(accounts, []); set(githubProblem, message(cause)); set(accountsLoading, false) }
    return
  }
  if (request !== accountRevision) return
  set(accounts, rows); set(accountsLoading, false)
  await Promise.all(rows.filter(row => row.available).map(row => loadProfile(row, request)))
}
/**
 * Binds the push account unless it is already bound, then makes its profile the commit author.
 * `null` (None) only removes the binding and leaves the author.
 */
async function applyAccount(account: PushAccount | null) {
  const value = read(state), identity = value?.identity
  if (read(busy) || !identity || !value?.workspaceId) return
  const request = ++revision, workspaceId = value.workspaceId
  let switched = false
  set(busy, true); set(error, ''); set(notice, '')
  try {
    let current = identity
    if (!account ? !!value.pushBinding : !value.pushBinding || accountKey(value.pushBinding) !== accountKey(account)) {
      const bound = await plugin.request('github.bind', { workspaceId, repoPath: identity.repoPath, revision: identity.revision, account })
      if (request !== revision) return
      set(state, bound)
      if (bound.workspaceId !== workspaceId || !bound.identity) return
      current = bound.identity
      switched = true
    }
    if (account && current.canSave) {
      const known = read(profiles)[accountKey(account)]
      const author = known?.kind === 'loaded' ? known.author : await plugin.request('github.author', account)
      if (request !== revision) return
      setProfile(account, { kind: 'loaded', author })
      if (!author.email) { set(notice, 'This account has no public email, so the commit author was not changed.'); return }
      if (author.name !== current.name || author.email !== current.email) {
        const saved = await plugin.request('identity.save', { workspaceId, repoPath: current.repoPath, revision: current.revision, ...author })
        if (request !== revision) return
        set(state, saved)
        if (saved.workspaceId !== workspaceId) return
      }
    }
    set(notice, 'Saved.')
  } catch (cause) {
    if (request !== revision) return
    const locale = localeOf(env.locale)
    set(error, switched ? `${translate('The account was switched, but the author was not saved.', locale)} ${translate(message(cause), locale)}` : message(cause))
  } finally { set(busy, false) }
}
async function refresh() {
  const request = ++revision
  set(state, null); set(error, ''); set(notice, '')
  try {
    const value = await plugin.request('identity.read')
    if (request === revision) set(state, value)
  } catch (cause) { if (request === revision) set(error, message(cause)) }
}
export function setup(ctx: PanelContext) {
  let previous: string | null | undefined
  ctx.subscriptions.push(on('workspace.changed', ({ context }) => {
    const key = context?.workspaceId ?? null
    if (key === previous || key === read(state)?.workspaceId) { previous = key; return }
    previous = key; void refresh(); void refreshAccounts()
  }))
  void refresh(); void refreshAccounts()
  return () => { revision++; accountRevision++ }
}
export default function Panel() {
  const locale = localeOf(env.locale)
  const t = (source: string) => translate(source, locale)
  const value = read(state), identity = value?.identity, pending = read(busy), loading = read(accountsLoading)
  const bound = value?.pushBinding, unmanaged = bound?.managed === false
  const rows = read(accounts)
  const listed = bound && !loading && !rows.some(row => accountKey(row) === accountKey(bound))
    ? [...rows, { host: bound.host, login: bound.login, available: false }] : rows
  const status = pending ? 'Saving…' : read(notice)
  const authorText = ({ name, email }: Author) => (email ? `${name} <${email}>` : name) || t('Not set')
  // The active card shows the author Git uses now; the others show what Use would set.
  const describe = (row: (typeof rows)[number], active: boolean) => {
    if (!row.available) return `${row.host} · ${t('unavailable')}`
    const profile = read(profiles)[accountKey(row)]
    const shown = active && identity ? identity : profile?.kind === 'loaded' ? profile.author : undefined
    if (!shown) return profile?.kind === 'failed' ? `${row.host} · ${t('profile unavailable')}` : row.host
    return row.host === 'github.com' ? authorText(shown) : `${authorText(shown)} · ${row.host}`
  }
  const card = (key: string, title: string, description: string, active: boolean, use: (() => void) | undefined) =>
    <Box key={key} padding="sm" paddingX="md" background="card" border radius="lg">
      <Box direction="row" align="center" justify="between" gap="sm">
        <Box minWidth={0} grow>
          <Text weight="medium" truncate>{title}</Text>
          <Text muted size="sm">{description}</Text>
        </Box>
        <Box direction="row" align="center" gap="sm" shrink={false}>
          {active && <Badge tone="accent">{t('Active')}</Badge>}
          {use && <Button key={`use ${title}`} size="sm" variant="outline" disabled={pending || loading} onPress={use}>{t('Use')}</Button>}
        </Box>
      </Box>
    </Box>
  return <Stack gap="lg">
    <Row justify="between" align="center">
      <Heading level={2}>{t('Git Identity')}</Heading>
      <IconButton icon="refresh" label={t('Refresh identity')} variant="ghost" disabled={pending || loading} onPress={async () => { await Promise.all([refresh(), refreshAccounts()]) }} />
    </Row>
    {read(error) && <Callout tone="danger" title={t('Could not complete')}>{t(read(error))}</Callout>}
    {!value && !read(error) && <Spinner label={t('Reading Git identity')} />}
    {value?.problem && <Callout tone="warning">{t(value.problem)}</Callout>}
    {identity && <Stack gap="sm">
      {listed.map(row => {
        const key = accountKey(row), active = !!bound && accountKey(bound) === key
        const profile = read(profiles)[key]
        // Use stays on the active card only to restore its author after a failed or external change.
        const stale = active && identity.canSave && profile?.kind === 'loaded' && !!profile.author.email &&
          (profile.author.name !== identity.name || profile.author.email !== identity.email)
        const usable = (!active || stale) && !unmanaged && row.available
        return card(key, row.login, describe(row, active), active, usable ? () => applyAccount({ host: row.host, login: row.login }) : undefined)
      })}
      {/* `undefined` means the binding could not be read (the problem callout says why), so None is not claimed. */}
      {card('none', t('None'), bound === null ? authorText(identity) : t('Push with your existing Git credentials'), bound === null, bound && !unmanaged ? () => applyAccount(null) : undefined)}
      {loading && <Text muted size="sm">{t('Reading gh accounts…')}</Text>}
      {read(githubProblem) && <Text muted size="sm">{t(read(githubProblem))}</Text>}
      {!loading && !read(githubProblem) && rows.length === 0 && <Text muted size="sm">{t('No gh accounts found. Run gh auth login, then refresh.')}</Text>}
      {unmanaged && <Callout tone="warning">{t('Push settings were changed externally. Refresh or inspect Git config; the plugin will not overwrite them.')}</Callout>}
      {status && <Text muted size="sm">{t(status)}</Text>}
      {!identity.canSave && <Callout tone="warning">{t('A worktree or command-level setting overrides the repository. Resolve that override before saving.')}</Callout>}
      {identity.environmentOverride && <Callout tone="warning">{t('Identity environment variables are set in the worker. They can override Git config; other terminals may have different overrides.')}</Callout>}
    </Stack>}
  </Stack>
}
