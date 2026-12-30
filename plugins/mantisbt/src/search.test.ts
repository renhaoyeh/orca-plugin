import assert from 'node:assert/strict'
import test from 'node:test'
import { createSearch } from './search.ts'
import type { Fetch } from './transport.ts'

const connection = { url: 'https://mantis.example.test', token: 'test' }
const settings: Record<string, unknown> = {
  status_enum_string: [{ id: 10, name: 'new', label: 'New' }, { id: 45, name: 'review' }, { id: 50, name: 'verified', label: 'Verified' }, { id: 90, name: 'closed' }],
  status_colors: { verified: '#ffcd85', closed: 'invalid' },
  bug_resolved_status_threshold: '50', handle_bug_threshold: 55,
  priority_enum_string: '10:low,50:high', severity_enum_string: '60:major', resolution_enum_string: '10:open',
}
const project = { id: 12, name: 'Main', categories: [{ name: 'Tools' }], versions: [{ version: 'v1' }],
  custom_fields: [{ field: { id: 7, name: 'Approved' }, possible_values: 'Yes|No', type: { name: 'enum' } },
    { id: 8, name: 'Release', type: 'date' }] }
const header = { id: '1', project: '12', status: '10', handler: '', reporter: '42', summary: 'Login',
  priority: '50', severity: '60', resolution: '10', notes_count: '3', attachments_count: '1', last_updated: '2026-12-29' }

function fixture(rows: NonNullable<Parameters<typeof createSearch>[2]>['rows'] = async () => []) {
  const calls: string[] = []
  const request: Fetch = async url => {
    const { pathname, searchParams } = new URL(url)
    const option = searchParams.get('option')
    calls.push(option || pathname)
    if (option) {
      assert.equal(searchParams.get('project_id'), '12')
      return Response.json({ configs: [{ option, value: settings[option] }] })
    }
    assert.equal(pathname, '/api/rest/projects/12')
    return Response.json({ projects: [{ id: 13 }, project] })
  }
  const api = createSearch(connection, request, {
    rows,
    async users(id, access) {
      calls.push('users-' + access)
      assert.equal(id, '12')
      return [{ id: String(access === 10 ? 42 : 33), name: 'login', real_name: access === 10 ? 'Reporter' : 'Developer' }]
    },
    async filters() { calls.push('filters'); return [{ id: '5', name: 'Backlog' }] },
    async me() { calls.push('me'); return { id: '33', name: 'login' } },
  })
  return { api, calls }
}

test('project catalog shares metadata and uses the correct access for each user list', async () => {
  const { api, calls } = fixture()
  const [catalog, filters] = await Promise.all([api.searchCatalog('12'), api.savedFilters('12'), api.searchCatalog('12')])
  assert.deepEqual(catalog.filters, filters)
  assert.deepEqual(catalog.categories, ['Tools'])
  assert.deepEqual(catalog.versions, ['v1'])
  assert.deepEqual(catalog.customFields[0], { id: '7', name: 'Approved', type: 'enum', choices: ['Yes', 'No'] })
  assert.equal(catalog.users[0].id, '33')
  assert.equal(catalog.users[0].login, 'login')
  assert.equal(catalog.reporters[0].id, '42')
  assert.equal(catalog.resolvedThreshold, 50)
  assert.equal(new Set(calls).size, calls.length)
})

