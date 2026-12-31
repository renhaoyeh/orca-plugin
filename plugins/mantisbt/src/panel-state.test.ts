import { assert, test, type MockRequests } from 'orca/testing'
import type { PluginBridgeApi } from 'orca/host'
import { createPanelState, needsFullList, type Filters } from './panel-state'
import { catalog, connected, requests, projects, detail } from './fixtures'
import { localeOf, translateError } from './i18n'
import { fieldOptions, normalizeLayout } from './fields'
import { cycleSort, displayChoices, filterGridFields, searchFields, withoutSort } from './search-panel'

function createModel(overrides: MockRequests = {}, options: Parameters<typeof createPanelState>[2] = { surface: 'editor' }) {
  const handlers: MockRequests = { ...requests, ...overrides }
  const recorded: { name: string; input: unknown }[] = []
  const request = (async (name: keyof typeof handlers, input?: unknown) => {
    recorded.push({ name, input })
    return (handlers[name] as (input: unknown) => unknown)(input)
  }) as PluginBridgeApi['request']
  return { ...createPanelState(request, () => {}, options), recorded }
}

const project = projects.items[0]
const bound = { ...connected, binding: project }

test('custom sort cycles across pages, keeps missing values last and reuses full rows', async () => {
  const items = ['', '10', '2.7', '2.14', '2.7'].map((displayValue, i) => ({
    ...detail, id: String(i + 1), customFields: [{ id: '7', name: 'Hours', type: 'float', displayValue }],
  }))
  const model = createModel({
    'connection.read': () => bound,
    'issues.search': ({ query, cursor }) => {
      assert.deepEqual(query, { scope: 'open', handlerIds: [-1], full: true })
      return cursor ? { items: items.slice(2), next: null } : { items: items.slice(0, 2), next: '2' }
    },
    'issues.count': () => items.length,
  }, { surface: 'editor', pageSize: 2 })
  await model.reload()
  const cycle = () => model.applyFilters(cycleSort(model.state.filters, 'custom:7'))
  const ids = () => model.state.issues.map(item => item.id)
  await cycle()
  assert.deepEqual(ids(), ['4', '3'])
  await model.goToPage(2)
  assert.deepEqual(ids(), ['5', '2'])
  await model.goToPage(3)
  assert.deepEqual(ids(), ['1'])
  await cycle()
  assert.deepEqual(ids(), ['2', '3'])
  await model.goToPage(3)
  assert.deepEqual(ids(), ['1'])
  await cycle()
  assert.deepEqual(ids(), ['1', '2'])
  assert.equal(model.recorded.filter(call => call.name === 'issues.search').length, 2)
  model.dispose()
})

test('display menus use list visibility and field order independently of detail fields', () => {
  const fields = [{ id: '57', name: 'PM Priority for CC4 & IC8' }, { id: '58', name: 'Iteration' }]
  const menu = displayChoices(fields, {
    list: [{ id: 'updatedAt', visible: true }, { id: 'custom:58', visible: true },
      { id: 'custom:57', visible: false }, { id: 'status', visible: false }],
    detail: [{ id: 'custom:57', visible: true }],
  }, key => key)
  assert.deepEqual(menu.group.map(item => item.key), ['custom:58', 'assignee'])
  assert.deepEqual(menu.sort.map(item => item.key), ['last_updated', 'custom:58', 'id'])
})

test('hiding an active grouping field preserves the remaining sort and search criteria', async () => {
  const model = createModel({
    'connection.read': () => bound,
    'fields.save': ({ layout }) => layout,
  })
  await model.reload()
  await model.applyFilters({ scope: 'all', groupBy: 'status', sort: 'id', direction: 'ASC' })
  await model.saveFields({ list: [{ id: 'status', visible: false }] })
  assert.deepEqual(model.state.filters, { scope: 'all', sort: 'id', direction: 'ASC' })
  model.dispose()
})

test('status group order normalizes stored layouts and omits empty preferences', () => {
  const legacy = {
    list: [{ id: 'status', visible: true }],
    priorityColors: [{ value: 'urgent', color: '#ff0000' }],
  }
  assert.deepEqual(normalizeLayout(legacy), legacy)
  assert.deepEqual(normalizeLayout({ ...legacy, statusGroupOrder: [] }), legacy)
  assert.deepEqual(normalizeLayout({ ...legacy, statusGroupOrder: '50' }), legacy)
  assert.deepEqual(normalizeLayout({
    ...legacy, statusGroupOrder: ['50', '10', '50', 20, '0', '-2', '1.5', ' 4', '01', '9007199254740992'],
  }), { ...legacy, groupOrders: { status: ['50', '10'] } })
  assert.deepEqual(normalizeLayout({
    ...legacy, statusGroupOrder: ['50'],
    groupOrders: { status: [], assignee: ['', 'Ada', 'Ada', 1, ' Ada '], 'custom:57': ['02', ''], unknown: ['X'] },
  }), { ...legacy, groupOrders: { assignee: ['', 'Ada'], 'custom:57': ['02', ''] } })
})

