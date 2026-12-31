import assert from 'node:assert/strict'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { createMcpServer } from './server.mjs'

test('issue relationships are readable and writes require confirmation', async t => {
  const relation = { id: '9', type: 'related-to', typeId: 1, target: { id: '43', title: 'Target', url: 'https://mantis.example.test/view.php?id=43' } }
  const issue = (id, title, relationships = []) => ({ id, title, relationships, comments: [] })
  let relationships = []
  let confirm = false
  let writes = 0
  const detail = id => id === '42' ? issue(id, 'Source', relationships) : issue(id, 'Target')
  const server = createMcpServer(async () => ({
    detail,
    addIssueRelationship: async ({ issueId, targetIssueId, type }) => {
      assert.deepEqual([issueId, targetIssueId, type], ['42', '43', 'related-to'])
      writes++
      relationships = [relation]
      return { relationship: relation }
    },
    deleteIssueRelationship: async ({ issueId, relationshipId }) => {
      assert.deepEqual([issueId, relationshipId], ['42', '9'])
      writes++
      relationships = []
      return { deleted: true }
    },
  }), async () => detail('42'))
  const [local, remote] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' }, { capabilities: { elicitation: { form: {} } } })
  t.after(() => client.close())
  client.setRequestHandler(ElicitRequestSchema, () => ({ action: 'accept', content: { confirm } }))
  await server.connect(remote)
  await client.connect(local)
  const add = { issue_id: 42, target_issue_id: 43, type: 'related-to' }
  const remove = { issue_id: 42, relationship_id: 9 }
  async function call(name, args = {}) {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  assert.equal((await call('add_issue_relationship', add)).added, false)
  assert.equal(writes, 0)
  confirm = true
  assert.deepEqual((await call('add_issue_relationship', add)).relationship, relation)
  assert.deepEqual((await call('get_issue', { issue_id: 42 })).relationships, [relation])
  assert.deepEqual((await call('get_current_issue')).issue.relationships, [relation])
  confirm = false
  assert.equal((await call('delete_issue_relationship', remove)).deleted, false)
  assert.equal(writes, 1)
  confirm = true
  assert.equal((await call('delete_issue_relationship', remove)).deleted, true)
  assert.deepEqual((await call('get_issue', { issue_id: 42 })).relationships, [])
  assert.equal(writes, 2)
})

test('Back preserves drafts across required pages and edits return to review without writing', async t => {
  const current = { id: 50, label: 'Assigned' }
  const fields = [
    { key: 'handler', label: 'Assigned to', kind: 'select', value: '7', choices: [{ value: '7', label: 'Tester' }] },
    { key: 'cf_1', label: 'Hours', kind: 'number', value: '', required: true },
    { key: 'cf_2', label: 'Date', kind: 'date', value: '', required: true },
    { key: 'cf_3', label: 'Cause', kind: 'textarea', value: '[Reason]\n\n[Impact]', required: true },
    { key: 'cf_4', label: 'Module', kind: 'text', value: '', required: true },
    { key: 'cf_5', label: 'Source', kind: 'text', value: '', required: true },
    { key: 'cf_6', label: 'Count', kind: 'number', value: '0', required: true },
  ]
  let writes = 0
  const server = createMcpServer(async () => ({
    issueStatuses: () => ({ current, project_id: '12', title: 'Test', statuses: [current, { id: 80, label: 'Resolved' }] }),
    transitionForm: () => ({ revision: 'fixture', fields }),
    updateIssueStatus: () => { writes++ },
  }))
  const [local, remote] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' }, { capabilities: { elicitation: { form: {} } } })
  t.after(() => client.close())
  const steps = [
    { cf_1: '1', cf_4: 'Viewer', cf_2: '2026-02-30', cf_3: '[Reason]\n\n[Impact]' },
    { cf_1: '1', cf_4: 'Viewer', cf_2: '2026-02-28', cf_3: 'Checked' },
    { cf_5: 'Project' }, { finish: 'back' }, { cf_5: 'Revised' },
    { finish: 'edit' }, { field: 'cf_1' }, { cf_1: '2' },
    { finish: 'edit' }, { field: 'back' },
    { finish: 'cancel' },
  ]
  const pages = []
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
    pages.push(params)
    return steps.length ? { action: 'accept', content: steps.shift() } : { action: 'cancel' }
  })
  await server.connect(remote)
  await client.connect(local)
  const result = await client.callTool({ name: 'update_issue', arguments: { issue_id: 42, status_id: 80 } })
  assert.equal(JSON.parse(result.content[0].text).updated, false)
  assert.equal(writes, 0)
  assert.equal(steps.length, 0)
  assert.match(pages[1].message, /Date.*\n.*Cause/)
  assert.ok(pages.every(p => !Object.hasOwn(p.requestedSchema.properties, 'nav')))
  assert.equal(pages[1].requestedSchema.properties.cf_4.default, 'Viewer')
  assert.equal(pages[4].requestedSchema.properties.cf_5.default, 'Project')
  assert.match(pages[5].message, /Source：Revised/)
  assert.equal(pages[7].requestedSchema.properties.cf_1.default, '1')
  assert.match(pages[8].message, /Hours：2/)
  assert.match(pages[8].message, /Count：0/)
  assert.equal(pages[10].message, pages[8].message)
})

