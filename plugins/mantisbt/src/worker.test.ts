import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createWorker } from './worker'
import { mantisClient } from './client.ts'
import type { MantisClient, PrepareIssueWork } from './worker'
import type { TransitionInput } from './transition'
import { catalog, detail } from './fixtures'
import { normalizeLayout, pmPriorityOptions, priorityColor, priorityLabel } from './fields'
import { createPanelState } from './panel-state'
import { commentFileChunkLength, commentFileLimit, commentFileLimitBytes, readEditorIssue, type CommentFile, type IssueDetail } from './protocol'
import { record } from './json'
import { sortActivities } from './activities'
import { storageKey } from './storage-key'
const unexpectedComment = async () => { throw Error('Unexpected comment request') }
const fake = { addIssueComment: unexpectedComment, editIssueComment: unexpectedComment, deleteIssueComment: unexpectedComment,
  addIssueRelationship: async () => { throw Error('Unexpected relationship creation') },
  deleteIssueRelationship: async () => { throw Error('Unexpected relationship deletion') },
  issueStatuses: async () => { throw Error('Unexpected status lookup') },
  transitionForm: async () => { throw Error('Unexpected transition lookup') },
  issueAssignees: async () => { throw Error('Unexpected assignee lookup') },
  updateAssignee: async () => { throw Error('Unexpected assignment') },
  updateIssueStatus: async () => { throw Error('Unexpected status update') },
  previewIssueEdit: async () => { throw Error('Unexpected issue edit preview') },
  updateIssueFields: async () => { throw Error('Unexpected issue update') },
  listAttachments: async () => [], readAttachment: async () => { throw Error('Unexpected attachment request') },
  image: async () => { throw Error('Unexpected image request') }, subtasks: async () => [], projects: async () => ({ items: [], next: null }),
  searchIssues: async () => ({ items: [], next: null }), searchCatalog: async () => catalog,
  countIssues: async () => 0, savedFilters: async () => catalog.filters,
  detail: async () => detail, projectInfo: async (id: string) => ({ id, name: 'MantisBT project', workspaceId: id }), projectFields: async () => detail.customFields }
const input = { url: 'https://mantis.example.test', token: 'test-only-token' }
const capabilities = ['secrets:own', 'storage:own', 'workspace:read']

async function actionWorker(overrides: Partial<MantisClient>, scopeFor = async () => 'repo-a') {
  const host = mockHost({ capabilities, secrets: { 'connection.v1': JSON.stringify(input) } })
  const worker = await mountWorker({ default: createWorker(() => ({ ...fake, ...overrides }), scopeFor) }, { host })
  const { scope } = await worker.request('connection.read')
  assert.ok(scope)
  await worker.request('project.bind', { id: '12', scope })
  return { worker, target: { id: detail.id, project: '12', scope, url: detail.url } }
}

test('large previews fit the Orca reply limit and reuse a single image download', async () => {
  const url = 'data:image/png;base64,' + 'A'.repeat(2 * 1024 * 1024)
  let downloads = 0
  const { worker } = await actionWorker({ image: async () => { downloads++; return url } })
  const target = { issueId: '42', fileId: '71' }
  try {
    let result = ''
    do {
      const chunk = await worker.request('images.preview', { ...target, offset: result.length })
      assert.ok(JSON.stringify(chunk).length < 1024 * 1024)
      assert.ok(chunk.data.length)
      result += chunk.data
      if (chunk.next === null) break
      assert.equal(chunk.next, result.length)
    } while (result.length < url.length)
    assert.equal(result, url)
    assert.equal(downloads, 1)
    await assert.rejects(worker.request('images.preview', { ...target, offset: -1 }), /Invalid image offset/)
  } finally { await worker.deactivate() }
})

test('the detail panel rejects legacy status and assignee actions', async () => {
  const { worker, target } = await actionWorker({})
  try {
    for (const kind of ['status', 'assignee']) {
      // @ts-expect-error Simulate an older panel sending a removed request.
      await assert.rejects(worker.request('issues.actionOptions', { ...target, kind }), /handler/i)
    }
    const change = { kind: 'status', previousId: 10, targetId: 50, transition: { revision: 'old', values: {} } } as const
    // @ts-expect-error The worker must also reject this at runtime.
    await assert.rejects(worker.request('issues.change', { ...target, change }), /Invalid MantisBT issue change/)
    const assignment = { kind: 'assignee', previousId: 7, targetId: null } as const
    // @ts-expect-error An older panel can still send this payload at runtime.
    await assert.rejects(worker.request('issues.change', { ...target, change: assignment }), /Invalid MantisBT issue change/)
  } finally { await worker.deactivate() }
})

