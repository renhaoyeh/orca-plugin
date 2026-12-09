import type { OrcaFrameApi } from 'orca/frame'
import { localeOf, translate } from './i18n'
import type { IdentityState, PushAccount } from './protocol'

type Author = { name: string; email: string }
type Account = PushAccount & { available: boolean }
type Profile = { kind: 'loaded'; author: Author } | { kind: 'failed' }

const accountKey = ({ host, login }: PushAccount) => JSON.stringify([host, login])
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)
const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export function createIdentityPanel({
  frame, signal, draw,
}: {
  frame: Pick<OrcaFrameApi, 'locale' | 'plugin'>
  signal: AbortSignal
  draw: (html: string) => void
}) {
  const { plugin } = frame
  const locale = localeOf(frame.locale)
  const t = (text: string) => translate(text, locale)
  const tr = (text: string) => escapeHtml(t(text))
  let state: IdentityState | undefined
  let rows: Account[] = []
  let profiles = new Map<string, Profile>()
  let busy = false
  let loadingAccounts = false
  let error = ''
  let notice = ''
  let githubProblem = ''
  let revision = 0
  let accountRevision = 0
  let previousWorkspace: string | null | undefined

  function render() {
    if (signal.aborted) return
    const identity = state?.identity
    const bound = state?.pushBinding
    const unmanaged = bound?.managed === false
    const listed = bound && !loadingAccounts && !rows.some(row => accountKey(row) === accountKey(bound))
      ? [...rows, { host: bound.host, login: bound.login, available: false }] : rows
    const status = busy ? 'Saving…' : notice
    const authorText = ({ name, email }: Author) => (email ? `${name} <${email}>` : name) || t('Not set')
    const callout = (text: string) => `<p class="callout">${tr(text)}</p>`
    const card = (key: string, title: string, description: string, active: boolean, usable: boolean) =>
      `<article class="card row">
        <div class="identity"><h2>${escapeHtml(title)}</h2><p class="muted">${escapeHtml(description)}</p></div>
        <div class="actions">
          ${active ? `<span class="badge">${tr('Active')}</span>` : ''}
          ${usable ? `<button type="button" data-action="${escapeHtml(key)}" ${busy || loadingAccounts ? 'disabled' : ''}>${tr('Use')}</button>` : ''}
        </div>
      </article>`

    draw(`<header class="row"><h1>${tr('Git Identity')}</h1>
      <button type="button" class="refresh" data-action="refresh" aria-label="${tr('Refresh identity')}" title="${tr('Refresh identity')}" ${busy || loadingAccounts ? 'disabled' : ''}>↻</button>
    </header>
    ${error ? `<p class="callout danger" role="alert"><strong>${tr('Could not complete')}</strong> ${tr(error)}</p>` : ''}
    ${!state && !error ? `<p class="muted" role="status">${tr('Reading Git identity')}</p>` : ''}
    ${state?.problem ? callout(state.problem) : ''}
    ${identity ? `<div class="cards">${listed.map(row => {
      const key = accountKey(row)
      const active = !!bound && accountKey(bound) === key
      const profile = profiles.get(key)
      const author = active ? identity : profile?.kind === 'loaded' ? profile.author : undefined
      const description = !row.available ? `${row.host} · ${t('unavailable')}`
        : author ? row.host === 'github.com' ? authorText(author) : `${authorText(author)} · ${row.host}`
          : profile?.kind === 'failed' ? `${row.host} · ${t('profile unavailable')}` : row.host
      // The active account can restore its author after a failed or external change.
      const stale = active && identity.canSave && profile?.kind === 'loaded' && !!profile.author.email &&
        (profile.author.name !== identity.name || profile.author.email !== identity.email)
      return card(key, row.login, description, active, (!active || stale) && !unmanaged && row.available)
    }).join('')}
    ${card('none', t('None'), bound === null ? authorText(identity) : t('Push with your existing Git credentials'), bound === null, !!bound && !unmanaged)}
    ${loadingAccounts ? `<p class="muted" role="status">${tr('Reading gh accounts…')}</p>` : ''}
    ${githubProblem ? `<p class="muted">${tr(githubProblem)}</p>` : ''}
    ${!loadingAccounts && !githubProblem && !rows.length ? `<p class="muted">${tr('No gh accounts found. Run gh auth login, then refresh.')}</p>` : ''}
    ${unmanaged ? callout('Push settings were changed externally. Refresh or inspect Git config; the plugin will not overwrite them.') : ''}
    ${status ? `<p class="muted" role="status">${tr(status)}</p>` : ''}
    ${!identity.canSave ? callout('A worktree or command-level setting overrides the repository. Resolve that override before saving.') : ''}
    ${identity.environmentOverride ? callout('Identity environment variables are set in the worker. They can override Git config; other terminals may have different overrides.') : ''}
    </div>` : ''}`)
  }

  async function refreshAccounts() {
    const request = ++accountRevision
    loadingAccounts = true
    githubProblem = ''
    profiles = new Map()
    render()
    try {
      const result = await plugin.request('github.accounts', undefined, { signal })
      if (request !== accountRevision || signal.aborted) return
      rows = result
      loadingAccounts = false
      render()
      await Promise.all(rows.filter(row => row.available).map(async ({ host, login }) => {
        const account = { host, login }
        let profile: Profile
        try {
          profile = { kind: 'loaded', author: await plugin.request('github.author', account, { signal }) }
        } catch {
          profile = { kind: 'failed' }
        }
        if (request !== accountRevision || signal.aborted) return
        profiles.set(accountKey(account), profile)
        render()
      }))
    } catch (cause) {
      if (request !== accountRevision || signal.aborted) return
      rows = []
      githubProblem = message(cause)
      loadingAccounts = false
      render()
    }
  }

  async function refreshIdentity() {
    const request = ++revision
    state = undefined
    error = ''
    notice = ''
    render()
    try {
      const value = await plugin.request('identity.read', undefined, { signal })
      if (request === revision) state = value
    } catch (cause) {
      if (request === revision) error = message(cause)
    } finally {
      if (request === revision) render()
    }
  }

  async function applyAccount(account: PushAccount | null) {
    const value = state
    if (busy || loadingAccounts || !value?.identity || !value.workspaceId || signal.aborted) return
    const request = ++revision
    const workspaceId = value.workspaceId
    let current = value.identity
    let switched = false
    busy = true
    error = ''
    notice = ''
    render()
    try {
      const bound = value.pushBinding
      if (account ? !bound || accountKey(bound) !== accountKey(account) : !!bound) {
        const result = await plugin.request('github.bind', { workspaceId, repoPath: current.repoPath, revision: current.revision, account }, { signal })
        if (request !== revision || signal.aborted) return
        state = result
        if (result.workspaceId !== workspaceId || !result.identity) return
        current = result.identity
        switched = true
      }
      if (account && current.canSave) {
        const known = profiles.get(accountKey(account))
        const author = known?.kind === 'loaded' ? known.author : await plugin.request('github.author', account, { signal })
        if (request !== revision || signal.aborted) return
        profiles.set(accountKey(account), { kind: 'loaded', author })
        if (!author.email) {
          notice = 'This account has no public email, so the commit author was not changed.'
          return
        }
        if (author.name !== current.name || author.email !== current.email) {
          const saved = await plugin.request('identity.save', { workspaceId, repoPath: current.repoPath, revision: current.revision, ...author }, { signal })
          if (request !== revision || signal.aborted) return
          state = saved
          if (saved.workspaceId !== workspaceId) return
        }
      }
      notice = 'Saved.'
    } catch (cause) {
      if (request === revision && !signal.aborted) {
        error = switched ? `${t('The account was switched, but the author was not saved.')} ${t(message(cause))}` : message(cause)
      }
    } finally {
      busy = false
      render()
    }
  }

  const refresh = () => Promise.all([refreshIdentity(), refreshAccounts()])
  return {
    refresh,
    workspaceChanged(key: string | null) {
      if (key === previousWorkspace || key === state?.workspaceId) {
        previousWorkspace = key
        return
      }
      previousWorkspace = key
      return refresh()
    },
    act(action: string) {
      if (busy || loadingAccounts || signal.aborted) return
      if (action === 'refresh') return refresh()
      if (state?.pushBinding?.managed === false) return
      if (action === 'none' && state?.pushBinding) return applyAccount(null)
      const account = rows.find(row => row.available && accountKey(row) === action)
      if (account) return applyAccount({ host: account.host, login: account.login })
    },
  }
}

if (typeof window !== 'undefined') {
  const app = document.querySelector('main')
  const frame = window.orca
  if (app && frame) {
    const lifecycle = new AbortController()
    document.documentElement.lang = frame.locale
    const panel = createIdentityPanel({
      frame, signal: lifecycle.signal,
      draw(html) {
        const focus = document.activeElement instanceof HTMLButtonElement ? document.activeElement.dataset.action : undefined
        app.innerHTML = html
        if (focus) Array.from(app.querySelectorAll('button')).find(button => button.dataset.action === focus)?.focus({ preventScroll: true })
      },
    })
    app.addEventListener('click', event => {
      const button = event.target instanceof Element ? event.target.closest('button[data-action]') : null
      if (button instanceof HTMLButtonElement && button.dataset.action) void panel.act(button.dataset.action)
    })
    let receivedWorkspace = false
    const workspace = frame.on('workspace.changed', ({ context }) => {
      receivedWorkspace = true
      void panel.workspaceChanged(context?.workspaceId ?? null)
    })
    if (!receivedWorkspace) void panel.refresh()
    window.addEventListener('pagehide', () => {
      lifecycle.abort()
      workspace.dispose()
    }, { once: true })
  }
}
