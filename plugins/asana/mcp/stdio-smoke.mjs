import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { startMcpBridge } from './bridge.mjs'
import { asanaClient } from '../src/client.ts'

test('stdio MCP supports task writes and bounded task history', { timeout: 15000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'asana-bridge-test-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const directory = join(home, '.orca-asana-mcp')
  const task = {
    id: '42', title: 'Fixture task', description: 'Notes', url: 'https://app.asana.com/0/1/42',
    comments: Array.from({ length: 35 }, (_, index) => ({ id: String(index + 1), author: 'Tester', at: new Date(Date.UTC(2026, 0, index + 1)).toISOString(), text: index === 34 ? 'C'.repeat(1001) : `Comment ${index + 1}` })),
    activities: Array.from({ length: 15 }, (_, index) => ({
      id: `activity-${index + 1}`, subtype: index === 7 ? 'section_changed' : 'due_date_changed', author: 'Actor',
      at: new Date(Date.UTC(2026, 1, index + 1)).toISOString(), text: index === 7 ? '' : index === 14 ? 'A'.repeat(1001) : `Activity ${index + 1}`,
      fallback: index === 7 ? 'Section Changed' : 'Due Date Changed',
    })),
    commentsError: 'Some comments failed.', activitiesError: 'Some activities failed.', truncated: true,
  }
  let selected = task
  const largeGid = '9007199254740993'
  const writes = []
  const fixtureClient = asanaClient({ token: 'fixture-only' }, async (value, init) => {
    const url = new URL(value)
    const query = url.searchParams
    if (init.method !== 'GET') {
      assert.equal(url.origin, 'https://app.asana.com')
      assert.equal(init.redirect, 'manual')
      assert.equal(init.headers['Content-Type'], 'application/json')
      assert.equal(init.headers.Authorization, 'Bearer fixture-only')
      writes.push([init.method, url.pathname, JSON.parse(init.body)])
      return Response.json({ data: { gid: init.method === 'PUT' ? largeGid : '77' } })
    }
    switch (url.pathname) {
      case '/api/1.0/users/me':
        return Response.json({ data: { workspaces: [{ gid: '9' }, { gid: '8' }] } })
      case '/api/1.0/projects':
        if (query.get('workspace') === '9') return Response.json({ data: [{ gid: '13', name: 'Other workspace' }] })
        assert.equal(query.get('workspace'), '8')
        if (query.get('offset') === 'projects+next') {
          return Response.json({ data: [{ gid: '12', name: 'Design', workspace: { gid: '8', name: 'Studio' } }] })
        }
        return Response.json({ data: [{ gid: '11', name: 'QA' }], next_page: { offset: 'projects+next' } })
      case '/api/1.0/projects/12/tasks':
        assert.equal(query.get('completed_since'), 'now')
        assert.equal(query.get('limit'), '30')
        assert.match(query.get('opt_fields'), /(?:^|,)created_at(?:,|$)/)
        return Response.json({ data: [{ gid: '42', name: 'Open', created_at: '2026-03-04T05:06:07.000Z', memberships: [{ project: { gid: '12' }, section: { name: 'Review' } }] }] })
      case '/api/1.0/projects/12':
        return Response.json({ data: { workspace: { gid: '8' } } })
      case '/api/1.0/tasks':
        assert.equal(query.has('project'), false)
        assert.equal(query.get('assignee'), 'me')
        if (query.get('completed_since') === 'now') {
          if (query.get('workspace') === '9') return Response.json({ data: [] })
          assert.equal(query.get('workspace'), '8')
          return Response.json({ data: [{ gid: '55', name: 'Unfiled', created_at: '2026-03-05T06:07:08.000Z' }] })
        }
        assert.equal(query.get('workspace'), '8')
        assert.equal(query.has('completed_since'), false)
        assert.match(query.get('opt_fields'), /(?:^|,)created_at(?:,|$)/)
        if (!query.has('offset')) return Response.json({ data: [{ gid: '55', name: 'Unfiled', created_at: '2026-03-05T06:07:08.000Z' }], next_page: { offset: 'tasks+next' } })
        assert.equal(query.get('offset'), 'tasks+next')
        return Response.json({ data: [{ gid: largeGid, name: 'Done', completed: true, created_at: '2026-03-06T07:08:09.000Z',
          memberships: [{ project: { gid: '12', name: 'Design' } }] }] })
      case `/api/1.0/tasks/${largeGid}`:
        return Response.json({ data: { gid: largeGid, name: 'Done', notes: 'Finished work', completed: true, due_on: '2026-12-05' } })
      case `/api/1.0/tasks/${largeGid}/stories`:
        assert.doesNotMatch(query.get('opt_fields'), /photo/)
        return Response.json({ data: [{ gid: '54', resource_subtype: 'comment_added', text: 'Ready' }] })
      default: assert.fail(`Unexpected request ${url.pathname}`)
    }
  })
  const close = await startMcpBridge(async (caller, request) => {
    assert.equal(caller.workspaceId, 'workspace-test')
    switch (request.method) {
      case 'add_comment':
      case 'create_subtask':
      case 'update_task': return fixtureClient.write(request)
      case 'delete_task':
      case 'delete_comment':
        assert.ok(request.signal instanceof AbortSignal)
        return {
          deleted: await request.confirm('Confirm ' + request.method, request.signal),
          gid: request.input.story_gid ?? request.input.task_gid,
        }
      case 'current': return selected
      case 'projects': return fixtureClient.browseProjects(request.input)
      case 'tasks': return fixtureClient.browseTasks(request.input)
      case 'detail': return fixtureClient.detail(request.input.task_gid, null, { includeImages: false })
      default: assert.fail(`Unexpected method ${request.method}`)
    }
  }, directory)
  t.after(close)
  const manifest = JSON.parse(await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
  const [{ args }] = manifest.contributes.mcpServers
  const makeTransport = () => new StdioClientTransport({ command: process.execPath, args, env: { HOME: home, USERPROFILE: home, ASANA_ORCA_WORKSPACE_ID: 'workspace-test' } })
  const unsupported = new Client({ name: 'no-forms', version: '1' })
  t.after(() => unsupported.close())
  await unsupported.connect(makeTransport())
  const blocked = await unsupported.callTool({ name: 'delete_task', arguments: { task_gid: '42' } })
  assert.equal(blocked.isError, true)
  assert.match(blocked.content[0].text, /does not support MCP form/)
  const client = new Client({ name: 'asana-mcp-test', version: '1' }, { capabilities: { elicitation: { form: {} } } })
  const prompts = []
  let reply = { action: 'decline' }
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
    assert.equal(params.mode, 'form')
    assert.equal(params.requestedSchema.properties.confirm.title, params.message.startsWith('Asana ') ? '確認測試（不會刪除）' : '確認刪除')
    assert.equal(params.requestedSchema.properties.confirm.default, false)
    assert.deepEqual(params.requestedSchema.required, ['confirm'])
    prompts.push(params.message)
    return reply
  })
  t.after(() => client.close())
  await client.connect(makeTransport())
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(tool => tool.name), ['get_current_task', 'list_projects', 'list_tasks', 'get_task', 'add_comment', 'create_subtask', 'update_task', 'delete_task', 'delete_comment'])
  assert.ok(tools.slice(4).every(tool => tool.annotations.readOnlyHint === false))
  assert.ok(tools.slice(0, 4).every(tool => tool.annotations.readOnlyHint && !tool.annotations.destructiveHint))
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  assert.ok(tools.slice(-2).every(tool => tool.annotations.destructiveHint))
  assert.deepEqual(await call('delete_task', { task_gid: '42' }), { deleted: false, gid: '42' })
  reply = { action: 'cancel' }
  assert.deepEqual(await call('delete_comment', { task_gid: '42', story_gid: '55' }), { deleted: false, gid: '55' })
  assert.deepEqual(prompts, ['Confirm delete_task', 'Confirm delete_comment'])
  for (const content of [undefined, { confirm: false }, { confirm: 'true' }, { confirm: true }]) {
    reply = { action: 'accept', content }
    assert.deepEqual(await call('delete_task', { task_gid: '42' }), { deleted: content?.confirm === true, gid: '42' })
  }
  assert.deepEqual(await call('delete_comment', { task_gid: '42', story_gid: '55' }), { deleted: true, gid: '55' })
  for (const name of ['delete_task', 'delete_comment']) {
    const args = { task_gid: '42', confirmed: true, ...(name === 'delete_comment' && { story_gid: '55' }) }
    assert.equal((await client.callTool({ name, arguments: args })).isError, true)
  }
  assert.equal(prompts.length, 7)
  assert.deepEqual(await call('delete_task', { task_gid: '1', dry_run: true }), { dry_run: true, confirmed: true, deleted: false })
  reply = { action: 'cancel' }
  assert.deepEqual(await call('delete_comment', { task_gid: '1', story_gid: '2', dry_run: true }), { dry_run: true, confirmed: false, deleted: false })
  assert.match(prompts[7], /任務刪除確認測試/)
  assert.match(prompts[8], /留言刪除確認測試/)
  const text = '  Ready\nSecond line  '
  const fields = { name: 'QA', notes: 'Test it', assignee: 'me', due_on: '2027-01-01' }
  assert.deepEqual(await call('add_comment', { task_gid: largeGid, text }), { gid: '77' })
  assert.deepEqual(await call('create_subtask', { task_gid: largeGid, ...fields }), { gid: '77' })
  assert.deepEqual(await call('update_task', { task_gid: largeGid, due_on: null }), { gid: largeGid })
  for (const [name, args] of [
    ['add_comment', { text: '  ' }], ['add_comment', { task_gid: '../42', text }],
    ['create_subtask', { name: ' ' }], ['update_task', {}], ['update_task', { name: 'X', completed: true }],
    ['update_task', { due_on: '2027-02-29' }],
  ]) {
    assert.equal((await client.callTool({ name, arguments: { task_gid: largeGid, ...args } })).isError, true)
  }
  const path = '/api/1.0/tasks/' + largeGid
  assert.deepEqual(writes, [
    ['POST', path + '/stories', { data: { text } }],
    ['POST', path + '/subtasks', { data: fields }],
    ['PUT', path, { data: { due_on: null } }],
  ])
  const read = args => call('get_current_task', args)
  const result = await read()
  assert.equal(result.task.id, task.id)
  assert.deepEqual(result.task.comments.map(comment => comment.at), ['2026-01-31T00:00:00.000Z', '2026-02-01T00:00:00.000Z', '2026-02-02T00:00:00.000Z', '2026-02-03T00:00:00.000Z', '2026-02-04T00:00:00.000Z'])
  assert.equal(result.task.comments.at(-1).text.length, 1000)
  assert.deepEqual(result.task.activities.map(activity => activity.id), ['activity-6', 'activity-7', 'activity-8', 'activity-9', 'activity-10', 'activity-11', 'activity-12', 'activity-13', 'activity-14', 'activity-15'])
  assert.equal(result.task.activities.at(-1).text.length, 1000)
  assert.equal(result.task.activities.find(activity => activity.id === 'activity-8').text, 'Section Changed')
  assert.ok(result.task.activities.every(activity => activity.subtype !== 'comment_added'))
  assert.equal(result.task.commentsTruncated, true)
  assert.equal(result.task.activitiesTruncated, true)
  assert.equal(result.task.commentsError, task.commentsError)
  assert.equal(result.task.activitiesError, task.activitiesError)
  assert.equal(result.task.truncated, true)
  const expanded = (await read({ comment_limit: 30, activity_limit: 30 })).task
  assert.equal(expanded.comments.length, 30)
  assert.equal(expanded.activities.length, 15)
  const noHistory = (await read({ comment_limit: 0, activity_limit: 0 })).task
  assert.deepEqual(noHistory.comments, [])
  assert.deepEqual(noHistory.activities, [])
  assert.ok(noHistory.commentsTruncated && noHistory.activitiesTruncated)
  selected = { ...task, id: '43', title: 'After navigation' }
  assert.equal((await read()).task.id, '43')
  selected = null
  assert.deepEqual(await read(), { task: null })
  const allProjects = await call('list_projects')
  assert.equal(allProjects.projects[0].name, 'QA')
  const nextProjectPage = await call('list_projects', { cursor: allProjects.next_cursor })
  assert.equal(nextProjectPage.projects[0].name, 'Design')
  const nextWorkspace = await call('list_projects', { cursor: nextProjectPage.next_cursor })
  assert.equal(nextWorkspace.projects[0].name, 'Other workspace')
  assert.equal(nextWorkspace.next_cursor, null)
  const search = { query: 'design', workspace_gid: '8' }
  const firstPage = await call('list_projects', search)
  assert.deepEqual(firstPage.projects, [])
  assert.equal(firstPage.next_cursor, 'projects+next')
  const secondPage = await call('list_projects', { ...search, cursor: firstPage.next_cursor })
  assert.equal(secondPage.projects[0].id, '12')
  assert.equal(secondPage.next_cursor, null)
  const open = await call('list_tasks', { project_gid: '12' })
  assert.equal(open.tasks[0].section, 'Review')
  assert.equal(open.tasks[0].completed, false)
  assert.equal(open.tasks[0].created_at, '2026-03-04T05:06:07.000Z')
  const mine = { project_gid: '12', assigned_to_me: true, include_completed: true }
  const myFirstPage = await call('list_tasks', mine)
  assert.deepEqual(myFirstPage, { tasks: [], next_cursor: 'tasks+next' })
  const mySecondPage = await call('list_tasks', { ...mine, cursor: myFirstPage.next_cursor })
  assert.equal(mySecondPage.tasks[0].id, largeGid)
  assert.equal(mySecondPage.tasks[0].completed, true)
  assert.equal(mySecondPage.tasks[0].created_at, '2026-03-06T07:08:09.000Z')
  const myTasks = await call('list_tasks', { assigned_to_me: true })
  assert.equal(myTasks.tasks[0].id, '55')
  assert.equal(myTasks.tasks[0].created_at, '2026-03-05T06:07:08.000Z')
  assert.deepEqual(myTasks.tasks[0].projects, [])
  assert.deepEqual(await call('list_tasks', { assigned_to_me: true, cursor: myTasks.next_cursor }), { tasks: [], next_cursor: null })
  assert.equal((await client.callTool({ name: 'list_tasks', arguments: {} })).isError, true)
  const done = (await call('get_task', { task_gid: largeGid })).task
  assert.equal(done.id, largeGid)
  assert.equal(done.status, 'Completed')
  assert.equal(done.due, '2026-12-05')
  assert.equal(done.description, 'Finished work')
  assert.equal(done.comments[0].id, '54')
  assert.equal(done.comments[0].text, 'Ready')
  assert.equal((await client.callTool({ name: 'get_task', arguments: { task_gid: 42 } })).isError, true)
  assert.equal((await client.callTool({ name: 'get_current_task', arguments: { comment_limit: 31 } })).isError, true)
})
