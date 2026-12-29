import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { PanelRequestContext } from 'orca/worker'
import { deletionMessage } from './confirm-delete.ts'
import { createWorker, type McpHandler } from './worker'
import { detail as exampleDetail } from './fixtures'
import { asanaClient } from './client.ts'
import { readFileChunks } from './file-transfer.ts'
import { createPanelState } from './panel-state'
import { readEditorTask } from './protocol'
import { record } from './json'
const fake = {
  async attachmentFile(): Promise<never> { throw Error('Unexpected attachment download') },
  async deletionPreview(): Promise<never> { throw Error('Unexpected delete preview') },
  async remove(): Promise<never> { throw Error('Unexpected deletion') },
  write: async () => ({ gid: '123' }), image: async () => '', subtasks: async () => [], validate: async () => { throw Error('Original Asana token save does not validate over the network') }, projects: async () => ({ items: [], next: null }), issues: async () => ({ items: [], next: null }), detail: async () => exampleDetail, projectInfo: async (id: string) => ({ id, name: 'Asana project', workspaceId: '1' }),
  browseProjects: async () => ({ projects: [], next_cursor: null }), browseTasks: async () => ({ tasks: [], next_cursor: null }),
}
const input = { url: '', token: 'test-only-token' }
const capabilities = ['secrets:own', 'storage:own', 'workspace:read']

test('large Asana previews fit the Orca reply limit and reassemble the original file', async () => {
  const data = Buffer.concat([0xaf, 0xc8, 0x3b].map(value => Buffer.alloc(512 * 1024, value))).toString('base64')
  const image = `data:image/png;base64,${data}`
  const file = { name: 'Screenshot.png', mime: 'image/png', data }
  const host = mockHost({ capabilities, secrets: { 'connection.v1': JSON.stringify(input) } })
  let imageDownloads = 0
  let attachmentDownloads = 0
  const client = {
    ...fake,
    image: async () => { imageDownloads++; return image },
    attachmentFile: async () => { attachmentDownloads++; return file },
  }
  const worker = await mountWorker({ default: createWorker(() => client) }, { host })
  function withinReplyLimit<T>(reply: T) {
    const size = Buffer.byteLength(JSON.stringify(reply))
    assert.ok(size < 1024 * 1024, `Panel reply was ${size} bytes`)
    return reply
  }
  try {
    const id = '42'
    const [preview, attachment] = await Promise.all([
      readFileChunks(async offset => withinReplyLimit(await worker.request('images.preview', { id, offset }))),
      readFileChunks(async offset => withinReplyLimit(await worker.request('attachments.download', { id, offset }))),
    ])
    assert.ok(preview.data === image, 'Preview must contain the original image')
    assert.ok(attachment.data === file.data, 'Attachment must contain the original file')
    assert.equal(attachment.name, file.name)
    assert.equal(attachment.mime, file.mime)
    assert.equal(imageDownloads, 1)
    assert.equal(attachmentDownloads, 1)
    await assert.rejects(worker.request('images.preview', { id, offset: -1 }), /Invalid attachment offset/)
  } finally { await worker.deactivate() }
})

