import assert from 'node:assert/strict'
import test from 'node:test'
import { XMLParser } from 'fast-xml-parser'
import { createSoapSearch } from './search-soap.ts'

const config = { url: 'https://example.test/bugs', token: 'private<&>' }
const endpoint = config.url + '/api/soap/mantisconnect.php'
const parser = new XMLParser({ removeNSPrefix: true, parseTagValue: false, isArray: name => name === 'item' })
function envelope(body) {
  return `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://futureware.biz/mantisconnect"
    xmlns:enc="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>${body}</s:Body></s:Envelope>`
}

function fixture(reply, account = () => Response.json({ id: 7, name: '0007<&' })) {
  const calls = []
  const api = createSoapSearch(config, async (url, init) => {
    calls.push({ url, init })
    if (url === config.url + '/api/rest/users/me') return account()
    const method = init.headers.SOAPAction.split('/').at(-1).replaceAll('"', '')
    if (typeof reply === 'function') return reply(method)
    return new Response(envelope(`<m:${method}Response>${reply}</m:${method}Response>`))
  })
  return { api, calls }
}

test('resolved search sends exact project, all filter fields and escaped credentials', async () => {
  const { api, calls } = fixture('<return enc:arrayType="m:IssueHeaderData[1]"><item><id>9</id><handler/><summary>007 &amp; QA</summary></item></return>')
  const rows = await api.rows('507', {
    search: 'a < b & c', statusIds: [10, 80], handlerIds: [7, -2], reporterIds: [8], categories: ['A&B'],
    severityIds: [40], priorityIds: [50], resolutionIds: [20], versions: ['1.0'], targetVersions: ['2'], fixedVersions: ['3'],
    createdFrom: '2023-01-02', createdTo: '2024-03-04', updatedFrom: '2025-05-06', updatedTo: '2026-07-08',
    sort: 'last_updated', direction: 'DESC', customFields: [{ id: '123', values: ['1. Yes', '<no>'] }, { id: '4', values: ['x'] }],
  }, 2, 50, 'headers')
  assert.deepEqual(rows, [{ id: '9', handler: '', summary: '007 & QA' }])
  const { url, init } = calls[1]
  assert.equal(url, endpoint)
  assert.equal(init.method, 'POST')
  assert.equal(init.headers.SOAPAction, `"${endpoint}/mc_filter_search_issue_headers"`)
  assert.equal(init.headers.Authorization, undefined)
  assert.ok(calls.every(call => call.init.redirect === 'manual' && call.init.signal))
  assert.deepEqual(parser.parse(init.body, true).Envelope.Body.mc_filter_search_issue_headers, {
    username: '0007<&', password: config.token, page_number: '2', per_page: '50',
    filter: {
      project_id: { item: ['507'] }, search: 'a < b & c', status_id: { item: ['10', '80'] },
      handler_id: { item: ['7', '-2'] }, reporter_id: { item: ['8'] }, category: { item: ['A&B'] },
      severity_id: { item: ['40'] }, priority_id: { item: ['50'] }, resolution_id: { item: ['20'] },
      product_version: { item: ['1.0'] }, target_version: { item: ['2'] }, fixed_in_version: { item: ['3'] },
      start_year: '2023', start_month: '1', start_day: '2', end_year: '2024', end_month: '3', end_day: '4',
      last_update_start_year: '2025', last_update_start_month: '5', last_update_start_day: '6',
      last_update_end_year: '2026', last_update_end_month: '7', last_update_end_day: '8',
      sort: 'last_updated', sort_direction: 'DESC',
      custom_fields: { item: [{ field: { id: '123' }, value: { item: ['1. Yes', '<no>'] } }, { field: { id: '4' }, value: { item: ['x'] } }] },
    },
  })
})

test('all issues omits status and hide_status, ids become records', async () => {
  const { api, calls } = fixture('<return enc:arrayType="xsd:integer[2]"><item>1</item><item>2</item></return>')
  assert.deepEqual(await api.rows('4', { scope: 'all' }, 1, 2, 'ids'), [{ id: '1' }, { id: '2' }])
  assert.deepEqual(parser.parse(calls[1].init.body, true).Envelope.Body.mc_filter_search_issue_ids.filter, { project_id: { item: ['4'] } })
})

