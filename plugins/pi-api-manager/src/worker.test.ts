import { assert, mockHost, mountWorker, test } from 'orca/testing'
import activate from './worker'
import { configKey } from './config'
import { panelHtml } from './panel'
import type { ManagerState } from './protocol'

const key = 'sk-test-only_fixture_key'
const otherKey = 'sk-other-test_fixture_key'
const project = { id: 'p-personal', name: 'Personal', path: 'C:/Code/personal', kind: 'git', hostId: 'local' }
const work = { id: 'p-work', name: 'Company', path: 'C:/Code/work', kind: 'git', hostId: 'local' }
const remote = { id: 'p-remote', name: 'Remote', path: '/home/me/repo', kind: 'git', hostId: 'ssh:remote' }
const localWorkspace = { id: 'ws-main', projectId: project.id, path: project.path, hostId: 'local', name: 'main', kind: 'worktree', branch: 'main' }
const workspaces = [
  localWorkspace,
  { ...localWorkspace, id: 'ws-feature', path: 'C:/Worktrees/feature', name: 'feature', branch: 'feature' },
  { ...localWorkspace, id: 'ws-work', projectId: work.id, path: work.path },
  { ...localWorkspace, id: 'ws-remote', hostId: 'ssh:remote' },
]
const launch = { agent: 'pi', workspaceId: 'ws-main', workspaceKind: 'worktree' as const, command: 'pi', env: {} }
function hostFixture() {
  return mockHost({
    capabilities: ['secrets:own', 'workspace:read'],
    results: {
      'project.list': { projects: [project, work, remote], truncated: false },
      'workspace.readContext': { workspaceId: 'ws-main', branch: 'main', displayName: 'main', terminals: [] },
      'workspace.list': { workspaces, truncated: false },
      'secrets.protection': { status: 'os-keyring' },
    },
  })
}
async function fixture() {
  const host = hostFixture()
  const worker = await mountWorker({ default: activate }, { host, hooks: ['agent.launch.before'] })
  const saved = await worker.request('account.save', { label: 'Rick', key })
  const account = saved.accounts[0]
  if (!account) throw Error('Missing saved account')
  await worker.request('project.bind', { projectId: project.id, accountId: account.id, model: 'gpt-6.1-sol' })
  return { host, worker, account }
}

