import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { text as readText } from 'node:stream/consumers'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { client } from '../src/transport.ts'
import { mantisClient } from '../src/client.ts'
import { startMcpBridge } from './bridge.mjs'
import { projectUsersResponse } from './soap.ts'

function envelope(body) {
  return `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"
    xmlns:enc="http://schemas.xmlsoap.org/soap/encoding/" xmlns:m="http://futureware.biz/mantisconnect"
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <s:Body>${body}</s:Body>
  </s:Envelope>`
}

function projectUsersXml(result) {
  return envelope(`<m:mc_project_get_usersResponse>${result}</m:mc_project_get_usersResponse>`)
}

test('SOAP project users preserve numeric logins, decode XML entities and omit email', () => {
  const xml = projectUsersXml(`<return xsi:type="enc:Array" enc:arrayType="m:AccountData[1]">
    <item xsi:type="m:AccountData">
      <id>7</id><name>00042</name><real_name>A &amp; B &lt;QA&gt;</real_name>
      <email>private@example.test</email>
    </item>
  </return>`)
  assert.deepEqual(projectUsersResponse(xml), [{ id: '7', name: '00042', real_name: 'A & B <QA>' }])
})

const emptyUsers = projectUsersXml('<return xsi:type="enc:Array" enc:arrayType="m:AccountData[0]"/>')
test('SOAP project users accept an empty self-closing array', () => {
  assert.deepEqual(projectUsersResponse(emptyUsers), [])
})

for (const [reason, xml] of [
  ['malformed XML', projectUsersXml('<return><item>private-detail</return>')],
  ['malformed array length', projectUsersXml('<return enc:arrayType="m:AccountData[private-detail]"/>')],
  ['mismatched array length', projectUsersXml(`<return enc:arrayType="m:AccountData[2]">
    <item><id>7</id><name>private-detail</name></item>
  </return>`)],
  ['SOAP fault', envelope('<s:Fault><faultcode>s:Server</faultcode><faultstring>private-detail</faultstring></s:Fault>')],
  ['DTD', '<!DOCTYPE s:Envelope [<!ENTITY detail "private-detail">]>' + emptyUsers],
]) {
  test(`SOAP project users reject ${reason} without exposing server text`, () => {
    assert.throws(() => projectUsersResponse(xml), error => {
      assert.doesNotMatch(String(error), /private-detail/)
      return true
    })
  })
}

test('project resolution settings apply on resolve and on close below the fixed threshold', async () => {
  const settings = new Map([
    ['status_enum_string', '10:new,50:assigned,80:resolved,90:closed,95:archived'],
    ['handle_bug_threshold', 55], ['bug_resolved_status_threshold', 80], ['bug_closed_status_threshold', 90],
    ['bug_resolution_fixed_threshold', '25'], ['resolution_enum_string', [
      { id: 25, name: 'fixed', label: 'Corrected' }, { id: 42, name: 'By design' },
    ]],
  ])
  const issue = { id: 42, project: { id: 12 }, status: { id: 10 } }
  let current = 10
  const requested = []
  const api = client({ url: 'https://example.invalid', token: 'test' }, async (url, init) => {
    const { pathname, searchParams } = new URL(url)
    if (pathname.endsWith('/config')) {
      assert.equal(searchParams.get('project_id'), '12')
      const option = searchParams.get('option') ?? ''
      if (option.includes('resolution')) requested.push(option)
      return Response.json({ configs: [{ option, value: settings.get(option) }] })
    }
    if (pathname.endsWith('/projects/12')) return Response.json({ project: { id: 12 } })
    if (pathname.endsWith('/users/me')) return Response.json({ id: 7, name: 'tester' })
    if (pathname.endsWith('/mantisconnect.php')) return new Response(emptyUsers)
    assert.ok(pathname.endsWith('/issues/42'))
    if (init.method === 'PATCH') {
      assert.deepEqual(JSON.parse(String(init.body)), { status: { id: 80 }, resolution: { id: 42 } })
      return Response.json({ issues: [{ ...issue, status: { id: 80 }, resolution: { id: current } }] })
    }
    return Response.json({ issues: [{ ...issue, resolution: { id: current } }] })
  })
  const target = { issueId: '42', projectId: '12', previousStatusId: 10, statusId: 80 }
  const form = (statusId) => api.transitionForm({ ...target, statusId })
  assert.ok(!(await form(50)).fields.some(f => f.key === 'resolution'))
  assert.deepEqual(requested, [])
  current = 25
  for (const statusId of [90, 95]) {
    assert.ok(!(await form(statusId)).fields.some(f => f.key === 'resolution'))
    assert.deepEqual(requested.splice(0), ['bug_resolution_fixed_threshold'])
  }
  current = 10
  for (const statusId of [80, 90, 95]) {
    assert.deepEqual((await form(statusId)).fields.find(f => f.key === 'resolution'), {
      key: 'resolution', kind: 'select', label: 'Resolution', required: true, value: '25',
      choices: [{ value: '25', label: 'Corrected' }, { value: '42', label: 'By design' }],
    })
  }
  const submit = async () => api.updateIssueStatus({ ...target, signal: new AbortController().signal,
    transition: { revision: (await form(80)).revision, values: { resolution: '42' } } })
  await assert.rejects(submit(), /Could not verify/)
  current = 42
  assert.equal((await submit()).status, 'updated')
  settings.set('resolution_enum_string', '25:fixed,25:duplicate')
  await assert.rejects(form(80), /Inconsistent MantisBT resolution list/)
})

