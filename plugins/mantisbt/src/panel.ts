import { button, element, reorderRows, type Action } from './dom'
import { issueActions, type IssueActions } from './issue-actions'
import type {} from 'orca/frame'
import { readEditorIssue, type ActivityOrder, type EditorIssue } from './protocol'
import { sortActivities } from './activities'
import { builtInFilterFields, type BuiltInFilterKey, type FieldLayout, type FieldOption, type FieldSurface, type Issue, type IssueDetail, type SidebarIssue } from './protocol'
import type { Option } from './search-types'
import { resetFieldColumn, fieldOptions, isPmPriority, priorityColor, priorityLabel } from './fields'
import { localeOf, translate, translateError } from './i18n'
import { statusColor, issueNumber, priorityTone, fieldTone, dueTone, dateLabel } from './presentation'
import { createPanelState, groupValue, type GroupKey } from './panel-state'
import { handoffContent, handoffPrompt } from './handoff'
import { monthDays, shiftDays, shiftMonths, today } from './calendar'
import { cycleSort, dates, searchFields, displayChoices, filterGridFields, groupFields, withoutSort } from './search-panel'
import { linkPaths } from './path-links'
import { droppedIssueId } from './issue-link'

const icons = {
  grip: 'M7 5h.01M13 5h.01M7 10h.01M13 10h.01M7 15h.01M13 15h.01',
  ascending: 'M10 17V3m-6 6 6-6 6 6',
  descending: 'M10 3v14m-6-6 6 6 6-6',
  doubleLeft: 'm10 5-5 5 5 5m5-10-5 5 5 5',
  doubleRight: 'm5 5 5 5-5 5m5-10 5 5-5 5',
  clearFilters: 'M2 4h16l-7 8v4l-3 1v-5L2 4Zm12 9 4 4m0-4-4 4',
  columns: 'M3 4h14v12H3zM8 4v12m4-12v12',
  comment: 'M3 3h14v11H9l-5 4v-4H3zM7 8.5h6M10 5.5v6',
  refresh: 'M16 7a6 6 0 1 0 .5 5M16 3v4h-4',
  editor: 'M3 4h14v12H3zM3 7h14M7 7v9',
  settings: 'M3 5h14M3 10h14M3 15h14M7 3v4m6 1v4m-5 1v4',
  search: 'M13.5 13.5 17 17M15 8.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z',
  folder: 'M2 6a1 1 0 0 1 1-1h4l2 2h8a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z',
  down: 'm5 8 5 5 5-5',
  right: 'm8 5 5 5-5 5',
  left: 'm12 5-5 5 5 5',
  up: 'm5 12 5-5 5 5',
  back: 'm9 5-5 5 5 5m-5-5h12',
  list: 'M3 5h1m3 0h10M3 10h1m3 0h10M3 15h1m3 0h10',
  play: 'M6 3.5v13l10-6.5-10-6.5Z',
  close: 'm5 5 10 10M15 5 5 15',
  external: 'M11 3h6v6m0-6-7 7m6 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5',
  subtasks: 'M5 3v11a2 2 0 0 0 2 2h3M5 8h5m1-2h5v4h-5zm0 8h5v4h-5z',
  person: 'M13 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM4 16a6 6 0 0 1 12 0',
}

function icon(name: keyof typeof icons) {
  const namespace = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(namespace, 'svg')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(namespace, 'path')
  path.setAttribute('d', icons[name])
  svg.append(path)
  return svg
}

const frame = window.orca
const editorDocument = frame.document
let linkedIssue: EditorIssue | undefined
document.documentElement.toggleAttribute('data-editor', Boolean(editorDocument))
const locale = localeOf(frame.locale)
document.documentElement.lang = frame.locale || locale
const t = (key: string, values?: Record<string, string | number>) => translate(key, locale, values)
const formatDate = (date: string) => dateLabel(date, locale)

function iconButton(name: keyof typeof icons, label: string, action: Action) {
  const node = button('icon-button', action, icon(name))
  node.title = label
  node.setAttribute('aria-label', label)
  return node
}

function filterAction(name: keyof typeof icons, label: string, action: Action) {
  const node = button('view-button filter-action', action, icon(name), element('span', '', label))
  node.title = label
  node.setAttribute('aria-label', label)
  return node
}

function searchField(label: string, onInput: (value: string) => void, onSubmit?: (value: string) => void) {
  const input = element('input', 'search-input')
  input.type = 'search'
  input.placeholder = label
  input.setAttribute('aria-label', label)
  input.addEventListener('input', () => onInput(input.value))
  const form = element('form', 'search-field', icon('search'), input)
  form.addEventListener('submit', event => {
    event.preventDefault()
    onSubmit?.(input.value)
  })
  return { input, form }
}

function skeleton(view: 'tasks' | 'detail' | 'projects' | 'filters', count = 3) {
  const shape = element('div', `skeleton skeleton--${view}`)
  shape.setAttribute('role', 'status')
  shape.setAttribute('aria-label', t('Loading'))
  for (let row = 0; row < count; row++) {
    shape.append(element('div', 'skeleton-row', element('span', 'skeleton-mark'), element('span', 'skeleton-bar'), element('span', 'skeleton-bar')))
  }
  return shape
}

function statusSwatch(issue: Issue) {
  const swatch = element('span', 'status-swatch')
  swatch.style.backgroundColor = statusColor(issue)
  swatch.setAttribute('aria-hidden', 'true')
  return swatch
}

function openOriginal(url: string) {
  openError.hidden = true
  void frame.host.call('shell.openExternal', { url }).catch(() => {
    openError.textContent = t('Could not open the original issue.')
    openError.hidden = false
  })
}

function openLocalPath(path: string) {
  openError.hidden = true
  void frame.plugin.request('paths.open', { path }).catch(() => {
    openError.textContent = t('Could not open the path.')
    openError.hidden = false
  })
}

function displayFields(issue: Issue, surface: FieldSurface) {
  const layout = state.fieldLayout[surface]
  const custom = new Map((issue.customFields ?? []).map(({ id, name }) => [id, { id, name }]))
  if (layout) {
    const visible = new Set(layout.filter(field => field.visible).map(field => field.id))
    for (const field of state.catalog?.customFields ?? state.fieldCatalog ?? []) {
      if (visible.has('custom:' + field.id) && !custom.has(field.id)) custom.set(field.id, field)
    }
  }
  return fieldOptions(surface, [...custom.values()], layout).filter(field => field.visible)
}

function fieldContent(issue: Issue, id: string, surface: FieldSurface): (Node | string)[] {
  switch (id) {
    case 'id': return surface === 'detail' ? [issueNumber(issue.id)] : [element('span', 'issue-id', issueNumber(issue.id))]
    case 'status': return [statusSwatch(issue), issue.section || issue.status || '—']
    case 'projectName': return [issue.projectName || state.project?.name || '—']
    case 'assignee': return [issue.assignee || t('Unassigned')]
    case 'viewStatus': {
      const visibility = issue.viewStatus?.toLowerCase()
      if (visibility === '10' || visibility === 'public') return [t('Public')]
      if (visibility === '50' || visibility === 'private') return [t('Private')]
      return issue.viewStatus ? [issue.viewStatus] : []
    }
    case 'priority': return issue.priority ? [element('span', `tone-${priorityTone(issue.priorityId)}`, issue.priority)] : []
    case 'due': {
      if (!issue.due) return surface === 'detail' ? ['—'] : []
      const date = formatDate(issue.due)
      const label = surface === 'list' && !state.fieldLayout.list ? `${t('Due date')} · ${date}` : date
      return [element('span', `tone-${dueTone(issue.due)}`, label)]
    }
    case 'createdAt': return issue.createdAt ? [formatDate(issue.createdAt)] : []
    case 'updatedAt': return issue.updatedAt ? [formatDate(issue.updatedAt)] : []
    case 'tags': return issue.tags?.length ? [issue.tags.join(', ')] : []
    case 'noteCount': return issue.noteCount === undefined ? [] : [String(issue.noteCount)]
    case 'subtasks': {
      if (!issue.subtasks) return issue.subtasks === 0 ? ['0'] : []
      const label = t(issue.subtasks === 1 ? '{count} subtask' : '{count} subtasks', { count: issue.subtasks })
      const count = element('span', 'subtask-count', icon('subtasks'), String(issue.subtasks))
      count.title = label
      count.setAttribute('aria-label', label)
      return [count]
    }
  }
  if (id.startsWith('custom:')) {
    const field = issue.customFields?.find(field => field.id === id.slice(7))
    if (!field || (surface === 'list' && !field.displayValue)) return []
    const { displayValue, type, color } = field
    if (/^for\s+(pm|rd|qa)$/i.test(field.name.trim()) && /^={2,}$/.test(displayValue.trim())) {
      const rule = element('span', 'field-divider')
      rule.setAttribute('aria-hidden', 'true')
      return [rule]
    }
    if (isPmPriority(field)) {
      const value = priorityLabel(displayValue)
      if (!value) return surface === 'detail' ? ['—'] : []
      const badge = element('span', 'priority-value', value)
      badge.title = field.name
      badge.style.setProperty('--priority-color', priorityColor(value, state.fieldLayout.priorityColors))
      return [badge]
    }
    return ['enum', 'multi_enum'].includes(type) && displayValue
      ? [element('span', `tone-${fieldTone(color, displayValue)}`, displayValue)] : [displayValue || '—']
  }
  const value = issue[id as keyof Issue]
  return typeof value === 'number' || (typeof value === 'string' && value) ? [String(value)] : []
}

const model = createPanelState(frame.plugin.request.bind(frame.plugin), scheduleRender, {
  editor: Boolean(editorDocument), projectSearchChanged: scheduleProjectSearchRender,
})
const { state } = model
let sidebarIssue: SidebarIssue | undefined
let issueClick = 0
const logo = element('img', 'brand-mark')
logo.src = '../assets/mantisbt.png'
logo.alt = ''
const brand = element('div', 'brand', logo, 'MantisBT')
const refresh = iconButton('refresh', t('Refresh'), () => model.refresh({ includeList: Boolean(editorDocument && !linkedIssue) }))
const settings = iconButton('settings', t('Connection settings'), () => model.toggleSettings())
const openError = element('div', 'error')
openError.setAttribute('role', 'alert')
openError.hidden = true
async function openInEditor(control: HTMLButtonElement, id?: string) {
  if (control.disabled) return false
  const { project, config } = state
  if (id && (!project || !config?.scope || !config.workspaceId)) return false
  control.disabled = true
  openError.hidden = true
  try {
    const issue = id && project && config?.scope && config.workspaceId ? { id, project: project.id, scope: config.scope, workspaceId: config.workspaceId } : undefined
    await frame.plugin.request('view.openEditor', issue)
    return true
  } catch (error) {
    openError.textContent = error instanceof Error ? t(error.message) : t('Could not open the editor.')
    openError.hidden = false
    return false
  } finally {
    control.disabled = false
  }
}
const openedSidebarHomes = new Map<string, boolean>()
async function openSidebarHome(control: HTMLButtonElement) {
  const workspaceId = state.config?.workspaceId
  if (!await openInEditor(control) || !workspaceId) return
  openedSidebarHomes.set(workspaceId, true)
  void frame.storage.set('sidebar.homeOpened.' + workspaceId, true).catch(() => {})
  if (state.config?.workspaceId === workspaceId) scheduleRender()
}
function navigateIssue(control: HTMLButtonElement, id: string) {
  return linkedIssue?.id === state.detailId ? openInEditor(control, id) : model.openTask(id)
}

async function selectSidebarIssue(id: string) {
  const click = ++issueClick
  const { scope, workspaceId } = state.config ?? {}
  const project = state.project?.id
  if (!scope || !workspaceId || !project) return model.openTask(id, { fromList: true })
  const sameView = () => click === issueClick && state.config?.workspaceId === workspaceId
    && state.config.scope === scope && state.project?.id === project
  try {
    const { opened } = await frame.plugin.request('view.openSidebar', { id, project, scope, workspaceId })
    if (opened) {
      if (sameView() && state.detailId) await model.back(true)
      return
    }
  } catch {
    // Hosts without a native sidebar can still show the issue inside the editor.
  }
  if (sameView()) return model.openTask(id, { fromList: true })
}
const bar = element('header', 'panel-bar', brand, element('div', 'actions', refresh, settings))
const error = element('div', 'error')
error.setAttribute('role', 'alert')
const main = element('main', 'panel-main')
if (!editorDocument) {
  main.dataset.dropHint = t('Drop to open a MantisBT issue')
  main.addEventListener('dragover', event => {
    const transfer = event.dataTransfer
    if (!state.config?.configured || state.settings || !transfer ||
        !transfer.types.some(type => type === 'text/uri-list' || type === 'text/plain')) return
    event.preventDefault()
    transfer.dropEffect = state.busy ? 'none' : 'copy'
    main.toggleAttribute('data-issue-drop', !state.busy)
  })
  main.addEventListener('dragleave', event => {
    if (!(event.relatedTarget instanceof Node) || !main.contains(event.relatedTarget)) main.removeAttribute('data-issue-drop')
  })
  main.addEventListener('drop', event => {
    if (!main.hasAttribute('data-issue-drop')) return
    event.preventDefault()
    main.removeAttribute('data-issue-drop')
    const transfer = event.dataTransfer
    const text = transfer?.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#'))
      || transfer?.getData('text/plain') || ''
    const id = droppedIssueId({ text, server: state.config?.url ?? '' })
    const problem = !id ? 'Drop an issue link from the connected MantisBT server.'
      : !state.project ? 'Choose a MantisBT project in the editor first.' : ''
    openError.textContent = problem ? t(problem) : ''
    openError.hidden = !problem
    if (!problem && id) void model.openTask(id, { fromLink: true })
  })
}
const inspector = element('aside', 'panel-main issue-inspector')
inspector.id = 'mantisbt-issue-details'
inspector.dataset.screen = 'detail'
inspector.setAttribute('aria-label', t('Issue details'))
const inspectorPane = element('div', 'issue-inspector-pane', inspector)
inspectorPane.hidden = true
const editorWorkspace = editorDocument ? element('div', 'editor-workspace') : undefined
if (editorWorkspace) {
  editorWorkspace.append(main, issueSplitter(editorWorkspace), inspectorPane)
}

