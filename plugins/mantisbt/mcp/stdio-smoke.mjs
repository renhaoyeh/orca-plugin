import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { mantisClient } from '../src/client.ts'
import { startMcpBridge } from './bridge.mjs'

test('Orca launch command reads sidebar state and manages issue status and comments through the MCP bridge', { timeout: 15_000 }, async t => {
  const token = 'local-fixture-token'
  const issue = { id: 42, summary: 'Login redirect', project: { id: 12, name: 'Demo' },
    status: { id: 80, name: 'resolved' }, description: 'Redirect target is wrong.',
    notes: [{ id: 1, text: 'Updated', reporter: { name: 'Tester' } }] }
  const requests = []
  const comments = []
  const edits = []
  const statuses = [{ id: 10, name: 'new', label: 'New' }, { id: 80, name: 'resolved', label: 'Resolved' }]
  const issueEtag = '"issue-42"'
  const fixture = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    requests.push({ method: request.method, path: url.pathname, query: url.searchParams, auth: request.headers.authorization })
    response.setHeader('content-type', 'application/json')
    const postingNote = request.method === 'POST' && /^\/api\/rest\/issues\/(42|43)\/notes$/.test(url.pathname)
    const editingIssue = request.method === 'PATCH' && url.pathname === '/api/rest/issues/42'
    if (postingNote || editingIssue) {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (editingIssue) {
        edits.push({ body, ifMatch: request.headers['if-match'] })
        if (body.status) {
          const status = statuses.find(status => status.id === body.status.id)
          if (!status) return response.writeHead(400).end()
          issue.status = status
        } else {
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
    const fixtures = {
      '/api/rest/projects': { projects: [{ id: 12, name: 'Demo', subprojects: [{ id: 13, name: 'Product' }] }] },
      '/api/rest/config': { configs: [url.searchParams.get('option') === 'status_enum_string'
        ? { option: 'status_enum_string', value: statuses }
        : { option: 'bug_resolved_status_threshold', value: 80 }] },
      '/api/rest/issues': { issues: Array.from({ length: 20 }, (_, i) => ({ ...issue, id: i + 40 })) },
      '/api/rest/issues/42': { issues: [issue] },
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
  const mantis = mantisClient({ url: `http://127.0.0.1:${fixture.address().port}`, token })
  let selected = null
  const close = await startMcpBridge(() => mantis, async caller => {
    assert.equal(resolve(caller.cwd), process.cwd())
    assert.equal(caller.workspaceId, 'workspace-test')
    return selected
  }, directory)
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
    assert.equal(params.requestedSchema.properties.confirm.default, false)
    assert.deepEqual(params.requestedSchema.required, params.requestedSchema.properties.status ? ['status', 'confirm'] : ['confirm'])
    prompts.push(params.message)
    return respond(params)
  })
  t.after(() => client.close())
  await client.connect(makeTransport())
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(tool => tool.name), [
    'get_current_issue', 'list_projects', 'list_issues', 'get_issue', 'list_issue_statuses',
    'update_issue', 'add_issue_comment', 'edit_issue_comment', 'delete_issue_comment',
  ])
  assert.ok(tools.slice(0, 5).every(tool => tool.annotations.readOnlyHint))
  for (const tool of tools.slice(5)) {
    assert.equal(tool.annotations.readOnlyHint, false)
    assert.equal(tool.annotations.destructiveHint, tool.name !== 'add_issue_comment')
    assert.equal(tool.annotations.idempotentHint, false)
  }

  async function callTool(name, args) {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  assert.deepEqual((await callTool('list_projects', { query: 'Demo Product' })).projects,
    [{ id: '13', name: 'Product', parent: 'Demo' }])
  assert.deepEqual(await callTool('list_issues', { project_id: 12, assigned_to_me: true }),
    { issues: [], next_page: 2 })
  const page = await callTool('list_issues', { project_id: '12', page: 2, include_resolved: true })
  assert.equal(page.issues[0].resolved, true)
  assert.equal(requests.find(item => item.query.get('filter_id') === 'assigned').query.get('page'), '1')
  assert.ok(requests.some(item => item.query.get('page') === '2'))
  const detail = await callTool('get_issue', { issue_id: 42 })
  assert.equal(detail.description, issue.description)
  assert.equal(detail.comments[0].text, 'Updated')
  assert.deepEqual((await callTool('get_issue', { issue_id: 42, comment_limit: 0 })).comments, [])
  assert.deepEqual(await callTool('get_current_issue', {}), { issue: null })
  selected = detail
  assert.equal((await callTool('get_current_issue', {})).issue.id, '42')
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
  assert.deepEqual(edits, [])
  respond = ({ message, requestedSchema }) => {
    assert.match(message, /#42.*Login redirect.*\n目前狀態：Resolved$/)
    const { status } = requestedSchema.properties
    assert.equal(status.type, 'string')
    assert.equal(status.default, undefined)
    assert.deepEqual(status.oneOf, [{ const: '10', title: 'New' }])
    assert.deepEqual(Object.keys(requestedSchema.properties).sort(), ['confirm', 'status'])
    assert.deepEqual(requestedSchema.properties.confirm, { type: 'boolean', title: '確認更新狀態', default: false })
    return { action: 'accept', content: { confirm: true, status: '10' } }
  }
  assert.deepEqual(await callTool('update_issue', { issue_id: 42 }), { issue_id: '42', status_id: 10, status: 'updated' })
  respond = ({ message, requestedSchema }) => {
    assert.match(message, /\n目前狀態：New\n新狀態：Resolved$/)
    assert.deepEqual(requestedSchema.required, ['confirm'])
    return { action: 'accept', content: { confirm: true } }
  }
  assert.deepEqual(await callTool('update_issue', { issue_id: 42, status_id: 80 }),
    { issue_id: '42', status_id: 80, status: 'updated' })
  statuses[0].label = '新建'
  respond = ({ requestedSchema }) => {
    assert.deepEqual(requestedSchema.properties.status.oneOf, [{ const: '10', title: '新建' }])
    return { action: 'cancel' }
  }
  assert.deepEqual(await callTool('update_issue', { issue_id: 42 }), { issue_id: '42', updated: false })
  assert.deepEqual(edits, [10, 80].map(id => ({ body: { status: { id } }, ifMatch: issueEtag })))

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
    ['list_issue_statuses', {}],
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
  assert.ok(requests.every(item => item.auth === token))
})
