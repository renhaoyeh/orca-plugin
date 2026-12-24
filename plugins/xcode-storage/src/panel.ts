import type { OrcaFrameApi } from 'orca/frame'
import type { CacheFolder, ScanResult } from './protocol'

const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const totalSize = (folders: CacheFolder[]) => folders.reduce((total, folder) => total + (folder.size ?? 0), 0)

function formatSize(bytes: number | null, locale: string) {
  if (bytes === null) return 'Size unavailable'
  const sizes = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let unit = 0
  while (bytes >= 1024 && unit < sizes.length - 1) {
    bytes /= 1024
    unit++
  }
  return bytes.toLocaleString(locale, { maximumFractionDigits: 1 }) + ' ' + sizes[unit]
}

function groupFolders(folders: CacheFolder[]) {
  const groups = new Map<string | null, CacheFolder[]>()
  for (const folder of folders) {
    const project = folder.workspace ? folder.name : null
    const existing = groups.get(project)
    if (existing) existing.push(folder)
    else groups.set(project, [folder])
  }
  return Array.from(groups, ([project, items]) => ({
    project, size: totalSize(items),
    items: items.sort((a, b) => Number(b.missing) - Number(a.missing) || (b.size ?? -1) - (a.size ?? -1)),
  })).sort((a, b) => b.size - a.size)
}

function workspaceLabel(workspace: string) {
  const buildId = workspace.match(/(?:^|\/)eas-build-local-nodejs\/([\da-f]{8})[\da-f-]*(?:\/|$)/i)?.[1]
  if (buildId) return `EAS local build · ${buildId}`
  return workspace.split('/').filter(Boolean).slice(-2).join('/') || workspace
}

const folderCount = (count: number) => `${count} ${count === 1 ? 'folder' : 'folders'}`
// JSON encoding preserves carriage returns when the HTML parser reads attributes.
const folderAction = (id: string) => `folder:${JSON.stringify(id)}`