function issueSplitter(workspace: HTMLElement) {
  const handle = element('div', 'issue-splitter')
  const label = t('Resize issue details')
  const storageKey = 'editor.issueDetailsWidth.v1'
  const widthProperty = '--issue-details-width'
  handle.tabIndex = 0
  handle.title = label
  handle.setAttribute('role', 'separator')
  handle.setAttribute('aria-orientation', 'vertical')
  handle.setAttribute('aria-label', label)
  handle.setAttribute('aria-controls', inspector.id)
  let adjusted = false
  let drag: { id: number; x: number; width: number; preference: string; latest: number } | undefined

  function applyWidth(width: number) {
    workspace.style.setProperty(widthProperty, `${width}px`)
  }

  function saveWidth(width: number) {
    void frame.storage.set(storageKey, width).catch(error => console.warn('Could not save MantisBT issue details width', error))
  }

  void frame.storage.get(storageKey).then(width => {
    if (adjusted || typeof width !== 'number' || !Number.isSafeInteger(width) || width <= 0) return
    applyWidth(width)
    if (drag) {
      drag.width = drag.latest = inspector.offsetWidth
      drag.preference = workspace.style.getPropertyValue(widthProperty)
    }
  }).catch(error => console.warn('Could not load MantisBT issue details width', error))

  function limits() {
    const style = getComputedStyle(workspace)
    const min = Number.parseInt(style.getPropertyValue('--issue-details-min'), 10)
    const listMin = Number.parseInt(style.getPropertyValue('--issue-list-min'), 10)
    return { min, max: Math.max(min, workspace.clientWidth - listMin - handle.offsetWidth) }
  }

  const sizes = new ResizeObserver(() => {
    if (!handle.offsetWidth) return
    const { min, max } = limits()
    handle.setAttribute('aria-valuemin', String(min))
    handle.setAttribute('aria-valuemax', String(max))
    handle.setAttribute('aria-valuenow', String(inspector.offsetWidth))
  })
  sizes.observe(inspector)
  sizes.observe(workspace)
  window.addEventListener('pagehide', () => sizes.disconnect(), { once: true })

  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return
    event.preventDefault()
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(event.pointerId)
    const width = inspector.offsetWidth
    drag = { id: event.pointerId, x: event.clientX, width, latest: width, preference: workspace.style.getPropertyValue(widthProperty) }
    handle.toggleAttribute('data-dragging', true)
  })
  handle.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId || !handle.offsetWidth) return
    const { min, max } = limits()
    const width = Math.round(Math.max(min, Math.min(max, drag.width + drag.x - event.clientX)))
    if (width === drag.latest) return
    drag.latest = width
    adjusted = true
    if (width === drag.width) workspace.style.setProperty(widthProperty, drag.preference)
    else applyWidth(width)
  })
  handle.addEventListener('lostpointercapture', event => {
    if (drag?.id !== event.pointerId) return
    if (drag.latest !== drag.width) saveWidth(drag.latest)
    drag = undefined
    handle.removeAttribute('data-dragging')
  })
  handle.addEventListener('keydown', event => {
    if (drag) return
    const { min, max } = limits()
    const width = inspector.offsetWidth
    const step = event.shiftKey ? 40 : 10
    const target = event.key === 'ArrowLeft' ? width + step : event.key === 'ArrowRight' ? width - step
      : event.key === 'Home' ? min : event.key === 'End' ? max : undefined
    if (target === undefined) return
    event.preventDefault()
    const next = Math.max(min, Math.min(max, target))
    if (next === width) return
    adjusted = true
    applyWidth(next)
    saveWidth(next)
  })
  return handle
}

document.querySelector('#app')!.append(bar, openError, error, editorWorkspace ?? main)

function taskRow(issue: Issue, fromList = false) {
  const row = button('task-row', () => {
    if (fromList) listTask = issue.id
    if (fromList && editorDocument && !linkedIssue) return selectSidebarIssue(issue.id)
    return navigateIssue(row, issue.id)
  })
  row.dataset.focus = `task-${issue.id}`
  row.dataset.issue = issue.id
  row.disabled = state.busy
  const selectedIssue = sidebarIssue?.workspaceId === state.config?.workspaceId && sidebarIssue?.scope === state.config?.scope
    && sidebarIssue?.project === state.project?.id ? sidebarIssue?.id : undefined
  const activeIssue = state.detailId || selectedIssue
  if (fromList && editorDocument && !linkedIssue && activeIssue === issue.id) row.setAttribute('aria-current', 'true')
  const summary = element('span', 'task-summary', issue.title)
  const metadata = element('span', 'row-meta')
  const identity = element('span', 'issue-identity')
  const layout = state.fieldLayout.list
  if (!layout) identity.append(...fieldContent(issue, 'id', 'list'))
  for (const field of displayFields(issue, 'list')) {
    if (fromList && field.id === state.filters.groupBy) continue
    if (!layout && ['id', 'status', 'assignee'].includes(field.id)) continue
    const content = fieldContent(issue, field.id, 'list')
    if (layout && !content.length) content.push('—')
    if (content.length) {
      if (!layout && isPmPriority(field)) {
        identity.append(...content)
        continue
      }
      const cell = element('span', 'row-field', ...content)
      const isCustom = field.id.startsWith('custom:')
      if (layout) cell.prepend(element('span', 'row-field-name', isCustom ? field.name : t(field.name)))
      metadata.append(cell)
    }
  }
  if (!layout) {
    const context = element('span', 'row-context')
    for (const key of ['assignee', 'status']) {
      if (!fromList || key !== state.filters.groupBy) context.append(element('span', 'row-' + key, ...fieldContent(issue, key, 'list')))
    }
    row.append(element('span', 'row-topline', identity, context))
  }
  row.append(summary)
  if (metadata.childElementCount) row.append(metadata)
  return row
}

function dropdown(label: string) {
  const select = element('select', 'filter-select')
  select.setAttribute('aria-label', t(label))
  select.title = t(label)
  return select
}

const dateKeys = ['createdFrom', 'createdTo', 'updatedFrom', 'updatedTo'] as const
type DateKey = typeof dateKeys[number]
type DateValues = Partial<Record<DateKey, string>>

function datePicker(values: DateValues, range: boolean, apply: (result: DateValues) => void) {
  const now = today()
  const draft = { ...values }
  let key: DateKey = dateKeys.find(id => draft[id]) ?? 'createdFrom'
  let cursor = draft[key] ?? now
  const heading = element('strong')
  heading.setAttribute('aria-live', 'polite')
  const month = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const weekday = new Intl.DateTimeFormat(locale, { weekday: locale === 'en' ? 'short' : 'narrow', timeZone: 'UTC' })
  const slots = element('div', 'calendar-slots')
  slots.hidden = !range
  const grid = element('div', 'calendar-days')
  const week = element('div', 'calendar-week')
  for (let i = 0; i < 7; i++) {
    week.append(element('span', '', weekday.format(Date.UTC(2024, 0, 7 + i))))
  }
  const changeMonth = (offset: number) => move(shiftMonths(cursor, offset))
  function monthButton(name: keyof typeof icons, label: string, offset: number) {
    const control = iconButton(name, t(label), () => changeMonth(offset))
    control.dataset.offset = String(offset)
    return control
  }
  const header = element('div', 'calendar-header',
    monthButton('doubleLeft', 'Previous year', -12), monthButton('left', 'Previous month', -1), heading,
    monthButton('right', 'Next month', 1), monthButton('doubleRight', 'Next year', 12))
  const clear = button('calendar-action', () => {
    delete draft[key]
    render()
    focusDay()
  }, t('Clear'))
  const todayButton = button('calendar-action', () => select(now), t('Today'))
  const submit = button('calendar-apply', () => apply(draft), t('Apply'))
  const root = element('div', 'calendar', slots, header, week, grid,
    element('div', 'calendar-footer', todayButton, clear, submit))

  function bounds() {
    return key.startsWith('created') ? [draft.createdFrom, draft.createdTo] : [draft.updatedFrom, draft.updatedTo]
  }
  function allowed(day: string) {
    const [start, end] = bounds()
    return key.endsWith('From') ? !end || day <= end : !start || day >= start
  }
  function focusDay() {
    grid.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus()
  }
  function move(day: string) {
    const [start, end] = bounds()
    cursor = allowed(day) ? day : (key.endsWith('From') ? end : start) ?? day
    render()
    focusDay()
  }
  function select(day: string) {
    draft[key] = day
    if (range && key.endsWith('From')) key = key === 'createdFrom' ? 'createdTo' : 'updatedTo'
    move(draft[key] ?? day)
  }
  function render() {
    const [start, end] = bounds()
    if (range) slots.replaceChildren(...dateKeys.map(id => {
      const slot = button('calendar-slot', () => {
        key = id
        const [from, to] = bounds()
        move(draft[id] ?? from ?? to ?? now)
      }, element('span', '', t(dates[id])), element('strong', '', draft[id] ?? t('Any')))
      slot.dataset.dateKey = id
      slot.setAttribute('aria-pressed', String(id === key))
      return slot
    }))
    heading.textContent = month.format(new Date(cursor + 'T00:00:00Z'))
    const limit = key.endsWith('From') ? end : start
    header.querySelectorAll('button').forEach(control => {
      const target = shiftMonths(cursor, Number(control.dataset.offset))
      control.disabled = !!limit && !allowed(target) && limit.slice(0, 7) === cursor.slice(0, 7)
    })
    submit.disabled = dateKeys.every(id => draft[id] === values[id])
    clear.disabled = !draft[key]
    todayButton.disabled = !allowed(now)
    grid.replaceChildren(...monthDays(cursor).map(day => {
      const cell = button('calendar-day', () => select(day), String(Number(day.slice(-2))))
      cell.dataset.day = day
      cell.tabIndex = day === cursor ? 0 : -1
      cell.disabled = !allowed(day)
      cell.setAttribute('aria-label', day)
      cell.setAttribute('aria-pressed', String(day === draft[key]))
      if (day === now) cell.setAttribute('aria-current', 'date')
      cell.classList.toggle('outside', day.slice(0, 7) !== cursor.slice(0, 7))
      cell.classList.toggle('endpoint', day === start || day === end)
      cell.classList.toggle('between', !!start && !!end && day > start && day < end)
      return cell
    }))
  }
  grid.onkeydown = event => {
    const steps = new Map([['ArrowLeft', -1], ['ArrowRight', 1], ['ArrowUp', -7], ['ArrowDown', 7]])
    const delta = steps.get(event.key)
    if (delta) move(shiftDays(cursor, delta))
    else if (event.key === 'PageUp' || event.key === 'PageDown') {
      changeMonth((event.key === 'PageUp' ? -1 : 1) * (event.shiftKey ? 12 : 1))
    } else return
    event.preventDefault()
  }
  render()
  return root
}

