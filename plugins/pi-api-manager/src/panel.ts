import { defaultModel, type ManagerState, type Model } from './protocol'
import type { OrcaFrameApi } from 'orca/frame'
import { connectModelSelect, modelSelectHtml } from './model-select'

const esc = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')

export function panelHtml(state: ManagerState, showForm = false, editingId?: string, draftModel?: Model): string {
  const protection = state.protectedStorage ? '' : '<p class="callout danger">Encrypted storage is unavailable.</p>'
  const editing = state.accounts.find(account => account.id === editingId)
  const disabled = state.protectedStorage ? '' : 'disabled'
  const globalAccounts = state.accounts.map(account => `<article class="item row">
    <div class="identity"><h2>${esc(account.label)}</h2><p class="muted">API key saved</p></div>
    <div class="actions"><button type="button" data-edit="${esc(account.id)}" ${disabled}>Edit</button><button class="danger" type="button" data-remove="${esc(account.id)}" ${disabled}>Remove</button></div>
  </article>`).join('')
  const globalForm = showForm ? `<form class="card account-form" data-account-form>
    <h2>${editing ? 'Edit account' : 'Add account'}</h2><input type="hidden" name="id" value="${esc(editing?.id ?? '')}">
    <label>Account name<input name="label" maxlength="80" required value="${esc(editing?.label ?? '')}" placeholder="Personal"></label>
    <label>OpenAI API key<input name="key" type="password" autocomplete="new-password" placeholder="${editing ? 'Leave blank to keep key' : 'sk-proj-…'}"></label>
    <div class="row actions"><button type="button" data-cancel>Cancel</button><button type="submit" ${disabled}>Save</button></div>
  </form>` : ''
  const global = `<section class="cards">
    <header class="row"><h2>Global</h2><button type="button" data-add ${disabled}>Add account</button></header>
    ${globalAccounts ? `<div class="card group">${globalAccounts}</div>` : '<p class="muted">No API accounts configured.</p>'}
    ${globalForm}
  </section>`
  const selected = state.active
  let projectHtml: string
  if (selected.kind !== 'project') {
    projectHtml = `<section class="cards"><h2>Project</h2><p class="muted">${esc(selected.reason)}</p></section>`
  } else {
    const { project, binding } = selected
    const model = draftModel ?? binding?.model ?? defaultModel
    const row = ({ id, label, description, active }: {id:string;label:string;description:string;active:boolean}) =>
      `<article class="item row"><div class="identity"><h2>${esc(label)}</h2><p class="muted">${esc(description)}</p></div><div class="actions">
      ${active ? '<span class="badge active">Active</span>' : `<button type="button" data-use="${esc(id)}" ${disabled}>Use</button>`}
      </div></article>`
    const accountRows = state.accounts.map(account => row({id:account.id,label:account.label,description:'OpenAI API',active:binding?.accountId===account.id})).join('')

    projectHtml = `<section class="cards" data-project="${esc(project.id)}">
      <header class="row project-header"><h2>Project</h2><span class="muted project-name" title="${esc(project.path)}">${esc(project.name)}</span></header>
      <div class="card group">${accountRows}${row({id:'none',label:'None',description:'Use existing Pi settings',active:!binding})}</div>
      ${state.accounts.length > 0 ? `<div class="card row model-row"><label id="project-model-label" for="project-model">Model</label>${modelSelectHtml(model, !state.protectedStorage)}</div>` : ''}
      <p class="muted">Applies to new Pi terminal sessions.</p>
    </section>`
  }
  return `<header class="row"><h1>Pi API Manager</h1><button type="button" data-refresh>Refresh</button></header>${protection}${global}${projectHtml}`
}