test('opens the Asana tab with valid JSON and safely reuses old launchers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'asana-editor-'))
  const workspace = { id: 'ws-1', path: directory, hostId: 'local', kind: 'folder', name: 'Editor fixture', branch: null }
  const host = mockHost({ capabilities: [...capabilities, 'workspace:write'], results: {
    'workspace.readContext': { workspaceId: workspace.id, branch: '', displayName: workspace.name, terminals: [] },
    'workspace.list': { workspaces: [workspace], truncated: false },
    'editor.open': { opened: true },
  } })
  const worker = await mountWorker({ default: createWorker(() => fake) }, { host, commands: ['issues.open-in-editor'] })
  try {
    const path = '.orca/Asana'
    const launcher = join(directory, path)
    assert.deepEqual(await worker.request('view.openEditor'), { opened: true })
    const document = await readFile(launcher, 'utf8')
    assert.equal(document, '{}\n')
    assert.equal(readEditorTask(document), undefined)
    host.respond('workspace.readContext', { workspaceId: 'another-workspace', branch: '', displayName: 'Other', terminals: [] })
    await worker.command('issues.open-in-editor', { workspaceId: workspace.id })
    assert.equal(await readFile(launcher, 'utf8'), document)
    await writeFile(launcher, '')
    await worker.command('issues.open-in-editor', { workspaceId: workspace.id })
    assert.equal(readEditorTask(await readFile(launcher, 'utf8')), undefined)
    assert.throws(() => readEditorTask('{'), error => error instanceof SyntaxError)
    await writeFile(launcher, '{ "existing": true }\n')
    await worker.command('issues.open-in-editor', { workspaceId: workspace.id })
    assert.equal(await readFile(launcher, 'utf8'), '{ "existing": true }\n')
    const legacy = '.orca/Asana.asana-view'
    assert.equal(await readFile(join(directory, legacy), 'utf8'), '{}\n')
    assert.deepEqual(host.callsOf('editor.open'), [
      { workspaceId: workspace.id, path }, { workspaceId: workspace.id, path }, { workspaceId: workspace.id, path },
      { workspaceId: workspace.id, path: legacy },
    ])
    host.respond('workspace.readContext', { workspaceId: workspace.id, branch: '', displayName: workspace.name, terminals: [] })
    host.respond('workspace.list', { workspaces: [{ ...workspace, hostId: 'ssh:remote' }], truncated: false })
    await assert.rejects(worker.request('view.openEditor'), /Open a local workspace/)
    assert.equal(host.callsOf('editor.open').length, 4)
  } finally {
    await worker.deactivate()
    await rm(directory, { recursive: true, force: true })
  }
})
test('opens the sidebar task in its own editor without taking over the shared selection', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'asana-task-editor-'))
  const workspace = { id: 'ws-1', path: directory, hostId: 'local', kind: 'folder', name: 'Editor fixture', branch: null }
  const host = mockHost({ capabilities: [...capabilities, 'workspace:write'], secrets: { 'connection.v1': JSON.stringify(input) }, results: {
    'workspace.readContext': { workspaceId: workspace.id, branch: '', displayName: workspace.name, terminals: [] },
    'workspace.list': { workspaces: [workspace], truncated: false },
    'editor.open': { opened: true },
  } })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a') }, { host })
  const model = createPanelState((name, ...[input]) => worker.request(name, input), () => {})
  try {
    const task = { id: exampleDetail.id, project: '12' }
    const request = { ...task, workspaceId: workspace.id }
    await worker.request('project.bind', { id: task.project, scope: 'repo-a' })
    await assert.rejects(worker.request('view.openEditor', { ...request, workspaceId: 'stale' }), /Workspace or project changed/)
    await worker.request('view.openEditor', request)
    const { workspaceId, path } = record(host.callsOf('editor.open')[0])
    assert.equal(workspaceId, workspace.id)
    if (typeof path !== 'string') throw Error('Missing editor path')
    const target = readEditorTask(await readFile(join(directory, path), 'utf8'))
    assert.deepEqual(target, task)
    const writes = host.callsOf('storage.set').length
    await model.reload(target)
    assert.equal(model.state.detail?.id, task.id)
    assert.equal(host.callsOf('storage.set').length, writes)
    await worker.request('project.bind', { id: '13', scope: 'repo-a' })
    const reboundWrites = host.callsOf('storage.set').length
    await model.reload()
    assert.equal(model.state.config?.binding?.id, '13')
    assert.equal(model.state.project?.id, task.project)
    assert.equal(model.state.detail?.id, task.id)
    await assert.rejects(worker.request('view.openEditor', request), /Workspace or project changed/)
    await worker.request('view.openEditor', { ...request, id: '123', fromLinkedTask: true })
    model.back()
    assert.equal(model.state.detailId, '')
    assert.equal(host.callsOf('storage.set').length, reboundWrites)
    await worker.request('project.bind', { id: task.project, scope: 'repo-a' })
    await writeFile(join(directory, path), JSON.stringify({ ...task, id: '123' }))
    await assert.rejects(worker.request('view.openEditor', request), /launcher no longer matches/)
    assert.equal(host.callsOf('editor.open').length, 2)
  } finally {
    model.dispose()
    await worker.deactivate()
    await rm(directory, { recursive: true, force: true })
  }
})
test('shares reads across views and invalidates them on refresh or token changes', async () => {
  let listCalls = 0, detailCalls = 0
  const host = mockHost({ capabilities, secrets: { 'connection.v1': JSON.stringify({ token: input.token }) } })
  const client = {
    ...fake,
    issues: async () => { listCalls++; return { items: [], next: null } },
    detail: async () => { detailCalls++; return exampleDetail },
  }
  const worker = await mountWorker({ default: createWorker(() => client, async () => 'repo-a') }, { host })
  const list = { project: '12', cursor: null, tab: 'mine' as const }
  const detail = { id: '42', project: '12' }
  await Promise.all([worker.request('issues.list', list), worker.request('issues.list', list)])
  await worker.request('issues.detail', detail)
  await worker.request('connection.read')
  await worker.request('issues.list', list)
  await worker.request('issues.detail', detail)
  assert.equal(listCalls, 1)
  assert.equal(detailCalls, 1)
  await worker.request('data.refresh')
  await worker.request('issues.list', list)
  await worker.request('issues.list', { ...list, tab: 'all' })
  await worker.request('issues.detail', detail)
  assert.equal(listCalls, 3)
  assert.equal(detailCalls, 2)
  await worker.request('connection.save', { ...input, token: 'changed-token' })
  await worker.request('issues.detail', detail)
  assert.equal(detailCalls, 3)
  await worker.request('connection.remove')
  await assert.rejects(worker.request('issues.detail', detail), /Connect/)
  await worker.deactivate()
})

