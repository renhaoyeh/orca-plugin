import { button, element } from './dom'
import { translate, translateError, type localeOf } from './i18n'
import { issueNumber } from './presentation'
import type { createPanelState } from './panel-state'
import type { IssueChange, IssueDetail } from './protocol'

export type IssueActions = ReturnType<typeof issueActions>

export function issueActions(model: ReturnType<typeof createPanelState>, locale: ReturnType<typeof localeOf>) {
  const { state } = model
  const t = (key: string) => translate(key, locale)
  const commentTitle = t('Add comment')
  const dialog = element('dialog', 'handoff-dialog')
  const notice = element('p', 'issue-action-notice')
  notice.setAttribute('role', 'status')
  let active: IssueDetail | undefined
  let saving = false
  let version = 0
  let noticeId = ''
  dialog.oncancel = event => { if (saving) event.preventDefault() }

  function open(entry: IssueDetail) {
    const project = state.project?.id
    const scope = state.config?.scope
    if (!scope || !project || !entry.url || state.busy || saving || dialog.open || state.detail !== entry) return
    const target = { id: entry.id, project, scope, url: entry.url }
    active = entry
    const token = ++version
    const current = () => dialog.open && token === version && state.detail === entry && dialog.isConnected
    const title = element('h2', '', commentTitle)
    const summary = element('p', 'handoff-source', '#' + issueNumber(entry.id) + ' · ' + entry.title)
    const fields = element('fieldset', 'issue-action-fields')
    const problem = element('p', 'issue-action-error')
    problem.setAttribute('role', 'alert')
    const cancel = button('handoff-button', () => dialog.close(), t('Cancel'))
    const submit = button('handoff-button handoff-start issue-submit', submitChange, t('Post comment'))
    submit.disabled = true
    const footer = element('footer', 'handoff-footer', cancel, submit)
    const header = element('header', 'handoff-header', title, summary)
    const form = element('div', 'handoff-content', header, fields, problem, footer)
    dialog.setAttribute('aria-label', commentTitle)
    dialog.replaceChildren(form)
    dialog.showModal()
    let change: IssueChange | undefined

    async function submitChange() {
      if (!current() || saving || !change || state.busy) return
      saving = true
      fields.disabled = submit.disabled = cancel.disabled = true
      submit.textContent = t('Working…')
      problem.textContent = ''
      try {
        const result = await window.orca.plugin.request('issues.change', { ...target, change }, { timeoutMs: 70_000 })
        if (!current()) return
        dialog.close()
        noticeId = entry.id
        notice.textContent = t(result.status === 'pending_moderation' ? 'Comment awaiting moderation.' :
          'Comment posted.')
        void model.reloadAfterChange(entry)
      } catch (error) {
        if (!current()) return
        const message = error instanceof Error ? error.message : 'Could not update the issue.'
        const uncertain = /timeout|timed out|may have been posted|could not verify/i.test(message)
        problem.textContent = translateError(uncertain ? 'Refresh the issue before trying again. The change may have been saved.' : message, locale)
        cancel.disabled = false
        fields.disabled = submit.disabled = uncertain
        problem.scrollIntoView({ block: 'center' })
        submit.textContent = t('Post comment')
      } finally {
        saving = false
      }
    }

    const text = element('textarea', 'handoff-instructions')
    text.rows = 5
    text.maxLength = 16000
    text.placeholder = t('Write a comment…')
    text.setAttribute('aria-label', commentTitle)
    text.oninput = () => {
      const value = text.value.trim()
      change = value ? { kind: 'comment', text: value } : undefined
      submit.disabled = !change
    }
    fields.append(text)
    text.focus()
  }

  function control(entry: IssueDetail, ...content: (Node | string)[]) {
    const node = button('issue-action view-button', () => open(entry), ...content)
    node.title = commentTitle
    node.setAttribute('aria-label', commentTitle)
    node.setAttribute('aria-haspopup', 'dialog')
    return node
  }

  function update(body: HTMLElement) {
    if (dialog.open && active !== state.detail) dialog.close()
    if (noticeId !== state.detailId) notice.textContent = ''
    const unavailable = state.busy || !state.config?.scope || !state.project || !state.detail?.url
    body.querySelectorAll<HTMLButtonElement>('.issue-action').forEach(node => { node.disabled = unavailable })
  }
  return { control, dialog, notice, update }
}