test('status group order overrides the project default across reloads and resets to it', async () => {
  const mine: Filters = { scope: 'open', handlerIds: [-1], groupBy: 'status', sort: 'status', direction: 'DESC' }
  const all: Filters = { scope: 'all', groupBy: 'status', sort: 'id', direction: 'ASC' }
  const views = { mine: { filters: mine, query: '' }, all: { filters: all, query: '' } }
  const projectLayout = normalizeLayout({
    list: [{ id: 'status', visible: true }], defaultStatusGroupOrder: ['30', '999', '80'],
  })
  let layout = projectLayout
  const items = [80, 50, 50, 30, 10].map((statusId, index) => ({
    ...detail, id: String(index + 1), statusId, status: String(statusId), section: statusId === 80 ? 'Resolved' : undefined,
  }))
  const handlers: MockRequests = {
    'connection.read': () => bound,
    'view.read': ({ tab }) => tab === 'mine' ? views.mine : views.all,
    'fields.read': () => layout,
    'fields.groupOrder.save': ({ url, project: projectId, groupBy, order }) => {
      assert.equal(url, connected.url)
      assert.equal(projectId, project.id)
      layout = normalizeLayout({ ...layout, groupOrders: { ...layout.groupOrders, [groupBy]: order } })
      return layout
    },
    'issues.search': () => ({ items, next: null }),
  }
  const model = createModel(handlers)
  const ids = (panel: typeof model) => panel.state.issues.map(issue => issue.id)
  await model.reload()
  assert.deepEqual(ids(model), ['4', '1', '2', '3', '5'])
  const options = [
    { id: '30', name: '30' }, { id: '80', name: 'Resolved' }, { id: '50', name: '50' }, { id: '10', name: '10' },
  ]
  assert.deepEqual(model.state.groupOrderOptions, options)
  await model.saveGroupOrder('status', ['50', '10'])
  assert.deepEqual(ids(model), ['2', '3', '5', '4', '1'])
  assert.deepEqual(model.state.groupOrderOptions, options)
  assert.equal(model.state.groupCounts.get('50'), 2)
  assert.deepEqual(layout, { ...projectLayout, groupOrders: { status: ['50', '10'] } })
  assert.equal(model.recorded.filter(call => call.name === 'issues.search').length, 1)
  assert.equal(model.recorded.filter(call => call.name === 'view.remember').length, 0)
  await model.selectTab('all')
  assert.deepEqual(model.state.filters, all)
  assert.deepEqual(ids(model), ['2', '3', '5', '4', '1'])
  model.dispose()

  const reopened = createModel(handlers)
  await reopened.reload()
  assert.deepEqual(reopened.state.filters, mine)
  assert.deepEqual(ids(reopened), ['2', '3', '5', '4', '1'])
  await reopened.applyFilters({ scope: 'open', handlerIds: [-1], sort: 'status', direction: 'DESC' })
  assert.deepEqual(ids(reopened), ['1', '2', '3', '4', '5'])
  await reopened.applyFilters(mine)
  await reopened.saveGroupOrder('status', [])
  assert.deepEqual(layout, projectLayout)
  assert.deepEqual(ids(reopened), ['4', '1', '2', '3', '5'])
  assert.deepEqual(reopened.state.groupOrderOptions, options)
  await reopened.selectTab('all')
  assert.deepEqual(ids(reopened), ['4', '1', '5', '2', '3'])
  reopened.dispose()

  const afterReset = createModel(handlers)
  await afterReset.reload()
  assert.deepEqual(ids(afterReset), ['4', '1', '2', '3', '5'])
  afterReset.dispose()
})

test('grouping spans pages, preserves PM order inside each group and keeps UI keys out of search', async () => {
  const items = ['07', '03', '05', '02', '17', '00', '04'].map((displayValue, i) => ({
    ...detail, id: String(i + 1), category: i % 2 ? 'B' : 'A',
    customFields: [{ id: '273', name: 'PM Priority for ActorCore', type: 'enum', displayValue }],
  }))
  const model = createModel({
    'connection.read': () => bound,
    'issues.search': ({ cursor, query }) => {
      assert.equal(Object.hasOwn(query, 'groupBy'), false)
      assert.equal(Object.hasOwn(query, 'customSortId'), false)
      return cursor ? { items: items.slice(3), next: null } : { items: items.slice(0, 3), next: '2' }
    },
    'issues.count': () => items.length,
  }, { surface: 'editor', pageSize: 3 })
  await model.reload()
  const values = () => model.state.issues.map(issue => issue.customFields?.[0].displayValue)
  await model.applyFilters({ ...model.state.filters, groupBy: 'category', customSortId: '273', direction: 'ASC' })
  assert.deepEqual(values(), ['04', '05', '17'])
  assert.equal(model.state.groupCounts.get('A'), 4)
  assert.equal(model.state.groupCounts.get('B'), 3)
  await model.goToPage(2)
  assert.deepEqual(values(), ['07', '02', '03'])
  await model.applyFilters({ ...model.state.filters, groupBy: 'custom:273', direction: 'DESC' })
  assert.deepEqual(values(), ['05', '04', '03'])
  await model.goToPage(2)
  assert.deepEqual(values(), ['02', '00', '17'])
  await model.goToPage(3)
  assert.deepEqual(values(), ['07'])
  assert.equal(model.recorded.filter(call => call.name === 'issues.search').length, 2)
  model.dispose()
})

test('PM Priority and assignee overrides are independent and reset to their default headings', async () => {
  const items = [
    { displayValue: ' 04 ', assignee: 'Zoe' }, { displayValue: '05', assignee: '' },
    { displayValue: '04', assignee: ' Ada ' }, { displayValue: '02', assignee: 'Ada' },
  ].map(({ displayValue, assignee }, index) => ({
    ...detail, id: String(index + 1), assignee,
    customFields: [{ id: '57', name: 'PM Priority for CC4 & IC8', type: 'enum', displayValue }],
  }))
  let layout = normalizeLayout({ defaultStatusGroupOrder: ['2', '5'] })
  const model = createModel({
    'connection.read': () => bound,
    'fields.read': () => layout,
    'fields.groupOrder.save': ({ groupBy, order }) => {
      layout = normalizeLayout({ ...layout, groupOrders: { ...layout.groupOrders, [groupBy]: order } })
      return layout
    },
    'issues.search': ({ cursor }) => cursor
      ? { items: items.slice(2), next: null }
      : { items: items.slice(0, 2), next: '2' },
    'issues.count': () => items.length,
  }, { surface: 'editor', pageSize: 2 })
  const group = (groupBy: Filters['groupBy']) => model.applyFilters({ ...model.state.filters, groupBy })
  const ids = () => model.state.issues.map(issue => issue.id)
  const options = () => model.state.groupOrderOptions
  await model.reload()
  await group('custom:57')
  const priorityOptions = ['02', '05', '04'].map(id => ({ id, name: id }))
  assert.deepEqual(options(), priorityOptions)
  assert.deepEqual(ids(), ['4', '2'])
  await model.saveGroupOrder('custom:57', ['04', '99'])
  assert.deepEqual(ids(), ['1', '3'])
  await model.goToPage(2)
  assert.deepEqual(ids(), ['4', '2'])
  assert.deepEqual(options(), priorityOptions)

  await group('assignee')
  assert.deepEqual(options(), ['Ada', 'Zoe', ''].map(id => ({ id, name: id })))
  assert.deepEqual(ids(), ['3', '4'])
  await model.saveGroupOrder('assignee', ['', 'Zoe'])
  assert.deepEqual(ids(), ['2', '1'])
  await group('custom:57')
  assert.deepEqual(ids(), ['1', '3'])
  await model.saveGroupOrder('custom:57', [])
  assert.deepEqual(ids(), ['4', '2'])
  await group('assignee')
  assert.deepEqual(ids(), ['2', '1'])
  await model.saveGroupOrder('assignee', [])
  assert.deepEqual(ids(), ['3', '4'])
  await group(undefined)
  assert.deepEqual(options(), [])
  assert.equal(model.recorded.filter(call => call.name === 'issues.search').length, 2)
  model.dispose()
})