test('full issues unwrap nested lists and preserve scalar text', async () => {
  const { api, calls } = fixture(`<return enc:arrayType="m:IssueData[1]"><item>
    <id>5</id><project><id>7</id></project><notes enc:arrayType="m:NoteData[1]">
    <item><text>  001&#13;&#10;  </text><attachments enc:arrayType="m:AttachmentData[0]"/></item></notes>
    <tags><item><name>one</name></item><item><name>two</name></item></tags></item></return>`)
  assert.deepEqual(await api.rows('7', {}, 1, 5, 'full'), [{
    id: '5', project: { id: '7' }, notes: [{ text: '  001\r\n  ', attachments: [] }], tags: [{ name: 'one' }, { name: 'two' }],
  }])
  assert.match(calls[1].init.body, /mc_filter_search_issues/)
})

test('saved filters list and execute by id, using headers for counts', async () => {
  const { api, calls } = fixture('<return><item><id>9</id><name>A</name><url>extra</url></item></return>')
  assert.deepEqual(await api.filters('7'), [{ id: '9', name: 'A' }])
  assert.equal(parser.parse(calls[1].init.body).Envelope.Body.mc_filter_get.project_id, '7')
  for (const kind of ['headers', 'full', 'ids']) {
    const rows = await api.rows('7', { savedFilterId: '4' }, 1, 20, kind)
    if (kind === 'ids') assert.deepEqual(rows, [{ id: '9' }])
    const method = kind === 'full' ? 'mc_filter_get_issues' : 'mc_filter_get_issue_headers'
    assert.deepEqual(parser.parse(calls.at(-1).init.body).Envelope.Body[method], {
      username: '0007<&', password: config.token, project_id: '7', filter_id: '4', page_number: '1', per_page: '20',
    })
  }
})

test('project users omit email and share one account lookup per connection, retrying errors', async () => {
  let attempts = 0
  const { api, calls } = fixture('<return enc:arrayType="m:AccountData[1]"><item><id>1</id><name>A</name><email>private</email></item></return>',
    () => ++attempts === 1 ? new Response('private', { status: 500 }) : Response.json({ id: 2, name: 'B' }))
  await assert.rejects(api.me())
  const [users, me] = await Promise.all([api.users('7', 40), api.me()])
  assert.deepEqual(users, [{ id: '1', name: 'A', real_name: '' }])
  assert.deepEqual(me, { id: '2', name: 'B' })
  assert.equal(parser.parse(calls.at(-1).init.body).Envelope.Body.mc_project_get_users.access, '40')
  await api.me()
  assert.equal(attempts, 2)
  assert.deepEqual(await fixture('').api.me(), { id: '7', name: '0007<&' })
})

test('empty arrays succeed, malformed responses and faults fail without leaking content', async () => {
  assert.deepEqual(await fixture('<return enc:arrayType="m:IssueData[0]"/>').api.rows('7', {}, 1, 10, 'full'), [])
  for (const reply of [
    '<return><item>private</return>', '<return enc:arrayType="m:IssueData[1]"/>',
    '<return><item><id>1</id><notes enc:arrayType="m:NoteData[2]"><item>private</item></notes></item></return>',
    '<return enc:arrayType="m:IssueData[private]"/>', '<return><item><id>private</id></item></return>',
    () => new Response(envelope('<s:Fault><faultstring>private</faultstring></s:Fault>')),
    () => new Response('<!DOCTYPE private>' + envelope('<mc_filter_search_issuesResponse><return/></mc_filter_search_issuesResponse>')),
    () => new Response('private', { status: 302 }), () => { throw Error('private') },
    () => new Response(envelope('<mc_filter_search_issuesResponse><return/></mc_filter_search_issuesResponse>'), { headers: { 'Content-Length': '1' } }),
    () => new Response(new ReadableStream({ pull(controller) { controller.error(Error('private')) } })),
  ]) {
    await assert.rejects(fixture(reply).api.rows('7', {}, 1, 10, 'full'), error => !String(error).includes('private'))
  }
})

test('stops reading oversized responses even without a declared length', async () => {
  let cancelled = false
  const chunk = new Uint8Array(1024 * 1024).fill(32)
  let remaining = 35
  const { api } = fixture(() => new Response(new ReadableStream({
    pull(controller) {
      if (remaining-- > 0) controller.enqueue(chunk)
      else controller.close()
    },
    cancel() { cancelled = true },
  })))
  await assert.rejects(api.filters('7'), /exceeded/)
  assert.equal(cancelled, true)
})

test('illegal XML characters cannot be sent in a query', async () => {
  const { api, calls } = fixture('<return/>')
  await assert.rejects(api.rows('7', { search: 'a\u0001b' }, 1, 10, 'full'))
  assert.ok(calls.every(call => call.init.method === 'GET'))
})