function groupOrderEditor(close: () => void) {
  const closeButton = iconButton('close', t('Close'), close)
  const title = element('h2')
  const heading = element('div', 'group-order-heading', title, closeButton)
  const rows = element('ul', 'sort-choices group-order-list')
  const status = element('p', 'muted group-order-message')
  const reset = button('view-button', () => {
    draft = []
    active = undefined
    renderRows()
    update()
  }, t('Restore default order'))
  const save = button('view-button group-order-save', async () => {
    if (state.busy || !groupBy || groupBy !== state.filters.groupBy) return
    await model.saveGroupOrder(groupBy, draft)
    if (panel.hidden) return
    if (matchesSaved()) close()
    else update()
  }, t('Save order'))
  const panel = element('div', 'display-picker group-order-editor', heading, status, rows, element('div', 'group-order-actions', reset, save))
  panel.hidden = true
  let groupBy: GroupKey | undefined
  let draft: string[] = []
  let active: string | undefined
  let renderedGroups = state.groupOrderOptions
  let renderedStatuses: Option[] | undefined

  function focusHandle(id: string) {
    rows.querySelector<HTMLButtonElement>(`[data-focus="${CSS.escape('group-order-' + id)}"]`)?.focus()
  }

  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || active === undefined) return
    event.preventDefault()
    event.stopPropagation()
    const id = active
    active = undefined
    renderRows()
    focusHandle(id)
  })

  function matchesSaved() {
    return JSON.stringify(draft) === JSON.stringify((groupBy && state.fieldLayout.groupOrders?.[groupBy]) ?? [])
  }

  function renderRows() {
    renderedGroups = state.groupOrderOptions
    renderedStatuses = groupBy === 'status' ? state.catalog?.statuses : undefined
    const descending = state.filters.sort === 'status' && state.filters.direction === 'DESC'
    const groups = renderedStatuses ? [...new Map(
      [...renderedStatuses, ...renderedGroups].map(option => [option.id, option]),
    ).values()].sort((a, b) => {
      const x = Number(a.id) || 0, y = Number(b.id) || 0
      return Number(!x) - Number(!y) || (descending ? y - x : x - y)
    }) : [...renderedGroups]
    const rank = new Map(draft.map((id, index) => [id, index]))
    const defaultOrder = groupBy === 'status' ? state.fieldLayout.defaultStatusGroupOrder : undefined
    const defaultRank = new Map(defaultOrder?.map((id, index) => [id, index]))
    groups.sort((a, b) =>
      (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size) ||
      (defaultRank.get(a.id) ?? defaultRank.size) - (defaultRank.get(b.id) ?? defaultRank.size))
    function move(from: number, to: number) {
      if (state.busy || to < 0 || to >= groups.length) return
      const [moved] = groups.splice(from, 1)
      groups.splice(to, 0, moved)
      const reordered = groups.map(group => group.id)
      const visible = new Set(reordered)
      let next = 0
      draft = [...draft.map(id => visible.has(id) ? reordered[next++] : id), ...reordered.slice(next)]
      renderRows()
      update()
      focusHandle(moved.id)
    }
    const bindDrag = reorderRows(rows, move, () => state.busy)
    rows.replaceChildren(...groups.map(({ id, name: value }, index) => {
      const name = value || t(groupBy === 'assignee' ? 'Unassigned' : 'No value')
      const moving = active === id
      function toggleMove() {
        if (state.busy) return
        active = moving ? undefined : id
        renderRows()
        focusHandle(id)
      }
      const grip = iconButton('grip', t('Reorder {name}, position {position} of {total}', {
        name, position: index + 1, total: groups.length,
      }), toggleMove)
      grip.classList.add('field-grip')
      grip.dataset.focus = 'group-order-' + id
      grip.setAttribute('aria-pressed', String(moving))
      grip.onkeydown = event => {
        if (!moving || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
        event.preventDefault()
        move(index, index + (event.key === 'ArrowUp' ? -1 : 1))
      }
      const row = element('li', 'group-order-row', element('span', 'group-order-label', name), grip)
      if (moving) {
        const up = iconButton('up', t('Move up'), () => move(index, index - 1))
        const down = iconButton('down', t('Move down'), () => move(index, index + 1))
        up.disabled = index === 0
        down.disabled = index === groups.length - 1
        row.append(element('div', 'group-order-controls', up, down, button('sort-key', toggleMove, t('Done'))))
      }
      bindDrag(row, grip, index, name)
      return row
    }))
  }

  function update() {
    if (panel.hidden) return
    if (groupBy !== state.filters.groupBy) return close()
    if (renderedGroups !== state.groupOrderOptions ||
      (groupBy === 'status' && renderedStatuses !== state.catalog?.statuses)) renderRows()
    const empty = !rows.childElementCount
    rows.hidden = empty
    status.hidden = !empty
    const problem = state.listProblem || (groupBy === 'status' && state.catalogProblem)
    status.textContent = empty ? problem ? translateError(problem, locale)
      : t(state.listLoading || (groupBy === 'status' && !state.catalog) ? 'Loading' : 'No values') : ''
    reset.disabled = state.busy || !draft.length
    save.disabled = state.busy || matchesSaved()
  }

  return { panel, update, open(field: GroupKey, label: string) {
    groupBy = field
    title.textContent = label
    rows.setAttribute('aria-label', label)
    draft = state.fieldLayout.groupOrders?.[field] ?? []
    active = undefined
    panel.hidden = false
    rows.scrollTop = 0
    renderRows()
    update()
    closeButton.focus()
  } }
}

function issueDisplay() {
  const more = button('display-trigger', open, icon('settings'), t('Display'), icon('down'))
  more.setAttribute('aria-haspopup', 'dialog')
  more.dataset.focus = 'issue-display'
  const grouping = button('sort-key', () => pick('group'))
  const groupOrder = button('display-trigger', openGroupOrder, icon('grip'), t('Group order'))
  groupOrder.setAttribute('aria-haspopup', 'dialog')
  groupOrder.dataset.focus = 'group-order'
  const sorting = button('sort-key', () => pick('sort'))
  const direction = button('sort-key sort-direction', () => void model.applyFilters({
    ...state.filters, direction: state.filters.direction === 'ASC' ? 'DESC' : 'ASC',
  }))
  const reset = button('display-reset', () => {
    const { groupBy, ...rest } = withoutSort(state.filters)
    void model.applyFilters(rest)
  }, t('Reset view'))
  const options = element('div', 'display-options',
    element('span', '', t('Group by')), grouping, element('span', '', t('Sort by')), sorting, direction, reset)
  const back = button('sort-key', closePicker)
  const search = searchField(t('Find a field'), renderChoices, () => choices.querySelector('button')?.click())
  const choices = element('div', 'sort-choices')
  const picker = element('div', 'display-picker', back, search.form, choices)
  const orderEditor = groupOrderEditor(() => {
    orderEditor.panel.hidden = true
    popup.hidePopover()
    groupOrder.focus({ preventScroll: true })
  })
  const popup = element('div', 'filter-popup sort-popup', options, picker, orderEditor.panel)
  popup.popover = 'auto'
  popup.setAttribute('role', 'dialog')
  popup.setAttribute('aria-label', t('Display'))
  const bar = element('div', 'issue-sort', groupOrder, more, popup)
  let available = displayChoices([], {}, t)
  let current = ''
  let mode: 'group' | 'sort' = 'group'
  let projectContext = ''
  let anchor = more

  function position() {
    const box = anchor.getBoundingClientRect()
    popup.style.left = Math.max(6, box.right - popup.offsetWidth) + 'px'
    popup.style.top = Math.max(6, Math.min(box.bottom + 4, innerHeight - popup.offsetHeight - 6)) + 'px'
  }
  function open() {
    if (!state.catalog) void model.loadCatalog()
    anchor = more
    popup.setAttribute('aria-label', t('Display'))
    picker.hidden = true
    orderEditor.panel.hidden = true
    options.hidden = false
    popup.showPopover()
    position()
    grouping.focus()
  }
  function openGroupOrder() {
    const field = state.filters.groupBy
    if (!field) return
    if (field === 'status' && !state.catalog) void model.loadCatalog()
    const name = available.group.find(item => item.key === field)?.label
    const label = name ? t('Group order · {field}', { field: name }) : t('Group order')
    anchor = groupOrder
    popup.setAttribute('aria-label', label)
    picker.hidden = options.hidden = true
    popup.showPopover()
    orderEditor.open(field, label)
    position()
  }
  function pick(next: typeof mode) {
    mode = next
    back.replaceChildren(icon('left'), t(mode === 'group' ? 'Group by' : 'Sort by'))
    search.input.value = ''
    options.hidden = true
    picker.hidden = false
    renderChoices()
    position()
    if (search.form.hidden) choices.querySelector('button')?.focus()
    else search.input.focus()
  }
  function closePicker() {
    picker.hidden = true
    options.hidden = false
    position()
    const trigger = mode === 'group' ? grouping : sorting
    trigger.focus()
  }
  popup.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      popup.hidePopover()
      anchor.focus()
    } else if (orderEditor.panel.hidden && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      const nodes = picker.hidden ? [grouping, sorting, direction, reset].filter(node => !node.hidden && !node.disabled)
        : [...(search.form.hidden ? [] : [search.input]), ...Array.from(choices.querySelectorAll('button'))]
      const index = nodes.findIndex(node => node === document.activeElement)
      nodes[(index + (event.key === 'ArrowDown' ? 1 : -1) + nodes.length) % nodes.length].focus()
    }
  }
  function choose(key: string) {
    if (mode === 'sort') {
      closePicker()
      if (key !== current) void model.applyFilters(cycleSort(withoutSort(state.filters), key))
    } else {
      popup.hidePopover()
      more.focus({ preventScroll: true })
      const { groupBy, ...rest } = state.filters
      if (key === (groupBy ?? '')) return
      if (!key) void model.applyFilters(rest)
      else if (Object.hasOwn(groupFields, key) || key.startsWith('custom:')) {
        void model.applyFilters({ ...rest, groupBy: key as GroupKey })
      }
    }
  }
  function renderChoices() {
    const term = search.input.value.trim().toLocaleLowerCase(locale)
    const grouped = mode === 'group'
    const active = grouped ? state.filters.groupBy ?? '' : current
    choices.replaceChildren()
    const items = available[mode]
    search.form.hidden = items.length <= 7 && !term
    const first = { key: '', label: t(grouped ? 'No grouping' : 'Default order') }
    for (const item of [first, ...items]) {
      if (!item.label.toLocaleLowerCase(locale).includes(term)) continue
      const control = button('sort-key', () => choose(item.key), item.label)
      control.dataset.focus = mode + '-' + item.key
      control.setAttribute('aria-pressed', String(active === item.key))
      if (active === item.key) control.append(element('span', '', '✓'))
      choices.append(control)
    }
    if (!state.catalog) choices.append(element('p', 'muted', state.catalogProblem ? translateError(state.catalogProblem, locale) : t('Loading')))
    else if (!choices.childElementCount) choices.append(element('p', 'muted', t('No matching fields.')))
    choices.scrollTop = 0
  }
  function update() {
    const { filters, catalog } = state
    const context = JSON.stringify([state.config?.url, state.project?.id])
    if (projectContext !== context) {
      projectContext = context
      popup.hidePopover()
      orderEditor.panel.hidden = true
    }
    bar.hidden = !!filters.savedFilterId
    if (bar.hidden) return
    current = filters.customSortId ? 'custom:' + filters.customSortId : filters.sort ?? ''
    available = displayChoices(catalog?.customFields ?? state.fieldCatalog ?? [], state.fieldLayout, t)
    const group = available.group.find(item => item.key === filters.groupBy)?.label
    const sort = available.sort.find(item => item.key === current)?.label
    grouping.replaceChildren(group ?? t('No grouping'), icon('down'))
    groupOrder.hidden = !filters.groupBy
    groupOrder.disabled = state.busy || state.listLoading
    orderEditor.update()
    sorting.replaceChildren(sort ?? t('Default order'), icon('down'))
    direction.hidden = !current
    const asc = filters.direction === 'ASC'
    const order = sort === 'PM Priority' ? (asc ? 'Higher priority first' : 'Lower priority first') : (asc ? 'Ascending' : 'Descending')
    direction.replaceChildren(icon(asc ? 'ascending' : 'descending'), t(order))
    reset.hidden = !filters.groupBy && !current
    const summary = group && sort && group !== sort ? group + ' / ' + sort : group || sort || t('Display')
    more.replaceChildren(icon('settings'), summary, icon(sort ? (asc ? 'ascending' : 'descending') : 'down'))
    more.title = [t('Display'), group && t('Group by') + ' · ' + group, sort && t('Sort by') + ' · ' + sort + ' · ' + t(order)].filter(Boolean).join('\n')
    more.setAttribute('aria-label', more.title)
    if (popup.matches(':popover-open')) {
      if (!picker.hidden && !choices.contains(document.activeElement)) renderChoices()
      position()
    }
  }
  return { bar, update }
}