test('PM Priority sorting across pages reverses only the six active priorities', async () => {
  const items = [
    '09. No action', '04. Normal', '', '12. Development', '07. Deferred', '00. Unclassified', '03. High',
    '11. Localization', '05. Release', '08. FAQ', '02. Urgent', '10. Content', '06. If available', '01. Discussion',
  ].map((displayValue, i) => ({
    ...detail, id: String(i + 1),
    customFields: [{ id: '57', name: 'PM Priority for CC4 & IC8', type: 'enum', displayValue }],
  }))
  const model = createModel({
    'connection.read': () => bound,
    'issues.search': ({ cursor }) => cursor
      ? { items: items.slice(7), next: null }
      : { items: items.slice(0, 7), next: '2' },
    'issues.count': () => items.length,
  }, { surface: 'editor', pageSize: 7 })
  await model.reload()
  const priorities = () => model.state.issues.map(issue => issue.customFields?.[0].displayValue.slice(0, 2))
  const cycle = async () => {
    await model.applyFilters(cycleSort(model.state.filters, 'custom:57'))
    const first = priorities()
    await model.goToPage(2)
    return [...first, ...priorities()]
  }
  const tail = ['01', '00', '08', '10', '11', '12', '09', '']
  assert.deepEqual(await cycle(), ['02', '03', '05', '04', '06', '07', ...tail])
  assert.deepEqual(await cycle(), ['07', '06', '04', '05', '03', '02', ...tail])
  model.dispose()
})

test('clearing an in-flight custom sort leaves the original page intact', async () => {
  let release = () => {}
  const model = createModel({
    'connection.read': () => bound,
    'issues.count': () => 2,
    'issues.search': async ({ cursor }) => {
      if (!cursor) return { items: [detail], next: '2' }
      await new Promise<void>(resolve => { release = resolve })
      return { items: [{ ...detail, id: '99' }], next: null }
    },
  }, { surface: 'editor', pageSize: 1 })
  await model.reload()
  const pending = model.applyFilters(cycleSort(model.state.filters, 'custom:7'))
  assert.equal(model.state.listLoading, true)
  await model.applyFilters(withoutSort(model.state.filters))
  release()
  await pending
  assert.equal(model.state.listLoading, false)
  assert.deepEqual(model.state.issues, [detail])
  assert.equal(model.state.filters.customSortId, undefined)
  model.dispose()
})

test('version columns request full issues only when visible', () => {
  for (const id of ['version', 'targetVersion', 'fixedVersion']) {
    assert.equal(needsFullList({ list: [{ id, visible: true }] }), true)
    assert.equal(needsFullList({ list: [{ id, visible: false }] }), false)
  }
})

test('the default list shows the project PM Priority rather than severity, with saved overrides', () => {
  const custom = [{ id: '57', name: 'PM Priority for CC4 & IC8' }, { id: '58', name: 'PM Priority for CC5' }]
  const visible = fieldOptions('list', custom).filter(field => field.visible).map(field => field.id)
  assert.deepEqual(visible, ['id', 'custom:57', 'status', 'due', 'assignee'])
  const saved = fieldOptions('list', custom, [{ id: 'severity', visible: true }, { id: 'custom:57', visible: false }])
  assert.equal(saved.find(field => field.id === 'severity')?.visible, true)
  assert.equal(saved.find(field => field.id === 'custom:57')?.visible, false)
  assert.equal(fieldOptions('detail', []).find(field => field.id === 'severity')?.visible, true)
})

test('field preferences restore, keep independent order and expose new project fields', async () => {
  const list = [{ id: 'custom:version', visible: true }, { id: 'category', visible: false }]
  const model = createModel({
    'connection.read': () => bound,
    'fields.read': () => ({ list }),
    'fields.save': input => input.layout,
  })
  await model.reload()
  await model.openFields()
  const custom = model.state.fieldCatalog!
  const fields = fieldOptions('list', custom, model.state.fieldLayout.list)
  assert.equal(fields[0].id, 'custom:version')
  assert.equal(fields[1].visible, false)
  assert.equal(fieldOptions('detail', custom).find(field => field.id === 'custom:estimate')?.visible, true)
  await model.saveFields({ list, detail: [{ id: 'priority', visible: false }] })
  assert.equal(model.state.fieldEditor, false)
  assert.deepEqual(model.state.fieldLayout.detail, [{ id: 'priority', visible: false }])
  model.dispose()
})

test('settings save both fields and stay open until the user returns to project search', async () => {
  const model = createModel({
    'connection.read': () => ({ configured: false, url: '' }),
    'connection.save': () => connected,
    'connection.remove': () => ({ configured: false, url: '' }),
  })
  await model.reload()
  assert.equal(model.state.settings, true)
  model.editServer(connected.url)
  model.editToken('test-only-token')
  await model.saveToken()
  assert.equal(model.state.token, '')
  assert.deepEqual(model.recorded.find(({ name }) => name === 'connection.save')?.input, { url: connected.url, token: 'test-only-token' })
  assert.equal(model.state.settings, true)
  await model.toggleSettings()
  assert.deepEqual(model.state.projects, projects.items)
  assert.equal(Boolean(model.state.project), false)
  assert.equal(model.recorded.some(({ name }) => name === 'project.bind'), false)
  await model.bindProject(project)
  assert.equal(model.state.project?.id, project.id)
  assert.equal(model.state.issues[0].id, detail.id)
  await model.toggleSettings()
  await model.disconnect()
  assert.deepEqual(model.state.issues, [])
  assert.equal(model.state.config?.configured, false)
  model.dispose()
})

test('a failed settings save retains edits and localizes the API status', async () => {
  const model = createModel({
    'connection.read': () => ({ configured: false, url: '' }),
    'connection.save': () => { throw Error('API request failed (503).') },
  })
  await model.reload()
  model.editServer('https://mantis.example.test')
  model.editToken('test-only-token')
  await model.saveToken()
  assert.equal(model.state.settings, true)
  assert.equal(model.state.token, 'test-only-token')
  assert.equal(translateError(model.state.problem, localeOf('zh-Hans-CN')), 'API 请求失败（503）。')
  model.editToken('')
  model.dispose()
})