test('Asana token storage uses encrypted secrets; metadata never returns a token', async () => {
  const host = mockHost({ capabilities })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a') }, { host })
  const saved = await worker.request('connection.save', input)
  assert.equal(saved.configured, true)
  assert.ok(!JSON.stringify(saved).includes(input.token))
  assert.equal(JSON.parse(host.data().secrets['connection.v1'] as string).token, input.token)
  await worker.request('connection.remove')
  assert.equal((await worker.request('connection.read')).configured, false)
  await assert.rejects(worker.request('issues.detail', { id: '42' }), /Connect/)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
test('project bindings are restored per workspace and stale workspace writes are rejected', async () => {
  let scope = 'repo-a'
  const host = mockHost({ capabilities, secrets: { 'connection.v1': JSON.stringify({ token: input.token }) } })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => scope) }, { host })
  await worker.request('project.bind', { id: '12', scope: 'repo-a' })
  assert.equal((await worker.request('connection.read')).binding?.id, '12')
  scope = 'repo-b'
  assert.equal((await worker.request('connection.read')).binding, null)
  await assert.rejects(worker.request('project.bind', { id: '13', scope: 'repo-a' }), /Workspace changed/)
  await worker.request('project.bind', { id: '13', scope: 'repo-b' })
  scope = 'repo-a'
  assert.equal((await worker.request('connection.read')).binding?.id, '12')
  assert.ok(!JSON.stringify(host.data().storage).includes(input.token))
  await worker.deactivate()
})
test('invalid tokens do not overwrite existing credentials and Mine/All preference survives reopening', async () => {
  const raw = JSON.stringify({ token: input.token })
  const host = mockHost({ capabilities, secrets: { 'connection.v1': raw } })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a') }, { host })
  await assert.rejects(worker.request('connection.save', { url: '', token: 'bad\nheader' }), /valid API token/)
  assert.equal(host.data().secrets['connection.v1'], raw)
  await worker.request('view.save', { tab: 'all' })
  assert.equal((await worker.request('connection.read')).tab, 'all')
  await worker.deactivate()
})

test('Show subtasks defaults on and persists its own saved preference', async () => {
  const host = mockHost({ capabilities, secrets: { 'connection.v1': JSON.stringify({ token: input.token }) } })
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a') }, { host })
  assert.equal((await worker.request('connection.read')).showSubtasks, true)
  await worker.request('subtasks.preference.save', { enabled: false })
  assert.equal((await worker.request('connection.read')).showSubtasks, false)
  assert.equal(host.data().storage['showSubtasks.v1'], false)
  await worker.request('subtasks.preference.save', { enabled: true })
  assert.equal((await worker.request('connection.read')).showSubtasks, true)
  await worker.deactivate()
})

async function mcpHarness(path: string, makeClient: typeof asanaClient | ((kind: 'asana', config: any) => any) = () => ({ ...fake, detail: async (id: string) => ({ ...exampleDetail, id }) }),
  runCli?: (args: string[], signal?: AbortSignal) => Promise<unknown>) {
  const scope = JSON.stringify(['local', path])
  const storage: Record<string, any> = { 'bindings.v1': { [scope]: { id: '12', name: 'Fixture project' } } }
  const handlers: Record<string, (input?: any, context?: PanelRequestContext) => Promise<any> | any> = {}
  const workspaces = [
    { id: 'ws-a', path, hostId: 'local', projectId: 'repo', kind: 'worktree', name: 'A', branch: 'main' },
    { id: 'ws-b', path, hostId: 'local', projectId: 'repo', kind: 'worktree', name: 'B', branch: 'main' },
  ]
  let focused = 'ws-a'
  let token = input.token
  let queuedContextRead: (() => Promise<void>) | undefined
  const orca: any = {
    grantedCapabilities: capabilities,
    hooks: { on: () => ({ dispose() {} }) },
    commands: { register: () => ({ dispose() {} }) },
    panels: { handle: (name: string, handler: (input?: any, context?: PanelRequestContext) => unknown) => { handlers[name] = handler }, post() {} },
    log: () => {},
    host: { call: async (method: string, args: any = {}) => {
      if (method === 'workspace.readContext') {
        const wait = queuedContextRead
        queuedContextRead = undefined
        if (wait) await wait()
        return { workspaceId: focused, branch: 'main', displayName: 'Repo', terminals: [] }
      }
      if (method === 'workspace.list') return { workspaces, truncated: false }
      if (method === 'project.list') return { projects: [{ id: 'repo', name: 'Repo', path, hostId: 'local', kind: 'git' }], truncated: false }
      if (method === 'secrets.get') return { value: JSON.stringify({ token }) }
      if (method === 'storage.get') return { value: storage[args.key] }
      if (method === 'storage.set') { storage[args.key] = args.value; return { ok: true } }
      throw Error(`Unexpected host call: ${method}`)
    } },
  }
  let readMcp!: McpHandler
  await createWorker(makeClient as any, async () => scope, runCli, async read => {
    readMcp = read
    handlers.readTask = caller => read(caller, { method: 'current' })
    return async () => {}
  })(orca)
  return { handlers, storage, readMcp, setToken(value: string) { token = value }, focus(id: string) { focused = id }, delayNextContext() {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    queuedContextRead = () => gate
    return release
  } }
}