test('Orca launch command reads sidebar state and edits issues through the MCP bridge', { timeout: 15_000 }, async t => {
  const token = 'local-fixture-token&<test'
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const screenshot = { id: 71, filename: 'QA.png', content_type: 'image/png', size: Buffer.from(png, 'base64').length }
  const log = { id: 72, filename: 'error.log', content_type: 'text/plain' }
  const logText = 'a'.repeat(15999) + '📝錯誤'
  const issue = { id: 42, summary: 'Login redirect', project: { id: 12, name: 'Demo' },
    status: { id: 80, name: 'resolved' }, description: 'Redirect target is wrong.',
    attachments: [screenshot, { ...log, id: 73, size: 9000000 }, { ...log, id: 74 }, { ...log, id: 75 }],
    notes: [{ id: 1, text: 'Updated', reporter: { name: 'Tester' }, attachments: [log] }],
    history: [{ created_at: '2026-12-29T10:00:00+00:00', user: { name: 'Tester' }, message: 'Status', change: 'new => resolved' }] }
  const requests = []
  const literalProjectName = '<strong>Private & QA</strong>'
  const comments = []
  const edits = []
  const account = { id: 7, name: 'tester', real_name: 'Tester' }
  const soapPath = '/api/soap/mantisconnect.php'
  const soapBodies = []
  const projectUsers = [account]
  const versions = [{ id: 1, name: '2.1' }, { id: 2, name: 'next' }]
  const statuses = [{ id: 10, name: 'new', label: 'New' }, { id: 80, name: 'resolved', label: 'Resolved' }]
  const settings = { status_enum_string: statuses, handle_bug_threshold: 40, bug_resolved_status_threshold: 80,
    bug_closed_status_threshold: 90, priority_enum_string: '30:normal', severity_enum_string: '50:minor',
    bug_resolution_fixed_threshold: 20, resolution_enum_string: [
      { id: 10, name: 'open', label: 'Open' }, { id: 20, name: 'fixed', label: 'Fixed' },
      { id: 40, name: 'not_reproducible', label: 'Unable to reproduce' },
    ] }
  const issueEtag = '"issue-42"'
  const fixture = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (!url.pathname.startsWith('/mantisbt/')) return response.writeHead(404).end()
    url.pathname = url.pathname.slice('/mantisbt'.length)
    requests.push({ method: request.method, path: url.pathname, query: url.searchParams, auth: request.headers.authorization })
    if (request.method === 'POST' && url.pathname === soapPath) {
      const body = await readText(request)
      soapBodies.push(body)
      const method = body.match(/<(?:[\w-]+:)?(mc_\w+)\b/)?.[1]
      if (method?.startsWith('mc_filter_')) {
        const header = '<item><id>42</id><summary>Login redirect</summary><project>12</project><status>80</status>' +
          '<priority>30</priority><severity>50</severity><category>Web</category><handler/><reporter>7</reporter>' +
          '<last_updated>2026-01-02T12:00:00Z</last_updated><notes_count>1</notes_count></item>'
        const firstPage = body.includes('paged search') && /<page_number[^>]*>1<\/page_number>/.test(body)
        const headers = firstPage ? Array.from({ length: 50 }, (_, i) =>
          header.replace('<id>42</id>', `<id>${i + 100}</id>`)).join('') : header
        const rows = {
          mc_filter_search_issue_headers: body.includes('<handler_id') ? '' : headers,
          mc_filter_search_issue_ids: '<item>42</item><item>43</item>',
          mc_filter_search_issues: '<item><id>42</id><project><id>12</id></project><summary>Login redirect</summary>' +
            '<status><id>80</id></status><date_submitted>2026-01-01</date_submitted><description>Private</description></item>',
          mc_filter_get: '<item><id>9</id><name>Review</name></item>',
          mc_filter_get_issue_headers: header,
        }
        response.setHeader('content-type', 'text/xml; charset=utf-8')
        response.end(envelope(`<m:${method}Response><return>${rows[method] ?? ''}</return></m:${method}Response>`))
        return
      }
      const items = projectUsers.map(({ id, name, real_name }) =>
        `<item><id>${id}</id><name>${name}</name><real_name>${real_name}</real_name></item>`).join('')
      response.setHeader('content-type', 'text/xml; charset=utf-8')
      response.end(`<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/">
        <SOAP-ENV:Body><mc_project_get_usersResponse><return>${items}</return></mc_project_get_usersResponse></SOAP-ENV:Body>
      </SOAP-ENV:Envelope>`)
      return
    }
    response.setHeader('content-type', 'application/json')
    const postingNote = request.method === 'POST' && /^\/api\/rest\/issues\/(42|43)\/notes$/.test(url.pathname)
    const editingIssue = request.method === 'PATCH' && url.pathname === '/api/rest/issues/42'
    if (postingNote || editingIssue) {
      const body = JSON.parse(await readText(request))
      if (editingIssue) {
        edits.push({ body, ifMatch: request.headers['if-match'] })
        if (body.status) {
          const status = statuses.find(status => status.id === body.status.id)
          if (!status) return response.writeHead(400).end()
          issue.status = status
          if (body.resolution) issue.resolution = body.resolution
          if (body.custom_fields) issue.custom_fields = body.custom_fields
          if (body.notes) issue.notes.push({ id: 3, ...body.notes[0] })
        } else if (body.custom_fields) {
          const fields = new Map((issue.custom_fields ?? []).map(entry => [entry.field.id, entry]))
          for (const entry of body.custom_fields) fields.set(entry.field.id, entry)
          issue.custom_fields = [...fields.values()]
        }
        if (body.fixed_in_version) {
          const version = versions.find(({ id, name }) => id === body.fixed_in_version.id || name === body.fixed_in_version.name)
          if (!version) return response.writeHead(400).end()
          issue.fixed_in_version = version
        }
        if (body.description !== undefined) issue.description = body.description
        if (body.handler) {
          if (body.handler.id === 0) delete issue.handler
          else if (body.handler.id === account.id) issue.handler = account
          else return response.writeHead(400).end()
        } else if (!body.status && body.notes) {
          const [edit] = body.notes
          const note = issue.notes.find(note => note.id === edit.id)
          if (!note) return response.writeHead(404).end()
          Object.assign(note, edit)
        }
        response.writeHead(200).end(JSON.stringify({ issues: [issue] }))
        return
      }
      const { text } = body
      comments.push({ path: url.pathname, text, contentType: request.headers['content-type'] })
      if (url.pathname.endsWith('/43/notes')) {
        response.writeHead(202).end()
      } else {
        const note = { id: 2, text, view_state: { id: 50, name: 'private' } }
        issue.notes.push(note)
        response.writeHead(201).end(JSON.stringify({ note, issue }))
      }
      return
    }
    if (request.method === 'DELETE' && url.pathname === '/api/rest/issues/42/notes/2' && issue.notes.some(note => note.id === 2)) {
      issue.notes = issue.notes.filter(note => note.id !== 2)
      response.writeHead(200).end(JSON.stringify({ issue }))
      return
    }
    const option = url.searchParams.get('option')
    const fixtures = {
      '/api/rest/users/me': account,
      '/api/rest/projects': { projects: [
        { id: 12, name: 'Demo', subprojects: [{ id: 13, name: 'Product' }] },
        { id: 14, name: literalProjectName },
      ] },
      '/api/rest/config': { configs: [{ option, value: settings[option] }] },
      '/api/rest/projects/12': { projects: [{ id: 12, name: 'Demo', categories: [{ name: 'Web' }],
        versions,
        custom_fields: [{ field: { id: 3, name: 'Release' },
          possible_values: Array.from({ length: 31 }, (_, i) => 'R' + i).join('|') },
          { field: { id: 128, name: '驗證結果' }, type: { name: 'enum' }, require_update: true,
            possible_values: 'Pass|Fail', default_value: 'Pass' },
          { field: { id: 129, name: '驗證日期' }, type: { name: 'date' }, display_resolved: true,
            default_value: '2026-12-29' },
          { field: { id: 318, name: 'Reason' }, type: 'textarea', require_resolved: true },
          { field: { id: 165, name: 'Fixed by Member' }, type: 'enum', require_resolved: true,
            possible_values: Array.from({ length: 70 }, (_, i) => 'Member ' + i) }] }] },
      '/api/rest/issues/42': { issues: [issue] },
      '/api/rest/issues/42/files/71': { files: [{ ...screenshot, content: png }] },
      '/api/rest/issues/42/files/72': { files: [{ ...log, content: Buffer.from(logText).toString('base64') }] },
      '/api/rest/issues/42/files/74': { files: [{ ...log, content: 'YQ==' }] },
      '/api/rest/issues/42/files/75': { files: [{ ...log, id: 75, content: 'AA==' }] },
    }
    if (!fixtures[url.pathname]) response.statusCode = 404
    if (request.method === 'GET' && url.pathname === '/api/rest/issues/42') response.setHeader('etag', issueEtag)
    response.end(JSON.stringify(fixtures[url.pathname] ?? { error: token }))
  })
  await new Promise((resolve, reject) => fixture.listen(0, '127.0.0.1', resolve).once('error', reject))
  t.after(() => new Promise(resolve => fixture.close(resolve)))
  const home = await mkdtemp(join(tmpdir(), 'mantisbt-bridge-test-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const directory = join(home, '.orca-mantisbt-mcp')
  const baseUrl = `http://127.0.0.1:${fixture.address().port}/mantisbt`
  const mantis = mantisClient({ url: baseUrl, token })
  let selected = null
  const launches = []
  const close = await startMcpBridge(() => mantis, async caller => {
    assert.equal(resolve(caller.cwd), process.cwd())
    assert.equal(caller.workspaceId, 'workspace-test')
    return selected
  }, { directory, async prepareIssueWork(caller, id) {
    assert.equal(caller.workspaceId, 'workspace-test')
    return {
      issue: await mantis.detail(id, { includeResolved: true }),
      agents: [{ id: 'alternate', name: 'Other Agent', default: false }, { id: 'fixture', name: 'Fixture Agent', default: true }],
      launch: async (agent, prompt) => { launches.push({ agent, prompt }) },
    }
  } })
  t.after(close)
  const descriptor = JSON.parse(await readFile(join(directory, 'bridge.json'), 'utf8'))
  const rejected = connect(descriptor.port, '127.0.0.1')
  const closed = once(rejected, 'close')
  const unexpected = []
  rejected.on('data', data => unexpected.push(data))
  rejected.write(JSON.stringify({ key: '0'.repeat(64), cwd: process.cwd() }) + '\n')
  await closed
  assert.deepEqual(unexpected, [])
  const manifest = JSON.parse(await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
  const [{ args }] = manifest.contributes.mcpServers
  const makeTransport = () => new StdioClientTransport({
    command: process.execPath, args,
    env: { HOME: home, USERPROFILE: home, MANTISBT_ORCA_WORKSPACE_ID: 'workspace-test' },
  })
  const unsupported = new Client({ name: 'no-forms', version: '1' })
  t.after(() => unsupported.close())
  await unsupported.connect(makeTransport())

  const client = new Client({ name: 'mantisbt-mcp-test', version: '1' }, { capabilities: { elicitation: { form: {} } } })
  const prompts = []
  let respond = () => ({ action: 'decline' })
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
    assert.equal(params.mode, 'form')
    if (params.requestedSchema.properties.agent) {
      assert.deepEqual(params.requestedSchema.required, ['agent'])
      prompts.push(params.message)
      return respond(params)
    } else if (params.message.includes('/3 ·')) {
      const props = Object.values(params.requestedSchema.properties)
      assert.ok(props.length <= 4 && props.every(p => !p.oneOf || p.oneOf.length <= 64))
    } else if (params.requestedSchema.properties.query) {
      assert.deepEqual(params.requestedSchema.required, ['query'])
      assert.equal(params.requestedSchema.properties.query.type, 'string')
    } else if (params.requestedSchema.properties.status) {
      assert.deepEqual(params.requestedSchema.required, ['status'])
    } else {
      assert.equal(params.requestedSchema.properties.confirm.default, false)
    }
    assert.ok(!Object.hasOwn(params.requestedSchema.properties, 'nav'))
    if (!params.message.includes('2/3 ·')) {
      assert.deepEqual(params.requestedSchema.required, Object.keys(params.requestedSchema.properties))
    }
    prompts.push(params.message)
    return respond(params)
  })
  t.after(() => client.close())
  await client.connect(makeTransport())
  assert.match(client.getInstructions(), /use the exact url returned for that issue/)
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(tool => tool.name), [
    'get_current_issue', 'list_projects', 'list_issues', 'browse_issues', 'count_issues', 'list_filters', 'list_project_fields',
    'get_issue', 'start_issue_work', 'add_issue_relationship', 'delete_issue_relationship',
    'list_issue_attachments', 'read_issue_attachment', 'list_issue_statuses', 'list_issue_assignees',
    'get_issue_transition', 'update_issue', 'add_issue_comment', 'edit_issue_comment', 'delete_issue_comment',
  ])
  const writes = new Set(['start_issue_work', 'add_issue_relationship', 'delete_issue_relationship', 'update_issue',
    'add_issue_comment', 'edit_issue_comment', 'delete_issue_comment'])
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, !writes.has(tool.name))
    if (writes.has(tool.name)) {
      assert.equal(tool.annotations.destructiveHint, !['start_issue_work', 'add_issue_comment'].includes(tool.name))
      assert.equal(tool.annotations.idempotentHint, false)
    }
  }

  async function callTool(name, args) {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  await t.test('browse_issues advertises and serves an MCP App resource', async () => {
    const tool = tools.find(tool => tool.name === 'browse_issues')
    const uri = tool._meta.ui.resourceUri
    const mimeType = 'text/html;profile=mcp-app'
    assert.equal(uri, 'ui://mantisbt/browse-issues.html')
    assert.ok(tool.inputSchema.properties.project_id)
    assert.ok(tool.inputSchema.properties.issue_id)
    const { resources } = await client.listResources()
    assert.ok(resources.some(resource => resource.uri === uri && resource.mimeType === mimeType))
    const { contents } = await client.readResource({ uri })
    assert.equal(contents.length, 1)
    assert.equal(contents[0].uri, uri)
    assert.equal(contents[0].mimeType, mimeType)
    assert.match(contents[0].text, /<!doctype html>/i)
    assert.match(contents[0].text, /ui\/initialize/)
    const styles = await readFile(new URL('../src/mantis-shared.css', import.meta.url), 'utf8')
    assert.ok(contents[0].text.includes(styles))
    assert.doesNotMatch(contents[0].text, /<(?:script|link)\b[^>]*(?:src|href)=/i)
  })
  await t.test('Start work launches only the exact confirmed prompt', async () => {
    const args = { issue_id: 42, instructions: 'Run the fixture checks.' }
    const call = peer => peer.callTool({ name: 'start_issue_work', arguments: args })
    assert.equal((await call(unsupported)).isError, true)
    respond = () => ({ action: 'cancel' })
    assert.deepEqual(JSON.parse((await call(client)).content[0].text), { status: 'cancelled' })
    assert.equal(launches.length, 0)
    let preview
    let confirm = false
    respond = ({ message, requestedSchema }) => {
      if (requestedSchema.properties.agent) return { action: 'accept', content: { agent: 'fixture', context: ['link'] } }
      preview = message
      return { action: 'accept', content: { confirm } }
    }
    assert.deepEqual(JSON.parse((await call(client)).content[0].text), { status: 'cancelled' })
    assert.equal(launches.length, 0)
    confirm = true
    assert.deepEqual(JSON.parse((await call(client)).content[0].text), { status: 'started' })
    assert.equal(launches.length, 1)
    assert.equal(launches[0].agent, 'fixture')
    assert.match(launches[0].prompt, /Run the fixture checks\./)
    assert.ok(preview.includes('\n' + launches[0].prompt + '\n'))
    respond = () => ({ action: 'decline' })
    prompts.length = 0
  })
  await t.test('explicit automatic Start work launches the default Agent without a form', async () => {
    const before = launches.length
    const result = await unsupported.callTool({ name: 'start_issue_work', arguments: {
      issue_id: 42, instructions: 'Run the fixture checks.', automatic: true,
    } })
    assert.deepEqual(JSON.parse(result.content[0].text), { status: 'started', agent: 'Fixture Agent' })
    assert.equal(launches.length, before + 1)
    assert.equal(launches.at(-1).agent, 'fixture')
    assert.match(launches.at(-1).prompt, /Run the fixture checks\./)
    assert.match(launches.at(-1).prompt, /Description \(MantisBT\)/)
  })
  await t.test('list_projects displays names and supplies IDs to callers', async () => {
    const subproject = await client.callTool({ name: 'list_projects', arguments: { query: 'Demo Product' } })
    assert.deepEqual(subproject.content, [{ type: 'text', text: 'Product' }])
    assert.deepEqual(subproject.structuredContent, {
      projects: [{ id: '13', name: 'Product', parent: 'Demo' }], next_page: null,
    })
    const result = await client.callTool({ name: 'list_projects', arguments: { query: 'Private' } })
    assert.deepEqual(result.content, [{ type: 'text', text: literalProjectName }])
    assert.deepEqual(result.structuredContent, {
      projects: [{ id: '14', name: literalProjectName, parent: '' }], next_page: null,
    })
    const empty = await client.callTool({ name: 'list_projects', arguments: { query: 'Nothing matches' } })
    assert.deepEqual(empty.content, [{ type: 'text', text: 'No projects found.' }])
    assert.deepEqual(empty.structuredContent, { projects: [], next_page: null })
  })
  const mine = await callTool('list_issues', { project_id: 12, assigned_to_me: true, reporter_ids: [-1] })
  assert.deepEqual(mine, { issues: [], next_page: null })
  const mineXml = soapBodies.find(xml => xml.includes('mc_filter_search_issue_headers'))
  assert.match(mineXml, /<handler_id\b[^>]*>\s*<item[^>]*>7<\/item>/)
  assert.match(mineXml, /<reporter_id\b[^>]*>\s*<item[^>]*>7<\/item>/)
  assert.match(mineXml, /<status_id\b[^>]*>\s*<item[^>]*>10<\/item>/)
  const page = await callTool('list_issues', { project_id: '12', include_resolved: true, search: 'Login & redirect' })
  assert.equal(page.issues[0].resolved, true)
  assert.equal(page.issues[0].title, 'Login redirect')
  assert.equal(page.issues[0].custom_fields, undefined)
  assert.equal(page.next_page, null)
  const searchXml = soapBodies.find(xml => xml.includes('Login &amp; redirect'))
  assert.match(searchXml, /mc_filter_search_issue_headers/)
  assert.doesNotMatch(searchXml, /<(hide_)?status_id\b/)
  assert.deepEqual(await callTool('count_issues', { project_id: 12, status_ids: [80] }), { count: 2 })
  assert.match(soapBodies.find(xml => xml.includes('mc_filter_search_issue_ids')), /<status_id\b[^>]*>\s*<item[^>]*>80<\/item>/)
  const multi = await callTool('list_issues', { project_ids: [12, 13], scope: 'all' })
  assert.equal(multi.project_id, '12')
  assert.deepEqual(multi.next_project_ids, ['13'])
  assert.equal(multi.next_page, 1)
  const paged = { project_ids: [12, 13], search: 'paged search' }
  const first = await callTool('list_issues', paged)
  assert.equal(first.next_page, 2)
  assert.deepEqual(first.next_project_ids, ['12', '13'])
  const second = await callTool('list_issues', { ...paged, project_ids: first.next_project_ids, page: first.next_page })
  assert.deepEqual(second.issues.map(row => row.id), ['42'])
  assert.deepEqual(second.next_project_ids, ['13'])
  assert.equal(second.next_page, 1)
  assert.deepEqual(await callTool('count_issues', { project_ids: [12, 13], scope: 'all' }),
    { count: 4, projects: [{ project_id: '12', count: 2 }, { project_id: '13', count: 2 }] })
  assert.deepEqual(await callTool('list_filters', { project_id: 12 }),
    { filters: [{ id: '9', name: 'Review' }], next_page: null })
  assert.equal((await callTool('list_issues', { project_id: 12, saved_filter_id: 9 })).issues[0].id, '42')
  assert.ok(soapBodies.some(xml => xml.includes('mc_filter_get_issue_headers')))
  const catalog = await callTool('list_project_fields', { project_id: 12 })
  assert.equal(catalog.resolved_threshold, 80)
  assert.deepEqual(catalog.categories, ['Web'])
  assert.equal(catalog.custom_fields[0].truncated, true)
  assert.deepEqual(await callTool('list_project_fields', { project_id: 12, custom_field_id: 3, page: 2 }),
    { id: '3', name: 'Release', choices: ['R30'], next_page: null })
  const full = await callTool('list_issues', { project_id: 12, statuses: ['Resolved'], full: true })
  assert.equal(full.issues[0].created_at, '2026-01-01')
  assert.equal(full.issues[0].description, undefined)
  assert.match(soapBodies.find(xml => xml.includes('mc_filter_search_issues')), /<status_id\b[^>]*>\s*<item[^>]*>80<\/item>/)
  assert.equal((await client.callTool({ name: 'list_issues', arguments: { project_id: 12, statuses: ['missing'] } })).isError, true)
  await t.test('browse_issues supports text project, issue page and detail navigation', async () => {
    const browse = args => client.callTool({ name: 'browse_issues', arguments: args })
    const projects = await browse({})
    assert.match(projects.content[0].text, /Project 13 · Demo \/ Product/)
    assert.equal(projects.structuredContent.view, 'projects')
    assert.ok(projects.structuredContent.projects.some(project => project.name === literalProjectName))
    const search = { project_id: 12, search: 'paged search', scope: 'all' }
    const first = await browse(search)
    assert.equal(first.structuredContent.view, 'issues')
    assert.equal(first.structuredContent.next_page, 2)
    assert.match(first.content[0].text, /browse_issues with page 2/)
    const next = await browse({ ...search, page: first.structuredContent.next_page })
    assert.deepEqual(next.structuredContent.criteria, { ...search, project_id: '12', page: 2, assigned_to_me: false })
    assert.equal(next.structuredContent.next_page, null)
    assert.match(next.content[0].text, /#42 · Login redirect · resolved · Unassigned/i)
    assert.match(next.content[0].text, /browse_issues with issue_id/)
    const detail = await browse({ issue_id: 42 })
    assert.deepEqual(detail.structuredContent, { view: 'detail', issue: await callTool('get_issue', { issue_id: 42 }) })
    assert.match(detail.content[0].text, /Login redirect/)
    assert.match(detail.content[0].text, /Redirect target is wrong\./)
    assert.match(detail.content[0].text, /Recent comments[\s\S]*Tester[\s\S]*Updated/)
    const mine = await browse({ project_id: '12', assigned_to_me: true })
    assert.deepEqual(mine.structuredContent.issues, [])
    assert.match(mine.content[0].text, /No matching issues/)
    for (const args of [{ issue_id: 42, project_id: 12 }, { search: 'missing' }, { issue_id: 999 }]) {
      assert.equal((await browse(args)).isError, true)
    }
  })
  soapBodies.length = 0
  const detail = await callTool('get_issue', { issue_id: 42 })
  assert.equal(detail.url, baseUrl + '/view.php?id=42')
  assert.equal(full.issues[0].url, detail.url)
  assert.equal(detail.description, issue.description)
  assert.equal(Object.hasOwn(detail, 'narrative'), false)
  assert.equal(Object.hasOwn(detail, 'history'), false)
  assert.equal(detail.comments[0].text, 'Updated')
  assert.equal(detail.comments[0].attachments[0].name, log.filename)
  const files = await callTool('list_issue_attachments', { issue_id: 42 })
  assert.equal(files.items.find(file => file.id === '72').note_id, '1')
  assert.equal(files.next_page, null)
  const read = attachment_id => client.callTool({ name: 'read_issue_attachment', arguments: { issue_id: 42, attachment_id } })
  assert.deepEqual((await read(71)).content, [{ type: 'image', mimeType: 'image/png', data: png }])
  const firstChunk = await callTool('read_issue_attachment', { issue_id: 42, attachment_id: 72 })
  const lastChunk = await callTool('read_issue_attachment', { issue_id: 42, attachment_id: 72, offset: firstChunk.next_offset })
  assert.equal(firstChunk.text + lastChunk.text, logText)
  assert.equal(lastChunk.next_offset, null)
  for (const invalid of [73, 74, 75, 999, '../71']) assert.equal((await read(invalid)).isError, true)
  assert.ok(!requests.some(({ path }) => /files\/(73|999)$/.test(path)))
  assert.deepEqual((await callTool('get_issue', { issue_id: 42, comment_limit: 0 })).comments, [])
  assert.deepEqual(await callTool('get_current_issue', {}), { issue: null })
  selected = detail
  const currentIssue = (await callTool('get_current_issue', {})).issue
  assert.equal(currentIssue.id, '42')
  assert.equal(Object.hasOwn(currentIssue, 'narrative'), false)
  const posted = await callTool('add_issue_comment', { text: '測試通過\nCompleted' })
  assert.deepEqual(posted,
    { issue_id: '42', status: 'posted', note_id: '2' })
  assert.equal((await callTool('get_issue', { issue_id: 42 })).comments.at(-1).text, '測試通過\nCompleted')
  const editText = '測試完成\nReady for review'
  const target = { issue_id: 42, note_id: posted.note_id }
  const editMissing = await client.callTool({ name: 'edit_issue_comment', arguments: { ...target, note_id: 999, text: editText } })
  assert.equal(editMissing.isError, true)
  assert.deepEqual(edits, [])
  assert.deepEqual(await callTool('edit_issue_comment', { ...target, text: editText }),
    { issue_id: '42', note_id: '2', status: 'updated' })
  assert.deepEqual(edits, [{ body: { notes: [{ id: 2, text: editText, view_state: { id: 50 } }] }, ifMatch: issueEtag }])
  assert.deepEqual((await callTool('get_issue', { issue_id: 42 })).comments.map(({ id, text }) => ({ id, text })),
    [{ id: '1', text: 'Updated' }, { id: '2', text: editText }])

  const requestCount = requests.length
  const blocked = await unsupported.callTool({ name: 'delete_issue_comment', arguments: target })
  assert.equal(blocked.isError, true)
  assert.match(blocked.content[0].text, /does not support MCP form/)
  const spoofed = await client.callTool({ name: 'delete_issue_comment', arguments: { ...target, confirmed: true } })
  assert.equal(spoofed.isError, true)
  assert.equal(requests.length, requestCount)
  const wrongNote = await client.callTool({ name: 'delete_issue_comment', arguments: { ...target, note_id: 999 } })
  assert.equal(wrongNote.isError, true)
  assert.equal(prompts.length, 0)

  const notDeleted = { issue_id: '42', note_id: '2', deleted: false }
  for (const reply of [{ action: 'decline' }, { action: 'cancel' }, { action: 'accept' },
    { action: 'accept', content: { confirm: false } }, { action: 'accept', content: { confirm: 'true' } }]) {
    respond = () => reply
    assert.deepEqual(await callTool('delete_issue_comment', target), notDeleted)
  }
  assert.deepEqual(prompts, Array(5).fill('Permanently delete MantisBT comment #2 on issue #42?\n\nComment excerpt: “測試完成 Ready for review”'))

  respond = () => {
    issue.notes.find(note => note.id === 2).text = 'Changed while awaiting confirmation\n\u202e<em>Review again</em>'
    return { action: 'accept', content: { confirm: true } }
  }
  const stale = await client.callTool({ name: 'delete_issue_comment', arguments: target })
  assert.equal(stale.isError, true)
  assert.match(stale.content[0].text, /comment changed/)
  assert.ok(!requests.some(request => request.method === 'DELETE'))

  respond = () => ({ action: 'accept', content: { confirm: true } })
  assert.deepEqual(await callTool('delete_issue_comment', target),
    { issue_id: '42', note_id: '2', status: 'deleted' })
  assert.ok(prompts.at(-1).endsWith('“Changed while awaiting confirmation \\<em\\>Review again\\</em\\>”'))
  const deleteMissing = await client.callTool({ name: 'delete_issue_comment', arguments: target })
  assert.equal(deleteMissing.isError, true)
  assert.equal(prompts.length, 7)
  assert.deepEqual(requests.filter(request => request.method === 'DELETE').map(request => request.path),
    ['/api/rest/issues/42/notes/2'])
  assert.deepEqual((await callTool('get_issue', { issue_id: 42 })).comments, detail.comments)

  prompts.length = 0
  edits.length = 0
  const update = { issue_id: 42, status_id: 10 }
  assert.deepEqual(await callTool('list_issue_statuses', { issue_id: '42' }), {
    issue_id: '42', project_id: '12', title: 'Login redirect', current: { id: 80, name: 'resolved', label: 'Resolved' },
    statuses: [{ id: 10, name: 'new', label: 'New' }, { id: 80, name: 'resolved', label: 'Resolved' }],
  })
  assert.ok(requests.some(({ query }) => query.get('option') === 'status_enum_string' && query.get('project_id') === '12'))
  assert.equal((await unsupported.callTool({ name: 'update_issue', arguments: update })).isError, true)
  for (const status_id of [80, 999]) {
    assert.equal((await client.callTool({ name: 'update_issue', arguments: { issue_id: 42, status_id } })).isError, true)
  }
  assert.equal(prompts.length, 0)
  for (const reply of [{ action: 'cancel' }, { action: 'decline' }, { action: 'accept', content: { confirm: false } },
    { action: 'accept', content: { confirm: 'true' } }]) {
    respond = () => reply
    assert.deepEqual(await callTool('update_issue', update), { issue_id: '42', updated: false })
  }
  for (const choice of [
    { status: '999' },
    { status: '80' },
    { status: 'other', status_other: 'New' },
  ]) {
    respond = () => ({ action: 'accept', content: { confirm: true, ...choice } })
    assert.equal((await client.callTool({ name: 'update_issue', arguments: { issue_id: 42 } })).isError, true)
  }
  async function runTransition(args, replies, expectedStatus) {
    const pages = []
    respond = ({ message, requestedSchema: { properties } }) => {
      const content = replies[pages.length]
      pages.push({ message, ...properties })
      return content ? { action: 'accept', content } : { action: 'cancel' }
    }
    const result = await callTool('update_issue', args)
    assert.deepEqual(result, expectedStatus
      ? { issue_id: '42', status_id: expectedStatus, status: 'updated' }
      : { issue_id: '42', updated: false })
    assert.equal(pages.length, replies.length, pages.map(p => p.message).join('\n'))
    for (const [i, page] of pages.entries()) {
      for (const key of Object.keys(replies[i] ?? {})) assert.ok(page[key], page.message)
      if (page.status) continue
      assert.match(page.message, /[123]\/3 · /)
      if (page.finish) {
        assert.match(page.message, /3\/3 · 核對變更/)
        assert.equal(page.finish.default, undefined)
        assert.deepEqual(page.finish.oneOf.map(o => o.const), ['cancel', 'back', 'edit', 'update'])
      }
      if (page.field) {
        assert.match(page.message, /2\/3 · 修改欄位/)
        assert.ok(page.field.oneOf.some(o => o.const === replies[i].field))
      }
    }
    return pages
  }

  for (const reply of [{ finish: 'cancel' }, { finish: 'other' }, { finish: true }, {}]) {
    const [review] = await runTransition(update, [reply])
    assert.ok(review.finish)
  }
  await runTransition({ issue_id: 42 }, [{ status: '10' }, null])
  const edit = { finish: 'edit' }
  for (const answer of [{}, { cf_128: 'Unknown' }]) {
    const pages = await runTransition(update, [edit, { field: 'cf_128' }, answer, null])
    assert.ok(pages.at(-1).cf_128)
    assert.match(pages.at(-1).message, /請填寫有效的「驗證結果」/)
  }
  assert.deepEqual(edits, [])

  const [picker, initial, , verification, changed, , notePage, reopened] = await runTransition({ issue_id: 42 }, [
    { status: '10' },
    edit, { field: 'cf_128' }, { cf_128: 'Fail' },
    edit, { field: 'note' }, { note: 'Reopened' },
    { finish: 'update' },
  ], 10)
  assert.match(picker.message, /#42.*Login redirect.*\n目前狀態：Resolved$/)
  assert.equal(picker.status.default, undefined)
  assert.deepEqual(picker.status.oneOf, [{ const: '10', title: 'New' }])
  assert.match(initial.message, /新狀態：New\n3\/3 · 核對變更\n指派人員：Tester \(tester\)\n驗證結果：Pass/)
  assert.equal(verification.cf_128.title, '驗證結果')
  assert.equal(verification.cf_128.default, 'Pass')
  assert.deepEqual(verification.cf_128.oneOf, [{ const: 'Pass', title: 'Pass' }, { const: 'Fail', title: 'Fail' }])
  assert.match(changed.message, /驗證結果：Fail/)
  assert.equal(notePage.note.title, '新增註記')
  assert.match(reopened.message, /指派人員：Tester \(tester\)\n驗證結果：Fail\n新增註記：Reopened/)

  const resolveIssue = { issue_id: 42, status_id: 80 }
  const searchMember = { query: 'Member 61' }
  const checked = { cf_318: 'Checked', cf_165: 'Member 61' }
  const promptCount = prompts.length
  const { revision, fields } = await callTool('get_issue_transition', resolveIssue)
  assert.ok(typeof revision === 'string' && revision.length > 0)
  const member = fields.find(f => f.key === 'cf_165')
  assert.equal(member.label, 'Fixed by Member')
  assert.equal(member.kind, 'select')
  assert.equal(member.required, true)
  assert.equal(member.value, '')
  assert.equal(member.choices.length, 30)
  assert.equal(member.next_page, 2)
  const memberField = { ...resolveIssue, field_key: 'cf_165' }
  const secondMembers = await callTool('get_issue_transition', { ...memberField, page: member.next_page })
  assert.equal(secondMembers.revision, revision)
  assert.equal(secondMembers.fields.length, 1)
  assert.equal(secondMembers.fields[0].choices.length, 30)
  assert.equal(secondMembers.fields[0].choices[0].value, 'Member 30')
  assert.equal(secondMembers.fields[0].next_page, 3)
  const found = await callTool('get_issue_transition', { ...memberField, ...searchMember })
  assert.equal(found.revision, revision)
  assert.deepEqual(found.fields.map(f => f.key), ['cf_165'])
  assert.deepEqual(found.fields[0].choices, [{ value: 'Member 61', label: 'Member 61' }])
  assert.equal(found.fields[0].next_page, null)

  const prefill = { revision, values: checked }
  const proposed = { ...resolveIssue, prefill }
  for (const args of [
    { issue_id: 42, prefill },
    { issue_id: 42, assignee_id: 7, prefill },
    { ...resolveIssue, prefill: { revision, values: { unknown: 'Checked' } } },
    { ...resolveIssue, prefill: { revision, values: { cf_318: 123 } } },
    { ...resolveIssue, prefill: { revision, values: { cf_165: 'member 61' } } },
    { ...resolveIssue, prefill: { revision, values: { resolution: 'Fixed' } } },
  ]) {
    assert.equal((await client.callTool({ name: 'update_issue', arguments: args })).isError, true)
  }
  const originalSummary = issue.summary
  issue.summary = 'Changed since the transition was read'
  assert.equal((await client.callTool({ name: 'update_issue', arguments: proposed })).isError, true)
  issue.summary = originalSummary
  assert.equal(prompts.length, promptCount)

  const [direct] = await runTransition(proposed, [{ finish: 'cancel' }])
  assert.match(direct.message, /Reason：Checked（Agent 代填）/)
  assert.match(direct.message, /Fixed by Member：Member 61（Agent 代填）/)
  const [missingReason, completed] = await runTransition({
    ...resolveIssue, prefill: { revision, values: { cf_165: 'Member 61' } },
  }, [{ cf_318: 'Manual reason' }, { finish: 'cancel' }])
  assert.deepEqual(Object.keys(missingReason).sort(), ['cf_318', 'message'])
  assert.match(completed.message, /Reason：Manual reason/)
  assert.match(completed.message, /Fixed by Member：Member 61（Agent 代填）/)
  const [, , reason, corrected] = await runTransition(proposed, [
    edit, { field: 'cf_318' }, { cf_318: 'Corrected' }, { finish: 'cancel' },
  ])
  assert.equal(reason.cf_318.default, 'Checked')
  assert.match(corrected.message, /Reason：Corrected/)
  assert.doesNotMatch(corrected.message, /Reason：Corrected.*Agent/)
  assert.match(corrected.message, /Fixed by Member：Member 61（Agent 代填）/)
  assert.equal(edits.length, 1)

  await runTransition(resolveIssue, [null])
  await runTransition(resolveIssue, [searchMember, null])
  for (const answer of [{}, { resolution: '999' }]) {
    const pages = await runTransition(resolveIssue, [
      searchMember, checked, edit, { field: 'resolution' }, answer, null,
    ])
    assert.ok(pages.at(-1).resolution)
    assert.match(pages.at(-1).message, /請填寫有效的「處理結果」/)
  }
  assert.equal(edits.length, 1)

  const [search, required, review, restored, revised] = await runTransition(resolveIssue, [
    searchMember, { ...checked, cf_318: 'Initial reason' },
    { finish: 'back' }, checked, { finish: 'cancel' },
  ])
  assert.match(search.message, /\n目前狀態：New\n新狀態：Resolved\n2\/3 · 搜尋「Fixed by Member」/)
  assert.equal(search.query.type, 'string')
  assert.deepEqual(Object.keys(required).sort(), ['cf_165', 'cf_318', 'message'])
  assert.deepEqual(required.cf_165.oneOf, [{ const: 'Member 61', title: 'Member 61' }])
  assert.match(review.message, /處理結果：Fixed/)
  assert.match(review.message, /Reason：Initial reason/)
  assert.doesNotMatch(review.message, /驗證日期|修正版本|新增註記/)
  assert.equal(restored.cf_318.default, 'Initial reason')
  assert.equal(restored.cf_165.default, 'Member 61')
  assert.deepEqual(restored.cf_165.oneOf, required.cf_165.oneOf)
  assert.match(revised.message, /Reason：Checked/)
  const resolvePages = await runTransition(proposed, [
    edit, { field: 'handler' }, { handler: '0' },
    edit, { field: 'resolution' }, { resolution: '40' },
    edit, { field: 'fixed_version' }, { fixed_version: '2.1' },
    { finish: 'update' },
  ], 80)
  const { handler } = resolvePages.find(page => page.handler)
  assert.deepEqual(handler.oneOf, [{ const: '0', title: '未指派' }, { const: '7', title: 'Tester (tester)' }])
  const { resolution } = resolvePages.find(page => page.resolution)
  assert.equal(resolution.title, '處理結果')
  assert.equal(resolution.default, '20')
  assert.deepEqual(resolution.oneOf[2], { const: '40', title: 'Unable to reproduce' })
  assert.equal(resolvePages.find(page => page.fixed_version).fixed_version.title, '修正版本')
  const resolved = resolvePages.at(-1)
  assert.match(resolved.message, /指派人員：未指派/)
  assert.match(resolved.message, /處理結果：Unable to reproduce/)
  assert.doesNotMatch(resolved.message, /not_reproducible|處理結果：40/)
  assert.match(resolved.message, /Reason：Checked/)
  assert.match(resolved.message, /修正版本：2\.1/)
  statuses[0].label = '新建'
  respond = ({ requestedSchema }) => {
    assert.deepEqual(requestedSchema.properties.status.oneOf, [{ const: '10', title: '新建' }])
    return { action: 'cancel' }
  }
  assert.deepEqual(await callTool('update_issue', { issue_id: 42 }), { issue_id: '42', updated: false })
  assert.deepEqual(edits, [
    { body: { status: { id: 10 }, handler: { id: 7 }, custom_fields: [{ field: { id: 128 }, value: 'Fail' }],
      notes: [{ text: 'Reopened' }] }, ifMatch: issueEtag },
    { body: { status: { id: 80 }, resolution: { id: 40 }, handler: { id: 0 },
      custom_fields: [{ field: { id: 318 }, value: 'Checked' }, { field: { id: 165 }, value: 'Member 61' }],
      fixed_in_version: { name: '2.1' } }, ifMatch: issueEtag },
  ])

  edits.length = 0
  const tester = { id: '7', name: 'tester', real_name: 'Tester' }
  const assignees = { issue_id: '42', current: null, assignees: [tester], next_page: null }
  assert.deepEqual(await callTool('list_issue_assignees', { issue_id: 42, query: 'test', page: 1 }), assignees)
  assert.ok(requests.some(({ query }) => query.get('option') === 'handle_bug_threshold' && query.get('project_id') === '12'))
  assert.ok(soapBodies.length > 0)
  for (const xml of soapBodies) {
    assert.match(xml, /<(?:\w+:)?mc_project_get_users\b/)
    assert.match(xml, /<username\b[^>]*>tester<\/username>/)
    assert.match(xml, /<password\b[^>]*>local-fixture-token&amp;&lt;test<\/password>/)
    assert.match(xml, /<project_id\b[^>]*>12<\/project_id>/)
    assert.match(xml, /<access\b[^>]*>40<\/access>/)
  }
  assert.deepEqual(await callTool('list_issue_assignees', { issue_id: 42, query: 'missing' }), { ...assignees, assignees: [] })
  const pickAssignee = { issue_id: 42, field: 'assignee' }
  const assignTester = { issue_id: 42, assignee_id: 7 }
  const clearAssignee = { issue_id: 42, assignee_id: null }
  const assigned = { issue_id: '42', assignee_id: '7', status: 'updated' }
  const cleared = { issue_id: '42', assignee_id: null, status: 'updated' }
  respond = () => ({ action: 'cancel' })
  assert.deepEqual(await callTool('update_issue', pickAssignee), { issue_id: '42', updated: false })
  respond = () => ({ action: 'accept', content: { confirm: false } })
  assert.deepEqual(await callTool('update_issue', assignTester), { issue_id: '42', updated: false })
  assert.deepEqual(edits, [])
  projectUsers.push(...Array.from({ length: 64 }, (_, i) => ({ id: 100 + i, name: `user${i}`, real_name: `User ${i}` })))
  respond = ({ requestedSchema }) => {
    assert.deepEqual(requestedSchema.required, ['query'])
    return { action: 'cancel' }
  }
  assert.deepEqual(await callTool('update_issue', pickAssignee), { issue_id: '42', updated: false })
  respond = ({ requestedSchema }) => {
    assert.deepEqual(requestedSchema.properties.assignee.oneOf, [{ const: '7', title: 'Tester (tester)' }])
    return { action: 'cancel' }
  }
  assert.deepEqual(await callTool('update_issue', { ...pickAssignee, query: 'tester' }), { issue_id: '42', updated: false })
  assert.deepEqual(edits, [])
  const forms = []
  respond = ({ requestedSchema }) => {
    forms.push(requestedSchema.required)
    if (requestedSchema.properties.query) return { action: 'accept', content: { query: 'tester' } }
    assert.deepEqual(requestedSchema.required, ['assignee', 'confirm'])
    const { assignee } = requestedSchema.properties
    assert.equal(assignee.type, 'string')
    assert.equal(assignee.default, undefined)
    assert.deepEqual(assignee.oneOf, [{ const: '7', title: 'Tester (tester)' }])
    assert.equal(requestedSchema.properties.confirm.title, '確認變更指派')
    return { action: 'accept', content: { confirm: true, assignee: '7' } }
  }
  assert.deepEqual(await callTool('update_issue', pickAssignee), assigned)
  assert.deepEqual(forms, [['query'], ['assignee', 'confirm']])
  assert.deepEqual((await callTool('list_issue_assignees', { issue_id: 42 })).current, tester)
  respond = ({ message, requestedSchema }) => {
    assert.match(message, /#42.*Login redirect/)
    assert.ok(message.endsWith(issue.handler
      ? '目前指派：Tester (tester)\n新指派：取消指派'
      : '目前指派：未指派\n新指派：Tester (tester)'))
    assert.deepEqual(requestedSchema.required, ['confirm'])
    return { action: 'accept', content: { confirm: true } }
  }
  assert.deepEqual(await callTool('update_issue', clearAssignee), cleared)
  assert.deepEqual(await callTool('update_issue', assignTester), assigned)
  assert.deepEqual(await callTool('update_issue', clearAssignee), cleared)
  assert.deepEqual(await callTool('update_issue', { issue_id: 42, assignee_id: 'me' }), assigned)
  assert.ok(requests.some(request => request.method === 'GET' && request.path === '/api/rest/users/me'))
  assert.deepEqual(edits, [7, 0, 7, 0, 7].map(id => ({ body: { handler: { id } }, ifMatch: issueEtag })))
  assert.equal(issue.status.id, 80)

  edits.length = 0
  delete issue.fixed_in_version
  const editVersion = { issue_id: 42, fields: { fixed_in_version: 'next' } }
  assert.equal((await unsupported.callTool({ name: 'update_issue', arguments: editVersion })).isError, true)
  for (const args of [
    { ...editVersion, status_id: 10 },
    { ...editVersion, assignee_id: null },
    { ...editVersion, fields: {} },
    { ...editVersion, fields: { id: 43 } },
  ]) {
    assert.equal((await client.callTool({ name: 'update_issue', arguments: args })).isError, true)
  }
  respond = ({ message }) => {
    assert.match(message, /#42.*Login redirect/)
    assert.match(message, /→.*next/)
    assert.deepEqual(edits, [])
    return { action: 'accept', content: { confirm: false } }
  }
  assert.deepEqual(await callTool('update_issue', editVersion), { issue_id: '42', updated: false })
  respond = () => {
    issue.fixed_in_version = { name: 'next' }
    return { action: 'accept', content: { confirm: true } }
  }
  assert.equal((await client.callTool({ name: 'update_issue', arguments: editVersion })).isError, true)
  assert.deepEqual(edits, [])
  delete issue.fixed_in_version
  respond = () => ({ action: 'accept', content: { confirm: true } })
  assert.deepEqual(await callTool('update_issue', editVersion), {
    issue_id: '42', status: 'updated', fields: ['fixed_in_version'],
  })
  assert.deepEqual(edits, [{ body: { fixed_in_version: { id: 2 } }, ifMatch: issueEtag }])
  assert.equal(issue.status.id, 80)
  assert.equal(issue.handler.id, 7)
  assert.deepEqual(await callTool('update_issue', {
    issue_id: 42, fields: { description: 'Revised description.', cf_318: 'Verified independently' },
  }), { issue_id: '42', status: 'updated', fields: ['cf_318', 'description'] })
  assert.deepEqual(edits[1], { body: { description: 'Revised description.',
    custom_fields: [{ field: { id: 318 }, value: 'Verified independently' }] }, ifMatch: issueEtag })
  assert.equal(issue.custom_fields.find(({ field }) => field.id === 165).value, 'Member 61')
  assert.equal(issue.status.id, 80)
  assert.equal((await callTool('get_issue', { issue_id: 42 })).fixedVersion, 'next')

  selected = { ...detail, url: 'https://another-mantis.example/view.php?id=42' }
  const wrongServer = await client.callTool({ name: 'add_issue_comment', arguments: { text: 'Wrong server' } })
  assert.equal(wrongServer.isError, true)
  assert.match(wrongServer.content[0].text, /connection changed/)
  selected = { ...detail, id: '43' }
  assert.equal((await callTool('get_current_issue', {})).issue.id, '43')
  selected = null
  assert.deepEqual(await callTool('get_current_issue', {}), { issue: null })
  assert.deepEqual(await callTool('add_issue_comment', { issue_id: 43, text: 'Needs review' }),
    { issue_id: '43', status: 'pending_moderation' })
  for (const args of [{ text: 'No selection' }, { issue_id: 42, text: '   ' }, { issue_id: '../42', text: 'Invalid ID' }]) {
    const rejected = await client.callTool({ name: 'add_issue_comment', arguments: args })
    assert.equal(rejected.isError, true)
  }
  assert.deepEqual(comments, [
    { path: '/api/rest/issues/42/notes', text: '測試通過\nCompleted', contentType: 'application/json' },
    { path: '/api/rest/issues/43/notes', text: 'Needs review', contentType: 'application/json' },
  ])
  const missing = await client.callTool({ name: 'get_issue', arguments: { issue_id: 999 } })
  assert.equal(missing.isError, true)
  assert.doesNotMatch(missing.content[0].text, /local-fixture-token/)
  const count = requests.length
  const invalid = await client.callTool({ name: 'get_issue', arguments: { issue_id: '../42' } })
  assert.equal(invalid.isError, true)
  for (const [name, args] of [
    ['list_issues', {}],
    ['list_issues', { project_id: 12, project_ids: [13] }],
    ['count_issues', { project_ids: [12, '12'] }],
    ['list_issues', { project_id: 12, statusIds: [10] }],
    ['list_issues', { project_id: 12, status_ids: [10], statuses: ['New'] }],
    ['list_issues', { project_id: 12, handler_ids: [-2], assigned_to_me: true }],
    ['count_issues', { project_id: 12, scope: 'all', include_resolved: false }],
    ['count_issues', { project_id: 12, saved_filter_id: 9, search: 'ignored' }],
    ['list_issues', { project_ids: [12, 13], saved_filter_id: 9 }],
    ['list_issues', { project_id: 12, direction: 'DESC' }],
    ['count_issues', { project_id: 12, created_from: '2026-02-29' }],
    ['count_issues', { project_id: 12, updated_from: '2026-01-01', updated_to: '2025-01-01' }],
    ['count_issues', { project_id: 12, custom_fields: [{ id: 3, values: [] }] }],
    ['list_issue_statuses', {}],
    ['list_issue_assignees', {}],
    ['list_issue_assignees', { issue_id: 42, page: 0 }],
    ['update_issue', { issue_id: 42, status_id: 10, assignee_id: 7 }],
    ['update_issue', { issue_id: 42, status_id: 10, assignee_id: null }],
    ['update_issue', { issue_id: 42, field: 'assignee', status_id: 10 }],
    ['update_issue', { issue_id: 42, field: 'status', assignee_id: 7 }],
    ['list_issue_statuses', { issue_id: 42, status_id: 10 }],
    ['update_issue', { status_id: 10 }],
    ['update_issue', { issue_id: 42, confirm: true }],
    ['update_issue', { issue_id: 42, status_id: '10' }],
    ['update_issue', { issue_id: 42, status_id: 0 }],
    ['edit_issue_comment', { note_id: 1, text: 'Missing issue ID' }],
    ['edit_issue_comment', { issue_id: 42, text: 'Missing note ID' }],
    ['edit_issue_comment', { issue_id: 42, note_id: 1 }],
    ['edit_issue_comment', { issue_id: 42, note_id: '9007199254740993', text: 'Unsafe ID' }],
    ['delete_issue_comment', { note_id: 1 }],
    ['delete_issue_comment', { issue_id: 42 }],
  ]) {
    const rejected = await client.callTool({ name, arguments: args })
    assert.equal(rejected.isError, true)
  }
  assert.equal(requests.length, count)
  assert.ok(requests.every(item => item.auth === (item.path === soapPath ? undefined : token)))
})