test('incomplete drafts and closing settings never submit the connection', async () => {
  const model = createModel({ 'connection.read': () => bound, 'connection.save': () => bound })
  await model.reload()
  model.toggleSettings()
  model.editServer('https://another.example.test')
  await model.saveToken()
  model.editToken('test-only-draft')
  model.editServer(' ')
  await model.saveToken()
  model.editServer('https://another.example.test')
  await model.toggleSettings()
  assert.equal(model.state.server, bound.url)
  assert.equal(model.state.token, '')
  model.toggleSettings()
  model.editServer('https://another.example.test')
  model.editToken('test-only-draft')
  model.dispose()
  assert.equal(model.state.server, bound.url)
  assert.equal(model.state.token, '')
  assert.equal(model.recorded.some(({ name }) => name === 'connection.save'), false)
})

test('restores the binding and remembers the list while navigating an open issue', async () => {
  const model = createModel({
    'connection.read': () => bound,
    'issues.detail': input => input.id === '44'
      ? { ...detail, id: '44', title: 'Check redirect target', description: 'Child task description', subtasks: 0, parent: { id: '42', title: detail.title } }
      : detail,
  })
  await model.reload()
  assert.equal(model.recorded.some(({ name }) => name === 'projects.list'), false)
  await model.setQuery('login')
  model.toggleSection('New')
  await model.openTask(detail.id)
  assert.equal(model.state.detail?.id, detail.id)
  await model.openTask('44')
  assert.equal(model.state.detail?.parent?.id, detail.id)
  model.back()
  assert.equal(model.state.detail?.id, detail.id)
  assert.equal(model.state.children[0].id, '44')
  model.back()
  assert.equal(model.state.detail, null)
  assert.equal(model.state.query, 'login')
  assert.ok(model.state.collapsedSections.has('New'))
  model.dispose()
})

test('a reopened sidebar restores the current issue and Back loads its issue list', async () => {
  let selected: string | null = null
  const overrides: MockRequests = {
    'connection.read': () => bound,
    'issues.selection.read': () => ({ id: selected }),
    'issues.selection.save': ({ id }) => { selected = id; return { ok: true } },
    'issues.detail': ({ id }) => ({ ...detail, id, subtasks: 0 }),
  }
  const first = createModel(overrides, { surface: 'sidebar' })
  await first.reload()
  assert.equal(first.state.filtersOpen, false)
  assert.ok(first.state.issues.length)
  await first.openTask(detail.id, { fromList: true })
  await first.openTask('44')
  await first.back()
  assert.equal(selected, detail.id)
  first.dispose()

  const reopened = createModel(overrides, { surface: 'sidebar' })
  await reopened.reload()
  assert.equal(reopened.state.detail?.id, detail.id)
  assert.equal(reopened.recorded.some(request => request.name === 'issues.search'), false)
  await reopened.back()
  assert.equal(selected, null)
  assert.equal(reopened.state.detailId, '')
  assert.ok(reopened.state.issues.length)
  reopened.dispose()
})

test('Back cancels a pending sidebar detail and preserves the filtered page and newer selection', async () => {
  let selection = { id: '', revision: '' }
  let finishDetail: ((issue: typeof detail) => void) | undefined
  const model = createModel({
    'connection.read': () => bound,
    'issues.detail': () => new Promise(resolve => { finishDetail = resolve }),
    'issues.selection.save': ({ id, revision, expectedId, expectedRevision }) => {
      if (!expectedId || (selection.id === expectedId && selection.revision === expectedRevision)) {
        selection = { id: id ?? '', revision: revision ?? '' }
      }
      return { ok: true }
    },
  }, { surface: 'sidebar', pageSize: 1 })
  await model.reload()
  await model.setQuery('settings')
  await model.goToPage(2)
  assert.equal(model.state.page, 2)
  const rows = model.state.issues
  const searchRequests = model.recorded.filter(({ name }) => name === 'issues.search').length
  const loading = model.openTask(rows[0].id, { fromList: true })
  assert.ok(finishDetail)
  const newer = { id: rows[0].id, revision: 'newer-editor-selection' }
  selection = newer
  await model.back(true)
  finishDetail(detail)
  await loading

  assert.equal(model.state.detail, null)
  assert.equal(model.state.detailId, '')
  assert.equal(model.state.detailLoading, false)
  assert.equal(model.state.query, 'settings')
  assert.equal(model.state.page, 2)
  assert.equal(model.state.issues, rows)
  assert.equal(model.recorded.filter(({ name }) => name === 'issues.search').length, searchRequests)
  assert.deepEqual(selection, newer)
  model.dispose()
})

test('the sidebar opens connection settings and then the project picker on first run', async () => {
  const model = createModel({
    'connection.read': () => ({ configured: false, url: '' }),
    'connection.save': () => connected,
  }, { surface: 'sidebar' })
  await model.reload()
  assert.equal(model.state.settings, true)
  model.toggleSettings()
  assert.equal(model.state.settings, true)
  model.editServer(connected.url)
  model.editToken('test-only-token')
  await model.saveToken()
  await model.toggleSettings()
  assert.equal(model.state.settings, false)
  assert.equal(model.state.picker, true)
  assert.equal(model.recorded.some(request => request.name === 'projects.list'), true)
  await model.bindProject(project)
  assert.equal(model.state.picker, false)
  assert.ok(model.state.issues.length)
  model.dispose()
})

test('initial sidebar load follows the workspace reached while its connection read is pending', async () => {
  const oldConnection = { ...bound, workspaceId: 'workspace-a' }
  const newConnection = { ...connected, scope: 'repo-b', workspaceId: 'workspace-b' }
  let finishFirstRead: ((connection: typeof oldConnection) => void) | undefined
  const model = createModel({
    'connection.read': () => finishFirstRead ? newConnection : new Promise(resolve => { finishFirstRead = resolve }),
  }, { surface: 'sidebar' })
  const reload = model.reload()
  assert.ok(finishFirstRead)
  model.onWorkspace(newConnection.workspaceId)
  finishFirstRead(oldConnection)
  await reload
  assert.equal(model.state.config?.workspaceId, newConnection.workspaceId)
  assert.equal(model.state.project, null)
  assert.equal(model.state.detailId, '')
  assert.equal(model.recorded.some(request => request.name === 'issues.selection.read'), false)
  model.dispose()
})

test('a sidebar switch clears the previous issue before a slow detail response arrives', async () => {
  let remote = false
  let finish!: (value: typeof detail) => void
  const pending = new Promise<typeof detail>(resolve => { finish = resolve })
  const model = createModel({
    'connection.read': () => remote ? { configured: true, url: bound.url, workspaceId: null, binding: null } : { ...bound, workspaceId: 'ws-a' },
    'issues.selection.read': () => ({ id: null }),
    'issues.detail': () => pending,
  }, { surface: 'sidebar' })
  await model.reload()
  const loading = model.openTask(detail.id)
  remote = true
  await model.onWorkspace('remote::/Users/test/repo')
  assert.equal(model.state.detailId, '')
  assert.equal(model.state.project, null)
  finish(detail)
  await loading
  assert.equal(model.state.detail, null)
  assert.equal(model.state.detailLoading, false)
  remote = false
  await model.onWorkspace('ws-a')
  assert.deepEqual(model.state.project, project)
  model.dispose()
})