function issueFilters() {
  const scope = dropdown('Status scope')
  const scopes = { open: 'Open', all: 'All statuses', resolved: 'Resolved and closed' }
  const exact = new Option(t('Selected statuses'), 'exact')
  exact.disabled = true
  scope.append(...Object.entries(scopes).map(([id, label]) => new Option(t(label), id)), exact)
  scope.onchange = () => {
    const { statusIds, ...filters } = state.filters
    const value = scope.value
    if (value === 'all' || value === 'open' || value === 'resolved') void model.applyFilters({ ...filters, scope: value })
  }

  const order = issueDisplay()
  const saved = dropdown('Saved filters')
  saved.onchange = () => {
    if (saved.value) void model.applyFilters({ savedFilterId: saved.value })
    else void model.clearFilters()
  }
  let activeKey = ''
  const options = element('div', 'filter-values')
  options.setAttribute('role', 'group')
  const search = searchField(t('Find an option'), renderOptions)
  function navigateOptions(event: KeyboardEvent) {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const current = event.target
    if (!(current instanceof HTMLInputElement)) return
    if (event.key === 'Enter' && current.type === 'checkbox') {
      event.preventDefault()
      if (!event.repeat) current.click()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const choices = Array.from(options.querySelectorAll('input'))
    if (!choices.length) return
    event.preventDefault()
    const index = choices.indexOf(current)
    const target = event.key === 'ArrowDown' ? choices[index + 1]
      : index === -1 ? choices.at(-1) : index === 0 ? search.input : choices[index - 1]
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }
  search.input.addEventListener('keydown', navigateOptions)
  options.addEventListener('keydown', navigateOptions)
  const value = element('input', 'filter-select')
  value.placeholder = t('Custom field value')
  value.setAttribute('aria-label', value.placeholder)
  const submit = element('button', 'view-button', t('Apply'))
  const valueForm = element('form', 'filter-value-form', value, submit)
  function updateApply() {
    const active = fields.find(entry => entry.key === activeKey)
    submit.disabled = !active || value.value.trim() === (active.selected[0] ?? '')
  }
  value.oninput = updateApply
  valueForm.onsubmit = event => {
    event.preventDefault()
    const active = fields.find(entry => entry.key === activeKey)
    if (active && !submit.disabled) {
      void model.applyFilters(active.change(value.value.trim() ? [value.value.trim()] : []))
      popup.hidePopover()
    }
  }
  let fields: ReturnType<typeof searchFields> = []
  function renderOptions() {
    const active = fields.find(entry => entry.key === activeKey)
    const customDate = active && 'type' in active && active.type === 'date'
    const range = activeKey === 'dates'
    const textField = active?.key.startsWith('custom:') && !active.options.length && !customDate
    valueForm.hidden = !textField
    if (textField && active) {
      value.value = active.selected[0] ?? ''
      updateApply()
    }
    search.form.hidden = options.hidden = !active || !!textField || !!customDate
    dateGrid.hidden = !range && !customDate
    if (!dateGrid.hidden) {
      const values: DateValues = {}
      if (range) {
        for (const key of dateKeys) values[key] = state.filters[key]
      } else values.createdFrom = active?.selected[0]
      dateGrid.replaceChildren(datePicker(values, range, result => {
        if (range) {
          const next = { ...state.filters }
          for (const key of dateKeys) {
            if (result[key]) next[key] = result[key]
            else delete next[key]
          }
          void model.applyFilters(next)
        } else if (active) {
          void model.applyFilters(active.change(result.createdFrom ? [result.createdFrom] : []))
        }
        popup.hidePopover()
        focusActiveField()
      }))
      return
    }
    if (!active) return
    options.setAttribute('aria-label', active.label)
    const query = search.input.value.trim().toLocaleLowerCase(locale)
    const matches = active.options.filter(option => option.name.toLocaleLowerCase(locale).includes(query))
    options.replaceChildren(...matches.map(({ id, name }) => {
      const input = element('input')
      input.type = 'checkbox'
      input.dataset.focus = `filter-${active.key}-${id}`
      input.checked = active.selected.includes(id)
      input.onchange = () => {
        const values = input.checked ? [...active.selected, id] : active.selected.filter(value => value !== id)
        void model.applyFilters(active.change(values))
      }
      return element('label', '', element('span', 'filter-value', name), input)
    }))
    if (!matches.length) options.append(element('p', 'muted', t(query ? 'No matching filter options.' : 'No values')))
  }
  const dateGrid = element('div', 'filter-dates')
  const reset = filterAction('clearFilters', t('Reset filters'), model.clearFilters)
  reset.dataset.focus = 'reset-filters'
  const chips = element('div', 'filter-chips')
  const message = element('p', 'muted')
  message.setAttribute('role', 'status')
  const loadingFields = skeleton('filters', 12)
  const retry = button('view-button', model.loadCatalog, t('Retry'))
  const basic = element('div', 'filter-grid')
  const custom = element('div', 'filter-grid')
  const noMatches = element('p', 'muted', t('No matching fields.'))
  const find = searchField(t('Find a field'), renderGrid)
  const customLabel = element('span')
  const customGroup = element('details', 'filter-custom', element('summary', '', customLabel), custom)
  customGroup.open = true
  const pickers = element('div', 'filter-pickers', find.form, saved)
  const popupTitle = element('strong')
  const dismiss = iconButton('close', t('Close'), () => popup.hidePopover())
  const popup = element('div', 'filter-popup', element('div', 'filter-popup-heading', popupTitle, dismiss),
    search.form, options, valueForm, dateGrid)
  popup.popover = 'auto'
  popup.setAttribute('role', 'dialog')
  popup.id = 'field-options'
  const body = element('div', 'filter-controls', loadingFields, message, retry, pickers, basic, customGroup, noMatches, popup)
  body.id = 'mantis-filter-panel'
  function optionName(entry: typeof fields[number], id: string) {
    return entry.options.find(option => option.id === id)?.name ?? id
  }
  function filterCell(key: string, label: string, selected: string, clear: Action, fallback = t('Any')) {
    const caption = element('div', 'filter-caption', label)
    if (selected) {
      const remove = iconButton('close', t('Remove filter') + ' · ' + label, clear)
      remove.dataset.focus = 'clear-' + key
      caption.append(remove)
    }
    const choice = button('filter-choice', () => {
      activeKey = key
      popupTitle.textContent = label
      popup.setAttribute('aria-label', label)
      search.input.value = ''
      renderOptions()
      options.scrollTop = 0
      popup.showPopover()
      const box = choice.getBoundingClientRect()
      const top = box.bottom + 4 + popup.offsetHeight <= innerHeight ? box.bottom + 4 : box.top - popup.offsetHeight - 4
      popup.style.left = Math.max(6, Math.min(box.left, innerWidth - popup.offsetWidth - 6)) + 'px'
      popup.style.top = Math.max(6, top) + 'px'
      const target = !dateGrid.hidden ? dateGrid.querySelector<HTMLButtonElement>('button[tabindex="0"]') : valueForm.hidden ? search.input : value
      target?.focus({ preventScroll: true })
    }, element('span', '', selected || fallback), icon('down'))
    const entry = fields.find(field => field.key === key)
    choice.disabled = !!entry && !key.startsWith('custom:') && !entry.options.length
    if (choice.disabled) choice.title = t('No values')
    choice.classList.toggle('chosen', !!selected)
    choice.setAttribute('aria-label', label + ' · ' + (selected || fallback))
    choice.dataset.focus = 'grid-' + key
    choice.setAttribute('aria-haspopup', 'dialog')
    choice.setAttribute('aria-controls', popup.id)
    return element('div', 'filter-cell', caption, choice)
  }
  function focusActiveField() {
    body.querySelector<HTMLElement>(`[data-focus="grid-${CSS.escape(activeKey)}"]`)?.focus({ preventScroll: true })
  }
  popup.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    popup.hidePopover()
    focusActiveField()
  })
  popup.addEventListener('toggle', () => {
    if (popup.matches(':popover-open')) return
    if (document.activeElement === document.body) focusActiveField()
    activeKey = ''
  })
  function renderGrid() {
    const term = find.input.value.trim().toLocaleLowerCase(locale)
    const matches = (label: string) => label.toLocaleLowerCase(locale).includes(term)
    const standard: HTMLElement[] = []
    const listed: HTMLElement[] = []
    const hidden = state.fieldLayout.hiddenFilterFields
    const displayed = new Set(fieldOptions('list', state.catalog?.customFields ?? [], state.fieldLayout.list)
      .filter(field => field.visible).map(field => field.id))
    for (const entry of filterGridFields(fields, hidden)) {
      if (!matches(entry.label)) continue
      const isCustom = entry.key.startsWith('custom:')
      if (isCustom && !displayed.has(entry.key)) continue
      const bucket = isCustom ? listed : standard
      const fallback = entry.key === 'statusIds' ? t(scopes[state.filters.scope ?? 'all']) : t('Any')
      const names = entry.selected.map(id => optionName(entry, id)).join(', ')
      bucket.push(filterCell(entry.key, entry.label, names, () => model.applyFilters(entry.change([])), fallback))
    }
    if (fields.length && !hidden?.includes('dates') && matches(t(builtInFilterFields.dates))) {
      const range = dateKeys.map(key => state.filters[key]).filter(Boolean).join(' · ')
      standard.push(filterCell('dates', t(builtInFilterFields.dates), range, () => {
        const next = { ...state.filters }
        for (const key of dateKeys) delete next[key]
        return model.applyFilters(next)
      }))
    }
    basic.replaceChildren(...standard)
    custom.replaceChildren(...listed)
    customLabel.textContent = t('Custom fields') + ' (' + custom.childElementCount + ')'
    basic.hidden = !standard.length
    customGroup.hidden = !custom.childElementCount
    if (term) customGroup.open = true
    noMatches.hidden = !fields.length || !basic.hidden || !customGroup.hidden
    noMatches.textContent = t(term ? 'No matching fields.' : 'Choose visible filters in Field display.')
  }
  function chip(key: string, label: string, value: string, remove: Action) {
    const node = button('filter-chip', remove, element('span', 'filter-chip-field', label), element('span', 'filter-value', value), icon('close'))
    node.dataset.focus = `remove-filter-${key}`
    node.title = `${t('Remove filter')} · ${label} · ${value}`
    node.setAttribute('aria-label', node.title)
    chips.append(node)
  }

  let lastCatalog: typeof state.catalog
  let lastFilters: typeof state.filters | undefined
  let lastListLayout: FieldLayout['list']
  let lastHiddenFilterFields: FieldLayout['hiddenFilterFields']
  function update() {
    const { filters, catalog, catalogProblem } = state
    const mine = filters.handlerIds?.length === 1 && filters.handlerIds[0] === -1
    const standalone = !!filters.savedFilterId
    scope.hidden = standalone
    scope.value = filters.statusIds?.length ? 'exact' : filters.scope ?? 'open'
    order.update()
    body.hidden = !state.filtersOpen
    loadingFields.hidden = !!catalog || !!catalogProblem
    message.hidden = !catalogProblem && !standalone
    message.textContent = catalogProblem ? translateError(catalogProblem, locale)
      : t('Saved filters use their own criteria and order.')
    retry.hidden = !catalogProblem
    pickers.hidden = !catalog
    find.form.hidden = standalone
    if (catalog !== lastCatalog || filters !== lastFilters || state.fieldLayout.list !== lastListLayout ||
        state.fieldLayout.hiddenFilterFields !== lastHiddenFilterFields) {
      lastListLayout = state.fieldLayout.list
      lastHiddenFilterFields = state.fieldLayout.hiddenFilterFields
      if (catalog !== lastCatalog || standalone) {
        find.input.value = ''
        activeKey = ''
        if (popup.matches(':popover-open')) popup.hidePopover()
      }
      if (catalog !== lastCatalog) {
        search.input.value = ''
        saved.replaceChildren(new Option(t('Saved filters'), ''), ...(catalog?.filters ?? []).map(item => new Option(item.name, item.id)))
      }
      saved.value = filters.savedFilterId ?? ''
      saved.disabled = !filters.savedFilterId && !catalog?.filters.length
      fields = catalog && !standalone ? searchFields(catalog, filters, t) : []
      lastCatalog = catalog
      lastFilters = filters
      chips.replaceChildren()
      if (filters.savedFilterId) chip('saved', t('Saved filter'), catalog?.filters.find(entry => entry.id === filters.savedFilterId)?.name ?? filters.savedFilterId, model.clearFilters)
      for (const entry of fields) {
        if (entry.key === 'handlerIds' && mine && state.tab === 'mine') continue
        for (const id of entry.selected) {
          chip(entry.key + '-' + id, entry.label, optionName(entry, id), () =>
            model.applyFilters(entry.change(entry.selected.filter(value => value !== id))))
        }
      }
      for (const key of dateKeys) {
        const value = filters[key]
        if (value) chip(key, t(dates[key]), value, () => {
          const next = { ...filters }
          delete next[key]
          return model.applyFilters(next)
        })
      }
      renderGrid()
      renderOptions()
    }
    const defaultView = Object.keys(filters).every(key => key === 'scope' || key === 'handlerIds') &&
      (state.tab === 'mine' ? mine && filters.scope === 'open' : !filters.handlerIds && filters.scope === 'all')
    const count = chips.childElementCount
    chips.hidden = !count
    reset.hidden = !count && !state.query && defaultView
    return { count, mine }
  }
  return { scope, order: order.bar, reset, chips, body, update }
}

const pageSizeKey = 'editor.issuePageSize.v1'
const pageSizes = [25, 50, 100]

