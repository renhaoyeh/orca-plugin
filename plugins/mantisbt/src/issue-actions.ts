import { button, element } from './dom'
import { translate, translateError, type localeOf } from './i18n'
import { issueNumber } from './presentation'
import type { createPanelState } from './panel-state'
import { commentFileChunkLength, commentFileLimit, commentFileLimitBytes, commentFileLimitMiB, commentFilesUncertain, type CommentFile, type IssueChange, type IssueDetail } from './protocol'

function encodeFile(file: File): Promise<CommentFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reader.onabort = () => reject(Error('Could not read a selected attachment.'))
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result.split(',')[1] : ''
      if (content) resolve({ name: file.name, content })
      else reject(Error('Could not read a selected attachment.'))
    }
    reader.readAsDataURL(file.slice())
  })
}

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
    let files: File[] = []
    async function submitChange() {
      if (!current() || saving || submit.disabled || state.busy) return
      const value = text.value.trim()
      const selected = files
      if (!value) return
      saving = true
      fields.disabled = submit.disabled = cancel.disabled = true
      submit.textContent = t('Working…')
      problem.textContent = ''
      let submitted = false
      try {
        let uploadId: string | undefined
        if (selected.length) {
          const contents = JSON.stringify(await Promise.all(selected.map(encodeFile)))
          uploadId = crypto.getRandomValues(new Uint32Array(4)).join('-')
          // Orca admits 120 panel calls per 10 seconds across surfaces for this plugin.
          let sent = 0
          for (let offset = 0; offset < contents.length; offset += commentFileChunkLength) {
            if (sent === 80) {
              await new Promise(resolve => setTimeout(resolve, 10_100))
              sent = 0
            }
            if (!current() || state.busy) return
            const chunk = contents.slice(offset, offset + commentFileChunkLength)
            await window.orca.plugin.request('issues.commentFiles.stage', { target, uploadId, offset, chunk })
            sent++
          }
        }
        if (!current() || state.busy) return
        const change: IssueChange = { kind: 'comment', text: value, ...(uploadId ? { uploadId } : {}) }
        submitted = true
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
        const partial = message.startsWith(commentFilesUncertain)
        const uncertain = submitted && (partial || /timeout|timed out|may have been posted|could not verify/i.test(message))
        const refresh = t('Refresh the issue before trying again. The change may have been saved.')
        problem.textContent = partial ? translateError(message.slice(commentFilesUncertain.length), locale) + ' ' + refresh
          : uncertain ? refresh : translateError(message, locale)
        if (uncertain) keepDisabled = true
        problem.scrollIntoView({ block: 'center' })
      } finally {
        saving = false
        if (current()) {
          cancel.disabled = false
          fields.disabled = keepDisabled
          submit.textContent = t('Post comment')
          renderSelection()
        }
      }
    }

    let keepDisabled = false
    const text = element('textarea', 'handoff-instructions')
    text.rows = 5
    text.maxLength = 16000
    text.placeholder = t('Write a comment…')
    text.setAttribute('aria-label', commentTitle)
    const picker = element('input', 'issue-attachment-picker')
    picker.type = 'file'
    picker.multiple = true
    picker.hidden = true
    const attach = button('issue-attach-button', () => picker.click(), t('Attach files'))
    attach.title = translate('Up to {count} files, {size} MiB total. The server may have lower limits.', locale,
      { count: commentFileLimit, size: commentFileLimitMiB })
    attach.setAttribute('aria-label', t('Attach files'))
    attach.setAttribute('aria-description', attach.title)
    dialog.onclose = () => {
      if (dialog.open) return
      picker.value = ''
      files = []
      filenames.replaceChildren()
    }
    const filenames = element('ul', 'issue-attachment-names')
    const selectionError = element('p', 'issue-action-error')
    selectionError.setAttribute('role', 'alert')
    const sizeFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
    function sizeLabel(bytes: number) {
      if (bytes < 1024) return sizeFormat.format(bytes) + ' B'
      if (bytes < 1024 * 1024) return sizeFormat.format(bytes / 1024) + ' KiB'
      return sizeFormat.format(bytes / (1024 * 1024)) + ' MiB'
    }
    function renderSelection() {
      submit.disabled = keepDisabled || !text.value.trim()
    }
    function updateSelection() {
      filenames.replaceChildren(...files.map((file, index) => {
        const name = element('span', 'issue-attachment-name', file.name)
        name.title = file.name
        const remove = button('issue-attachment-remove', () => {
          files = files.filter((_, position) => position !== index)
          updateSelection()
          const next = filenames.querySelectorAll('button')[Math.min(index, files.length - 1)] ?? attach
          next.focus()
        }, '×')
        remove.setAttribute('aria-label', translate('Remove attachment {name}', locale, { name: file.name }))
        return element('li', '', name, element('span', 'issue-attachment-size', sizeLabel(file.size)), remove)
      }))
      selectionError.textContent = ''
      problem.textContent = ''
      renderSelection()
    }
    text.oninput = renderSelection
    picker.onchange = () => {
      const selected = Array.from(picker.files ?? [])
      picker.value = ''
      if (!selected.length) return
      const next = [...files, ...selected]
      if (next.length > commentFileLimit || next.reduce((size, file) => size + file.size, 0) > commentFileLimitBytes) {
        selectionError.textContent = t('Comment attachments exceed the upload limit.') + ' ' + attach.title
        return
      }
      if (selected.some(file => !file.size)) {
        selectionError.textContent = t('Empty files cannot be attached.')
        return
      }
      files = next
      updateSelection()
    }
    fields.append(text, picker, attach, filenames, selectionError)
    updateSelection()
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
