import type { OrcaFrameApi } from 'orca/frame'
import type { InstructionPreview, InstructionsView } from './protocol'
import { translate } from './i18n'
import { updateWorkflowPreset, workflowUpdateDiff } from './instructions-preset'

const stateLabels = {
  connected: 'Connected', unconnected: 'Not connected', migration: 'Using legacy rules file',
  overridden: 'AGENTS.override.md is active', unavailable: 'Instruction file unavailable',
}
const targetLabels = { codex: 'Codex', claude: 'Claude Code' }
const knownErrors = [
  'Instructions changed on disk. Refresh and try again.', 'Save shared instructions before connecting an account.',
  'This account is no longer available.', 'This instruction file cannot be connected. Refresh and try again.',
  'Close the Markdown code block or comment in CLAUDE.md before connecting.', 'Instruction path is unavailable or contains a link.',
  'Instruction file is unavailable or too large.', 'Instruction files must be UTF-8 Markdown.',
]
const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export function createInstructionsPanel({
  frame, signal, draw,
}: {
  frame: Pick<OrcaFrameApi, 'locale' | 'plugin'>
  signal: AbortSignal
  draw: (html: string) => void
}) {
  const { plugin } = frame
  const t = (key: string) => escapeHtml(translate(key, frame.locale))
  let current: InstructionsView | undefined
  let preview: InstructionPreview | undefined
  let busy = false
  let reviewing = false
  let stale = false
  let error = ''
  let notice = ''

  const button = (action: string, label: string, tone = '', disabled = busy) =>
    `<button type="button" data-action="${action}" class="${tone}" ${disabled ? 'disabled' : ''}>${t(label)}</button>`
  const code = (value: string) => `<pre><code>${escapeHtml(value)}</code></pre>`
  const needsRefresh = () => stale || !!error && (!current || error === 'This instruction file cannot be connected. Refresh and try again.' || error === 'Could not read instructions.')
  const canApply = () => !!current?.common.trim() && !reviewing && !needsRefresh()

  function render() {
    if (signal.aborted) return
    const common = current?.common ?? ''
    const draft = updateWorkflowPreset(common)
    const canMerge = !!current && draft !== common
    const showDiff = canMerge && !!common.trim()
    const refresh = needsRefresh()
    const diff = () => workflowUpdateDiff(common, draft).split('\n').map(line => {
      const tone = line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''
      return `<span class="${tone}">${escapeHtml(line)}</span>`
    }).join('\n')
    draw(`
      ${error ? `<p class="callout danger" role="alert">${t(error)}</p>` : ''}
      ${notice ? `<p class="callout success" role="status">${t(notice)}</p>` : ''}
      <section>
        <header class="row"><h1>${t('Shared instructions')}</h1>
          <div class="actions">
            ${refresh ? button('refresh', 'Refresh instructions') : ''}
            ${!reviewing && !refresh ? button('review', canMerge ? common.trim() ? 'Update from template' : 'Use starter template' : 'View instructions', 'primary', busy || !current) : ''}
            ${reviewing && canMerge ? button('save', 'Save instructions', 'primary', busy || refresh) : ''}
            ${reviewing ? button('close', 'Close') : ''}
          </div>
        </header>
        ${current ? code(current.commonPath) : ''}
        ${reviewing ? `<p class="muted">${t(showDiff ? 'Template changes (+ added, − removed)' : canMerge ? 'This preview uses the template from the orca-plugin project.' : 'Current shared file')}</p>
          <pre class="preview"><code>${showDiff ? diff() : escapeHtml(draft)}</code></pre>`
          : current && showDiff ? `<p class="muted">${t('A template update is available. Review it before saving.')}</p>` : ''}
        ${current && !common.trim() && current.targets.some(target => target.state === 'unconnected' || target.state === 'migration')
          ? `<p class="muted">${t('Save shared instructions to connect Codex or Claude Code.')}</p>` : ''}
      </section>
      ${current ? `<section><h2>${t('System instruction files')}</h2>
        ${current.targets.map(target => {
          const proposed = preview?.targetId === target.id ? preview : undefined
          const connect = canApply() && !proposed && target.state === 'unconnected'
          return `<article class="card">
            <header class="row">
              <h3><img src="../assets/${target.id}.png" alt="">${t(targetLabels[target.id])}</h3>
              ${connect ? button(target.id, 'Connect', 'primary') : `<span class="badge ${target.state}">${t(stateLabels[target.state])}</span>`}
            </header>
            ${code(target.path)}
            ${target.state === 'migration' && canApply() && !proposed ? button(target.id, 'Preview migration') : ''}
            ${proposed ? `<div class="migration-preview">
              ${proposed.path !== target.path ? `<p class="muted">${t('Target path')}</p>${code(proposed.path)}` : ''}
              ${proposed.addition ? `<p class="muted">${t('Content to add')}</p>${code(proposed.addition)}` : ''}
              ${proposed.removePath ? `<p class="muted">${t('Legacy file to remove')}</p>${code(proposed.removePath)}` : ''}
              <div class="actions">${button('apply', 'Apply', 'primary', busy || !canApply())}${button('cancel', 'Cancel preview')}</div>
            </div>` : ''}
          </article>`
        }).join('')}
      </section>` : ''}`)
  }

  async function run(action: () => Promise<void>, fallback: string) {
    if (busy || signal.aborted) return
    busy = true
    error = ''
    notice = ''
    render()
    try {
      await action()
    } catch (cause) {
      if (signal.aborted) return
      const message = cause instanceof Error ? cause.message : ''
      const readable = knownErrors.find(text => message.includes(text))
      if (readable === 'Instructions changed on disk. Refresh and try again.') stale = true
      error = readable || fallback
    } finally {
      busy = false
      render()
    }
  }

  function refresh() {
    return run(async () => {
      preview = undefined
      current = await plugin.request('instructions.read', undefined, { signal })
      stale = false
    }, 'Could not read instructions.')
  }

  async function apply(change: InstructionPreview) {
    current = await plugin.request('instructions.apply', { targetId: change.targetId, revision: change.revision }, { signal })
    preview = undefined
    notice = 'Reference added. Orca syncs system instructions to managed profiles at launch. Start a new agent session to load them.'
  }

  return {
    refresh,
    act(action: string) {
      if (busy || signal.aborted) return
      if (action === 'refresh') return refresh()
      if (action === 'review' && current && !needsRefresh()) {
        reviewing = true
        preview = undefined
        notice = ''
      } else if (action === 'close') {
        reviewing = false
      } else if (action === 'cancel') {
        preview = undefined
      } else if (action === 'save' && current && reviewing && !needsRefresh()) {
        const revision = current.commonRevision
        const content = updateWorkflowPreset(current.common)
        if (content === current.common) return
        return run(async () => {
          current = await plugin.request('instructions.save-common', { content, revision }, { signal })
          preview = undefined
          reviewing = false
          notice = 'Shared instructions saved.'
        }, 'Could not save instructions.')
      } else if (action === 'apply' && preview && canApply()) {
        const change = preview
        return run(async () => {
          preview = undefined
          await apply(change)
        }, 'Could not apply the instructions.')
      } else if (canApply()) {
        const target = current?.targets.find(item => item.id === action && (item.state === 'unconnected' || item.state === 'migration'))
        if (!target) return
        return run(async () => {
          preview = undefined
          const change = await plugin.request('instructions.preview', { targetId: target.id }, { signal })
          if (signal.aborted) return
          if (change.removePath || target.state === 'migration') preview = change
          else await apply(change)
        }, target.state === 'migration' ? 'Could not preview the change.' : 'Could not apply the instructions.')
      }
      render()
    },
  }
}

if (typeof window !== 'undefined') {
  const app = document.querySelector('main')
  const frame = window.orca
  if (app && frame) {
    const lifecycle = new AbortController()
    document.documentElement.lang = frame.locale
    const panel = createInstructionsPanel({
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
    window.addEventListener('pagehide', () => lifecycle.abort(), { once: true })
    void panel.refresh()
  }
}