export function createStoragePanel({
  frame, signal, draw,
}: {
  frame: Pick<OrcaFrameApi, 'locale' | 'plugin'>
  signal: AbortSignal
  draw: (html: string) => void
}) {
  const { plugin, locale } = frame
  const options = { signal, timeoutMs: 120000 }
  const size = (bytes: number | null) => escapeHtml(formatSize(bytes, locale))
  let scan: ScanResult | undefined
  let pending = false
  let review = false
  let firstSuccessfulScan = true
  let selected = new Set<string>()
  let errors: string[] = []
  let removed = 0

  function checkbox(action: string, checked: boolean, label: string) {
    return `<label class="choice"><input type="checkbox" data-action="${escapeHtml(action)}" ${checked ? 'checked' : ''}${pending ? ' disabled' : ''}><span>${escapeHtml(label)}</span></label>`
  }

  function render() {
    if (signal.aborted) return
    const folders = scan?.folders ?? []
    const checked = folders.filter(folder => selected.has(folder.id))
    const missingCount = folders.filter(folder => folder.missing).length
    draw(`<header class="row"><h1>Xcode Storage</h1>
      <button type="button" class="refresh" data-action="refresh" title="Refresh" aria-label="Refresh" ${pending || review || scan?.supported === false ? 'disabled' : ''}>↻</button>
    </header>
    ${errors.length ? `<div class="callout danger" role="alert"><strong>Xcode Storage</strong>${errors.map(error => `<p>${escapeHtml(error)}</p>`).join('')}</div>` : ''}
    ${removed && !pending ? `<p class="status-toast" data-tone="success" data-transient role="status">Deleted ${folderCount(removed)}.</p>` : ''}
    ${pending ? '<p class="status-toast" role="status">Updating DerivedData…</p>' : ''}
    ${scan?.supported === false ? '<section class="card"><h2>macOS required</h2><p class="muted">Xcode Storage reads DerivedData on macOS.</p></section>' : ''}
    ${scan?.supported && !folders.length ? '<p class="muted">No DerivedData folders</p>' : ''}
    ${folders.length ? `<section aria-busy="${pending}"><h2>DerivedData</h2>
      ${review ? `<div class="callout">
        <h3>Delete ${folderCount(checked.length).replace(' ', ' DerivedData ')}?</h3>
        <p>Total known size is ${size(totalSize(checked))}. Deletion is permanent. Xcode will rebuild these caches as needed.</p>
        <ul>${checked.map(folder => `<li>${escapeHtml(folder.id)}</li>`).join('')}</ul>
        <div class="actions"><button type="button" data-action="cancel" ${pending ? 'disabled' : ''}>Cancel</button><button type="button" class="delete" data-action="delete" ${pending || !checked.length ? 'disabled' : ''}>Delete</button></div>
      </div>` : `<div class="actions">
        ${missingCount ? `<button type="button" data-action="missing" ${pending ? 'disabled' : ''}>Select ${missingCount} with missing workspace</button>` : ''}
        <button type="button" data-action="review" ${pending || !checked.length ? 'disabled' : ''}>Review deletion${checked.length ? ` (${checked.length})` : ''}</button>
      </div>
      <div class="cards">${groupFolders(folders).map(({ project, size: subtotal, items }) =>
        `<section class="card">
          <header class="row group">
            ${checkbox(`group:${JSON.stringify(project)}`, items.every(folder => selected.has(folder.id)), `${project ?? 'Shared caches'} · ${folderCount(items.length)}`)}
            <strong class="size">${size(subtotal)}</strong>
          </header>
          ${items.map(folder => `<div class="row folder">
            <div class="folder-label">
              ${checkbox(folderAction(folder.id), selected.has(folder.id), folder.workspace ? workspaceLabel(folder.workspace) : folder.id)}
              ${folder.missing ? '<span class="badge">Workspace missing</span>' : ''}
            </div>
            <span class="size muted">${size(folder.size)}</span>
          </div>`).join('')}
        </section>`).join('')}</div>`}
    </section>` : ''}`)
  }

  async function scanFolders() {
    review = false
    const result = await plugin.request('storage.scan', undefined, options)
    if (signal.aborted) return
    scan = result
    if (firstSuccessfulScan && result.supported) {
      selected = new Set(result.folders.filter(folder => folder.missing).map(folder => folder.id))
      firstSuccessfulScan = false
    } else {
      selected = new Set(result.folders.filter(folder => selected.has(folder.id)).map(folder => folder.id))
    }
  }

  async function run(action: () => Promise<void>) {
    if (pending || signal.aborted) return
    pending = true
    errors = []
    removed = 0
    render()
    try {
      await action()
    } catch (cause) {
      if (!signal.aborted) errors.push(cause instanceof Error ? cause.message : String(cause))
    } finally {
      pending = false
      render()
    }
  }

  const refresh = () => run(scanFolders)
  return {
    refresh,
    act(action: string, checked?: boolean) {
      if (pending || signal.aborted) return
      const folders = scan?.folders ?? []
      if (action === 'refresh' && !review && scan?.supported !== false) return refresh()
      if (action === 'review' && selected.size) review = true
      if (action === 'cancel') review = false
      if (action === 'delete' && review && selected.size) {
        const selection = folders.filter(folder => selected.has(folder.id)).map(({ id, identity }) => ({ id, identity }))
        return run(async () => {
          review = false
          selected.clear()
          try {
            const result = await plugin.request('storage.remove', { confirmed: true, folders: selection }, options)
            if (signal.aborted) return
            errors = result.errors
            removed = result.removed.length
          } finally {
            if (!signal.aborted) await scanFolders()
          }
        })
      }
      if (!review) {
        for (const folder of folders) {
          const matches = action === 'missing' ? folder.missing
            : action === folderAction(folder.id) || action === `group:${JSON.stringify(folder.workspace ? folder.name : null)}`
          if (!matches) continue
          if (action === 'missing' || checked) selected.add(folder.id)
          else selected.delete(folder.id)
        }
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
    const panel = createStoragePanel({
      frame, signal: lifecycle.signal,
      draw(html) {
        const focus = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.action : undefined
        app.innerHTML = html
        if (focus) Array.from(app.querySelectorAll<HTMLElement>('[data-action]')).find(element => element.dataset.action === focus)?.focus({ preventScroll: true })
      },
    })
    app.addEventListener('click', event => {
      const button = event.target instanceof Element ? event.target.closest('button[data-action]') : null
      if (button instanceof HTMLButtonElement && button.dataset.action) void panel.act(button.dataset.action)
    })
    app.addEventListener('change', event => {
      if (event.target instanceof HTMLInputElement && event.target.dataset.action) void panel.act(event.target.dataset.action, event.target.checked)
    })
    window.addEventListener('pagehide', () => lifecycle.abort(), { once: true })
    void panel.refresh()
  }
}
