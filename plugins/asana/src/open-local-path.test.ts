import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { resolveOpenTarget } from './open-local-path.ts'
import { createWorker } from './worker.ts'

const noWorkspace = async () => { throw Error('Absolute paths should not need a workspace') }

test('absolute paths and network shares preserve spaces under each platform', async () => {
  assert.deepEqual(await resolveOpenTarget({
    value: 'file:///C:/Build%20Results/report.txt', platform: 'win32', workspacePath: noWorkspace,
  }), { kind: 'path', path: 'C:\\Build Results\\report.txt' })
  assert.deepEqual(await resolveOpenTarget({
    value: 'file:///Users/Shared/Build%20Results/report.txt', platform: 'darwin', workspacePath: noWorkspace,
  }), { kind: 'path', path: '/Users/Shared/Build Results/report.txt' })
  assert.deepEqual(await resolveOpenTarget({
    value: 'smb://nas/Shared%20Files/Q1 Report.pdf', platform: 'win32', workspacePath: noWorkspace,
  }), { kind: 'path', path: '\\\\nas\\Shared Files\\Q1 Report.pdf' })
  for (const value of ['\\\\nas\\Shared Files\\Q1 #Report.pdf', 'file://nas/Shared%20Files/Q1%20%23Report.pdf']) {
    assert.deepEqual(await resolveOpenTarget({
      value, platform: 'darwin', workspacePath: noWorkspace,
    }), { kind: 'smb', url: 'smb://nas/Shared%20Files/Q1%20%23Report.pdf' })
  }
})

test('explicit relative paths use the focused workspace and preserve internal spaces', async () => {
  assert.deepEqual(await resolveOpenTarget({
    value: '..\\Build Results\\report.txt', platform: 'win32', workspacePath: async () => 'C:\\repo\\worktree',
  }), { kind: 'path', path: 'C:\\repo\\Build Results\\report.txt' })
  assert.deepEqual(await resolveOpenTarget({
    value: './Build Results/report.txt', platform: 'darwin', workspacePath: async () => '/repo/worktree',
  }), { kind: 'path', path: '/repo/worktree/Build Results/report.txt' })
  await assert.rejects(resolveOpenTarget({
    value: './report.txt', platform: 'win32', workspacePath: async () => undefined,
  }), /Focus a local workspace/)
})

test('malformed paths and launch targets are rejected', async () => {
  for (const value of [
    'https://nas/share/file', 'file://nas/share/bad%ZZ.txt', 'file://nas/share/a%2Fb',
    'file://nas/share/a%00b', '\\\\?\\C:\\report.txt', '\\\\.\\C:\\report.txt',
    '\\\\nas\\pipe\\name', 'C:\\report.txt:stream', 'C:report.txt', 'report.txt',
    'C:\\file\n.txt', 'C:\\tools\\Launch.EXE', 'C:\\tools\\Launch.EXE. ',
    'C:\\tools\\Launch.lnk', 'smb://user@nas/share/file', 'smb://nas/share/Launch.app/Contents',
  ]) {
    await assert.rejects(resolveOpenTarget({ value, platform: 'win32', workspacePath: noWorkspace }))
  }
  await assert.rejects(resolveOpenTarget({
    value: 'C:\\docs\\report.txt', platform: 'darwin', workspacePath: noWorkspace,
  }))
})

test('paths.open rejects links to app bundles and only resolves a workspace for relative paths', async () => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return
  const temp = await mkdtemp(join(tmpdir(), 'orca-local-path-'))
  const workspace = { id: 'ws-1', path: temp, hostId: 'local', kind: 'folder', name: 'Path fixture', branch: null }
  const host = mockHost({ capabilities: ['workspace:read'], results: {
    'workspace.readContext': { workspaceId: workspace.id, branch: '', displayName: workspace.name, terminals: [] },
    'workspace.list': { workspaces: [workspace], truncated: false },
  } })
  try {
    const destination = join(temp, 'Launch.app')
    const link = join(temp, 'Shared Docs')
    await mkdir(destination)
    await symlink(destination, link, process.platform === 'win32' ? 'junction' : 'dir')
    const worker = await mountWorker({ default: createWorker() }, { host })
    try {
      await assert.rejects(worker.request('paths.open', { path: link }), /Executable files, shortcuts and apps/)
      assert.equal(host.callsOf('workspace.readContext').length, 0)
      await assert.rejects(worker.request('paths.open', { path: './Shared Docs' }), /Executable files, shortcuts and apps/)
      assert.equal(host.callsOf('workspace.readContext').length, 1)
    } finally {
      await worker.deactivate()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