test('stores a key in encrypted secrets and returns only account metadata; lists local projects', async () => {
  const { host, worker, account } = await fixture()
  try {
    const state = await worker.request('manager.state')
    assert.deepEqual(state.accounts, [account])
    assert.equal(state.active.kind, 'project')
    if (state.active.kind !== 'project') throw Error('Missing current project')
    assert.equal(state.active.project.id, project.id)
    assert.equal(JSON.stringify(state).includes(work.path), false)
    assert.equal(JSON.stringify(state).includes(key), false)
    assert.equal(JSON.stringify(host.data().secrets[configKey]).includes(key), true)
    assert.equal(JSON.stringify(worker.logs).includes(key), false)
    assert.equal(JSON.stringify(host.data().storage).includes(key), false)
  } finally { await worker.deactivate() }
})
test('injects only matching local Pi worktrees and preserves existing env', async () => {
  const { worker } = await fixture()
  try {
    for (const workspaceId of ['ws-main', 'ws-feature']) {
      const result = await worker.hooks.fire('agent.launch.before', { ...launch, workspaceId, env: { EXISTING: 'keep' } })
      assert.equal(result.kind, 'continue')
      if (result.kind !== 'continue') throw Error('Launch denied')
      assert.equal(result.event.env.OPENAI_API_KEY, key)
      assert.equal(result.event.env.EXISTING, 'keep')
      assert.match(result.event.env.PI_CODING_AGENT_DIR, /orca-api-manager/)
      assert.equal(result.event.command, 'pi --model openai/gpt-6.1-sol')
      assert.equal(result.event.command.includes(key), false)
    }
    for (const event of [
      { ...launch, workspaceId: 'ws-work' },
      { ...launch, workspaceId: 'ws-remote' },
      { ...launch, workspaceId: 'missing' },
      { ...launch, workspaceId: null },
      { ...launch, agent: 'codex' },
    ]) {
      assert.deepEqual(await worker.hooks.fire('agent.launch.before', event), { kind: 'continue', event })
    }
  } finally { await worker.deactivate() }
})
test('respects external API key and explicit supported model; denies other providers and profile overrides', async () => {
  const { worker } = await fixture()
  try {
    const manual = { ...launch, env: { OPENAI_API_KEY: otherKey } }
    assert.deepEqual(await worker.hooks.fire('agent.launch.before', manual), { kind: 'continue', event: manual })
    const explicit = { ...launch, command: "pi '--model' 'openai/gpt-6-astra'" }
    const result = await worker.hooks.fire('agent.launch.before', explicit)
    if (result.kind !== 'continue') throw Error('Explicit allowed model was denied')
    assert.equal(result.event.command, explicit.command)
    assert.equal(result.event.env.OPENAI_API_KEY, key)
    for (const event of [
      { ...launch, command: 'pi --model openai/gpt-6.2-sol' },
      { ...launch, command: 'pi --model openai-codex/gpt-6.1-sol' },
      { ...launch, command: 'pi --provider openai-codex' },
      { ...launch, command: 'pi --agent-dir custom' },
      { ...launch, env: { PI_CODING_AGENT_DIR: 'custom' } },
    ]) assert.equal((await worker.hooks.fire('agent.launch.before', event)).kind, 'deny')
  } finally { await worker.deactivate() }
})
test('account edits, multiple bindings, and account removal are correctly scoped', async () => {
  const { host, worker, account } = await fixture()
  try {
    const added = await worker.request('account.save', { label: 'Andy', key: otherKey })
    const other = added.accounts.find(item => item.label === 'Andy')
    if (!other) throw Error('Missing second account')
    host.respond('workspace.readContext', { workspaceId: 'ws-work', branch: 'main', displayName: 'main', terminals: [] })
    await worker.request('project.bind', { projectId: work.id, accountId: other.id, model: 'gpt-6-astra' })
    await worker.request('account.save', { id: account.id, label: 'Rick updated', key: '' })
    const first = await worker.hooks.fire('agent.launch.before', launch)
    const second = await worker.hooks.fire('agent.launch.before', { ...launch, workspaceId: 'ws-work' })
    if (first.kind !== 'continue' || second.kind !== 'continue') throw Error('Launch denied')
    assert.equal(first.event.env.OPENAI_API_KEY, key)
    assert.equal(second.event.env.OPENAI_API_KEY, otherKey)
    assert.equal(second.event.command, 'pi --model openai/gpt-6-astra')
    assert.notEqual(first.event.env.PI_CODING_AGENT_DIR, second.event.env.PI_CODING_AGENT_DIR)
    await worker.request('account.remove', { id: account.id })
    const state = await worker.request('manager.state')
    assert.deepEqual(state.accounts, [other])
    assert.equal(state.active.kind, 'project')
    if (state.active.kind !== 'project') throw Error('Missing current project')
    assert.equal(state.active.binding?.projectId, work.id)
    assert.deepEqual(await worker.hooks.fire('agent.launch.before', launch), { kind: 'continue', event: launch })
  } finally { await worker.deactivate() }
})
test('unknown, truncated or remote project data never receives credentials', async () => {
  const { host, worker, account } = await fixture()
  try {
    await assert.rejects(worker.request('project.bind', { projectId: remote.id, accountId: account.id, model: 'gpt-6.1-sol' }), /unavailable/)
    host.respond('workspace.list', { workspaces, truncated: true })
    assert.deepEqual(await worker.hooks.fire('agent.launch.before', launch), { kind: 'continue', event: launch })
    host.respond('workspace.list', { workspaces, truncated: false })
    host.respond('project.list', { projects: [project, work], truncated: true })
    await assert.rejects(worker.request('project.bind', { projectId: work.id, accountId: account.id, model: 'gpt-6.1-sol' }), /unavailable/)
  } finally { await worker.deactivate() }
})
test('unavailable encrypted storage disallows saving a key', async () => {
  const host = hostFixture()
  host.respond('secrets.protection', { status: 'unavailable' })
  const worker = await mountWorker({ default: activate }, { host, hooks: ['agent.launch.before'] })
  try {
    await assert.rejects(worker.request('account.save', { label: 'test', key }), /Encrypted storage/)
    assert.equal(host.callsOf('secrets.set').length, 0)
  } finally { await worker.deactivate() }
})
test('panel renders project mapping and never includes credential values', () => {
  const state: ManagerState = {
    accounts: [{id:'test-id',label:'Rick <script>'}],
    active: {kind:'project',workspaceId:'ws-main',binding:{projectId:project.id,accountId:'test-id',model:'gpt-6-astra'},project:{id:project.id,name:'Personal',path:project.path,kind:'git'}},
    protectedStorage:true,
  }
  const html = panelHtml(state)
  assert.match(html,/Rick &lt;script&gt;/)
  assert.equal(html.includes('type="password"'),false)
  assert.match(panelHtml(state,true),/type="password"/)
  assert.equal(html.includes('Company'),false)
  assert.match(html,/gpt-6-astra/)
  assert.equal(html.includes(key),false)
})

test('corrupted profile identifiers cannot inject a credential or escape its config directory', async () => {
  const host = mockHost({ capabilities: ['secrets:own', 'workspace:read'],
    secrets: { [configKey]: JSON.stringify({ accounts: [{ id: '../../outside', label: 'bad', key }], bindings: [{ projectId: project.id, accountId: '../../outside', model: 'gpt-6.1-sol' }] }) },
    results: { 'workspace.list': { workspaces, truncated: false } },
  })
  const worker = await mountWorker({ default: activate }, { host, hooks: ['agent.launch.before'] })
  try {
    assert.deepEqual(await worker.hooks.fire('agent.launch.before', launch), { kind: 'continue', event: launch })
    assert.equal(JSON.stringify(worker.logs).includes(key), false)
  } finally { await worker.deactivate() }
})