test('Agent proposals use project choices, keep zeroes and submit only the reviewed draft', async t => {
  const current = { id: 50, label: 'Assigned' }
  const fields = [
    { key: 'handler', label: 'Assigned to', kind: 'select', value: '7', choices: [{ value: '7', label: 'Tester' }] },
    { key: 'cf_36', label: 'Hours', kind: 'number', value: '', required: true },
    { key: 'cf_83', label: 'Fix Date', kind: 'date', value: '', required: true },
    { key: 'cf_318', label: 'Cause', kind: 'textarea', value: '[Reason]\n\n[Impact]', required: true },
    { key: 'cf_5', label: 'Type', kind: 'select', required: true, value: '',
      choices: [{ value: '10.stability', label: 'Stability' }, { value: '11.performance', label: 'Performance' }] },
  ]
  const writes = []
  const server = createMcpServer(async () => ({
    issueStatuses: () => ({ current, project_id: '12', title: 'Test', statuses: [current, { id: 80, label: 'Resolved' }] }),
    transitionForm: () => ({ revision: 'snapshot', fields }),
    updateIssueStatus: change => {
      writes.push(change.transition)
      return { status: 'updated' }
    },
  }))
  const client = new Client({ name: 'test', version: '1' }, { capabilities: { elicitation: { form: {} } } })
  const [local, remote] = InMemoryTransport.createLinkedPair()
  t.after(() => client.close())
  const answers = [{ finish: 'edit' }, { field: 'cf_5' }, { cf_5: '11.performance' }, { finish: 'update' }]
  const prompts = []
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
    prompts.push(params)
    return answers.length ? { action: 'accept', content: answers.shift() } : { action: 'cancel' }
  })
  await server.connect(remote)
  await client.connect(local)
  const target = { issue_id: 42, status_id: 80 }
  const form = JSON.parse((await client.callTool({ name: 'get_issue_transition', arguments: target })).content[0].text)
  assert.deepEqual(form.fields.filter(f => f.needs_input).map(f => f.key), ['cf_36', 'cf_83', 'cf_318', 'cf_5'])
  const submit = values => client.callTool({ name: 'update_issue', arguments: {
    ...target, prefill: { revision: form.revision, values },
  } })
  for (const bad of [{ cf_36: 'two' }, { cf_83: '2026-02-29' }, { cf_318: '[Reason]\n[Impact]' },
    { cf_5: 'Stability' }, { cf_999: 'Unknown' }, { finish: 'update' }, { handler: '999' }]) {
    assert.equal((await submit(bad)).isError, true)
  }
  assert.deepEqual(prompts, [])
  assert.deepEqual(writes, [])
  const values = { cf_36: '0', cf_83: '2026-12-29', cf_318: 'A'.repeat(250) + ' end', cf_5: '10.stability' }
  const result = await submit(values)
  assert.equal(result.isError, undefined)
  assert.equal(prompts.length, 4)
  assert.match(prompts[0].message, /Hours：0（Agent 代填）/)
  assert.match(prompts[0].message, / end（Agent 代填）/)
  assert.match(prompts[0].message, /Type：Stability（Agent 代填）/)
  assert.equal(prompts[2].requestedSchema.properties.cf_5.default, '10.stability')
  assert.match(prompts[3].message, /Type：Performance$/)
  assert.deepEqual(writes, [{ revision: form.revision, values: { ...values, handler: '7', cf_5: '11.performance' } }])
})