function issuePager() {
  const range = element('span', 'page-range')
  range.setAttribute('role', 'status')
  const size = dropdown('Per page')
  for (const value of pageSizes) size.add(new Option(String(value), String(value)))
  size.onchange = () => {
    const value = Number(size.value)
    void frame.storage.set(pageSizeKey, value).catch(error => console.warn('Could not save issue page size', error))
    void model.setPageSize(value)
  }
  const perPage = element('label', 'page-size', t('Per page'), size)
  const pages = element('div', 'page-links')
  const jump = element('input')
  jump.type = 'number'
  jump.min = '1'
  jump.setAttribute('aria-label', t('Go to page'))
  const form = element('form', 'page-jump', jump)
  form.onsubmit = event => {
    event.preventDefault()
    if (jump.value && jump.checkValidity()) {
      jump.blur()
      void model.goToPage(jump.valueAsNumber)
    }
  }
  const retry = button('view-button', () => state.listProblem ? model.retry() : model.countMatches(), t('Retry'))
  const bar = element('nav', 'issue-pager', range, pages, form, perPage, retry)
  bar.setAttribute('aria-label', t('Issue pages'))

  function update() {
    const { page, pageSize, total, issues, listLoading } = state
    const disabled = state.busy || listLoading
    const first = (page - 1) * pageSize + 1
    const last = first + issues.length - 1
    const end = total === null ? null : Math.max(1, Math.ceil(total / pageSize))
    range.textContent = listLoading && state.filters.groupBy ? t('Grouping · {count} loaded', { count: state.sortProgress })
      : listLoading && state.filters.customSortId ? t('Sorting · {count} loaded', { count: state.sortProgress })
      : listLoading ? t('Loading')
      : !issues.length ? (state.listProblem ? '' : t('{count} loaded', { count: 0 }))
      : total === null ? t('Showing {first}–{last}', { first, last })
      : t('{first}–{last} of {total}', { first, last, total })
    size.value = String(pageSize)
    size.disabled = disabled
    retry.hidden = !state.listProblem && !state.countProblem
    retry.disabled = disabled || state.counting
    pages.hidden = page === 1 && !state.next && (end ?? 1) === 1
    form.hidden = end === null || end <= 7
    jump.disabled = disabled
    jump.max = String(end ?? page)
    if (document.activeElement !== jump) jump.value = String(page)
    const controls: HTMLElement[] = []
    function link(target: number, content: number | keyof typeof icons, label: string, unavailable = false) {
      const node = button('page-link', () => model.goToPage(target), typeof content === 'number' ? String(content) : icon(content))
      node.title = label
      node.setAttribute('aria-label', label)
      node.dataset.focus = 'page-' + content
      node.disabled = disabled || unavailable
      controls.push(node)
      return node
    }
    if (!pages.hidden) {
      link(1, 'doubleLeft', t('First page'), page === 1)
      link(page - 1, 'left', t('Previous page'), page === 1)
      const start = Math.max(1, Math.min(page - 2, (end ?? page) - 4))
      for (let n = start; n <= Math.min(start + 4, end ?? page); n++) {
        const node = link(n, n, t('Page {page}', { page: n }), n === page)
        if (n === page) node.setAttribute('aria-current', 'page')
      }
      link(page + 1, 'right', t('Next page'), !state.next || page === end)
      link(end ?? page, 'doubleRight', t('Last page'), end === null || page >= end)
    }
    pages.replaceChildren(...controls)
  }
  return { bar, update }
}

function groupColor(issue: Issue, key: GroupKey) {
  if (key === 'status') return statusColor(issue)
  if (key === 'priority') {
    const tone = priorityTone(issue.priorityId)
    return tone === 'neutral' ? undefined : `var(--${tone})`
  }
  if (!key.startsWith('custom:')) return
  const field = issue.customFields?.find(item => item.id === key.slice(7))
  if (field && isPmPriority(field) && field.displayValue.trim()) {
    return priorityColor(field.displayValue, state.fieldLayout.priorityColors)
  }
}

function taskTable() {
  const rows = element('div', 'task-groups')
  const filter = searchField(t('Search issues'), value => model.setQuery(value, true), model.setQuery)
  const filters = issueFilters()
  const toggleFilters = button('view-button', model.toggleFilters)
  toggleFilters.dataset.focus = 'filter-toggle'
  toggleFilters.setAttribute('aria-controls', filters.body.id)
  const fields = filterAction('columns', t('Field display'), () => {
    fieldSurface = 'list'
    return model.openFields()
  })
  fields.dataset.focus = 'open-fields'
  const projectLabel = element('span', 'project-name')
  const chooser = iconButton('down', t('Choose MantisBT project'), () => state.picker ? model.closeProjectPicker() : model.chooseProject())
  chooser.classList.add('project-button')
  const picker = projectPicker()
  updateProjectResults = picker.update
  chooser.setAttribute('aria-controls', picker.panel.id)
  const heading = element('div', 'project-heading', element('span', 'project-mark', icon('folder')), projectLabel, chooser)
  const projectHeader = element('div', 'project-header', heading, picker.panel)
  projectHeader.addEventListener('keydown', event => {
    if (state.picker && event.key === 'Tab') setTimeout(() => {
      if (projectHeader.isConnected && !projectHeader.contains(document.activeElement)) model.closeProjectPicker()
    }, 0)
  })
  const mine = button('view-button', () => model.selectTab('mine'), t('Mine'))
  const all = button('view-button', () => model.selectTab('all'), t('All'))
  const viewBar = element('nav', 'view-bar issue-views', mine, all, filters.scope)
  viewBar.setAttribute('aria-label', t('Issue views'))
  const pager = issuePager()
  let visiblePage = state.page
  const title = element('h1', 'widget-title')
  const problem = element('p', 'error')
  problem.setAttribute('role', 'alert')
  const list = element('section', 'widget issue-widget', element('div', 'issue-heading', title, filters.order), problem, rows)
  const actions = element('div', 'filter-actions', toggleFilters, fields, filters.reset)
  const toolbar = element('div', 'filter-top', viewBar, element('div', 'filter-toolbar', filter.form, actions))
  const filterBar = element('div', 'filters', toolbar, filters.chips, filters.body)
  main.append(projectHeader, filterBar, list, pager.bar)
  let displayedProject = state.project?.id
  return () => {
    if (displayedProject !== state.project?.id) {
      displayedProject = state.project?.id
      listTask = ''
      main.scrollTop = 0
    }
    projectLabel.title = projectLabel.textContent = state.project?.name || t('Choose MantisBT project')
    chooser.disabled = state.busy && !state.picker
    chooser.setAttribute('aria-expanded', String(state.picker))
    const wasOpen = !picker.panel.hidden
    const restoreFocus = wasOpen && !state.picker && picker.panel.contains(document.activeElement)
    picker.panel.hidden = !state.picker
    if (state.picker) {
      picker.update()
      if (!wasOpen) picker.input.focus({ preventScroll: true })
    } else if (restoreFocus) chooser.focus({ preventScroll: true })
    pager.bar.hidden = viewBar.hidden = filterBar.hidden = list.hidden = !state.project
    if (!state.project) return
    const { count, mine: assigned } = filters.update()
    const saved = !!state.filters.savedFilterId
    fields.disabled = state.busy
    for (const tab of [mine, all]) {
      const selected = tab === (state.tab === 'mine' ? mine : all)
      tab.disabled = state.busy || selected
      tab.setAttribute('aria-pressed', String(selected))
    }
    filter.form.hidden = saved
    if (filter.input.value !== state.query) filter.input.value = state.query
    const toggleLabel = t(state.filtersOpen ? 'Collapse filters' : 'Filters')
    toggleFilters.textContent = count ? `${toggleLabel} (${count})` : toggleLabel
    toggleFilters.setAttribute('aria-expanded', String(state.filtersOpen))
    pager.update()
    problem.hidden = !state.listProblem && !state.countProblem
    problem.textContent = translateError(state.listProblem || state.countProblem, locale)
    title.textContent = t(assigned ? 'Assigned to Me' : 'Viewing Issues')
    if (state.listLoading) {
      if (!rows.querySelector('.skeleton')) rows.replaceChildren(skeleton('tasks', 10))
    } else if (!state.issues.length) {
      rows.replaceChildren(...(state.listProblem || state.next ? [] : [element('p', 'empty', t('No issues match this filter.'))]))
    } else if (!state.filters.groupBy) {
      rows.replaceChildren(element('ul', 'task-list', ...state.issues.map(issue => element('li', '', taskRow(issue, true)))))
    } else {
      const key = state.filters.groupBy
      const groups = new Map<string, Issue[]>()
      for (const issue of state.issues) {
        const section = groupValue(issue, key)
        const group = groups.get(section)
        if (group) group.push(issue)
        else groups.set(section, [issue])
      }
      rows.replaceChildren(...Array.from(groups, ([section, issues]) => {
        const id = key + ':' + section
        const expanded = !state.collapsedSections.has(id)
        const label = section || t(key === 'assignee' ? 'Unassigned' : 'No value')
        const content = key === 'status' ? fieldContent(issues[0], key, 'list') : [label]
        const count = state.groupCounts.get(section) ?? issues.length
        const toggle = button('section-toggle', () => model.toggleSection(id),
          element('span', 'section-label', ...content),
          element('span', 'section-count', t(count === 1 ? '{count} issue' : '{count} issues', { count })),
          icon(expanded ? 'down' : 'right'))
        const color = section && groupColor(issues[0], key)
        if (color) toggle.style.setProperty('--group-color', color)
        toggle.dataset.focus = 'section-' + id
        toggle.setAttribute('aria-expanded', String(expanded))
        const list = element('ul', 'task-list', ...(expanded ? issues.map(issue => element('li', '', taskRow(issue, true))) : []))
        return element('section', 'task-section', element('h2', 'section-title', toggle), list)
      }))
    }
    if (!state.listLoading && visiblePage !== state.page) {
      visiblePage = state.page
      if (visiblePage > 1 || list.getBoundingClientRect().top < main.getBoundingClientRect().top) {
        list.scrollIntoView({ block: 'start' })
      }
    }
  }
}

function projectPicker() {
  const search = searchField(t('Search projects'), model.searchProjects, value => model.searchProjects(value, true))
  const projects = element('div', 'project-results')
  const panel = element('section', 'project-picker', element('div', 'filters', search.form), projects)
  panel.id = 'mantis-project-picker'
  panel.setAttribute('aria-label', t('Choose MantisBT project'))
  panel.hidden = true
  let displayedQuery = ''
  function update() {
    if (search.input.value !== state.projectQuery) search.input.value = state.projectQuery
    const scroll = displayedQuery === state.projectQuery ? projects.scrollTop : 0
    displayedQuery = state.projectQuery
    if (state.projectLoading) projects.replaceChildren(skeleton('projects'))
    else if (state.projectProblem) {
      const error = element('p', 'error', translateError(state.projectProblem, locale))
      error.setAttribute('role', 'alert')
      projects.replaceChildren(error)
    } else if (!state.projects.length) {
      projects.replaceChildren(element('p', 'empty', t('No matching projects.')))
    } else {
      projects.replaceChildren(...state.projects.map(project => {
        const name = element('span', 'project-result-name', project.name)
        if (project.workspaceName) name.append(element('small', '', project.workspaceName))
        const node = button('project-result', () => model.bindProject(project), element('span', 'project-mark', icon('folder')), name, icon('right'))
        node.dataset.focus = `project-${project.id}`
        node.disabled = state.busy || !state.config?.scope
        if (project.id === state.project?.id) node.setAttribute('aria-current', 'true')
        return node
      }))
    }
    projects.scrollTop = scroll
  }
  return { panel, input: search.input, update }
}

function issueImages(issueId: string, images: NonNullable<IssueDetail['attachments']>, inComment = false) {
  const list = element('div', 'attachment-images')
  const dialog = element('dialog', 'attachment-preview')
  let full = element('img', 'attachment-full')
  full.hidden = true
  const status = element('p')
  status.hidden = true
  const close = iconButton('close', t('Close image'), () => dialog.close())
  close.classList.add('attachment-preview-close')
  dialog.append(close, full, status)
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return
    const bounds = dialog.getBoundingClientRect()
    if (event.clientX < bounds.left || event.clientX >= bounds.right ||
        event.clientY < bounds.top || event.clientY >= bounds.bottom) dialog.close()
  })
  let active = 0
  let selected = 0
  const loaders = images.map(image => {
    let preview: Promise<string> | undefined
    const source = state.config?.editorSource
    async function load() {
      const input = { issueId, fileId: image.id, ...(source ? { source } : {}) }
      let offset = 0
      let url = ''
      while (true) {
        const chunk = await frame.plugin.request('images.preview', { ...input, offset }, { timeoutMs: 25_000 })
        if (!chunk.data) throw Error('Image unavailable.')
        url += chunk.data
        if (chunk.next === null) return url
        if (chunk.next !== url.length) throw Error('Invalid image offset.')
        offset = chunk.next
      }
    }
    return () => preview ??= load().catch(error => { preview = undefined; throw error })
  })
  async function show(index: number) {
    selected = (index + images.length) % images.length
    const image = images[selected]
    const current = ++active
    status.hidden = true
    if (!dialog.open) {
      full.hidden = true
      dialog.setAttribute('aria-label', image.name)
      dialog.showModal()
    }
    const loading = window.setTimeout(() => {
      if (!dialog.open || current !== active || !full.hidden) return
      status.textContent = t('Loading image…')
      status.hidden = false
    }, 180)
    try {
      const url = await loaders[selected]()
      if (!dialog.open || current !== active) return
      const next = element('img', 'attachment-full')
      next.draggable = false
      next.alt = image.name
      next.src = url
      await next.decode()
      if (!dialog.open || current !== active) return
      full.replaceWith(next)
      full = next
      status.hidden = true
      dialog.setAttribute('aria-label', image.name)
    } catch {
      if (dialog.open && current === active) {
        status.textContent = t('Image unavailable.')
        status.hidden = false
      }
    } finally {
      window.clearTimeout(loading)
    }
  }
  if (images.length > 1) {
    for (const [direction, arrow, label] of [[-1, 'left', 'Previous image'], [1, 'right', 'Next image']] as const) {
      const control = iconButton(arrow, t(label), () => show(selected + direction))
      control.classList.add('attachment-nav', direction < 0 ? 'attachment-prev' : 'attachment-next')
      dialog.append(control)
    }
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      void show(selected + (event.key === 'ArrowLeft' ? -1 : 1))
    })
  }
  const preload = images.map((image, index) => {
    const thumbnail = element('img')
    thumbnail.draggable = false
    thumbnail.alt = ''
    thumbnail.hidden = true
    const placeholder = element('span', 'attachment-placeholder')
    placeholder.setAttribute('aria-hidden', 'true')
    thumbnail.onload = () => { thumbnail.hidden = false; placeholder.hidden = true }
    thumbnail.onerror = () => { placeholder.hidden = true }
    const tile = button('attachment-image', () => show(index), placeholder, thumbnail)
    tile.setAttribute('aria-label', image.name)
    list.append(tile)
    return async () => {
      try { thumbnail.src = await loaders[index]() } catch { placeholder.hidden = true }
    }
  })
  queueMicrotask(async () => {
    for (const load of preload) {
      if (!list.isConnected) break
      await load()
    }
  })
  if (inComment) return element('div', '', list, dialog)
  return element('section', 'widget image-widget', element('h2', 'widget-title', t('Images')), list, dialog)
}

