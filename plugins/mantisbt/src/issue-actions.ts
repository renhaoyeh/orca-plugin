import { button, element } from './dom'
import { translate, translateError, type localeOf } from './i18n'
import { issueNumber } from './presentation'
import type { createPanelState } from './panel-state'
import type { IssueChange, IssueDetail } from './protocol'

type Kind = IssueChange['kind']
export type IssueActions = ReturnType<typeof issueActions>

export function issueActions(model: ReturnType<typeof createPanelState>, locale: ReturnType<typeof localeOf>) {
  const { state } = model
  const t = (key: string) => translate(key, locale)
  const titles = { status: t('Change status'), assignee: t('Change assignee'), comment: t('Add comment') }
  const dialog = element('dialog', 'handoff-dialog issue-action-dialog')
  const notice = element('p', 'issue-action-notice')
  notice.setAttribute('role', 'status')
  let active: IssueDetail | undefined
  let saving = false
  let version = 0
  let noticeId = ''
  dialog.oncancel = event => { if (saving) event.preventDefault() }

  async function open(entry: IssueDetail, kind: Kind) {
    const project = state.project?.id
    const scope = state.config?.scope
    if (!scope || !project || !entry.url || state.busy || saving || dialog.open || state.detail !== entry) return
    const target = { id: entry.id, project, scope, url: entry.url }
    active = entry
    const token = ++version
    const current = () => dialog.open && token === version && state.detail === entry && dialog.isConnected
    const title = element('h2', '', titles[kind])
    const summary = element('p', 'handoff-source', '#' + issueNumber(entry.id) + ' · ' + entry.title)
    const fields = element('fieldset', 'issue-action-fields')
    const problem = element('p', 'issue-action-error')
    problem.setAttribute('role', 'alert')
    const cancel = button('handoff-button', () => dialog.close(), t('Cancel'))
    const submit = button('handoff-button handoff-start issue-submit', submitChange, t(kind === 'comment' ? 'Post comment' : 'Confirm change'))
    submit.disabled = true
    const footer = element('footer', 'handoff-footer', cancel, submit)
    const header = element('header', 'handoff-header', title, summary)
    const form = element('div', 'handoff-content', header, fields, problem, footer)
    dialog.setAttribute('aria-label', titles[kind])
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
          result.status === 'posted' ? 'Comment posted.' : 'Issue updated.')
        void model.reloadAfterChange(entry)
      } catch (error) {
        if (!current()) return
        const message = error instanceof Error ? error.message : 'Could not update the issue.'
        const uncertain = /timeout|timed out|may have been posted|could not verify/i.test(message)
        problem.textContent = translateError(uncertain ? 'Refresh the issue before trying again. The change may have been saved.' : message, locale)
        cancel.disabled = false
        fields.disabled = submit.disabled = uncertain
        submit.textContent = t(kind === 'comment' ? 'Post comment' : 'Confirm change')
      } finally {
        saving = false
      }
    }

    if (kind === 'comment') {
      const text = element('textarea', 'handoff-instructions')
      text.rows = 5
      text.maxLength = 16000
      text.placeholder = t('Write a comment…')
      text.setAttribute('aria-label', titles.comment)
      text.oninput = () => {
        const value = text.value.trim()
        change = value ? { kind, text: value } : undefined
        submit.disabled = !change
      }
      fields.append(text)
      text.focus()
      return
    }

    fields.append(element('p', 'muted', t('Loading')))
    try {
      const result = await window.orca.plugin.request('issues.actionOptions', { ...target, kind }, { timeoutMs: 70_000 })
      if (!current()) return
      const { currentId, currentLabel, meId, choices } = result
      const previous = currentId === null ? t('Unassigned') : currentLabel
      const preview = element('p', 'issue-change-preview', previous)
      const list = element('div', 'issue-action-list')
      const search = element('input', 'filter-select')
      search.type = 'search'
      search.placeholder = t('Find an option')
      search.setAttribute('aria-label', search.placeholder)
      search.hidden = choices.length <= 8
      const options: { id: number | null; label: string }[] = choices.filter(item => item.id !== currentId)
      if (kind === 'assignee') {
        if (currentId !== null) options.unshift({ id: null, label: t('Unassigned') })
        const me = options.findIndex(item => item.id === meId)
        if (me >= 0) {
          const [user] = options.splice(me, 1)
          options.unshift({ id: user.id, label: t('Assign to me') + ' · ' + user.label })
        }
      }
      const rows = options.map(({ id, label }) => {
        const input = element('input')
        input.type = 'radio'
        input.name = 'issue-target'
        input.onchange = () => {
          if (kind === 'status') {
            if (currentId === null || id === null) return
            change = { kind, previousId: currentId, targetId: id }
          } else change = { kind, previousId: currentId, targetId: id }
          preview.textContent = previous + ' → ' + label
          submit.disabled = false
        }
        return element('label', '', input, label)
      })
      const empty = element('p', 'muted', t('No matching filter options.'))
      empty.hidden = !!rows.length
      list.append(...rows, empty)
      search.oninput = () => {
        const term = search.value.trim().toLocaleLowerCase(locale)
        rows.forEach((row, index) => { row.hidden = !options[index].label.toLocaleLowerCase(locale).includes(term) })
        empty.hidden = rows.some(row => !row.hidden)
      }
      fields.replaceChildren(preview, search, list)
      if (search.hidden) list.querySelector('input')?.focus()
      else search.focus()
    } catch (error) {
      if (!current()) return
      fields.replaceChildren()
      problem.textContent = translateError(error instanceof Error ? error.message : 'Could not load options.', locale)
    }
  }

  function control(entry: IssueDetail, kind: Kind, ...content: (Node | string)[]) {
    const node = button(kind === 'comment' ? 'issue-action view-button' : 'issue-action', () => void open(entry, kind), ...content)
    node.dataset.action = kind
    node.title = titles[kind]
    node.setAttribute('aria-label', kind === 'comment' ? titles[kind] : titles[kind] + ' · ' + node.textContent)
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