if (typeof window !== 'undefined') {
  const root = document.querySelector('main')
  const frame: OrcaFrameApi | undefined = window.orca
  if (root && frame) {
    const api = frame
    const lifecycle = new AbortController()
    let state: ManagerState | undefined
    let busy = false
    let showForm = false
    let editingId: string | undefined
    let draftModel: Model | undefined
    let confirmRemove: string | undefined
    let message = ''
    let failure = false
    let refreshPending = false
    let restoreModelFocus = false
    let lastWorkspace: string | null | undefined
    function render() {
      if (!root || lifecycle.signal.aborted) return
      root.innerHTML = (state ? panelHtml(state, showForm, editingId, draftModel) : '<header class="row"><h1>Pi API Manager</h1></header>') +
        (message ? `<p role="${failure ? 'alert' : 'status'}" class="${failure ? 'callout danger' : 'status-toast'}" ${failure ? '' : 'data-tone="success" data-transient'}>${esc(message)}</p>` : '') +
        (!state && failure ? '<button type="button" data-refresh>Retry</button>' : '')
      if (busy) root.querySelectorAll('button,select,input').forEach(node => {
        if (node instanceof HTMLButtonElement || node instanceof HTMLSelectElement || node instanceof HTMLInputElement) node.disabled = true
      })
    }
    async function run(operation: () => Promise<ManagerState>, success = '', onSuccess?: () => void) {
      if (busy || lifecycle.signal.aborted) return
      busy = true; failure = false; message = ''; confirmRemove = undefined
      render()
      try {
        state = await operation(); message = success
        onSuccess?.()
      } catch {
        failure = true; message = 'Could not save. Refresh and try again.'
      } finally {
        busy = false; render()
        if (restoreModelFocus) { restoreModelFocus = false; root?.querySelector<HTMLButtonElement>('[data-model-trigger]')?.focus({ preventScroll: true }) }
        if (refreshPending) { refreshPending = false; void refresh() }
      }
    }
    function refresh() {
      if (busy) { refreshPending = true; return }
      return run(() => api.plugin.request('manager.state', undefined, { signal: lifecycle.signal }))
    }
    function bind(accountId: string | null, model: Model) {
      if (state?.active.kind !== 'project') return
      const projectId = state.active.project.id
      void run(() => api.plugin.request('project.bind', { projectId, accountId, model }, { signal: lifecycle.signal }), 'Saved.', () => { draftModel = undefined })
    }
    root.addEventListener('submit', event => {
      event.preventDefault()
      if (busy || !state || !(event.target instanceof HTMLFormElement) || !event.target.hasAttribute('data-account-form')) return
      const form = event.target
      const data = new FormData(form)
      const id = String(data.get('id') || '')
      const label = String(data.get('label') || '')
      const key = String(data.get('key') || '')
      const input = form.elements.namedItem('key')
      if (input instanceof HTMLInputElement) input.value = ''
      void run(() => api.plugin.request('account.save', { ...(id ? { id } : {}), label, key }, { signal: lifecycle.signal }), 'Account saved.', () => { showForm = false; editingId = undefined })
    })
    connectModelSelect(root, model => {
      if (busy || state?.active.kind !== 'project') return
      draftModel = model
      if (state.active.binding) {
        restoreModelFocus = true
        bind(state.active.binding.accountId, model)
      } else {
        render()
        root.querySelector<HTMLButtonElement>('[data-model-trigger]')?.focus({ preventScroll: true })
      }
    }, lifecycle.signal)
    root.addEventListener('click', event => {
      const button = event.target instanceof Element ? event.target.closest('button') : null
      if (busy || !(button instanceof HTMLButtonElement)) return
      if (button.hasAttribute('data-refresh')) { void refresh(); return }
      if (!state) return
      if (button.hasAttribute('data-add')) { showForm = true; editingId = undefined; render(); root.querySelector<HTMLInputElement>('[name=label]')?.focus(); return }
      if (button.hasAttribute('data-cancel')) { showForm = false; editingId = undefined; render(); return }
      const edit = state.accounts.find(account => account.id === button.dataset.edit)
      if (edit) { showForm = true; editingId = edit.id; render(); root.querySelector<HTMLInputElement>('[name=label]')?.focus(); return }
      const id = button.dataset.remove
      if (id && state.accounts.some(account => account.id === id)) {
        if (confirmRemove !== id) { confirmRemove = id; button.textContent = 'Confirm'; return }
        void run(() => api.plugin.request('account.remove', { id }, { signal: lifecycle.signal }), 'Removed.', () => { showForm = false; editingId = undefined })
        return
      }
      const target = button.dataset.use
      if (target !== undefined && state.active.kind === 'project' && (target === 'none' || state.accounts.some(account => account.id === target))) {
        bind(target === 'none' ? null : target, draftModel ?? state.active.binding?.model ?? defaultModel)
      }
    })
    let received = false
    const workspace = api.on('workspace.changed', ({ context }) => {
      received = true
      const id = context?.workspaceId ?? null
      if (id === lastWorkspace) return
      lastWorkspace = id
      draftModel = undefined
      restoreModelFocus = false
      void refresh()
    })
    if (!received) void refresh()
    window.addEventListener('pagehide', () => {
      lifecycle.abort(); workspace.dispose()
    }, { once: true })
  }
}