function fieldFinder(rows: HTMLElement) {
  const empty = element('p', 'muted', t('No matching fields.'))
  const search = searchField(t('Find a field'), update)
  const container = element('div', 'field-finder', search.form, empty)
  function update() {
    const term = search.input.value.trim().toLocaleLowerCase(locale)
    const category = [t('Custom fields'), 'Custom fields'].some(label => label.toLocaleLowerCase(locale) === term)
    let found = false
    for (const row of Array.from(rows.querySelectorAll<HTMLElement>(':scope > *'))) {
      row.hidden = category ? !row.hasAttribute('data-custom') : !row.textContent?.toLocaleLowerCase(locale).includes(term)
      if (!row.hidden) found = true
    }
    empty.hidden = found
  }
  return { container, search: search.input, update }
}

function details(entry: IssueDetail, loadingRelationships: boolean, actions: IssueActions) {
  const content = element('article', 'detail-content')
  const fields = displayFields(entry, 'detail')
  const rows = fields.map(field => {
    const value = fieldContent(entry, field.id, 'detail')
    if (!value.length) value.push('—')
    const label = element('dt', '', field.id.startsWith('custom:') ? field.name : t(field.name))
    const multiline = value.some(part => typeof part === 'string' && /[\r\n]/.test(part))
    const cell = element('dd', multiline ? 'body-copy' : '')
    cell.append(...value)
    const divider = cell.firstElementChild?.classList.contains('field-divider')
    if (divider) cell.setAttribute('aria-hidden', 'true')
    return element('div', divider ? 'detail-section-divider' : 'detail-field', label, cell)
  })
  const narrative = entry.narrative
  const narrativeRows = [
    ['Summary', entry.title],
    ['Description', (narrative?.description ?? entry.description) || t('No description.')],
    ['Steps to reproduce', narrative?.steps],
    ['Additional information', narrative?.additionalInformation],
  ].flatMap(([label, value]) => label && value
    ? [element('div', 'detail-field', element('dt', '', t(label)), element('dd', 'body-copy',
      ...(label === 'Summary' ? [value] : linkPaths(value, openLocalPath))))]
    : [])
  const firstCustom = fields.findIndex(field => field.id.startsWith('custom:'))
  rows.splice(firstCustom < 0 ? rows.length : firstCustom, 0, ...narrativeRows)
  content.append(element('dl', 'metadata', ...rows))
  const related = element('section', 'widget related', element('h2', 'widget-title', t('Relationships')))
  if (entry.relationships) {
    const names = new Map([
      ['related-to', 'Related to'], ['parent-of', 'Parent of'], ['child-of', 'Child of'],
      ['duplicate-of', 'Duplicate of'], ['has-duplicate', 'Has duplicate'],
    ])
    related.append(element('ul', 'task-list', ...entry.relationships.map(({ type, target }) => {
      const label = t(names.get(type) ?? type)
      const open = button('task-row', () => navigateIssue(open, target.id),
        element('span', 'task-summary', target.title),
        element('span', 'row-meta', element('span', 'issue-id', issueNumber(target.id)), element('span', '', label)))
      open.dataset.issue = target.id
      return element('li', '', open)
    })))
  } else if (entry.parent) {
    const { id, title } = entry.parent
    const parent = button('parent-task', () => navigateIssue(parent, id), icon('back'), element('span', 'issue-id', issueNumber(id)), title)
    parent.dataset.issue = id
    related.append(parent)
  }
  if (!entry.relationships && entry.subtasks) {
    const list = element('ul', 'task-list', ...state.children.map(task => element('li', '', taskRow(task))))
    const children = state.children.length ? list : loadingRelationships ? skeleton('tasks', 2) : element('p', 'muted', state.problem ? '' : t('No open subtasks.'))
    related.append(children)
  }
  const activityActions = element('div', 'activity-actions', actions.control(entry, icon('comment'), t('Add comment')))
  const activityHeader = element('div', 'widget-title', element('h2', '', t('Activities')), activityActions)
  const comments = element('section', 'widget comments', activityHeader)
  if (entry.commentsError) comments.append(element('p', 'muted', t(entry.commentsError)))
  const uploads = new Map<string, { id: string; author: string; at?: string | null; text: string; attachments: NonNullable<IssueDetail['attachments']>; kind: 'upload' }>()
  for (const file of entry.attachments || []) {
    const author = file.author || t('Unknown user')
    const key = `${file.at || ''}\u0000${file.authorId || author}`
    const group = uploads.get(key) || { id: `upload-${file.id}`, author, at: file.at, text: '', attachments: [], kind: 'upload' as const }
    group.attachments.push(file)
    uploads.set(key, group)
  }
  const activities = [
    ...entry.comments.map(comment => ({
      ...comment,
      attachments: comment.attachments ?? (comment.images ?? []).map(image => ({ ...image, image: true })),
      kind: 'note' as const,
    })),
    ...uploads.values(),
  ]
  if (!entry.commentsError && !activities.length) comments.append(element('p', 'muted', t('No comments.')))
  const cards = activities.map(comment => {
    const author = element('div', 'comment-author', element('strong', '', icon('person'), comment.author))
    if (comment.at) author.append(element('time', 'muted', formatDate(comment.at)))
    const activity = element('div', 'comment', author)
    const body = element('div', 'activity-body')
    if (comment.text) body.append(element('p', 'body-copy', ...linkPaths(comment.text, openLocalPath)))
    const images = comment.attachments.filter(file => file.image)
    const otherFiles = comment.attachments.filter(file => !file.image)
    if (images.length) body.append(issueImages(entry.id, images, true))
    if (otherFiles.length) body.append(element('ul', 'activity-files', ...otherFiles.map(file => element('li', '', file.name))))
    activity.append(body)
    return { at: comment.at, kind: comment.kind, activity }
  })
  if (cards.length) {
    const list = element('div', 'activity-list')
    const showOrder = (order: ActivityOrder) => {
      for (const { activity } of sortActivities(cards, order)) list.append(activity)
    }
    showOrder('oldest')
    comments.append(list)
    if (cards.length > 1) {
      const picker = dropdown('Activity order')
      picker.classList.add('activity-order')
      picker.append(new Option(t('Oldest first'), 'oldest'), new Option(t('Newest first'), 'newest'))
      activityActions.append(picker)
      let changed = false
      picker.addEventListener('change', () => {
        changed = true
        const order = picker.value === 'newest' ? 'newest' : 'oldest'
        showOrder(order)
        void frame.plugin.request('activities.order.save', order)
          .catch(error => console.warn('Could not save MantisBT activity order', error))
      })
      void frame.plugin.request('activities.order.read').then(order => {
        if (changed || !picker.isConnected || picker.value === order) return
        picker.value = order
        showOrder(order)
      }).catch(error => console.warn('Could not read MantisBT activity order', error))
    }
  }
  if (entry.truncated) comments.append(element('p', 'muted', t('Preview shortened. Open original for the full content.')))
  const hasRelationships = entry.relationships ? entry.relationships.length > 0 : entry.parent || entry.subtasks
  return [content, ...(hasRelationships ? [related] : []), comments, issueHistory(entry.history)]
}

function issueHistory(history: IssueDetail['history']) {
  const summary = element('summary', '', t('Issue history'), icon('down'))
  const section = element('details', 'widget issue-history', summary)
  if (!history?.events.length) {
    section.append(element('p', 'muted', t(history ? 'No history events.' : 'Issue history unavailable.')))
  } else {
    section.append(element('ol', '', ...history.events.map(({ at, author, event, change }) => {
      const metadata = element('div', 'history-meta', element('span', '', author || t('Unknown user')))
      if (at) {
        const date = new Date(at)
        const label = Number.isFinite(date.getTime()) ? date.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) : at
        const time = element('time', '', label)
        time.dateTime = at
        metadata.append(time)
      }
      const content = element('div', 'history-content')
      if (event) content.append(element('strong', '', event))
      content.append(metadata)
      if (change) {
        const [before, after, ...rest] = change.split(' => ')
        const values = after !== undefined && !rest.length
          ? [element('span', 'history-previous', before || '—'), element('span', 'history-arrow', '→'),
            element('span', 'history-current', after || '—')]
          : [change]
        content.append(element('p', 'history-change body-copy', ...values))
      }
      return element('li', '', content)
    })))
  }
  if (history?.truncated) section.append(element('p', 'muted', t('Preview shortened. Open original for the full content.')))
  return section
}

function agentHandoff() {
  const title = element('h2', '', t('Start work'))
  title.id = 'handoff-title'
  title.tabIndex = -1
  const source = element('p', 'handoff-source')
  source.id = 'handoff-source'
  const dialog = element('dialog', 'handoff-dialog')
  dialog.setAttribute('aria-labelledby', title.id)
  dialog.setAttribute('aria-describedby', source.id)

  const agent = dropdown('Agent')
  const context = element('fieldset', 'handoff-context', element('legend', '', t('Include in Agent prompt')))
  const choiceList = element('div', 'handoff-choices')
  const choices = [
    ['link', 'Title and link'],
    ['description', 'Description'],
    ['steps', 'Steps to reproduce'],
    ['activities', 'Activities'],
  ].map(([value, label]) => {
    const input = element('input')
    input.type = 'checkbox'
    input.value = value
    choiceList.append(element('label', 'handoff-choice', input, t(label)))
    return input
  })
  const instructions = element('textarea', 'handoff-instructions')
  instructions.rows = 3
  instructions.placeholder = t('What should the Agent do?')
  instructions.maxLength = 2000
  context.append(choiceList)
  const inputField = element('label', 'handoff-field', t('Your instructions'), instructions)
  const previewLabel = element('summary', '', t('Agent prompt preview'))
  previewLabel.id = 'handoff-preview-label'
  const preview = element('pre', 'handoff-preview')
  preview.tabIndex = 0
  preview.setAttribute('role', 'region')
  preview.setAttribute('aria-labelledby', previewLabel.id)
  const details = element('details', 'handoff-preview-field', previewLabel, preview)

  const status = element('p', 'handoff-status')
  status.setAttribute('role', 'status')
  const problem = element('p', 'handoff-error')
  problem.setAttribute('role', 'alert')

  let ticket: IssueDetail | undefined
  let workspaceId: string | undefined
  let discovery = 0
  let starting = false
  function updatePreview() {
    if (!ticket) return
    const included = new Set(choices.filter(input => input.checked).map(input => input.value))
    preview.textContent = handoffPrompt(ticket, included, instructions.value.trim())
  }
  context.addEventListener('input', updatePreview)
  instructions.addEventListener('input', updatePreview)
  const close = () => {
    discovery++
    dialog.close()
    if (open.isConnected && !open.hidden) open.focus({ preventScroll: true })
  }
  const cancel = button('handoff-button', close, t('Cancel'))
  const start = button('handoff-button handoff-start', async () => {
    if (!ticket || !workspaceId || !agent.value || start.disabled || starting || !dialog.open) return
    const prompt = preview.textContent ?? ''
    starting = true
    start.disabled = cancel.disabled = agent.disabled = instructions.disabled = context.disabled = true
    problem.textContent = ''
    status.textContent = t('Starting…')
    start.textContent = t('Starting…')
    title.focus({ preventScroll: true })
    try {
      await frame.plugin.request('agent.launch', { workspaceId, agent: agent.value, prompt }, { timeoutMs: 70_000 })
      close()
    } catch (cause) {
      const unknown = 'Launch status is unknown. Check the workspace before trying again.'
      const message = cause instanceof Error ? cause.message : 'Agent launch failed.'
      const uncertain = message === unknown || /timed? out|timeout/i.test(message)
      problem.textContent = translateError(uncertain ? unknown : message, locale)
      start.disabled = agent.disabled = instructions.disabled = context.disabled = uncertain
      if (!uncertain) start.focus({ preventScroll: true })
    } finally {
      starting = cancel.disabled = false
      status.textContent = ''
      start.textContent = t('Start session')
    }
  }, t('Start session'))
  dialog.addEventListener('cancel', event => {
    event.preventDefault()
    if (!starting) close()
  })
  instructions.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing || event.repeat) return
    event.preventDefault()
    start.click()
  })
  start.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter')
  start.title = 'Ctrl + Enter / ⌘ + Enter'
  const retry = button('handoff-button', discover, t('Retry'))
  dialog.append(element('div', 'handoff-content',
    element('header', 'handoff-header', title, source),
    inputField, element('label', 'handoff-field', t('Agent'), agent), context, details,
    status, problem,
    element('footer', 'handoff-footer', retry, cancel, start)))

  const handoffLabel = t('Start work')
  const open = button('handoff-trigger toolbar-handoff-trigger', () => {
    if (dialog.open || starting || !state.detail) return
    ticket = state.detail
    source.textContent = '#' + issueNumber(ticket.id) + ' · ' + ticket.title
    const { description, additional, steps, notes } = handoffContent(ticket)
    const available = new Set(['link'])
    if (description || additional) available.add('description')
    if (steps) available.add('steps')
    if (notes.length) available.add('activities')
    for (const input of choices) {
      input.checked = available.has(input.value)
      for (const label of Array.from(input.labels ?? [])) label.hidden = !input.checked
    }
    details.open = false
    instructions.value = ''
    instructions.disabled = context.disabled = false
    updatePreview()
    preview.scrollTop = 0
    dialog.showModal()
    dialog.scrollTop = 0
    instructions.focus({ preventScroll: true })
    void discover()
  }, icon('play'), handoffLabel)

  async function discover() {
    workspaceId = undefined
    retry.hidden = true
    agent.replaceChildren()
    start.disabled = agent.disabled = true
    problem.textContent = ''
    status.textContent = t('Finding available Agents…')
    const request = ++discovery
    try {
      const result = await frame.plugin.request('agent.options', undefined, { timeoutMs: 70_000 })
      if (request !== discovery || !dialog.open) return
      const agents = result.agents.filter(item => item.id)
      if (!result.workspaceId || !agents.length) {
        retry.hidden = false
        status.textContent = t('No Agents are available for this workspace.')
        return
      }
      for (const item of agents) {
        const option = element('option', '', item.default ? `${item.name} (${t('Default')})` : item.name)
        option.value = item.id
        agent.append(option)
      }
      agent.value = (agents.find(item => item.default) ?? agents[0]).id
      workspaceId = result.workspaceId
      start.disabled = agent.disabled = false
      status.textContent = ''
    } catch (cause) {
      if (request !== discovery || !dialog.open) return
      status.textContent = ''
      retry.hidden = false
      problem.textContent = translateError(cause instanceof Error ? cause.message : 'Could not find Agents.', locale)
    }
  }
  open.title = handoffLabel
  open.setAttribute('aria-label', handoffLabel)
  open.setAttribute('aria-haspopup', 'dialog')
  return {
    open, dialog,
    update(entry?: IssueDetail | null) {
      open.hidden = !entry
      open.disabled = state.busy || state.config?.workspaceId === null
      if (dialog.open && !starting && ticket?.id !== entry?.id) close()
    },
  }
}