test('Mine resolves self, keeps unassigned and requests all open status IDs with headers', async () => {
  const { api } = fixture(async (project, query, page, _, kind) => {
    assert.equal(project, '12')
    assert.equal(kind, 'headers')
    assert.equal(page, 1)
    assert.deepEqual(query.statusIds, [10, 45])
    assert.deepEqual(query.handlerIds, [33, -2])
    assert.deepEqual(query.reporterIds, [33])
    return [header, header, { ...header, id: '2', project: '13' }]
  })
  const result = await api.searchIssues('12', null, { handlerIds: [-1, -2], reporterIds: [-1, 33] })
  assert.equal(result.items.length, 1)
  const [item] = result.items
  assert.equal(item.status, 'New')
  assert.equal(item.completed, false)
  assert.equal(item.priority, 'high')
  assert.equal(item.severity, 'major')
  assert.equal(item.version, '')
  assert.equal(item.targetVersion, '')
  assert.equal(item.fixedVersion, '')
  assert.equal(item.assignee, '')
  assert.deepEqual(result, JSON.parse(JSON.stringify(result)), 'Orca panel responses must be JSON values')
  assert.equal(item.noteCount, 3)
  assert.equal(item.attachmentCount, 1)
  assert.equal(item.updatedAt, '2026-12-29')
  assert.equal(item.url, 'https://mantis.example.test/view.php?id=1')
})

test('all and explicit statuses preserve verified and closed issues and use the project palette', async () => {
  const sent: (number[] | undefined)[] = []
  const { api, calls } = fixture(async (_, query) => {
    sent.push(query.statusIds)
    return [{ ...header, status: '50' }, { ...header, id: '2', status: '90' }]
  })
  const all = await api.searchIssues('12', null, { scope: 'all' })
  assert.deepEqual(all.items.map(item => item.status), ['Verified', 'closed'])
  assert.deepEqual(all.items.map(item => item.statusColor), ['#ffcd85', ''])
  assert.ok(all.items.every(item => item.completed))
  await api.searchIssues('12', null, { statusIds: [90] })
  await api.searchIssues('12', null, { scope: 'resolved' })
  assert.deepEqual(sent, [undefined, [90], [50, 90]])
  assert.equal(calls.filter(call => call === 'status_colors').length, 1)
})

test('saved filters bypass default scope for full data and count using exact-project headers', async () => {
  const { api } = fixture(async (_, query, page, size, kind) => {
    assert.equal(query.savedFilterId, '5')
    assert.equal(query.statusIds, undefined)
    assert.notEqual(kind, 'ids')
    if (kind === 'headers') return [header, { ...header, id: '2', project: '13' }]
    return [{ ...header, status: { id: '90', name: 'closed' }, project: { id: '12', name: 'Main' },
      handler: { id: '33', real_name: 'Ada' }, date_submitted: '2025-01-02', notes: [{}],
      version: '1.0', target_version: '2.0', fixed_in_version: '1.1',
      custom_fields: [{ field: { id: '7', name: 'Approved' }, value: 'Yes' },
        { field: { id: '8' }, value: String(new Date(2026, 11, 29).getTime() / 1000) }] }]
  })
  const query = { savedFilterId: '5', full: true }
  const { items: [item] } = await api.searchIssues('12', null, query)
  assert.equal(item.assignee, 'Ada')
  assert.equal(item.version, '1.0')
  assert.equal(item.targetVersion, '2.0')
  assert.equal(item.fixedVersion, '1.1')
  assert.equal(item.assigneeId, '33')
  assert.equal(item.completed, true)
  assert.equal(item.createdAt, '2025-01-02')
  assert.equal(item.customFields?.[0].displayValue, 'Yes')
  assert.equal(item.customFields?.[1].displayValue, '2026-12-29')
  assert.equal(item.noteCount, 1)
  assert.equal(await api.countIssues('12', query), 1)
})

test('custom dates use the displayed local calendar day and reject unknown project fields', async () => {
  const { api } = fixture(async (_, query) => {
    assert.deepEqual(query.customFields, [{ id: '8', values: ['5', String(new Date(2026, 10, 27).getTime() / 1000),
      String(new Date(2026, 10, 28).getTime() / 1000 - 1)] }])
    return [{ id: '42' }]
  })
  const count = (id: string, day: string) => api.countIssues('12', { customFields: [{ id, values: [day] }] })
  assert.equal(await count('8', '2026-11-27'), 1)
  await assert.rejects(count('8', '2026-02-30'), /YYYY-MM-DD/)
  await assert.rejects(count('999', '2026-11-27'), /not found/)
  await assert.rejects(api.countIssues('12', { savedFilterId: '9' }), /not found/)
})