test('MCP status changes still validate transition fields and verify writes', async () => {
  const writes: unknown[] = []
  let status = 10
  const api = mantisClient(input, async (url, init) => {
    if (url.endsWith('/projects/12')) return Response.json({ projects: [{ id: 12, custom_fields: [
      { id: 12, name: 'Verify Fail Number', type: 'enum', possible_values: '0|1', default_value: '0', require_update: true },
    ] }] })
    if (url.endsWith('/users/me')) return Response.json({ id: 7, name: 'Tester' })
    if (url.endsWith('/mantisconnect.php')) return new Response('<Envelope><Body><mc_project_get_usersResponse><return arrayType="AccountData[0]"/></mc_project_get_usersResponse></Body></Envelope>')
    if (new URL(url).pathname.endsWith('/config')) {
      const option = new URL(url).searchParams.get('option')
      return Response.json({ configs: [{ option, value: option === 'status_enum_string' ? '10:New,50:Assigned' : option === 'bug_closed_status_threshold' ? 90 : 80 }] })
    }
    assert.equal(url, input.url + '/api/rest/issues/42')
    if (init.method === 'PATCH') {
      writes.push(JSON.parse(String(init.body)))
      status = 50
    }
    return Response.json({ issues: [{ id: 42, project: { id: 12 }, status: { id: status },
      custom_fields: status === 50 ? [{ field: { id: 12 }, value: '0' }] : [] }] })
  })
  const target = { issueId: '42', projectId: '12', previousStatusId: 10, statusId: 50 }
  const { revision } = await api.transitionForm(target)
  const signal = new AbortController().signal
  const change = { ...target, signal, transition: { revision, values: { cf_12: '0' } } }
  const invalid: TransitionInput[] = [{ revision, values: {} }, { revision, values: { cf_12: '2' } },
    { revision: 'stale', values: change.transition.values }]
  for (const transition of invalid) {
    await assert.rejects(api.updateIssueStatus({ ...change, transition }), /Required|Invalid|changed/)
  }
  assert.equal(writes.length, 0)
  await api.updateIssueStatus(change)
  await assert.rejects(api.updateIssueStatus(change), /project or status changed/)
  assert.deepEqual(writes, [{ status: { id: 50 }, custom_fields: [{ field: { id: 12 }, value: '0' }] }])
  const reverse = { ...target, previousStatusId: 50, statusId: 10 }
  const next = await api.transitionForm(reverse)
  await assert.rejects(api.updateIssueStatus({
    ...reverse, signal, transition: { revision: next.revision, values: { cf_12: '0' } },
  }), /Could not verify/)
  assert.equal(writes.length, 2)
})

test('comments require the original workspace, project and issue URL through submission', async () => {
  let workspace = 'repo-a'
  let project = '12'
  let switchWorkspace = false
  const posts: unknown[] = []
  const { worker, target } = await actionWorker({
    issueStatuses: async issueId => {
      if (switchWorkspace) workspace = 'repo-b'
      const current = { id: 10, name: 'new', label: 'New' }
      return { issue_id: issueId, project_id: project, title: detail.title, current, statuses: [current] }
    },
    addIssueComment: async comment => {
      posts.push(comment)
      return { status: 'pending_moderation' }
    },
  }, async () => workspace)
  try {
    const change = { kind: 'comment', text: '  Ready  ' } as const
    for (const invalid of [{ scope: 'old' }, { project: '13' }, { id: '43' }, { url: 'https://other.example.test/view.php?id=42' }]) {
      await assert.rejects(worker.request('issues.change', { ...target, ...invalid, change }), /Workspace or project changed/)
    }
    await assert.rejects(worker.request('issues.change', { ...target, change: { kind: 'comment', text: ' ' } }), /Invalid/)
    project = '13'
    await assert.rejects(worker.request('issues.change', { ...target, change }), /another MantisBT server or project/)
    project = '12'
    assert.deepEqual(await worker.request('issues.change', { ...target, change }), { status: 'pending_moderation' })
    const files = [{ name: '截圖.png', content: Buffer.alloc(96 * 1024, 0xff).toString('base64') }, { name: 'trace.log', content: 'YWJj' }]
    async function stage(files: CommentFile[], uploadId: string) {
      const contents = JSON.stringify(files)
      for (let offset = 0; offset < contents.length; offset += commentFileChunkLength) {
        const chunk = contents.slice(offset, offset + commentFileChunkLength)
        assert.ok(Buffer.byteLength(JSON.stringify({ target, uploadId, offset, chunk })) < 64 * 1024)
        await worker.request('issues.commentFiles.stage', { target, uploadId, offset, chunk })
      }
      return { ...change, uploadId }
    }
    await assert.rejects(worker.request('issues.commentFiles.stage', { target, uploadId: 'gap',
      offset: commentFileChunkLength, chunk: 'abc' }), /upload expired or changed/)
    await assert.rejects(worker.request('issues.commentFiles.stage', { target, uploadId: 'large-chunk',
      offset: 0, chunk: 'a'.repeat(commentFileChunkLength + 1) }), /Invalid comment attachment/)
    const withFiles = await stage(files, 'valid')
    assert.equal(posts.length, 1)
    await assert.rejects(worker.request('issues.change', { ...target, id: '43', change: withFiles }), /upload expired or changed/)
    assert.deepEqual(await worker.request('issues.change', { ...target, change: withFiles }), { status: 'pending_moderation' })
    await assert.rejects(worker.request('issues.change', { ...target, change: withFiles }), /upload expired or changed/)
    for (const file of [
      { name: '../trace.log', content: 'YWJj' },
      { name: 'trace.log', content: 'data:text/plain;base64,YWJj' },
      { name: 'trace.log', content: '' },
    ]) {
      await assert.rejects(worker.request('issues.change', { ...target, change: await stage([file], 'invalid') }), /Invalid comment attachment/)
    }
    const tooMany = Array.from({ length: commentFileLimit + 1 }, () => files[1])
    await assert.rejects(worker.request('issues.change', { ...target, change: await stage(tooMany, 'too-many') }), /upload limit/)
    const content = Buffer.alloc(commentFileLimitBytes / 2 + 1).toString('base64')
    const tooLarge = [{ name: 'first.bin', content }, { name: 'second.bin', content }]
    await assert.rejects(worker.request('issues.change', { ...target, change: await stage(tooLarge, 'too-large') }), /upload limit/)
    const stale = await stage(files, 'stale')
    switchWorkspace = true
    await assert.rejects(worker.request('issues.change', { ...target, change: stale }), /Workspace or project changed/)
    const posted = { issueId: '42', text: 'Ready', expectedIssueUrl: detail.url }
    assert.deepEqual(posts, [posted, { ...posted, files }])
  } finally { await worker.deactivate() }
})