test('editor presence and task routing follow the active workspace and close with the editor', async () => {
  const calls: string[][] = []
  const harness = await mcpHarness('C:/repo', undefined, async args => {
    calls.push(args)
    return args[1] === 'list' ? { plugins: [{ pluginKey: 'local.asana' }] } : {}
  })
  const { handlers } = harness
  const lifetime = new AbortController()
  const editor: PanelRequestContext = { panel: { id: 'editor', surface: 'editor', contributionId: 'workspace-view' }, signal: lifetime.signal }
  const sidebar: PanelRequestContext = { panel: { id: 'sidebar', surface: 'panel', contributionId: 'issues' }, signal: new AbortController().signal }
  const workspace = { workspaceId: 'ws-a' }
  const origin = { ...workspace, project: '12' }
  const read = () => handlers['sidebar.read'](workspace)
  const watching = handlers['sidebar.watchEditor'](origin, editor)
  assert.deepEqual(await read(), { ...workspace, task: null })
  assert.deepEqual(await handlers['sidebar.select']({ ...origin, id: '42' }, editor), { opened: true })
  assert.deepEqual(calls.map(args => args.slice(0, 5)), [
    ['plugin', 'list', '--environment', 'local', '--json'],
    ['plugin', 'open', 'local.asana', '--panel', 'issues'],
  ])
  assert.deepEqual((await handlers['connection.read']()).editorSidebar, { ...workspace, task: { id: '42', project: '12' } })
  const renewal = new AbortController()
  const renewedEditor = { ...editor, signal: renewal.signal }
  const renewed = handlers['sidebar.watchEditor'](origin, renewedEditor)
  lifetime.abort()
  await watching
  assert.equal((await read()).task.id, '42')
  const otherEditor = new AbortController()
  const alsoWatching = handlers['sidebar.watchEditor'](origin, { panel: { ...editor.panel, id: 'other-editor' }, signal: otherEditor.signal })
  assert.equal((await read()).task.id, '42')
  harness.focus('ws-b')
  assert.deepEqual(await handlers['sidebar.select']({ ...origin, id: '43' }, renewedEditor), { opened: false })
  assert.equal((await handlers['connection.read']()).editorSidebar, undefined)
  harness.focus('ws-a')
  assert.deepEqual(await handlers['sidebar.select']({ ...origin, id: '43' }, renewedEditor), { opened: true })
  await handlers['sidebar.clear']({ ...origin, id: '42' }, sidebar)
  assert.equal((await read()).task.id, '43')
  await handlers['sidebar.clear']({ ...origin, id: '43' }, sidebar)
  assert.deepEqual(await read(), { ...workspace, task: null })
  renewal.abort()
  await renewed
  assert.deepEqual(await read(), { ...workspace, task: null })
  otherEditor.abort()
  await alsoWatching
  assert.equal(await read(), null)
})

test('a pending reveal stays in its source workspace and restores the selection when the editor returns', async () => {
  const calls: string[][] = []
  let releaseList: () => void = () => {}
  let started: () => void = () => {}
  const listing = new Promise<void>(resolve => { started = resolve })
  const delayedList = new Promise<void>(resolve => { releaseList = resolve })
  const harness = await mcpHarness('C:/repo', undefined, async args => {
    calls.push(args)
    if (args[1] === 'list') {
      started()
      await delayedList
      return { plugins: [{ pluginKey: 'local.asana' }] }
    }
    return {}
  })
  const { handlers } = harness
  const lifetime = new AbortController()
  const panel: PanelRequestContext['panel'] = { id: 'editor', surface: 'editor', contributionId: 'workspace-view' }
  const editor = { panel, signal: lifetime.signal }
  const origin = { workspaceId: 'ws-a', project: '12' }
  const watching = handlers['sidebar.watchEditor'](origin, editor)
  const selected = handlers['sidebar.select']({ ...origin, id: '42' }, editor)
  await listing
  harness.focus('ws-b')
  lifetime.abort()
  releaseList()
  await watching
  assert.deepEqual(await selected, { opened: true })
  assert.deepEqual(calls.map(args => args[1]), ['list'])
  assert.equal(await handlers['sidebar.read']({ workspaceId: 'ws-b' }), null)
  assert.equal(await handlers['sidebar.read']({ workspaceId: 'ws-a' }), null)
  harness.focus('ws-a')
  const returning = new AbortController()
  const resumed = handlers['sidebar.watchEditor'](origin, { panel: { ...panel, id: 'returning' }, signal: returning.signal })
  assert.deepEqual((await handlers['connection.read']()).editorSidebar, { workspaceId: 'ws-a', task: { id: '42', project: '12' } })
  returning.abort()
  await resumed
})