function taskDetail(pane = main) {
  const inInspector = pane === inspector
  const back = button('detail-back', () => {
    if (!editorDocument && !state.history.length) return openSidebarHome(back)
    return linkedIssue?.id === state.detailId ? openInEditor(back) : model.back()
  }, icon('back'))
  const toolbarTitle = element('h1', 'detail-toolbar-title task-title')
  toolbarTitle.tabIndex = -1
  const listLabel = t(editorDocument ? 'Issue list' : 'Close issue details')
  const list = button('detail-list', () => editorDocument ? model.back(true) : openSidebarHome(list), icon('list'), element('span', 'detail-list-label', listLabel))
  list.title = listLabel
  list.setAttribute('aria-label', listLabel)
  const external = iconButton('external', t('Open original'), () => {
    if (state.detail?.url) openOriginal(state.detail.url)
  })
  const fields = iconButton('columns', t('Field display'), () => {
    fieldSurface = 'detail'
    return model.openFields()
  })
  fields.dataset.focus = 'open-fields'
  const handoff = agentHandoff()
  const actions = issueActions(model, locale)
  const body = element('div', 'detail-body')
  pane.append(element('div', 'detail-toolbar', back, toolbarTitle,
    element('div', 'actions', handoff.open, list, fields, external)), actions.notice, body, handoff.dialog, actions.dialog)
  let renderedContent: {
    detail: typeof state.detail
    children: typeof state.children
    fieldLayout: typeof state.fieldLayout
    loading: boolean
  } | undefined
  return () => {
    const currentBackLabel = t(state.history.length ? 'Previous issue' : editorDocument ? 'Back to issues' : 'Open MantisBT in editor')
    back.setAttribute('aria-label', currentBackLabel)
    back.title = currentBackLabel
    back.disabled = list.disabled = inInspector && state.busy
    toolbarTitle.textContent = state.detail?.title ?? ''
    toolbarTitle.title = state.detail?.title ?? ''
    list.hidden = !state.history.length
    external.hidden = !state.detail?.url
    fields.disabled = state.busy || !state.project
    handoff.update(state.detail)
    const { detail, children, fieldLayout } = state
    const loading = inInspector ? state.detailLoading : state.busy
    if (!inInspector || renderedContent?.detail !== detail || renderedContent.children !== children ||
      renderedContent.fieldLayout !== fieldLayout || renderedContent.loading !== loading) {
      renderedContent = { detail, children, fieldLayout, loading }
      if (detail) body.replaceChildren(...details(detail, loading, actions))
      else body.replaceChildren(...(loading ? [skeleton('detail', 5)] : []))
    }
    actions.update(body)
    const linked = linkedIssue?.id === state.detailId
    const missingContext = linked && (!state.project || !state.config?.scope || !state.config.workspaceId)
    body.querySelectorAll<HTMLButtonElement>('.related :is(.parent-task, .task-row)').forEach(control => {
      control.disabled = state.busy || missingContext || control.dataset.issue === state.detailId
    })
  }
}

function fieldEditor() {
  const surfaces = ['list', 'detail'] as const
  const tabKeys = ['standard', 'custom'] as const
  let active: typeof tabKeys[number] = 'standard'
  let orderBy = fieldSurface
  const draft: FieldLayout = { ...state.fieldLayout }
  const rows = element('ul', 'field-rows')
  const loading = skeleton('detail', 10)
  const finder = fieldFinder(rows)
  const save = button('view-button field-save', () => model.saveFields(draft), t('Save fields'))
  const back = iconButton('back', t('Back'), model.closeFields)
  const retry = button('view-button', model.openFields, t('Retry'))
  const project = element('p', 'field-project', state.project?.name || '')
  const help = element('p', 'field-help')
  const names = { list: 'List fields', detail: 'Issue details', standard: 'Built-in fields', custom: 'Custom fields' }
  const tabs = tabKeys.map(key => {
    const tab = button('field-tab', () => {
      active = key
      finder.search.value = ''
      scheduleRender()
    }, t(names[key]))
    tab.id = 'fields-' + key
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-controls', 'field-choices')
    return { key, tab }
  })
  const nav = element('nav', 'field-tabs', ...tabs.map(({ tab }) => tab))
  nav.setAttribute('role', 'tablist')
  nav.setAttribute('aria-label', t('Field display'))
  nav.onkeydown = event => {
    const index = tabs.findIndex(item => item.key === active)
    const next = event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
      : event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1
    if (next < 0) return
    event.preventDefault()
    tabs[next].tab.click()
    tabs[next].tab.focus()
  }
  const resetLabel = (field: string) => t('Restore defaults for {field}', { field: t(field) })
  const columns = surfaces.map(key => {
    const control = button('field-order', () => { orderBy = key; scheduleRender() }, t(names[key]))
    control.title = t('Sort by') + ' · ' + t(names[key])
    const reset = iconButton('refresh', resetLabel(names[key]), () => resetColumn(key))
    reset.dataset.focus = 'reset-field-' + key
    return { key, control, reset, cell: element('div', 'field-column-heading', control, reset) }
  })
  const heading = element('span', '', t('Built-in fields'))
  const resetFilters = iconButton('refresh', resetLabel('Filter fields'), () => resetColumn('filters'))
  resetFilters.dataset.focus = 'reset-field-filters'
  const filterHeading = element('div', 'field-column-heading', element('div', 'field-filter-heading', t('Filter fields')), resetFilters)
  const header = element('div', 'field-columns', heading, ...columns.map(item => item.cell), filterHeading)
  const filterByField = new Map<string, BuiltInFilterKey>([
    ['status', 'statusIds'], ['assignee', 'handlerIds'], ['reporter', 'reporterIds'], ['category', 'categories'],
    ['priority', 'priorityIds'], ['severity', 'severityIds'], ['resolution', 'resolutionIds'], ['version', 'versions'],
    ['targetVersion', 'targetVersions'], ['fixedVersion', 'fixedVersions'],
  ])
  let custom: FieldOption[] = []
  function resetColumn(column: FieldSurface | 'filters') {
    if (state.busy) return
    const customOnly = active === 'custom'
    const restored = resetFieldColumn(draft, column, customOnly)
    if (column === 'filters') {
      delete draft.hiddenFilterFields
    } else if (restored[column]) {
      // Persist the restored defaults so the filter grid and full-record query
      // see the same selections as the checkboxes.
      const defaults = fieldOptions(column, custom)
        .filter(field => field.id.startsWith('custom:') === customOnly)
        .map(({ id, visible }) => ({ id, visible }))
      draft[column] = [...restored[column], ...defaults]
    } else {
      delete draft[column]
    }
    scheduleRender()
  }
  const panel = element('div', 'field-choices', finder.container, help, loading, header, rows)
  panel.id = 'field-choices'
  panel.setAttribute('role', 'tabpanel')
  main.append(element('section', 'widget',
    element('div', 'widget-title', back, element('h1', '', t('Field display'))), project,
    nav, panel, element('div', 'field-actions', retry, save)))
  return () => {
    for (const { key, tab } of tabs) {
      tab.setAttribute('aria-selected', String(key === active))
      tab.tabIndex = key === active ? 0 : -1
      if (key === active) panel.setAttribute('aria-labelledby', tab.id)
    }
    const isCustom = active === 'custom'
    const surface = orderBy
    for (const { key, control } of columns) {
      control.setAttribute('aria-pressed', String(key === orderBy))
      control.disabled = state.busy || key === orderBy
    }
    help.hidden = isCustom
    help.textContent = t('Choose where each built-in field appears. Select a column heading before dragging to reorder its fields.')
    back.disabled = state.busy
    retry.hidden = !isCustom || !!state.fieldCatalog || state.busy
    save.disabled = true
    loading.hidden = !isCustom || !!state.fieldCatalog || !state.busy
    rows.hidden = finder.container.hidden = !loading.hidden
    heading.textContent = t(names[active])
    filterHeading.hidden = isCustom
    header.classList.toggle('with-filters', !isCustom)
    header.hidden = !loading.hidden
    if (!loading.hidden) return
    const definitions = new Map((state.fieldCatalog ?? []).map(field => [field.id, field]))
    for (const field of state.catalog?.customFields ?? []) {
      if (!definitions.has(field.id)) definitions.set(field.id, field)
    }
    custom = definitions.size ? [...definitions.values()] : Array.from(new Map(
      [...state.issues, ...(state.detail ? [state.detail] : [])].flatMap(issue => issue.customFields ?? []).map(field => [field.id, field]),
    ).values())
    const choices = {
      list: fieldOptions('list', custom, draft.list),
      detail: fieldOptions('detail', custom, draft.detail),
    }
    const signature = (fields: typeof choices.list, customOnly?: boolean) => JSON.stringify(fields
      .filter(field => customOnly === undefined || field.id.startsWith('custom:') === customOnly)
      .map(field => [field.id, field.visible]))
    const changed = surfaces.some(key => signature(choices[key]) !== signature(fieldOptions(key, custom, state.fieldLayout[key])))
    const hiddenFilters = new Set(draft.hiddenFilterFields)
    const savedHiddenFilters = new Set(state.fieldLayout.hiddenFilterFields)
    const filterVisibilityChanged = hiddenFilters.size !== savedHiddenFilters.size ||
      [...hiddenFilters].some(key => !savedHiddenFilters.has(key))
    save.disabled = state.busy || (!changed && !filterVisibilityChanged)
    for (const { key, reset } of columns) {
      reset.disabled = state.busy || signature(choices[key], isCustom) === signature(fieldOptions(key, custom), isCustom)
    }
    resetFilters.disabled = state.busy || !hiddenFilters.size
    const options = choices[surface].filter(field => field.id.startsWith('custom:') === isCustom)
    header.hidden = isCustom && !options.length
    const byId = {
      list: new Map(choices.list.map(field => [field.id, field])),
      detail: new Map(choices.detail.map(field => [field.id, field])),
    }
    function change(key: FieldSurface) {
      const missing = (draft[key] ?? []).filter(field => !byId[key].has(field.id))
      draft[key] = [...choices[key].map(({ id, visible }) => ({ id, visible })), ...missing]
      scheduleRender()
    }
    function checkbox(key: FieldSurface, field: typeof options[number]) {
      const check = element('input')
      check.type = 'checkbox'
      check.checked = field.visible
      check.disabled = state.busy
      check.dataset.focus = 'field-check-' + key + '-' + field.id
      check.setAttribute('aria-label', (isCustom ? field.name : t(field.name)) + ' · ' + t(names[key]))
      check.onchange = () => { field.visible = check.checked; change(key) }
      return check
    }
    function filterCheckbox(key?: BuiltInFilterKey) {
      if (!key) return element('span', 'field-unavailable', '—')
      const check = element('input')
      check.type = 'checkbox'
      check.checked = !hiddenFilters.has(key)
      check.disabled = state.busy
      check.dataset.focus = 'filter-field-' + key
      check.setAttribute('aria-label', t(builtInFilterFields[key]) + ' · ' + t('Filter fields'))
      check.onchange = () => {
        if (check.checked) hiddenFilters.delete(key)
        else hiddenFilters.add(key)
        draft.hiddenFilterFields = [...hiddenFilters]
        scheduleRender()
      }
      return element('label', '', check)
    }
    const bindDrag = reorderRows(rows, (from, to) => {
      const [moved] = options.splice(from, 1)
      options.splice(to, 0, moved)
      let indexInTab = 0
      choices[surface] = choices[surface].map(item =>
        item.id.startsWith('custom:') === isCustom ? options[indexInTab++] : item)
      change(surface)
    }, () => state.busy)
    const fieldRows = options.map((field, index) => {
      const name = isCustom ? field.name : t(field.name)
      const grip = element('span', 'field-grip', '⠿')
      grip.setAttribute('aria-hidden', 'true')
      const row = element('li', 'field-row field-matrix-row', grip, element('span', '', name))
      row.toggleAttribute('data-custom', isCustom)
      row.classList.toggle('with-filters', !isCustom)
      for (const key of surfaces) {
        const option = byId[key].get(field.id)
        row.append(option ? element('label', '', checkbox(key, option)) : element('span'))
      }
      if (!isCustom) row.append(filterCheckbox(filterByField.get(field.id)))
      bindDrag(row, grip, index, name)
      return row
    })
    if (!isCustom) fieldRows.push(element('li', 'field-row field-matrix-row with-filters', element('span'),
      element('span', '', t(builtInFilterFields.dates)), element('span', 'field-unavailable', '—'),
      element('span', 'field-unavailable', '—'), filterCheckbox('dates')))
    rows.replaceChildren(...fieldRows)
    finder.update()
  }
}