test('opens the MantisBT home tab with valid JSON and reuses earlier launchers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mantis-home-editor-'))
  const workspace = { id: 'ws-1', path: directory, hostId: 'local', kind: 'folder', name: 'Editor fixture', branch: null }
  const host = mockHost({ capabilities: [...capabilities, 'workspace:write'], results: {
    'workspace.readContext': { workspaceId: workspace.id, branch: '', displayName: workspace.name, terminals: [] },
    'workspace.list': { workspaces: [workspace], truncated: false },
    'editor.open': { opened: true },
  } })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a') }, { host })
  try {
    const path = '.orca/MantisBT'
    const legacy = '.orca/MantisBT.mantisbt-view'
    const launcher = join(directory, path)
    await worker.request('view.openEditor')
    const document = await readFile(launcher, 'utf8')
    assert.equal(document, '{}\n')
    assert.equal(readEditorIssue(document), undefined)
    await writeFile(launcher, '')
    await worker.request('view.openEditor')
    assert.equal(readEditorIssue(await readFile(launcher, 'utf8')), undefined)
    await writeFile(launcher, 'Existing workspace file\n')
    await worker.request('view.openEditor')
    assert.equal(await readFile(launcher, 'utf8'), 'Existing workspace file\n')
    assert.equal(await readFile(join(directory, legacy), 'utf8'), '{}\n')
    assert.deepEqual(host.callsOf('editor.open'), [
      { workspaceId: workspace.id, path }, { workspaceId: workspace.id, path }, { workspaceId: workspace.id, path: legacy },
    ])
  } finally {
    await worker.deactivate()
    await rm(directory, { recursive: true, force: true })
  }
})

test('opens an exact issue in the editor and leaves the sidebar selection intact', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mantis-issue-editor-'))
  const workspace = { id: 'ws-1', path: directory, hostId: 'local', kind: 'folder', name: 'Editor fixture', branch: null }
  const host = mockHost({ capabilities: [...capabilities, 'workspace:write'], secrets: { 'connection.v1': JSON.stringify(input) }, results: {
    'workspace.readContext': { workspaceId: workspace.id, branch: '', displayName: workspace.name, terminals: [] },
    'workspace.list': { workspaces: [workspace], truncated: false },
    'editor.open': { opened: true },
  } })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a') }, { host })
  const requestBridge: Parameters<typeof createPanelState>[0] = (name, ...[input]) => worker.request(name, input)
  const editor = createPanelState(requestBridge, () => {}, { surface: 'editor' })
  const home = createPanelState(requestBridge, () => {}, { surface: 'editor' })
  try {
    const { scope } = await worker.request('connection.read')
    assert.ok(scope)
    const issue = { id: detail.id, project: '12' }
    await worker.request('project.bind', { id: issue.project, scope })
    await worker.request('issues.selection.save', { ...issue, scope })
    const request = { ...issue, scope, workspaceId: workspace.id }
    await assert.rejects(worker.request('view.openEditor', { ...request, scope: 'stale' }), /Workspace or project changed/)
    await worker.request('view.openEditor', request)
    const { workspaceId, path } = record(host.callsOf('editor.open')[0])
    assert.equal(workspaceId, workspace.id)
    if (typeof path !== 'string') throw Error('Missing editor path')
    const document = await readFile(join(directory, path), 'utf8')
    assert.ok(!document.includes(input.url) && !document.includes(input.token))
    const target = readEditorIssue(document)
    assert.equal(target?.id, issue.id)
    await home.reload()
    assert.equal(home.state.detailId, '')
    await editor.reload(target)
    assert.equal(editor.state.detail?.id, issue.id)
    const other = await worker.request('connection.save', { ...input, url: 'https://other.example.test' })
    assert.ok(other.scope)
    await worker.request('project.bind', { id: issue.project, scope: other.scope })
    await editor.refresh()
    assert.match(editor.state.problem, /another MantisBT server or project/)
    await editor.back()
    assert.deepEqual(await worker.request('issues.selection.read', { project: issue.project, scope }), { id: issue.id })
    await editor.reload(target)
    assert.equal(editor.state.detailId, '')
    assert.match(editor.state.problem, /another MantisBT server or project/)
  } finally {
    home.dispose()
    editor.dispose()
    await worker.deactivate()
    await rm(directory, { recursive: true, force: true })
  }
})
test('legacy IDs resolve uniquely and switching to an unlisted host never inherits a binding', async () => {
  const row = { id: 'identity:wt2:local:repo', path: 'C:/Code/repo', projectId: 'repo', kind: 'worktree' as const, hostId: 'local', name: 'Repo', branch: 'main' }
  const context = (workspaceId: string) => ({ workspaceId, branch: 'main', displayName: 'Repo', terminals: [] })
  const host = mockHost({ capabilities: [...capabilities, 'agent:launch'], secrets: { 'connection.v1': JSON.stringify(input) }, results: {
    'workspace.readContext': context('repo::c:\\code\\REPO'),
    'workspace.list': { workspaces: [row], truncated: false },
    'project.list': { projects: [{ id: 'repo', name: 'Repo', path: row.path, hostId: 'local', kind: 'git' }], truncated: false },
  } })
  const worker = await mountWorker({ default: createWorker(() => fake, undefined, async () => ({ agents: [] })) }, { host })
  const initial = await worker.request('connection.read')
  assert.equal(initial.workspaceId, row.id)
  assert.ok(initial.scope)
  await worker.request('project.bind', { id: '12', scope: initial.scope })
  assert.equal((await worker.request('agent.options', undefined)).workspaceId, row.id)
  host.respond('workspace.list', { workspaces: [row, { ...row, id: 'duplicate' }], truncated: false })
  assert.equal((await worker.request('connection.read')).workspaceId, null)
  host.respond('workspace.readContext', context('remote::/Users/test/repo'))
  const remote = await worker.request('connection.read')
  assert.equal(remote.workspaceId, null)
  assert.equal(remote.binding, null)
  assert.equal('scope' in remote, false)
  await assert.rejects(worker.request('project.bind', { id: '13', scope: initial.scope }), /Workspace or server changed/)
  await assert.rejects(worker.request('agent.launch', { workspaceId: row.id, agent: 'codex', prompt: 'Test' }), /Workspace changed/)
  host.respond('workspace.readContext', context(row.id))
  assert.equal((await worker.request('connection.read')).binding?.id, '12')
  host.respond('workspace.list', { workspaces: [{ ...row, path: '/Users/test/repo' }], truncated: false })
  host.respond('workspace.readContext', context('repo::/Users/test/repo'))
  assert.equal((await worker.request('connection.read')).workspaceId, row.id)
  host.respond('workspace.readContext', context('repo::/Users/test/Repo'))
  assert.equal((await worker.request('connection.read')).workspaceId, null)
  await worker.deactivate()
})