test('zero and separator choices match full values without accepting blank or unrelated rows', async () => {
  const { api } = fixture(async (_, query, page, size, kind) => {
    assert.equal(kind, 'full')
    assert.deepEqual(query.customFields, [])
    assert.deepEqual(query.statusIds, [10])
    return ['0', '1', '', '===', '2'].map((value, index) => ({
      ...header, id: String(index + 1), custom_fields: [{ field: { id: '7' }, value }],
    }))
  })
  for (const values of [['0'], ['0', '1'], ['===']]) {
    const query = { statusIds: [10], customFields: [{ id: '7', values }] }
    const result = await api.searchIssues('12', null, query)
    assert.deepEqual(result.items.map(item => item.customFields?.[0].displayValue), values)
    assert.equal(await api.countIssues('12', query), values.length)
  }
})

test('repeated final pages terminate and overlapping IDs appear once', async () => {
  const { api } = fixture(async (_, query, page, size) => {
    assert.ok(page <= 3)
    const offset = page === 1 ? 0 : size - 1
    return Array.from({ length: size }, (_, i) => ({ ...header, id: String(offset + i + 1) }))
  })
  const first = await api.searchIssues('12', null, {})
  assert.equal(first.next, '2')
  const second = await api.searchIssues('12', first.next, {})
  assert.equal(second.items.length, first.items.length - 1)
  assert.equal(second.next, '3')
  assert.deepEqual(await api.searchIssues('12', second.next, {}), { items: [], next: null })
})

test('a page with only subproject rows still advances to the next project match', async () => {
  const { api } = fixture(async (_, query, page, size) => {
    if (page === 1) return Array.from({ length: size }, (_, i) => ({ ...header, project: '13', id: String(i + 2) }))
    return [header]
  })
  const first = await api.searchIssues('12', null, {})
  assert.deepEqual(first, { items: [], next: '2' })
  const second = await api.searchIssues('12', first.next, {})
  assert.deepEqual(second.items.map(item => item.id), ['1'])
  assert.equal(second.next, null)
})

test('counts discard rows explicitly identified as belonging to another project', async () => {
  const { api } = fixture(async () => [header, { ...header, id: '2', project: '13' }])
  assert.equal(await api.countIssues('12', { scope: 'all' }), 1)
})

test('count only requests IDs and ends when the server repeats a full page', async () => {
  let expected = 0
  const { api, calls } = fixture(async (_, query, page, size, kind) => {
    assert.equal(kind, 'ids')
    assert.ok(page <= 2)
    expected = size
    return Array.from({ length: size }, (_, i) => ({ id: String(i + 1) }))
  })
  const count = await api.countIssues('12', { scope: 'all', full: true })
  assert.ok(count > 0)
  assert.equal(count, expected)
  assert.deepEqual(calls, [])
})

test('rejects invalid queries, dates and cursors before network access', async () => {
  const { api, calls } = fixture(async () => assert.fail('unexpected search'))
  for (const input of [{ createdFrom: '2025-02-29' }, { updatedTo: '2024-1-02' }, { createdFrom: '2026-01-02', createdTo: '2026-01-01' },
    { handlerIds: [0] }, { reporterIds: [-2] }, { statusIds: ['10'] }, { savedFilterId: '5', sort: 'id' }, { savedFilterId: '0' },
    { customFields: [{ id: '1', values: [] }] }, { scope: 'invalid' }, { full: 1 }, { extra: 'x' }, null,
    { scope: 'open', statusIds: [90] }, { direction: 'ASC' }]) {
    await assert.rejects(api.searchIssues('12', null, JSON.parse(JSON.stringify(input))), /Invalid|saved filter/i)
  }
  await assert.rejects(api.searchIssues('12', '2.1', {}), /cursor/i)
  await assert.rejects(api.countIssues('../12', {}), /project/i)
  assert.deepEqual(calls, [])
})