function connectionSettings() {
  const server = element('input', 'token-input')
  server.type = 'text'
  server.inputMode = 'url'
  server.id = 'mantis-server'
  server.placeholder = 'https://mantis.example.com'
  server.autocomplete = 'off'
  server.addEventListener('input', () => model.editServer(server.value))
  const serverLabel = element('label', '', t('Server URL'))
  serverLabel.htmlFor = server.id
  const warning = element('p', 'warning', t('HTTP sends your token unencrypted. Use HTTPS when available.'))
  warning.id = 'mantis-server-warning'
  const input = element('input', 'token-input')
  input.type = 'password'
  input.id = 'mantis-token'
  input.maxLength = 8192
  input.autocomplete = 'off'
  input.addEventListener('input', () => model.editToken(input.value))
  const label = element('label', '', t('API token'))
  label.htmlFor = input.id
  const status = element('p', 'muted')
  status.id = 'mantis-connection-status'
  status.setAttribute('role', 'status')
  const problem = element('p', 'connection-problem')
  problem.id = 'mantis-connection-problem'
  problem.setAttribute('role', 'alert')
  const disconnect = button('disconnect', () => model.disconnect(), t('Disconnect'))
  const save = element('button', 'connection-save', t('Save connection'))
  save.type = 'submit'
  const serverField = element('div', 'connection-field', serverLabel, server, warning)
  const tokenField = element('div', 'connection-field', label, input, element('div', '', status, problem))
  const form = element('form', 'connection', serverField, tokenField, element('div', 'connection-actions', disconnect, save))
  form.addEventListener('submit', event => { event.preventDefault(); void model.saveToken() })
  main.append(element('section', 'widget', element('h1', 'widget-title', t('Connection settings')), form))
  return () => {
    const configured = Boolean(state.config?.configured)
    const url = state.server.trim()
    const hasToken = Boolean(state.token.trim())
    input.placeholder = t(configured ? 'Replace saved token' : 'Paste your token')
    if (input.value !== state.token) input.value = state.token
    if (server.value !== state.server) server.value = state.server
    server.readOnly = input.readOnly = state.busy
    warning.hidden = !/^http:\/\//i.test(url)
    if (!warning.hidden) server.setAttribute('aria-describedby', warning.id)
    else if (!url) server.setAttribute('aria-describedby', status.id)
    else server.removeAttribute('aria-describedby')
    let hint = 'Unsaved changes'
    if (!url) hint = 'Enter the server URL.'
    else if (!hasToken) {
      hint = configured && url === state.config?.url ? 'Enter a new token to enable Save.' : 'Enter the API token for this server.'
    }
    const errorMessage = state.problem ? translateError(state.problem, locale) : ''
    const saveMessage = errorMessage ? '' : t(state.busy ? 'Working…' : state.status || hint)
    if (problem.textContent !== errorMessage) problem.textContent = errorMessage
    if (status.textContent !== saveMessage) status.textContent = saveMessage
    input.setAttribute('aria-describedby', errorMessage ? problem.id : status.id)
    save.disabled = state.busy || !url || !hasToken
    disconnect.hidden = !configured
    disconnect.disabled = state.busy
  }
}

function waitingForIssue() {
  const open = button('view-button sidebar-open-editor', () => openSidebarHome(open), icon('editor'), t('Open MantisBT in editor'))
  const hint = element('span', '', t('Open a local workspace before opening this in the editor.'))
  main.append(element('div', 'sidebar-waiting', open, hint))
  let reading: string | undefined
  return () => {
    const id = state.config?.workspaceId ?? undefined
    if (id && !openedSidebarHomes.has(id) && reading !== id) {
      reading = id
      void frame.storage.get('sidebar.homeOpened.' + id).then(value => {
        if (!openedSidebarHomes.has(id)) openedSidebarHomes.set(id, value === true)
      }).catch(() => { if (!openedSidebarHomes.has(id)) openedSidebarHomes.set(id, false) }).finally(scheduleRender)
    }
    const unavailable = state.config?.workspaceId === null
    open.hidden = unavailable || (!!id && openedSidebarHomes.get(id) !== false)
    hint.hidden = !unavailable
  }
}

const screens = { tasks: taskTable, detail: taskDetail, settings: connectionSettings, fields: fieldEditor, waiting: waitingForIssue }
let screen: keyof typeof screens | 'loading' | undefined
let updating = false
let update = () => {}
let updateProjectResults: (() => void) | undefined
let updateInspector: (() => void) | undefined
let fieldSurface: FieldSurface = 'list'
let detailTitle = ''
let listTask = ''
let listScroll = 0
function scheduleRender() {
  if (updating) return
  updating = true
  queueMicrotask(() => {
    updating = false
    render()
  })
}

function scheduleProjectSearchRender() {
  if (updating) return
  queueMicrotask(() => {
    if (state.picker && !updating) updateProjectResults?.()
  })
}

function render() {
  const splitEditor = Boolean(editorWorkspace && !linkedIssue)
  const next = state.settings ? 'settings' : state.fieldEditor ? 'fields' : state.detailId && !splitEditor ? 'detail'
    : !state.config ? 'loading' : editorDocument ? 'tasks' : 'waiting'
  const showInspector = splitEditor && next === 'tasks' && Boolean(state.detailId)
  const hadInspector = !inspectorPane.hidden
  refresh.hidden = !state.config?.configured || state.settings || state.fieldEditor || next === 'waiting'
  refresh.disabled = state.busy
  settings.disabled = state.busy || state.fieldEditor || (Boolean(editorDocument) && state.settings && !state.config?.configured)
  settings.setAttribute('aria-pressed', String(state.settings))
  error.hidden = !state.problem || state.settings
  error.textContent = error.hidden ? '' : translateError(state.problem, locale)
  const previous = screen
  const active = document.activeElement
  const focus = active instanceof HTMLElement ? active.dataset.focus : undefined
  const focusPane = inspector.contains(active) ? inspector : main
  if (next !== screen) {
    if (screen === 'tasks') listScroll = main.scrollTop
    main.replaceChildren()
    updateProjectResults = undefined
    main.dataset.screen = next
    screen = next
    update = next === 'loading' ? () => main.replaceChildren(...(state.busy ? [skeleton('tasks', 5)] : [])) : screens[next]()
  }
  if (showInspector !== hadInspector) {
    inspectorPane.hidden = !showInspector
    if (showInspector) updateInspector = taskDetail(inspector)
    else {
      inspector.replaceChildren()
      updateInspector = undefined
    }
  }
  update()
  updateInspector?.()
  if (next !== previous) {
    main.scrollTop = next === 'tasks' ? listScroll : 0
    if (splitEditor && next === 'fields') {
      main.querySelector<HTMLElement>('nav [aria-selected="true"]')?.focus({ preventScroll: true })
    } else if (previous === 'fields' && (next === 'tasks' || next === 'detail')) {
      const fieldsPane = showInspector && (fieldSurface === 'detail' || !main.offsetWidth) ? inspector : main
      fieldsPane.querySelector<HTMLElement>('[data-focus="open-fields"]')?.focus({ preventScroll: true })
    } else if (next === 'tasks' && listTask) {
      main.querySelector<HTMLElement>(`[data-focus="task-${CSS.escape(listTask)}"]`)?.focus({ preventScroll: true })
    } else if (next === 'waiting' && previous === 'detail') {
      main.querySelector<HTMLButtonElement>('.sidebar-open-editor')?.focus({ preventScroll: true })
    }
  } else if (hadInspector && !showInspector && listTask) {
    const target = main.querySelector<HTMLElement>(`[data-focus="task-${CSS.escape(listTask)}"]`) ??
      main.querySelector<HTMLInputElement>('.search-input')
    target?.focus({ preventScroll: true })
  } else if (focus) {
    const target = focusPane.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focus)}"]`)
    const filterToggle = focus.startsWith('remove-filter-') || focus === 'reset-filters'
      ? main.querySelector<HTMLElement>('[data-focus="filter-toggle"]') : null
    const gridButton = focus.startsWith('clear-')
      ? main.querySelector<HTMLElement>(`[data-focus="grid-${CSS.escape(focus.slice(6))}"]`) : null
    const focusTarget = target?.closest('[hidden]') ? filterToggle : target ?? gridButton ?? filterToggle
    focusTarget?.focus({ preventScroll: true })
  }
  const detailPane = showInspector ? inspector : next === 'detail' ? main : undefined
  if (!detailPane) detailTitle = ''
  if (detailPane && state.detail && state.detail.id !== detailTitle) {
    detailPane.scrollTop = 0
    detailTitle = state.detail.id
    const focusAfterUpdate = document.activeElement
    if (previous !== 'fields' && (!showInspector || focusAfterUpdate === document.body ||
      detailPane.contains(focusAfterUpdate) || (focusAfterUpdate instanceof HTMLElement && focusAfterUpdate.classList.contains('task-row')))) {
      detailPane.querySelector<HTMLElement>('.task-title')?.focus({ preventScroll: true })
    }
  }
}

const workspace = frame.on('workspace.changed', ({ context }) => {
  openError.hidden = true
  sidebarIssue = undefined
  model.onWorkspace(context?.workspaceId || null)
})
const issueSelection = frame.plugin.on('sidebar.issueSelected', issue => {
  if (!editorDocument) void model.followSidebarIssue(issue)
  else if (!linkedIssue) {
    sidebarIssue = issue
    scheduleRender()
  }
})
document.addEventListener('click', event => {
  if (screen === 'tasks' && state.picker && event.target instanceof Element && !event.target.closest('.project-header')) {
    model.closeProjectPicker()
  }
})
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || main.querySelector(':is(select:open, :popover-open, dialog[open])') || inspector.querySelector('dialog[open]')) return
  if (screen === 'tasks' && state.picker) {
    event.preventDefault()
    model.closeProjectPicker()
    main.querySelector<HTMLButtonElement>('.project-button')?.focus({ preventScroll: true })
  } else if (screen === 'tasks' && state.filtersOpen && event.target instanceof HTMLElement && event.target.closest('.filters')) {
    if (event.target instanceof HTMLInputElement && event.target.type === 'search' && event.target.value) return
    event.preventDefault()
    model.toggleFilters()
    main.querySelector<HTMLElement>('[data-focus="filter-toggle"]')?.focus({ preventScroll: true })
  } else if (screen === 'fields' && !state.busy) {
    event.preventDefault()
    model.closeFields()
  } else if (!inspectorPane.hidden && !state.busy) {
    event.preventDefault()
    model.back(true)
  } else if (screen === 'detail' && linkedIssue?.id !== state.detailId) {
    event.preventDefault()
    main.querySelector<HTMLButtonElement>('.detail-back')?.click()
  }
})
window.addEventListener('pagehide', () => {
  issueSelection.dispose()
  workspace.dispose()
  model.dispose()
}, { once: true })
if (editorDocument) {
  void Promise.all([editorDocument.get(), frame.storage.get(pageSizeKey).catch(() => null)]).then(([{ content }, size]) => {
    if (typeof size === 'number' && pageSizes.includes(size)) state.pageSize = size
    linkedIssue = content.kind === 'text' ? readEditorIssue(content.text) : undefined
    return model.reload(linkedIssue)
  }).catch(() => {
    openError.textContent = t('Could not open the editor.')
    openError.hidden = false
  })
} else {
  void model.reload()
}