test('MCP Start work launches in the caller workspace and checks the connection again', async () => {
  const host = mockHost({ capabilities: [...capabilities, 'agent:launch'], secrets: { 'connection.v1': JSON.stringify(input) }, results: {
    'workspace.readContext': { workspaceId: 'focused', branch: 'main', displayName: 'Focused', terminals: [] },
    'workspace.list': { workspaces: [
      { id: 'focused', path: 'C:/focused', hostId: 'local', kind: 'worktree', name: 'Focused', branch: 'main' },
      { id: 'caller', path: 'C:/caller', hostId: 'local', kind: 'worktree', name: 'Caller', branch: 'main' },
    ], truncated: false },
    'project.list': { projects: [], truncated: false },
  } })
  const calls: string[][] = []
  let prepare: PrepareIssueWork = async () => { throw Error('Bridge not started') }
  const worker = await mountWorker({ default: createWorker(() => fake, undefined, async args => {
    calls.push(args)
    return { agents: [{ id: 'fixture', name: 'Fixture Agent', default: true }] }
  }, async (_api, _current, options) => {
    prepare = options.prepareIssueWork
    return async () => {}
  }) }, { host })
  try {
    const caller = { cwd: 'C:/caller', workspaceId: 'caller' }
    const signal = new AbortController().signal
    await assert.rejects(prepare({ ...caller, workspaceId: 'focused' }, '42', signal), /Open this Agent/)
    const handoff = await prepare(caller, '42', signal)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0], ['agent', 'installed', '--worktree', 'id:caller', '--json'])
    await handoff.launch('fixture', 'Reviewed prompt')
    assert.deepEqual(calls[1], ['agent', 'launch', '--agent', 'fixture', '--worktree', 'id:caller', '--prompt', 'Reviewed prompt', '--focus', '--json'])
    await worker.request('connection.save', { ...input, token: 'replacement-token' })
    await assert.rejects(handoff.launch('fixture', 'Reviewed prompt'), /connection changed/)
    assert.equal(calls.length, 2)
  } finally {
    await worker.deactivate()
  }
})