test('panel state follows the selected project and rejects a stale assignment', async () => {
  const { host, worker, account } = await fixture()
  try {
    const initial = await worker.request('manager.state')
    assert.equal(initial.active.kind, 'project')
    if (initial.active.kind !== 'project') throw Error('Missing active project')
    assert.equal(initial.active.project.id, project.id)
    host.respond('workspace.readContext', { workspaceId: 'ws-feature', branch: 'feature', displayName: 'feature', terminals: [] })
    const feature = await worker.request('manager.state')
    if (feature.active.kind !== 'project') throw Error('Missing worktree project')
    assert.equal(feature.active.project.id, project.id)
    assert.equal(feature.active.binding?.accountId, account.id)
    host.respond('workspace.readContext', { workspaceId: 'ws-work', branch: 'main', displayName: 'main', terminals: [] })
    const switched = await worker.request('manager.state')
    if (switched.active.kind !== 'project') throw Error('Missing active project')
    assert.equal(switched.active.project.id, work.id)
    assert.equal(switched.active.binding, null)
    assert.equal(JSON.stringify(switched).includes(project.path), false)
    await assert.rejects(worker.request('project.bind', { projectId: project.id, accountId: account.id, model: 'gpt-6-astra' }), /changed or is unavailable/)
    host.respond('workspace.readContext', { workspaceId: 'ws-remote', branch: 'main', displayName: 'main', terminals: [] })
    const remoteState = await worker.request('manager.state')
    assert.equal(remoteState.active.kind, 'unavailable')
  } finally { await worker.deactivate() }
})

test('a visible project never supplies its key to a background launch in a different project', async () => {
  const { host, worker } = await fixture()
  try {
    const background = { ...launch, workspaceId: 'ws-work' }
    assert.deepEqual(await worker.hooks.fire('agent.launch.before', background), { kind: 'continue', event: background })
    const added = await worker.request('account.save', { label: 'Background', key: otherKey })
    const other = added.accounts.find(item => item.label === 'Background')
    if (!other) throw Error('Missing background account')
    host.respond('workspace.readContext', { workspaceId: 'ws-work', branch: 'main', displayName: 'Work', terminals: [] })
    await worker.request('project.bind', { projectId: work.id, accountId: other.id, model: 'gpt-6-astra' })
    host.respond('workspace.readContext', { workspaceId: 'ws-main', branch: 'main', displayName: 'Personal', terminals: [] })
    const result = await worker.hooks.fire('agent.launch.before', background)
    if (result.kind !== 'continue') throw Error('Background launch denied')
    assert.equal(result.event.env.OPENAI_API_KEY, otherKey)
    assert.equal(result.event.command, 'pi --model openai/gpt-6-astra')
  } finally { await worker.deactivate() }
})

test('maps the legacy launch worktree ID to a durable workspace ID using exact project and absolute path', async () => {
  const { host, worker } = await fixture()
  try {
    // The same project may have worktrees on another host. Match the actual
    // launch, not the currently selected workspace or a path substring.
    host.respond('workspace.list', {
      workspaces: workspaces.map(row => row.id === 'ws-remote' ? { ...row, path: '/home/remote/personal' } : row),
      truncated: false,
    })
    host.respond('workspace.readContext', { workspaceId: 'ws-work', branch: 'main', displayName: 'main', terminals: [] })
    for (const workspaceId of [project.id + '::C:/Code/personal', project.id + '::c:\\code\\personal', project.id + '::C:/Worktrees/feature']) {
      const result = await worker.hooks.fire('agent.launch.before', { ...launch, workspaceId })
      if (result.kind !== 'continue') throw Error('Launch denied')
      assert.equal(result.event.env.OPENAI_API_KEY, key)
      assert.equal(result.event.command, 'pi --model openai/gpt-6.1-sol')
    }
    for (const workspaceId of [work.id + '::C:/Code/personal', project.id + '::C:/Code/personal-other', project.id + '::/home/remote/personal', project.id + '::C:/Code/work/../personal', project.id + '::relative']) {
      const event = { ...launch, workspaceId }
      assert.deepEqual(await worker.hooks.fire('agent.launch.before', event), { kind: 'continue', event })
    }
    // Ambiguous identity (same repo and path reported by two hosts) fails closed.
    host.respond('workspace.list', { workspaces, truncated: false })
    const ambiguous = { ...launch, workspaceId: project.id + '::C:/Code/personal' }
    assert.deepEqual(await worker.hooks.fire('agent.launch.before', ambiguous), { kind: 'continue', event: ambiguous })
  } finally { await worker.deactivate() }
})