test('a mounted sidebar follows the latest editor selection and keeps its stored revision', async () => {
  const workspaceId = 'ws-1'
  const context = { workspaceId, scope: bound.scope, project: project.id }
  let selected: { id: string | null; revision?: string } = { id: null }
  let release: (() => void) | undefined
  const model = createModel({
    'connection.read': () => ({ ...bound, workspaceId }),
    'issues.selection.read': () => selected,
    'fields.read': () => ({ detail: [{ id: 'summary', visible: true }] }),
    'issues.detail': async ({ id }) => {
      if (id === '44') await new Promise<void>(resolve => { release = resolve })
      return { ...detail, id, subtasks: 0 }
    },
  }, { surface: 'sidebar' })
  await model.reload()
  assert.equal(model.state.detailId, '')
  assert.equal(model.recorded.filter(request => request.name === 'fields.read').length, 1)
  selected = { id: '44', revision: 'editor-next' }
  const first = model.followSidebarIssue({ ...context, id: '44' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.ok(release)
  selected = { id: '45', revision: 'editor-latest' }
  await model.followSidebarIssue({ ...context, id: '45' })
  await model.followSidebarIssue({ ...context, id: '46', workspaceId: 'other' })
  release()
  await first
  assert.equal(model.state.detail?.id, '45')
  assert.deepEqual(model.state.fieldLayout.detail, [{ id: 'summary', visible: true }])
  assert.equal(model.recorded.some(({ name }) => name === 'issues.selection.save'), false)
  await model.back(true)
  assert.deepEqual(model.recorded.find(({ name }) => name === 'issues.selection.save')?.input,
    { project: project.id, scope: bound.scope, id: null, expectedId: '45', expectedRevision: 'editor-latest' })
  model.dispose()
})

test('a confirmed issue change reloads the filtered page and detail without resetting the view', async () => {
  let updated = false
  const model = createModel({
    'connection.read': () => bound,
    'issues.detail': () => ({ ...detail, subtasks: 0, status: updated ? 'Resolved' : 'Assigned' }),
    'issues.search': () => ({ items: rows(1, updated ? 3 : 4), next: null }),
  }, { surface: 'editor', pageSize: 2 })
  await model.reload()
  await model.applyFilters({ statusIds: [50], sort: 'id', direction: 'ASC' })
  await model.goToPage(2)
  await model.openTask(detail.id, { fromList: true })
  updated = true
  await model.reloadAfterChange(model.state.detail!)
  assert.equal(model.state.detail?.status, 'Resolved')
  assert.equal(model.state.page, 2)
  assert.equal(model.state.issues.length, 1)
  assert.deepEqual(model.state.filters, { statusIds: [50], sort: 'id', direction: 'ASC' })
  model.dispose()
})

test('retrying the same issue after a failed detail read works without duplicating loaded details', async () => {
  let attempts = 0
  const model = createModel({
    'connection.read': () => bound,
    'issues.detail': () => {
      if (++attempts === 1) throw Error('Read failed')
      return detail
    },
  })
  await model.reload()
  await model.openTask(detail.id, { fromList: true })
  assert.equal(model.state.problem, 'Read failed')
  await model.openTask(detail.id, { fromList: true })
  assert.equal(model.state.detail?.id, detail.id)
  assert.equal(model.state.problem, '')
  await model.openTask(detail.id, { fromList: true })
  assert.equal(attempts, 2)
  model.dispose()
})

test('editor list selections start a new issue history and changing projects clears the original selection', async () => {
  const otherProject = { id: '99', name: 'Other project' }
  const model = createModel({
    'connection.read': () => bound,
    'issues.detail': ({ id }) => ({ ...detail, id, subtasks: 0 }),
    'project.bind': () => otherProject,
  }, { surface: 'editor' })
  await model.reload()
  await model.openTask(detail.id, { fromList: true })
  await model.openTask('44')
  assert.deepEqual(model.state.history.map(entry => entry.detail.id), [detail.id])
  await model.openTask('45', { fromList: true })
  assert.deepEqual(model.state.history, [])
  await model.chooseProject()
  model.closeProjectPicker()
  assert.equal(model.state.picker, false)
  assert.equal(model.state.detail?.id, '45')
  await model.chooseProject()
  await model.bindProject(otherProject)
  assert.equal(model.state.project?.id, otherProject.id)
  assert.equal(model.state.detailId, '')
  assert.equal(model.state.detail, null)
  const cleared = model.recorded.filter(request => request.name === 'issues.selection.save').at(-1)?.input
  assert.ok(cleared && typeof cleared === 'object' && 'expectedRevision' in cleared)
  assert.equal(typeof cleared.expectedRevision, 'string')
  assert.deepEqual(cleared, { project: project.id, scope: bound.scope, id: null, expectedId: '45', expectedRevision: cleared.expectedRevision })
  model.dispose()
})

test('refreshing the split editor reloads its visible list and issue', async () => {
  let refreshed = false
  const model = createModel({
    'connection.read': () => bound,
    'data.refresh': () => { refreshed = true; return { ok: true } },
    'issues.search': () => ({ items: [{ ...detail, title: refreshed ? 'Updated issue' : detail.title }], next: refreshed ? 'new-cursor' : null }),
    'issues.detail': () => ({ ...detail, title: refreshed ? 'Updated issue' : detail.title, subtasks: 0 }),
  }, { surface: 'editor', pageSize: 1 })
  await model.reload()
  await model.openTask(detail.id, { fromList: true })
  await model.refresh({ includeList: true })
  assert.equal(model.state.issues[0].title, 'Updated issue')
  assert.equal(model.state.detail?.title, 'Updated issue')
  assert.equal(model.state.next, 'new-cursor')
  model.dispose()
})

test('an issue resolved while the sidebar was closed returns to the issue list', async () => {
  const model = createModel({
    'connection.read': () => bound,
    'issues.selection.read': () => ({ id: '44' }),
    'issues.detail': () => { throw Error('This issue was resolved or deleted in MantisBT.') },
  }, { surface: 'sidebar' })
  await model.reload()
  assert.equal(model.state.detailId, '')
  assert.ok(model.state.issues.length)
  assert.match(model.state.problem, /resolved or deleted/)
  assert.deepEqual(model.recorded.find(request => request.name === 'issues.selection.save')?.input,
    { project: project.id, scope: bound.scope, id: null, expectedId: '44' })
  model.dispose()
})

test('requests project matches from MantisBT and avoids rebinding the current project', async () => {
  const model = createModel({
    'connection.read': () => bound,
    'projects.list': input => ({ items: [{ id: '99', name: input.query || 'Initial project' }], next: null }),
  })
  await model.reload()
  await model.setQuery('login')
  const issues = model.state.issues
  await model.chooseProject()
  await model.searchProjects('remote match', true)
  assert.equal(model.state.projects[0].name, 'remote match')
  assert.equal(model.state.issues, issues)
  assert.equal(model.state.query, 'login')
  await model.bindProject(project)
  assert.equal(model.state.picker, false)
  assert.equal(model.recorded.some(({ name }) => name === 'project.bind'), false)
  model.dispose()
})

test('project search keeps issue errors and ignores a response after the dropdown closes', async () => {
  const model = createModel({
    'connection.read': () => bound,
    'issues.search': () => { throw Error('Issue list failed') },
    'projects.list': () => { throw Error('Project search failed') },
  })
  await model.reload()
  await model.chooseProject()
  assert.equal(model.state.listProblem, 'Issue list failed')
  assert.equal(model.state.projectProblem, 'Project search failed')
  const pending = model.searchProjects('Studio', true)
  model.closeProjectPicker()
  await pending
  assert.equal(model.state.projectProblem, '')
  assert.equal(model.state.projectLoading, false)
  assert.equal(model.state.listProblem, 'Issue list failed')
  model.dispose()
})

test('default list loads PM Priority and due dates without a manual full-fields toggle', async () => {
  const priority = { id: '57', name: 'PM Priority for CC4 & IC8', type: 'enum', displayValue: '03. High' }
  const model = createModel({
    'connection.read': () => bound,
    'fields.save': ({ layout }) => layout,
    'issues.search': ({ query }) => ({
      items: [{ ...detail, customFields: query.full ? [priority] : [] }], next: null,
    }),
  })
  await model.reload()
  assert.deepEqual(model.state.issues[0].customFields, [priority])
  await model.saveFields({ list: [{ id: 'custom:57', visible: false }, { id: 'due', visible: false }] })
  assert.deepEqual(model.state.issues[0].customFields, [])
  await model.saveFields({})
  assert.deepEqual(model.state.issues[0].customFields, [priority])
  model.dispose()
})

test('filters survive reopening and tab changes, and Reset clears only the current view', async () => {
  const views = new Map<string, { filters: Filters; query: string }>()
  const handlers: MockRequests = {
    'connection.read': () => bound,
    'view.remember': ({ tab, view }) => {
      views.set(tab, view)
      return { ok: true }
    },
    'view.read': ({ tab }) => views.get(tab) ?? null,
  }
  const model = createModel(handlers)
  await model.reload()
  await model.setQuery('login')
  const mine: Filters = { handlerIds: [-1], statusIds: [50], groupBy: 'status', sort: 'id', direction: 'DESC' }
  await model.applyFilters(mine)
  await model.selectTab('all')
  await model.applyFilters({ savedFilterId: '11' })
  model.dispose()
  const reopened = createModel(handlers)
  await reopened.reload()
  assert.deepEqual(reopened.state.filters, mine)
  assert.equal(reopened.state.query, 'login')
  await reopened.clearFilters()
  await reopened.selectTab('all')
  assert.deepEqual(reopened.state.filters, { savedFilterId: '11' })
  await reopened.selectTab('mine')
  assert.equal(reopened.state.query, '')
  assert.deepEqual(reopened.state.filters, { handlerIds: [-1], scope: 'open' })
  reopened.dispose()
})

test('collapsed groups survive reopening and can be expanded independently per tab', async () => {
  const section = 'status:New'
  const views = new Map<string, { filters: Filters; query: string }>()
  const handlers: MockRequests = {
    'connection.read': () => bound,
    'view.remember': ({ tab, view }) => {
      views.set(tab, view)
      return { ok: true }
    },
    'view.read': ({ tab }) => views.get(tab) ?? null,
  }
  const model = createModel(handlers)
  await model.reload()
  await model.applyFilters({ groupBy: 'status' })
  model.toggleSection(section)
  const switching = model.selectTab('all')
  model.toggleSection(section)
  await switching
  assert.equal(model.state.collapsedSections.has(section), false)
  await model.selectTab('mine')
  assert.equal(model.state.collapsedSections.has(section), true)
  model.dispose()

  const reopened = createModel(handlers)
  await reopened.reload()
  assert.equal(reopened.state.collapsedSections.has(section), true)
  reopened.toggleSection(section)
  reopened.dispose()

  const expanded = createModel(handlers)
  await expanded.reload()
  assert.equal(expanded.state.collapsedSections.has(section), false)
  assert.deepEqual(expanded.state.filters, { groupBy: 'status' })
  expanded.dispose()
})

test('Mine and All send server presets and keep the keyword on tab changes', async () => {
  const model = createModel({
    'connection.read': () => bound,
    'fields.read': () => ({ list: [{ id: 'status', visible: true }, { id: 'due', visible: false }] }),
  })
  await model.reload()
  await model.setQuery('login')
  await model.selectTab('all')
  await model.selectTab('mine')
  assert.deepEqual(model.recorded.filter(({ name }) => name === 'issues.search').map(({ input }) => input), [
    { project: project.id, cursor: null, query: { scope: 'open', handlerIds: [-1] } },
    { project: project.id, cursor: null, query: { scope: 'open', handlerIds: [-1], search: 'login' } },
    { project: project.id, cursor: null, query: { scope: 'all', search: 'login' } },
    { project: project.id, cursor: null, query: { scope: 'open', handlerIds: [-1], search: 'login' } },
  ])
  model.dispose()
})

function rows(start: number, length: number) {
  return Array.from({ length }, (_, index) => ({ ...detail, id: String(start + index) }))
}

test('numbered pages reuse batches across jumps, detail navigation and size changes', async () => {
  const model = createModel({
    'connection.read': () => bound,
    'issues.search': ({ cursor }) => {
      if (!cursor) return { items: rows(1, 50), next: '2' }
      if (cursor === '2') return { items: rows(51, 50), next: '3' }
      return { items: rows(101, 3), next: null }
    },
    'issues.count': () => 103,
  })
  await model.reload()
  assert.equal(model.state.pageSize, 50)
  assert.equal(model.state.page, 1)
  assert.equal(model.state.total, 103)
  assert.deepEqual(model.state.issues, rows(1, 50))
  await model.goToPage(3)
  assert.deepEqual(model.state.issues, rows(101, 3))
  assert.equal(model.recorded.filter(({ name }) => name === 'issues.search').length, 2)
  assert.equal(model.state.next, null)
  await model.goToPage(2)
  await model.openTask('52', { fromList: true })
  await model.back()
  assert.equal(model.state.page, 2)
  assert.deepEqual(model.state.issues, rows(51, 50))
  assert.ok(model.state.next)
  await model.setPageSize(25)
  assert.equal(model.state.page, 1)
  assert.deepEqual(model.state.issues, rows(1, 25))
  await model.goToPage(5)
  assert.deepEqual(model.state.issues, rows(101, 3))
  assert.equal(model.recorded.filter(({ name }) => name === 'issues.search').length, 3)
  model.dispose()
})

test('sparse batches fill logical pages and exhaustion overrides a pending count', async () => {
  let release = () => {}
  const model = createModel({
    'connection.read': () => bound,
    'issues.search': ({ cursor }) => {
      if (!cursor) return { items: rows(1, 20), next: '2' }
      if (cursor === '2') return { items: [], next: '3' }
      if (cursor === '3') return { items: rows(19, 34), next: '4' }
      return { items: rows(1, 2), next: null }
    },
    'issues.count': async () => {
      await new Promise<void>(resolve => { release = resolve })
      return 900
    },
  })
  await model.reload()
  assert.deepEqual(model.state.issues, rows(1, 50))
  assert.equal(model.state.counting, true)
  assert.equal(model.state.listLoading, false)
  await model.goToPage(2)
  release()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(model.state.issues, rows(51, 2))
  assert.equal(model.state.total, 52)
  assert.equal(model.state.counting, false)
  assert.equal(model.state.next, null)
  model.dispose()
})

test('a large jump reads only the requested batches and ignores a superseded response', async () => {
  const cursors: (string | null)[] = []
  let release = () => {}
  const model = createModel({
    'connection.read': () => bound,
    'issues.search': async ({ cursor }) => {
      cursors.push(cursor)
      if (cursor === '81' && cursors.length === 3) await new Promise<void>(resolve => { release = resolve })
      const page = Number(cursor ?? 1)
      return { items: rows((page - 1) * 50 + 1, 50), next: page < 100 ? String(page + 1) : null }
    },
    'issues.count': () => 5000,
  }, { surface: 'editor', pageSize: 100 })
  await model.reload()
  const previous = model.goToPage(41)
  await model.goToPage(50)
  release()
  await previous
  assert.equal(model.state.page, 50)
  assert.equal(model.state.next, null)
  assert.deepEqual(model.state.issues, rows(4901, 100))
  await model.goToPage(51)
  assert.equal(model.state.page, 50)
  await model.setPageSize(25)
  await model.goToPage(198)
  assert.deepEqual(model.state.issues, rows(4926, 25))
  assert.deepEqual(cursors, [null, '2', '81', '99', '100'])
  model.dispose()
})

test('count and page retries preserve visible rows and resume a saved filter at the failed cursor', async () => {
  const cursors: (string | null)[] = []
  let counts = 0
  let fail = true
  const model = createModel({
    'connection.read': () => bound,
    'issues.search': ({ cursor, query }) => {
      if (!query.savedFilterId) return { items: [], next: null }
      cursors.push(cursor)
      if (!cursor) return { items: rows(1, 50), next: '2' }
      if (cursor === '2') return { items: [], next: '3' }
      if (cursor === '3' && fail) throw Error('Offline')
      if (cursor === '3') return { items: rows(51, 50), next: '4' }
      return { items: rows(101, 4), next: null }
    },
    'issues.count': () => {
      if (++counts === 1) throw Error('Unavailable')
      return 104
    },
  })
  await model.reload()
  assert.equal(model.state.total, 0)
  assert.equal(counts, 0)
  await model.applyFilters({ savedFilterId: '11' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.ok(model.state.countProblem)
  assert.equal(model.state.total, null)
  assert.ok(model.state.next)
  await model.countMatches()
  assert.equal(model.state.countProblem, '')
  assert.equal(model.state.total, 104)
  await model.goToPage(3)
  assert.ok(model.state.listProblem)
  assert.equal(model.state.listLoading, false)
  assert.equal(model.state.page, 1)
  assert.deepEqual(model.state.issues, rows(1, 50))
  fail = false
  await model.retry()
  assert.equal(model.state.listProblem, '')
  assert.deepEqual(model.state.issues, rows(101, 4))
  assert.deepEqual(cursors, [null, '2', '3', '3', '4'])
  assert.equal(counts, 2)
  model.dispose()
})

test('overlapping distant results fall back to ordered deduplication without refetching the jump', async () => {
  const cursors: (string | null)[] = []
  const model = createModel({
    'connection.read': () => bound,
    'issues.search': ({ cursor }) => {
      cursors.push(cursor)
      if (!cursor) return { items: rows(1, 50), next: '2' }
      if (cursor === '2') return { items: rows(51, 50), next: '3' }
      return { items: [...rows(1, 1), ...rows(101, 2)], next: null }
    },
    'issues.count': () => 103,
  })
  await model.reload()
  await model.goToPage(3)
  assert.equal(model.state.total, 102)
  assert.deepEqual(model.state.issues, rows(101, 2))
  assert.deepEqual(cursors, [null, '3', '2'])
  model.dispose()
})

test('a changed search discards old pages and late errors', async () => {
  let release = () => {}
  const model = createModel({
    'connection.read': () => bound,
    'issues.search': async ({ cursor, query }) => {
      if (cursor || query.search === 'slow') {
        await new Promise<void>(resolve => { release = resolve })
        if (cursor) throw Error('expired')
      }
      return { items: [{ ...detail, title: query.search || 'Mine' }], next: '2' }
    },
  }, { surface: 'editor', pageSize: 1 })
  await model.reload()
  const pages = model.goToPage(2)
  await model.setQuery('new')
  release()
  await pages
  assert.equal(model.state.listProblem, '')
  assert.equal(model.state.page, 1)
  const previous = model.setQuery('slow')
  await model.setQuery('current')
  release()
  await previous
  assert.deepEqual(model.state.issues.map(issue => issue.title), ['current'])
  model.dispose()
})

test('count uses the current query and ignores a late total after the filter changes', async () => {
  let release = () => {}
  const model = createModel({
    'connection.read': () => bound,
    'issues.search': () => ({ items: [detail], next: '2' }),
    'issues.count': async ({ query }) => {
      if (!query.search) await new Promise<void>(resolve => { release = resolve })
      return query.search ? 120 : 350
    },
  }, { surface: 'editor', pageSize: 1 })
  await model.reload()
  assert.equal(model.state.counting, true)
  await model.setQuery('login')
  release()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(model.state.total, 120)
  assert.equal(model.state.counting, false)
  model.dispose()
})

test('a refresh while collapsed lets the next expansion retry a stale catalog request', async () => {
  let calls = 0
  let release = () => {}
  const model = createModel({
    'connection.read': () => bound,
    'issues.catalog': async () => {
      if (++calls === 1) await new Promise<void>(resolve => { release = resolve })
      return catalog
    },
  })
  await model.reload()
  await model.toggleFilters()
  await model.refresh()
  await model.toggleFilters()
  release()
  assert.equal(calls, 2)
  assert.ok(model.state.catalog)
  model.dispose()
})

test('saved filters replace search criteria and keep full list fields across pages', async () => {
  const model = createModel({
    'connection.read': () => bound,
    'fields.read': () => ({ list: [{ id: 'custom:57', visible: true }] }),
    'issues.search': ({ cursor }) => ({ items: [detail], next: cursor ? null : '2' }),
  }, { surface: 'editor', pageSize: 1 })
  await model.reload()
  assert.equal(model.state.filtersOpen, true)
  assert.ok(model.state.catalog)
  await model.toggleFilters()
  assert.equal(model.state.filtersOpen, false)
  await model.toggleFilters()
  assert.equal(model.recorded.filter(({ name }) => name === 'issues.catalog').length, 1)
  await model.setQuery('query')
  await model.applyFilters({ statusIds: [80], handlerIds: [-1, -2], categories: ['Login'], sort: 'priority' })
  await model.applyFilters({ savedFilterId: '12' })
  await model.goToPage(2)
  assert.equal(model.state.query, '')
  assert.deepEqual(model.recorded.filter(({ name }) => name === 'issues.search').slice(-3).map(({ input }) => input), [
    { project: project.id, cursor: null, query: { statusIds: [80], handlerIds: [-1, -2], categories: ['Login'], sort: 'priority', search: 'query', full: true } },
    { project: project.id, cursor: null, query: { savedFilterId: '12', full: true } },
    { project: project.id, cursor: '2', query: { savedFilterId: '12', full: true } },
  ])
  model.dispose()
})

test('a same-project workspace switch keeps an issue that is loading', async () => {
  let answer: (value: typeof detail) => void = () => {}
  const model = createModel({
    'connection.read': () => bound,
    'issues.detail': () => new Promise<typeof detail>(resolve => { answer = resolve }),
  })
  model.onWorkspace('worktree-a')
  await model.reload()
  const opened = model.openTask(detail.id)
  model.onWorkspace('worktree-b')
  answer(detail)
  await opened
  assert.equal(model.state.busy, false)
  assert.equal(model.state.detail?.id, detail.id)
  assert.equal(model.recorded.filter(({ name }) => name === 'issues.detail').length, 1)
  model.dispose()
})

const otherField = { id: '6', values: ['Release'] }
for (const { key, selected, initial, remaining, cleared } of [
  {
    key: 'custom:5', selected: ['Yes', 'No'],
    initial: { customFields: [otherField, { id: '5', values: ['Yes', 'No'] }] },
    remaining: { customFields: [otherField, { id: '5', values: ['No'] }] },
    cleared: { customFields: [otherField] },
  },
  {
    key: 'handlerIds', selected: ['7', '-2'],
    initial: { handlerIds: [7, -2] }, remaining: { handlerIds: [-2] }, cleared: {},
  },
  {
    key: 'statusIds', selected: ['50', '80'],
    initial: { statusIds: [50, 80] }, remaining: { statusIds: [80] }, cleared: { scope: 'all' },
  },
] satisfies { key: string; selected: string[]; initial: Filters; remaining: Filters; cleared: Filters }[]) {
  test(`removing one or all ${key} values preserves other filters and returns to page one`, async () => {
    const model = createModel({ 'connection.read': () => bound }, { surface: 'editor', pageSize: 1 })
    await model.reload()
    const unrelated = { categories: ['Login'] }
    for (const { values, expected } of [
      { values: selected.slice(1), expected: remaining },
      { values: [], expected: cleared },
    ]) {
      await model.applyFilters({ ...unrelated, ...initial })
      await model.goToPage(2)
      assert.equal(model.state.page, 2)
      const field = searchFields(catalog, model.state.filters, label => label).find(field => field.key === key)
      assert.ok(field)
      assert.deepEqual(field.selected, selected)
      await model.applyFilters(field.change(values))
      assert.equal(model.state.page, 1)
      assert.deepEqual(model.state.filters, { ...unrelated, ...expected })
    }
    model.dispose()
  })
}

test('catalog options combine explicit statuses, people, versions and custom fields without a conflicting scope', () => {
  const fields = searchFields(catalog, { scope: 'open' }, key => key)
  const status = fields.find(field => field.key === 'statusIds')
  assert.deepEqual(status?.change(['50', '80']), { statusIds: [50, 80] })
  const people = fields.find(field => field.key === 'handlerIds')
  assert.deepEqual(people?.options.map(option => option.id), ['-1', '-2', '7'])
  assert.deepEqual(people?.change(['-2', '7']), { scope: 'open', handlerIds: [-2, 7] })
  assert.deepEqual(fields.find(field => field.key === 'targetVersions')?.change(['1.2']), { scope: 'open', targetVersions: ['1.2'] })
  assert.deepEqual(fields.find(field => field.key === 'custom:5')?.change(['Yes']), {
    scope: 'open', customFields: [{ id: '5', values: ['Yes'] }],
  })
})

test('hiding built-in filter controls preserves custom controls and active selections', () => {
  const fields = searchFields(catalog, { statusIds: [50], customFields: [{ id: '5', values: ['Yes'] }] }, key => key)
  assert.deepEqual(filterGridFields(fields), fields)
  const visible = filterGridFields(fields, ['statusIds', 'dates'])
  assert.deepEqual(visible.map(field => field.key), fields.map(field => field.key).slice(1))
  assert.deepEqual(visible.find(field => field.key === 'custom:5')?.selected, ['Yes'])
  assert.deepEqual(fields.find(field => field.key === 'statusIds')?.selected, ['50'])
})