test('MCP uses the calling workspace selection and refreshes cached issue data after writes', async () => {
  const workspaces = [
    { id: 'ws-1', path: 'C:/first', hostId: 'local', kind: 'worktree' as const, name: 'First', branch: 'main' },
    { id: 'ws-2', path: 'C:/second', hostId: 'local', kind: 'worktree' as const, name: 'Second', branch: 'main' },
  ]
  const host = mockHost({ capabilities: [...capabilities, 'agent:launch'], secrets: { 'connection.v1': JSON.stringify(input) }, results: {
    'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'First', terminals: [] },
    'workspace.list': { workspaces, truncated: false },
    'project.list': { projects: [], truncated: false },
  } })
  let current: (caller: { cwd: string; workspaceId?: string }) => Promise<unknown> = async () => { throw Error('Bridge not started') }
  let mcpApi: () => Promise<MantisClient> = async () => { throw Error('Bridge not started') }
  let notes: IssueDetail['comments'] = detail.comments
  let title = detail.title
  const worker = await mountWorker({ default: async orca => {
    await createWorker(config => ({
      ...fake, detail: async id => {
        assert.equal(config.token, input.token)
        return { ...detail, id, title, comments: notes }
      },
      addIssueComment: async ({ issueId, text }) => {
        assert.equal(issueId, '42')
        notes = [...notes, { id: '2', text, author: 'Tester', at: '' }]
        return { status: 'posted', note_id: '2' }
      },
      editIssueComment: async ({ issueId, noteId, text }) => {
        assert.equal(issueId, '42')
        notes = notes.map(note => note.id === noteId ? { ...note, text } : note)
        return { status: 'updated' }
      },
      deleteIssueComment: async ({ issueId, noteId }) => {
        assert.equal(issueId, '42')
        notes = notes.filter(note => note.id !== noteId)
        return { status: 'deleted' }
      },
      updateIssueFields: async ({ issueId }) => {
        assert.equal(issueId, '42')
        title = 'Edited summary'
        return { issue_id: issueId, status: 'updated', fields: ['summary'] }
      },
    }), undefined, undefined, async (api, currentIssue) => {
      mcpApi = api
      current = currentIssue
      return async () => {}
    })(orca)
  } }, { host })
  const { scope } = await worker.request('connection.read')
  await worker.request('project.bind', { id: '12', scope: scope! })
  const caller = { cwd: 'C:/first' }
  const selection = { scope: scope!, project: '12' }
  assert.equal(await current(caller), null)
  await worker.request('issues.selection.save', { ...selection, id: '42' })
  assert.deepEqual(await current(caller), detail)
  await assert.rejects(current({ ...caller, workspaceId: 'ws-2' }), /Open this Agent/)
  assert.equal(await current({ cwd: 'C:/second' }), null)
  await assert.rejects(current({ cwd: 'C:/outside' }), /Open this Agent/)
  await worker.request('issues.selection.save', { ...selection, id: '43' })
  assert.deepEqual(await current(caller), { ...detail, id: '43' })
  assert.deepEqual((await worker.request('issues.detail', { id: '42' })).comments, detail.comments)
  await (await mcpApi()).addIssueComment({ issueId: '42', text: 'Test result' })
  assert.equal((await worker.request('issues.detail', { id: '42' })).comments.at(-1)?.text, 'Test result')
  await (await mcpApi()).editIssueComment({ issueId: '42', noteId: '2', text: 'Edited result' })
  assert.equal((await worker.request('issues.detail', { id: '42' })).comments.at(-1)?.text, 'Edited result')
  await (await mcpApi()).deleteIssueComment({ issueId: '42', noteId: '2' })
  assert.deepEqual((await worker.request('issues.detail', { id: '42' })).comments, detail.comments)
  const edit = { issueId: '42', fields: { summary: 'Edited summary' }, revision: 'test-revision', signal: new AbortController().signal }
  await (await mcpApi()).updateIssueFields(edit)
  assert.equal((await worker.request('issues.detail', { id: '42' })).title, 'Edited summary')
  const beforeConnectionChange = await mcpApi()
  await worker.request('issues.selection.save', { ...selection, id: null })
  assert.equal(await current(caller), null)
  await worker.request('connection.save', { ...input, token: 'replacement-token' })
  await assert.rejects(beforeConnectionChange.deleteIssueComment({ issueId: '42', noteId: '2' }), /connection changed/)
  await assert.rejects(beforeConnectionChange.updateIssueFields(edit), /connection changed/)
  await worker.deactivate()
})
test('macOS MCP matches a physical cwd to the local workspace alias', async () => {
  if (process.platform !== 'darwin') return
  const directory = await mkdtemp(join(tmpdir(), 'mantis-cwd-'))
  try {
    const alias = join(directory, 'workspace')
    const cwd = await realpath(directory)
    await symlink(cwd, alias, 'dir')
    const host = mockHost({ capabilities, results: {
      'workspace.list': { workspaces: [
        { id: 'local', path: alias, hostId: 'local', kind: 'worktree', name: 'Local', branch: 'main' },
        { id: 'remote', path: cwd, hostId: 'ssh:remote', kind: 'worktree', name: 'Remote', branch: 'main' },
      ], truncated: false },
      'project.list': { projects: [], truncated: false },
    } })
    let current: (caller: { cwd: string; workspaceId?: string }) => Promise<unknown> = async () => { throw Error('Bridge not started') }
    const worker = await mountWorker({ default: createWorker(() => fake, undefined, undefined, async (_api, currentIssue) => {
      current = currentIssue
      return async () => {}
    }) }, { host })
    try {
      assert.equal(await current({ cwd }), null)
      await assert.rejects(current({ cwd: tmpdir() }), /Open this Agent/)
    } finally {
      await worker.deactivate()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('issue filters keep the latest write separately for each scope, project and tab', async () => {
  const host = mockHost({ capabilities })
  const worker = await mountWorker({ default: createWorker(() => fake) }, { host })
  const key = { scope: 'repo-a', project: '12', tab: 'all' as const }
  const view = { filters: { statusIds: [50, 80], categories: ['Login'], groupBy: 'status' as const }, query: 'editor' }
  await Promise.all([
    worker.request('view.remember', { ...key, view: { filters: { scope: 'all' }, query: '' } }),
    worker.request('view.remember', { ...key, view }),
  ])
  assert.deepEqual(await worker.request('view.read', key), view)
  assert.equal(await worker.request('view.read', { ...key, tab: 'mine' }), null)
  assert.equal(await worker.request('view.read', { ...key, project: '13' }), null)
  assert.equal(await worker.request('view.read', { ...key, scope: 'repo-b' }), null)
  await worker.deactivate()
})

test('activity order persists across openings and keeps uploads ahead of simultaneous notes', async () => {
  const host = mockHost({ capabilities })
  const open = () => mountWorker({ default: createWorker(() => fake) }, { host })
  const events = [
    { kind: 'note', id: 'middle note', at: '2026-01-02T09:00:00Z' },
    { kind: 'upload', id: 'old upload', at: '2026-01-01T09:00:00Z' },
    { kind: 'note', id: 'new note', at: '2026-01-03T09:00:00Z' },
    { kind: 'upload', id: 'middle upload', at: '2026-01-02T17:00:00+08:00' },
  ] satisfies Parameters<typeof sortActivities>[0] & { id: string }[]
  const first = await open()
  try {
    const order = await first.request('activities.order.read')
    assert.equal(order, 'oldest')
    assert.deepEqual(sortActivities(events, order).map(event => event.id),
      ['old upload', 'middle upload', 'middle note', 'new note'])
    await first.request('activities.order.save', 'newest')
  } finally { await first.deactivate() }
  const reopened = await open()
  try {
    const order = await reopened.request('activities.order.read')
    assert.equal(order, 'newest')
    assert.deepEqual(sortActivities(events, order).map(event => event.id),
      ['new note', 'middle upload', 'middle note', 'old upload'])
    await reopened.request('activities.order.save', 'oldest')
    assert.equal(await reopened.request('activities.order.read'), 'oldest')
  } finally { await reopened.deactivate() }
})

test('issue selection is scoped to workspace, server and project and latest navigation wins', async () => {
  const host = mockHost({ capabilities, secrets: { 'connection.v1': JSON.stringify(input) } })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a') }, { host })
  const { scope } = await worker.request('connection.read')
  const project = { scope: scope!, project: '12' }
  await Promise.all([
    worker.request('issues.selection.save', { ...project, id: '42' }),
    worker.request('issues.selection.save', { ...project, id: '43' }),
  ])
  assert.deepEqual(await worker.request('issues.selection.read', project), { id: '43' })
  assert.deepEqual(await worker.request('issues.selection.read', { ...project, project: '13' }), { id: null })
  assert.deepEqual(await worker.request('issues.selection.read', { ...project, scope: 'other-workspace' }), { id: null })
  const other = await worker.request('connection.save', { ...input, url: 'https://other.example.test' })
  assert.deepEqual(await worker.request('issues.selection.read', { ...project, scope: other.scope! }), { id: null })
  await worker.request('issues.selection.save', { ...project, id: null, expectedId: '42' })
  assert.deepEqual(await worker.request('issues.selection.read', project), { id: '43' })
  await worker.request('issues.selection.save', { ...project, id: '43', revision: 'first' })
  await worker.request('issues.selection.save', { ...project, id: '43', revision: 'second' })
  await worker.request('issues.selection.save', { ...project, id: null, expectedId: '43', expectedRevision: 'first' })
  assert.deepEqual(await worker.request('issues.selection.read', project), { id: '43', revision: 'second' })
  await worker.request('issues.selection.save', { ...project, id: null, expectedId: '43', expectedRevision: 'second' })
  assert.deepEqual(await worker.request('issues.selection.read', project), { id: null })
  await worker.deactivate()
})
test('hidden filter fields normalize to known unique keys in grid order', () => {
  assert.deepEqual(normalizeLayout({ hiddenFilterFields: ['dates', 'custom:5', 'statusIds', null, 'statusIds', 'constructor'] }), {
    hiddenFilterFields: ['statusIds', 'dates'],
  })
  assert.deepEqual(normalizeLayout({ hiddenFilterFields: ['unknown'] }), {})
  assert.deepEqual(normalizeLayout({ hiddenFilterFields: 'statusIds' }), {})
})

test('field layouts are independent per MantisBT project and server', async () => {
  const project = { url: input.url, project: '12' }
  const key = storageKey('fields', project.url, project.project)
  const host = mockHost({
    capabilities, secrets: { 'connection.v1': JSON.stringify(input) },
    storage: { [key]: { statusGroupOrder: ['30', '10'] } },
  })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a') }, { host })
  const layout = { list: [{ id: 'custom:version', visible: true }, { id: 'category', visible: false }], detail: [{ id: 'category', visible: true }] }
  assert.equal((await worker.request('fields.catalog', project))[0].name, 'Target version')
  assert.deepEqual(await worker.request('fields.read', project), { groupOrders: { status: ['30', '10'] } })
  const migrated = { ...layout, groupOrders: { status: ['30', '10'] } }
  await worker.request('fields.save', { ...project, layout })
  assert.deepEqual(host.callsOf('storage.set').at(-1), { key, value: migrated })
  assert.deepEqual(await worker.request('fields.read', project), migrated)
  await worker.request('fields.save', { ...project, layout: { ...layout, hiddenFilterFields: ['dates', 'statusIds'], priorityColors: [
    { value: ' 02. 緊急 (Urgent) ', color: '#8844CC' }, { value: 'invalid', color: 'transparent' },
  ] } })
  const saved = await worker.request('fields.read', project)
  assert.deepEqual(saved, { ...migrated, hiddenFilterFields: ['statusIds', 'dates'], priorityColors: [{ value: '02', color: '#8844cc' }] })
  assert.equal(priorityColor('02. 緊急 (Urgent)', saved.priorityColors), '#8844cc')
  assert.equal(priorityColor('2', saved.priorityColors), '#8844cc')
  assert.equal(priorityLabel('3'), '03. 高 (High)')
  assert.equal(pmPriorityOptions.length, 13)
  assert.notEqual(priorityColor(pmPriorityOptions[2]), priorityColor(pmPriorityOptions[4]))
  const edited = { ...saved, detail: [{ id: 'assignee', visible: true }] }
  await Promise.all([
    worker.request('fields.groupOrder.save', { ...project, groupBy: 'status', order: ['50', '10'] }),
    worker.request('fields.groupOrder.save', { ...project, groupBy: 'custom:version', order: ['Release', ''] }),
    worker.request('fields.save', { ...project, layout: edited }),
    worker.request('fields.groupOrder.save', { ...project, groupBy: 'assignee', order: ['', 'Ada'] }),
  ])
  const groupOrders = { 'custom:version': ['Release', ''], assignee: ['', 'Ada'] }
  assert.deepEqual(await worker.request('fields.read', project), {
    ...edited, groupOrders: { ...groupOrders, status: ['50', '10'] },
  })
  const defaultOrder = 'fields.statusGroupOrder.default.save'
  const customLayout = { ...edited, groupOrders: { ...groupOrders, status: ['50', '10'] } }
  assert.deepEqual(await worker.request(defaultOrder, { ...project, order: ['10', '50'] }), {
    ...customLayout, defaultStatusGroupOrder: ['10', '50'],
  })
  assert.deepEqual(await worker.request(defaultOrder, { ...project, order: [] }), customLayout)
  const defaultLayout = { ...edited, groupOrders, defaultStatusGroupOrder: ['50', '10'] }
  assert.deepEqual(await worker.request(defaultOrder, { ...project, order: ['50', '0', '10', '50', '01', '9007199254740992'] }), defaultLayout)
  assert.deepEqual(host.callsOf('storage.set').at(-1), { key, value: defaultLayout })
  await worker.request('fields.save', { ...project, layout: { ...edited, defaultStatusGroupOrder: ['30'] } })
  await worker.request('fields.groupOrder.save', { ...project, groupBy: 'status', order: ['30'] })
  await worker.request('fields.groupOrder.save', { ...project, groupBy: 'status', order: [] })
  assert.deepEqual(await worker.request('fields.read', project), defaultLayout)
  const { hiddenFilterFields, ...visibleLayout } = defaultLayout
  assert.deepEqual(await worker.request('fields.save', { ...project, layout: { ...defaultLayout, hiddenFilterFields: [] } }), visibleLayout)
  assert.deepEqual(await worker.request('fields.read', project), visibleLayout)
  assert.deepEqual(await worker.request('fields.read', { ...project, project: '13' }), {})
  const url = 'https://other.example.test'
  await worker.request('connection.save', { ...input, url })
  assert.deepEqual(await worker.request('fields.read', { ...project, url }), {})
  await assert.rejects(worker.request('fields.save', { ...project, layout }), /Workspace or server changed/)
  await worker.deactivate()
})
test('search caches isolate filters and pages, and refresh clears the client and rows', async () => {
  const host = mockHost({ capabilities, secrets: { 'connection.v1': JSON.stringify(input) } })
  let clients = 0
  let loads = 0
  let counts = 0
  const worker = await mountWorker({ default: createWorker(() => {
    clients++
    return {
      ...fake,
      searchIssues: async (_project, cursor, query) => {
        loads++
        return { items: [{ ...detail, title: query.search ?? '' }], next: cursor ? null : '2' }
      },
      countIssues: async () => ++counts,
      detail: async (_id, options) => {
        assert.equal(options?.includeResolved, true)
        return detail
      },
    }
  }, async () => 'repo-a') }, { host })
  try {
    const first = { project: '12', cursor: null, query: { search: 'login' } }
    await Promise.all([worker.request('issues.search', first), worker.request('issues.search', first)])
    assert.equal(loads, 1)
    const result = await worker.request('issues.search', { ...first, query: { search: 'redirect' } })
    assert.equal(result.items[0].title, 'redirect')
    await worker.request('issues.search', { ...first, cursor: '2' })
    assert.equal(loads, 3)
    assert.deepEqual(await worker.request('issues.catalog', { project: '12' }), catalog)
    assert.equal(await worker.request('issues.count', first), 1)
    assert.equal(await worker.request('issues.count', first), 1)
    assert.equal(await worker.request('issues.count', { ...first, query: { search: 'redirect' } }), 2)
    await worker.request('issues.detail', { id: '42' })
    assert.equal(clients, 1)
    await worker.request('data.refresh')
    await worker.request('issues.search', first)
    assert.equal(await worker.request('issues.count', first), 3)
    assert.equal(loads, 4)
    assert.equal(clients, 2)
  } finally {
    await worker.deactivate()
  }
})
test('shares reads across sidebar opens and drops them on refresh or server change', async () => {
  let loads = 0
  const host = mockHost({ capabilities, secrets: { 'connection.v1': JSON.stringify(input) } })
  const worker = await mountWorker({ default: createWorker(() => ({
    ...fake, detail: async () => { loads++; return detail },
  }), async () => 'repo-a') }, { host })
  const task = { id: '42' }
  await Promise.all([worker.request('issues.detail', task), worker.request('issues.detail', task)])
  await worker.request('connection.read')
  await worker.request('issues.detail', task)
  assert.equal(loads, 1)
  await worker.request('data.refresh')
  await worker.request('issues.detail', task)
  await worker.request('connection.save', { ...input, url: 'https://other.example.test' })
  await worker.request('issues.detail', task)
  assert.equal(loads, 3)
  await worker.deactivate()
})
test('offline settings save only to encrypted secrets and never return the token', async () => {
  const host = mockHost({ capabilities })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a') }, { host })
  const result = await worker.request('connection.save', input)
  assert.equal(result.configured, true); assert.ok(!JSON.stringify(result).includes(input.token))
  assert.equal(JSON.parse(host.data().secrets['connection.v1'] as string).token, input.token)
  assert.deepEqual(host.data().storage, {})
  await worker.request('connection.remove')
  assert.equal((await worker.request('connection.read')).configured, false)
  await assert.rejects(worker.request('issues.search', { project: '12', cursor: null, query: {} }), /Connect/)
  assert.deepEqual(worker.refusals, []); await worker.deactivate()
})
test('bindings restore per workspace and server, with stale writes rejected', async () => {
  let repo = 'repo-a'
  const host = mockHost({ capabilities, secrets: { 'connection.v1': JSON.stringify(input) } })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => repo) }, { host })
  const first = await worker.request('connection.read')
  await worker.request('project.bind', { id: '12', scope: first.scope! })
  repo = 'repo-b'
  const second = await worker.request('connection.read')
  assert.equal(second.binding, null)
  await assert.rejects(worker.request('project.bind', { id: '13', scope: first.scope! }), /Workspace or server changed/)
  await worker.request('project.bind', { id: '13', scope: second.scope! })
  repo = 'repo-a'
  assert.equal((await worker.request('connection.read')).binding?.id, '12')
  await worker.request('connection.save', { ...input, url: 'https://other.example.test' })
  assert.equal((await worker.request('connection.read')).binding, null)
  await worker.request('connection.save', input)
  assert.equal((await worker.request('connection.read')).binding?.id, '12')
  await worker.deactivate()
})
test('invalid input and changed-server blank tokens preserve prior credentials; view preference persists', async () => {
  const host = mockHost({ capabilities, secrets: { 'connection.v1': JSON.stringify(input) } })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a') }, { host })
  await assert.rejects(worker.request('connection.save', { ...input, token: 'bad\nheader' }), /valid API token/)
  await assert.rejects(worker.request('connection.save', { url: 'https://other.example.test', token: '' }), /valid API token/)
  assert.equal(host.data().secrets['connection.v1'], JSON.stringify(input))
  await worker.request('view.save', { tab: 'all' })
  assert.equal((await worker.request('connection.read')).tab, 'all')
  await worker.deactivate()
})

test('Agent handoff discovers available CLIs and only launches in the still-focused workspace', async () => {
  const host = mockHost({ capabilities: [...capabilities, 'agent:launch'], results: {
    'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'Workspace', terminals: [] },
    'workspace.list': { workspaces: [{ id: 'ws-1', path: 'C:/repo', hostId: 'local', kind: 'worktree', name: 'Workspace', branch: 'main', projectId: 'repo-1' }], truncated: false },
  } })
  const calls: string[][] = []
  const runCli = async (args: string[]) => {
    calls.push(args)
    return args[1] === 'installed' ? { agents: [{ id: 'codex', name: 'Codex', default: true }] } : {}
  }
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a', runCli) }, { host })
  assert.deepEqual(await worker.request('agent.options', undefined), { workspaceId: 'ws-1', agents: [{ id: 'codex', name: 'Codex', default: true }] })
  assert.deepEqual(await worker.request('agent.launch', { workspaceId: 'ws-1', agent: 'codex', prompt: 'Reviewed issue' }), { started: true })
  assert.deepEqual(calls.map(args => args.slice(0, 4)), [
    ['agent', 'installed', '--worktree', 'id:ws-1'],
    ['agent', 'launch', '--agent', 'codex'],
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('Agent handoff rejects a changed workspace before launch', async () => {
  const host = mockHost({ capabilities: [...capabilities, 'agent:launch'], results: {
    'workspace.readContext': { workspaceId: 'ws-other', branch: 'main', displayName: 'Other', terminals: [] },
    'workspace.list': { workspaces: [{ id: 'ws-other', path: '/other', kind: 'worktree', hostId: 'local', name: 'Other', branch: 'main' }], truncated: false },
  } })
  let calls = 0
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a', async () => { calls++; return {} }) }, { host })
  await assert.rejects(worker.request('agent.launch', { workspaceId: 'ws-1', agent: 'codex', prompt: 'Reviewed issue' }), /Workspace changed/)
  assert.equal(calls, 0)
  await worker.deactivate()
})