test('MCP selection isolates same-repository workspaces and serves a background caller', async () => {
  const harness = await mcpHarness('C:/repo')
  const scope = JSON.stringify(['local', 'C:/repo'])
  await harness.handlers['tasks.selection.save']({ workspaceId: 'ws-a', scope, project: '12', id: '42' })
  harness.focus('ws-b')
  await harness.handlers['tasks.selection.save']({ workspaceId: 'ws-b', scope, project: '12', id: '43' })
  assert.equal((await harness.handlers.readTask({ cwd: 'C:/repo', workspaceId: 'ws-a' })).id, '42')
  assert.equal((await harness.handlers.readTask({ cwd: 'C:/repo', workspaceId: 'ws-b' })).id, '43')
  await assert.rejects(harness.handlers.readTask({ cwd: 'C:/repo', workspaceId: 'ws-unknown' }), /does not match/)
  await assert.rejects(harness.handlers['tasks.selection.save']({ workspaceId: 'ws-a', scope, project: '12', id: '44' }), /Workspace changed/)
  assert.equal(new Set(Object.keys(harness.storage).filter(key => key.startsWith('current-task.v1.'))).size, 2)
})

test('macOS MCP matches a physical cwd to an aliased workspace and still requires an unambiguous identity', async () => {
  if (process.platform !== 'darwin') return
  const directory = await mkdtemp(join(tmpdir(), 'asana-cwd-'))
  try {
    const alias = join(directory, 'workspace')
    const cwd = await realpath(directory)
    await symlink(cwd, alias, 'dir')
    const harness = await mcpHarness(alias)
    const scope = JSON.stringify(['local', alias])
    await harness.handlers['tasks.selection.save']({ workspaceId: 'ws-a', scope, project: '12', id: '42' })
    assert.equal((await harness.handlers.readTask({ cwd, workspaceId: 'ws-a' })).id, '42')
    await assert.rejects(harness.handlers.readTask({ cwd }), /unambiguous/)
    await assert.rejects(harness.handlers.readTask({ cwd: tmpdir(), workspaceId: 'ws-a' }), /does not match/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('Back and passive workspace switches preserve a newer Asana selection from another view', async () => {
  const harness = await mcpHarness('C:/repo')
  const selection = { workspaceId: 'ws-a', scope: JSON.stringify(['local', 'C:/repo']), project: '12' }
  await harness.handlers['tasks.selection.save']({ ...selection, id: '42', revision: 'first' })
  await harness.handlers['tasks.selection.save']({ ...selection, id: '42', revision: 'second' })
  await harness.handlers['tasks.selection.save']({ ...selection, id: '43', revision: 'passive', expectedId: null })
  await harness.handlers['tasks.selection.save']({ ...selection, id: null, expectedId: '42', expectedRevision: 'first' })
  assert.ok(await harness.handlers.readTask({ cwd: 'C:/repo', workspaceId: 'ws-a' }))
  await harness.handlers['tasks.selection.save']({ ...selection, id: null, expectedId: '42', expectedRevision: 'second' })
  assert.equal(await harness.handlers.readTask({ cwd: 'C:/repo', workspaceId: 'ws-a' }), null)
})

test('MCP rejects a selection change while Asana detail is loading', async () => {
  let release!: (value: typeof exampleDetail) => void
  const harness = await mcpHarness('C:/repo', () => ({ ...fake, detail: () => new Promise<typeof exampleDetail>(resolve => { release = resolve }) }))
  const scope = JSON.stringify(['local', 'C:/repo'])
  await harness.handlers['tasks.selection.save']({ workspaceId: 'ws-a', scope, project: '12', id: '42' })
  const result = harness.handlers.readTask({ cwd: 'C:/repo', workspaceId: 'ws-a' })
  while (!release) await new Promise(resolve => setTimeout(resolve, 0))
  await harness.handlers['tasks.selection.save']({ workspaceId: 'ws-a', scope, project: '12', id: '43' })
  release(exampleDetail)
  await assert.rejects(result, /selection.*changed/)
})

test('deletion prompts omit metadata and only mention existing subtasks', () => {
  assert.equal(deletionMessage({ kind: 'task', gid: '42', name: '測試子任務', projects: ['QA'], subtasks: 0 }), '確定要刪除「測試子任務」嗎？')
  const preview = deletionMessage({ kind: 'comment', gid: '9', taskId: '42', task: 'Test', author: 'Pat', text: 'hello\n$(exit)' })
  assert.equal(preview, '確定要刪除這則留言嗎？\n\n「hello $(exit)」')
})

test('deletion verifies task and own comment, prompts once per item and never retries', async () => {
  const deleted: string[] = []
  const dialogs: string[] = []
  let author = '7', subtype = 'comment_added', title = 'Fix crash'
  const makeClient = (config: { token: string }) => asanaClient(config, async (url, init) => {
    const path = new URL(url).pathname
    if (init.method === 'DELETE') {
      assert.equal(init.body, undefined)
      assert.equal(init.redirect, 'manual')
      deleted.push(path)
      return Response.json({ data: {} })
    }
    if (path.endsWith('/users/me')) return Response.json({ data: { gid: '7' } })
    if (path.endsWith('/tasks/42')) return Response.json({ data: { gid: '42', name: title, projects: [{ gid: '2', name: 'QA' }], num_subtasks: 3 } })
    if (path.endsWith('/stories/55')) return Response.json({ data: {
      gid: '55', resource_subtype: subtype, text: 'Ready', created_by: { gid: author, name: 'Sam' }, target: { gid: '42', name: title },
    } })
    throw Error('Unexpected URL')
  })
  let answer: () => boolean | Promise<boolean> = () => false
  const harness = await mcpHarness('C:/repo', makeClient)
  const confirm = async (message: string) => {
    dialogs.push(message)
    return answer()
  }
  const caller = { cwd: 'C:/repo', workspaceId: 'ws-a' }
  const controller = new AbortController()
  const task = () => harness.readMcp(caller, { method: 'delete_task', input: { task_gid: '42' }, confirm, signal: controller.signal })
  const comment = (task_gid = '42') => harness.readMcp(caller, { method: 'delete_comment', input: { task_gid, story_gid: '55' }, confirm, signal: controller.signal })
  await assert.rejects(comment('43'), /verify/)
  author = '8'
  await assert.rejects(comment(), /connected Asana user/)
  author = '7'
  subtype = 'assigned'
  await assert.rejects(comment(), /verify/)
  subtype = 'comment_added'
  assert.equal(dialogs.length, 0)
  assert.deepEqual(await comment(), { deleted: false, gid: '55' })
  assert.equal(dialogs[0], '確定要刪除這則留言嗎？\n\n「Ready」')
  answer = () => { title = 'Changed'; return true }
  await assert.rejects(task(), /changed/)
  assert.equal(dialogs[1], '確定要刪除「Fix crash」嗎？\n此任務包含 3 個子任務。')
  answer = () => { harness.setToken('different'); return true }
  await assert.rejects(comment(), /changed/)
  assert.deepEqual(deleted, [])
  answer = async () => {
    await assert.rejects(comment(), /Another Asana deletion/)
    return true
  }
  await task()
  answer = () => true
  await comment()
  answer = () => { controller.abort(); return true }
  await assert.rejects(task(), /abort/i)
  assert.deepEqual(deleted, ['/api/1.0/tasks/42', '/api/1.0/stories/55'])
})

test('MCP writes require a matching workspace and invalidate cached subtasks', async () => {
  let reads = 0
  const writes: string[] = []
  const harness = await mcpHarness('C:/repo', () => ({
    ...fake,
    async subtasks() { reads++; return [] },
    async write(request: Parameters<ReturnType<typeof asanaClient>['write']>[0]) {
      writes.push(request.input.task_gid)
      return { gid: '99' }
    },
  }))
  const load = () => harness.handlers['issues.subtasks']({ id: '42' })
  await load()
  await load()
  assert.equal(reads, 1)
  const create = (cwd: string) => harness.readMcp({ cwd, workspaceId: 'ws-a' }, {
    method: 'create_subtask', input: { task_gid: '42', name: 'Test' },
  })
  await assert.rejects(create('C:/elsewhere'), /does not match/)
  assert.deepEqual(await create('C:/repo'), { gid: '99' })
  assert.deepEqual(writes, ['42'])
  await load()
  assert.equal(reads, 2)
})

test('MCP browse tools authorize the caller and discard results after a token change', async () => {
  let calls = 0
  let release!: () => void
  const started = new Promise<void>(resolve => { release = resolve })
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const harness = await mcpHarness('C:/repo', () => ({
    ...fake, async browseProjects() {
      calls++
      release()
      await pending
      return { projects: [], next_cursor: null }
    },
  }))
  const request = { method: 'projects', input: { query: '' } } as const
  await assert.rejects(harness.readMcp({ cwd: 'C:/elsewhere', workspaceId: 'ws-a' }, request), /does not match/)
  await assert.rejects(harness.readMcp({ cwd: 'C:/repo' }, request), /unambiguous/)
  assert.equal(calls, 0)
  harness.focus('ws-b')
  harness.storage['bindings.v1'] = {}
  const result = harness.readMcp({ cwd: 'C:/repo', workspaceId: 'ws-a' }, request)
  await started
  harness.setToken('changed-token')
  finish()
  await assert.rejects(result, /connection changed/)
  assert.equal(calls, 1)
})

test('selection writes serialize by arrival so an earlier slow select cannot overwrite a later clear', async () => {
  const harness = await mcpHarness('C:/repo')
  const scope = JSON.stringify(['local', 'C:/repo'])
  const release = harness.delayNextContext()
  const earlierSelect = harness.handlers['tasks.selection.save']({ workspaceId: 'ws-a', scope, project: '12', id: '42' })
  const laterClear = harness.handlers['tasks.selection.save']({ workspaceId: 'ws-a', scope, project: '12', id: null })
  release()
  await Promise.all([earlierSelect, laterClear])
  const selectionKey = Object.keys(harness.storage).find(key => key.startsWith('current-task.v1.'))
  assert.equal(harness.storage[selectionKey!], null)
})

test('get_current_task reads a current task and subtasks through asanaClient fixture transport', async () => {
  const paths: string[] = []
  const request = async (value: string | URL | Request) => {
    const url = new URL(value.toString())
    paths.push(url.pathname)
    if (url.pathname === '/api/1.0/tasks/42') return new Response(JSON.stringify({ data: {
      gid: '42', name: 'Fixture task', notes: 'Local fixture notes', html_notes: '', completed: false,
      permalink_url: 'https://app.asana.com/0/12/42',
      memberships: [], parent: { gid: '41', name: 'Fixture parent', permalink_url: 'https://app.asana.com/0/12/41' },
    } }))
    if (url.pathname === '/api/1.0/tasks/42/stories') {
      const start = url.searchParams.get('offset') === 'after-30' ? 30 : 0
      const end = start ? 35 : 30
      return new Response(JSON.stringify({ data: Array.from({ length: end - start }, (_, index) => {
        const number = start + index + 1
        return { gid: String(number), resource_subtype: 'comment_added', text: `Comment ${number}`, created_at: new Date(Date.UTC(2026, 0, number)).toISOString(), created_by: { name: 'Fixture user' } }
      }), next_page: start ? null : { offset: 'after-30' } }))
    }
    if (url.pathname === '/api/1.0/tasks/42/subtasks') return new Response(JSON.stringify({ data: [{ gid: '43', name: 'Fixture subtask', completed: false, permalink_url: 'https://app.asana.com/0/12/43', memberships: [{ project: { gid: '12' } }] }], next_page: null }))
    if (url.pathname === '/api/1.0/attachments') throw Error('MCP must not request images')
    throw Error(`Unexpected fixture request ${url.pathname}`)
  }
  const clientFactory = (config: any) => asanaClient(config, async (url, init) => {
    const authorization = new Headers(init?.headers).get('authorization')
    assert.equal(authorization, 'Bearer test-only-token')
    return request(url)
  })
  const workspacePath = process.platform === 'win32' ? 'C:/Code/orca-plugin' : '/code/orca-plugin'
  const harness = await mcpHarness(workspacePath, clientFactory)
  const scope = JSON.stringify(['local', workspacePath])
  await harness.handlers['tasks.selection.save']({ workspaceId: 'ws-a', scope, project: '12', id: '42' })
  const task = await harness.handlers.readTask({ cwd: process.platform === 'win32' ? 'c:/code/ORCA-PLUGIN' : workspacePath, workspaceId: 'ws-a' })
  assert.equal(task.title, 'Fixture task')
  assert.equal(task.description, 'Local fixture notes')
  assert.equal(task.comments.length, 30)
  assert.deepEqual(task.comments.slice(-5).map((comment: any) => comment.id), ['31', '32', '33', '34', '35'])
  assert.equal((await harness.handlers['issues.subtasks']({ id: '42' }))[0].id, '43')
  assert.equal(paths.filter(path => path.endsWith('/stories')).length, 2)
  assert.equal(paths.includes('/api/1.0/attachments'), false)
})

test('legacy workspace context resolves to the stable worktree for sidebar and Agent launch', async () => {
  const workspace = { id: 'identity:wt2:local:example', path: 'C:/Code/repo', projectId: 'repo', kind: 'worktree' as const, hostId: 'local', name: 'Repo', branch: 'main' }
  const host = mockHost({ capabilities: [...capabilities, 'agent:launch'], results: {
    'workspace.readContext': { workspaceId: 'repo::c:\\code\\REPO', branch: 'main', displayName: 'Repo', terminals: [] },
    'workspace.list': { workspaces: [workspace], truncated: false },
    'project.list': { projects: [{ id: 'repo', name: 'Repo', path: workspace.path, hostId: 'local', kind: 'git' }], truncated: false },
  } })
  const worker = await mountWorker({ default: createWorker(() => fake, undefined, async () => ({ agents: [] })) }, { host })
  assert.equal((await worker.request('connection.read')).workspaceId, workspace.id)
  assert.equal((await worker.request('agent.options', undefined)).workspaceId, workspace.id)
  host.respond('workspace.list', { workspaces: [workspace, { ...workspace, id: 'duplicate' }], truncated: false })
  assert.equal((await worker.request('connection.read')).workspaceId, null)
  await assert.rejects(worker.request('agent.options', undefined), /Workspace changed/)
  host.respond('workspace.readContext', { workspaceId: 'remote::/Users/test/repo', branch: 'main', displayName: 'Repo', terminals: [] })
  const remote = await worker.request('connection.read')
  assert.equal(remote.workspaceId, null)
  assert.equal('scope' in remote, false)
  assert.equal(remote.binding, null)
  await assert.rejects(worker.request('project.bind', { id: '12', scope: 'source:asana' }), /Workspace changed/)
  host.respond('workspace.readContext', { workspaceId: workspace.id, branch: 'main', displayName: 'Repo', terminals: [] })
  assert.equal((await worker.request('connection.read')).workspaceId, workspace.id)
  const mac = { ...workspace, path: '/Users/test/repo' }
  host.respond('workspace.list', { workspaces: [mac], truncated: false })
  host.respond('workspace.readContext', { workspaceId: 'repo::/Users/test/repo', branch: 'main', displayName: 'Repo', terminals: [] })
  assert.equal((await worker.request('connection.read')).workspaceId, workspace.id)
  host.respond('workspace.readContext', { workspaceId: 'repo::/Users/test/Repo', branch: 'main', displayName: 'Repo', terminals: [] })
  assert.equal((await worker.request('connection.read')).workspaceId, null)
  await worker.deactivate()
})

test('Asana video playback opens the asset in the focused workspace and rejects invalid requests', async () => {
  const workspace = { id: 'identity:wt2:local:video', path: 'C:/Code/repo', projectId: 'repo', kind: 'worktree' as const, hostId: 'local', name: 'Repo', branch: 'main' }
  const context = { workspaceId: 'repo::C:/Code/repo', branch: 'main', displayName: 'Repo', terminals: [] }
  const host = mockHost({ capabilities, results: {
    'workspace.readContext': context,
    'workspace.list': { workspaces: [workspace], truncated: false },
    'project.list': { projects: [{ id: 'repo', name: 'Repo', path: workspace.path, hostId: 'local', kind: 'git' }], truncated: false },
  } })
  const calls: string[][] = []
  const worker = await mountWorker({ default: createWorker(() => fake, undefined, async (args, signal) => {
    assert.ok(signal instanceof AbortSignal)
    calls.push(args)
    return {}
  }) }, { host })
  const request = { id: '123456', workspaceId: workspace.id }
  assert.deepEqual(await worker.request('attachments.play', request), { opened: true })
  await assert.rejects(worker.request('attachments.play', { ...request, id: '123&redirect=example.com' }), /Invalid Asana attachment ID/)
  host.respond('workspace.readContext', { ...context, workspaceId: 'ws-other' })
  await assert.rejects(worker.request('attachments.play', request), /Workspace changed/)
  assert.deepEqual(calls, [[
    'tab', 'create', '--worktree', workspace.id, '--url',
    'https://app.asana.com/app/asana/-/get_asset?asset_id=123456', '--focus', '--json',
  ]])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('Agent handoff discovers available CLIs and only launches in the still-focused workspace', async () => {
  const host = mockHost({ capabilities: [...capabilities, 'workspace:read', 'agent:launch'], results: {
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
  assert.deepEqual(await worker.request('agent.launch', { workspaceId: 'ws-1', agent: 'codex', prompt: 'Reviewed task' }), { started: true })
  assert.deepEqual(calls.map(args => args.slice(0, 4)), [
    ['agent', 'installed', '--worktree', 'id:ws-1'],
    ['agent', 'launch', '--agent', 'codex'],
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('Agent handoff rejects a changed workspace before launch', async () => {
  const host = mockHost({ capabilities: [...capabilities, 'workspace:read', 'agent:launch'], results: {
    'workspace.readContext': { workspaceId: 'ws-other', branch: 'main', displayName: 'Other', terminals: [] },
    'workspace.list': { workspaces: [{ id: 'ws-other', path: '/other', hostId: 'local', kind: 'worktree', name: 'Other', branch: 'main' }], truncated: false },
  } })
  let calls = 0
  const worker = await mountWorker({ default: createWorker(() => fake, async () => 'repo-a', async () => { calls++; return {} }) }, { host })
  await assert.rejects(worker.request('agent.launch', { workspaceId: 'ws-1', agent: 'codex', prompt: 'Reviewed task' }), /Workspace changed/)
  assert.equal(calls, 0)
  await worker.deactivate()
})
