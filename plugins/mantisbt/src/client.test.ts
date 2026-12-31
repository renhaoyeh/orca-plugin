import test from 'node:test'
import assert from 'node:assert/strict'
import { mantisClient } from './client.ts'
import { taskDetails } from './source.ts'
let serial = 0
const config = () => ({ url: `https://mantis-${++serial}.example.test`, token: 'test-only-token' })
const json = (body: unknown) => new Response(JSON.stringify(body))
const row = (id = 42, status = 45, project = 12) => ({ id, summary: `Issue ${id}`, project: { id: project, name: 'Project' }, status: { id: status, name: 'assigned', label: 'Assigned', color: '#c2dfff' }, priority: { id: 50, name: 'high' }, severity: { name: 'major' }, category: { name: 'Login' }, handler: { name: 'demo', real_name: 'Demo User' }, reporter: { name: 'reporter' }, resolution: { name: 'open' }, reproducibility: { name: 'always' }, view_state: { name: 'private' }, tags: [{ name: 'regression' }], custom_fields: [{ field: { id: 7, name: 'Release date' }, value: '1704067200' }] })
const auxiliary = (url: URL) => url.pathname.endsWith('/config') ? { configs: [{ option: 'bug_resolved_status_threshold', value: 50 }] } : { projects: [{ id: 12, name: 'Project', custom_fields: [{ field: { id: 7, name: 'Release date' }, type: { name: 'date' } }] }] }
test('detail retains all relationship types with installation URLs and distinguishes unavailable from empty', async () => {
  const base = config()
  const api = mantisClient({ ...base, url: base.url + '/tracker/api/rest' }, async value => {
    const url = new URL(value)
    const match = /\/issues\/(\d+)$/.exec(url.pathname)
    if (!match) return json(auxiliary(url))
    const id = Number(match[1])
    const relationships = id === 42 ? [
      { id: 5, type: { id: 0, name: 'duplicate-of' }, issue: { id: 41, summary: 'Duplicate' } },
      { id: '6', type: { name: 'custom-type' }, issue: { id: '40' } },
      { id: 7, type: { id: 3, name: 'child-of' }, issue: { id: 39, summary: 'Parent' } },
      { id: 8, type: { id: 2, name: 'parent-of' }, issue: { id: 38, summary: 'Child' } },
    ] : id === 43 ? null : id === 44 ? [] : id === 46 ? 'invalid' : undefined
    return json({ issues: [{ ...row(id), relationships }] })
  })
  const detail = await api.detail('42')
  const target = (id: string, title: string) => ({ id, title, url: base.url + '/tracker/view.php?id=' + id })
  assert.deepEqual(detail.relationships, [
    { id: '5', type: 'duplicate-of', typeId: 0, target: target('41', 'Duplicate') },
    { id: '6', type: 'custom-type', target: target('40', 'Issue #40') },
    { id: '7', type: 'child-of', typeId: 3, target: target('39', 'Parent') },
    { id: '8', type: 'parent-of', typeId: 2, target: target('38', 'Child') },
  ])
  assert.deepEqual(detail.parent, { id: '39', title: 'Parent' })
  assert.equal(detail.subtasks, 1)
  assert.deepEqual((await api.detail('43')).relationships, [])
  assert.deepEqual((await api.detail('44')).relationships, [])
  assert.deepEqual((await api.detail('45')).relationships, [])
  assert.equal(Object.hasOwn(await api.detail('46'), 'relationships'), false)
})
test('project search flattens and deduplicates nested subprojects', async () => {
  let projectReads = 0
  const api = mantisClient(config(), async value => {
    projectReads++
    return json({ projects: [{ id: 12, name: 'Main', subProjects: [{ id: 13, name: 'Child' }] }, { id: 13, name: 'Child' }] })
  })
  assert.equal((await api.projects()).items.length, 2)
  const result = await api.projects(null, 'Main Child')
  assert.equal(result.items[0].id, '13'); assert.equal(result.items[0].workspaceName, 'Main')
  assert.equal(projectReads, 1)
})
test('search rejects invalid projects and cursors before sending a request', async () => {
  let calls = 0
  const api = mantisClient(config(), async () => { calls++; return json({}) })
  await assert.rejects(api.searchIssues('../12', null, {}), /invalid|project/i)
  await assert.rejects(api.searchIssues('12', 'bad', {}), /invalid|cursor|page/i)
  assert.equal(calls, 0)
})
test('issue details retain version names from references and strings', async () => {
  const api = mantisClient(config(), async value => {
    const url = new URL(value)
    if (!url.pathname.endsWith('/issues/42')) return json(auxiliary(url))
    return json({ issues: [{ ...row(), version: { id: 1, name: '1.0' }, target_version: '2.0', fixed_in_version: { version: '1.1' } }] })
  })
  const detail = await api.detail('42')
  assert.equal(detail.version, '1.0')
  assert.equal(detail.targetVersion, '2.0')
  assert.equal(detail.fixedVersion, '1.1')
  assert.deepEqual(detail.narrative, { description: '', steps: '', additionalInformation: '' })
})
test('REST detail history preserves server order and localized changes', async () => {
  const history = [
    { created_at: '2026-12-29T12:00:00Z', user: { name: 'test', real_name: 'Test User' }, field: { label: 'État' }, change: 'Nouveau => Affecté' },
    null,
    { created_at: '2026-12-28T12:00:00Z', user: { name: 'reporter' }, message: 'Ticket créé' },
  ]
  let issueReads = 0
  const api = mantisClient(config(), async value => {
    const url = new URL(value)
    if (!url.pathname.endsWith('/issues/42')) return json(auxiliary(url))
    issueReads++
    return json({ issues: [{ ...row(), history }] })
  })
  const detail = await api.detail('42')
  assert.equal(issueReads, 1)
  assert.deepEqual(detail.history, {
    events: [
      { at: '2026-12-29T12:00:00Z', author: 'Test User', event: 'État', change: 'Nouveau => Affecté' },
      { at: '2026-12-28T12:00:00Z', author: 'reporter', event: 'Ticket créé', change: '' },
    ],
    truncated: false,
  })
})
test('detail history distinguishes omitted and empty lists and bounds the preview', async () => {
  const read = (history: unknown) => taskDetails(config(), '42', null, async value => {
    const url = new URL(value)
    return json(url.pathname.endsWith('/issues/42') ? { issues: [{ ...row(), history }] } : auxiliary(url))
  })
  assert.equal((await read(undefined))?.history, undefined)
  assert.deepEqual((await read([]))?.history, { events: [], truncated: false })
  assert.equal((await read([{ message: 'Localized event', change: 'x'.repeat(500) }]))?.history?.truncated, true)
  const detail = await read(Array.from({ length: 51 }, (_, index) => ({ message: String(index), change: 'x'.repeat(500) })))
  assert.equal(detail?.history?.events.length, 50)
  assert.equal(detail?.history?.events[49]?.event, '49')
  assert.equal(detail?.history?.events[0]?.change, 'x'.repeat(383) + '…')
  assert.equal(detail?.history?.truncated, true)
})
test('detail retains source narrative and custom field order before presentation', async () => {
  const description = 'Literal text\n\nAdditional information:\nPart of the description'
  const api = mantisClient(config(), async value => {
    const url = new URL(value)
    if (!url.pathname.endsWith('/issues/42')) return json(auxiliary(url))
    return json({ issues: [{ ...row(), description, additional_information: 'Actual additional information', custom_fields: [
      { field: { id: 21, name: 'For QA' }, value: '====' },
      ...row().custom_fields,
      { field: { id: 3, name: 'Reference' }, value: '' },
    ] }] })
  })
  const detail = await api.detail('42')
  assert.equal(detail.title, 'Issue 42')
  assert.deepEqual(detail.narrative, { description, steps: '', additionalInformation: 'Actual additional information' })
  assert.equal(detail.description, description + '\n\nAdditional information:\nActual additional information')
  assert.deepEqual(detail.customFields.map(field => field.id), ['21', '7', '3'])
  assert.equal(detail.customFields[0].displayValue, '====')
  assert.equal(detail.customFields[2].displayValue, '')
})
test('long narrative rows are individually bounded and keep later content available', async () => {
  const api = mantisClient(config(), async value => {
    const url = new URL(value)
    if (!url.pathname.endsWith('/issues/42')) return json(auxiliary(url))
    return json({ issues: [{
      ...row(), description: 'D'.repeat(16001), steps_to_reproduce: 'S'.repeat(16002), additional_information: 'A'.repeat(16003),
    }] })
  })
  const detail = await api.detail('42')
  assert.deepEqual(detail.narrative, {
    description: 'D'.repeat(16000), steps: 'S'.repeat(16000), additionalInformation: 'A'.repeat(16000),
  })
  assert.equal(detail.description, 'D'.repeat(16000))
  assert.equal(detail.reproductionSteps.length, 2001)
  assert.equal(detail.truncated, true)
})
test('internal details retain notes, steps, custom fields, sorted comments and parent/child relationships', async () => {
  const api = mantisClient(config(), async value => {
    const url = new URL(value)
    if (!/\/issues\/\d+$/.test(url.pathname)) return json(auxiliary(url))
    const id = Number(url.pathname.split('/').at(-1))
    return json({ issues: [{ ...row(id, id === 45 ? 60 : 45), description: id === 44 ? 'D'.repeat(16001) : 'Description', steps_to_reproduce: 'Open login', additional_information: 'Windows', notes: [{ id: 2, text: 'Later', created_at: '2020-01-02', reporter: { name: 'Reporter' } }, { id: 1, text: 'Earlier', created_at: '2020-01-01' }], relationships: id === 42 ? [{ type: { name: 'child-of' }, issue: { id: 41, summary: 'Parent' } }, { type: { name: 'parent-of' }, issue: { id: 44 } }, { type: { name: 'parent-of' }, issue: { id: 45 } }] : [] }] })
  })
  const detail = await api.detail('42')
  assert.equal(detail.priorityId, 50)
  assert.equal(detail.severity, 'major')
  assert.equal(detail.category, 'Login')
  assert.equal(detail.version, '')
  assert.equal(detail.targetVersion, '')
  assert.equal(detail.fixedVersion, '')
  assert.equal(detail.reporter, 'reporter')
  assert.equal(detail.viewStatus, 'private')
  assert.deepEqual(detail.tags, ['regression'])
  assert.match(detail.customFields[0].displayValue, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(detail.parent!.id, '41'); assert.equal(detail.subtasks, 2)
  assert.match(detail.description, /Steps to reproduce:\nOpen login/)
  assert.match(detail.description, /Additional information:\nWindows/)
  assert.equal(detail.comments[0].text, 'Earlier'); assert.equal(detail.comments[0].at, '2020-01-01')
  assert.deepEqual((await api.subtasks('42')).map(item => item.id), ['44'])
  const longDetail = await api.detail('44')
  assert.equal(longDetail.description.length, 16000)
  assert.equal(longDetail.narrative.description.length, 16000)
  assert.equal(longDetail.narrative.additionalInformation, 'Windows')
  assert.equal(longDetail.reproductionSteps, 'Open login')
  assert.equal((await api.detail('45', { includeResolved: true })).completed, true)
  await assert.rejects(api.detail('45'), /resolved or deleted/)
})
test('deleted issues and unavailable server configuration are reported instead of silently inventing status thresholds', async () => {
  const api = mantisClient(config(), async value => new URL(value).pathname.includes('/issues/') ? new Response('', { status: 404 }) : json({ configs: [] }))
  await assert.rejects(api.detail('42'), /resolved or deleted/)
  const missing = mantisClient(config(), async value => json(new URL(value).pathname.includes('/issues/') ? { issues: [row()] } : { configs: [] }))
  await assert.rejects(missing.detail('42'), /resolved status setting|did not return/)
})
