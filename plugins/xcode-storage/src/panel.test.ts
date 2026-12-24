import { plugin } from 'orca'
import { assert, mockHost, mount, test, type MockRequests } from 'orca/testing'
import { createStoragePanel } from './panel'
import type { CacheFolder, FolderSelection } from './protocol'

const folder = (id: string, missing = false, size: number | null = null): CacheFolder =>
  ({ id, name: id, workspace: '/' + id, missing, size, identity: 'identity:' + id })
const first = {
  ...folder('Example-hash', true, 1024), name: 'Example',
  workspace: '/private/eas-build-local-nodejs/b548bc22-2d9e-4c89-b3c3-a73e8a3c1382/build/Example.xcworkspace',
}
const second = { ...folder('SharedCache'), workspace: null }
const folderAction = (id: string) => 'folder:' + JSON.stringify(id)

async function preview(requests: MockRequests, exercise: (view: ReturnType<typeof createStoragePanel>, html: () => string) => Promise<void>) {
  let rendered = ''
  const lifecycle = new AbortController()
  const mounted = await mount(() => null, { host: mockHost({ requests }) })
  const panel = createStoragePanel({ frame: { locale: 'en-US', plugin }, signal: lifecycle.signal, draw: html => { rendered = html } })
  try {
    await panel.refresh()
    await exercise(panel, () => rendered)
    assert.deepEqual(mounted.errors, [])
    assert.deepEqual(mounted.refusals, [])
  } finally {
    lifecycle.abort()
    await mounted.unmount()
  }
}

test('preselects missing workspaces, requires confirmation, and rescans after removing only the selected folder', async () => {
  let scans = 0
  const requests: FolderSelection[][] = []
  await preview({
    'storage.scan': () => ({ supported: true, folders: ++scans === 1 ? [first, second] : [second] }),
    'storage.remove': input => {
      assert.equal(input.confirmed, true)
      requests.push(input.folders)
      return { removed: [first.id], errors: [] }
    },
  }, async (panel, html) => {
    assert.match(html(), /data-action="folder:&quot;Example-hash&quot;" checked><span>EAS local build · b548bc22/)
    assert.match(html(), /Workspace missing/)
    await panel.act('delete')
    await panel.act('review')
    assert.match(html(), /Total known size is 1 KiB/)
    assert.match(html(), /<li>Example-hash<\/li>/)
    await panel.act('cancel')
    assert.deepEqual(requests, [])
    await panel.act('review')
    await panel.act('delete')
    assert.deepEqual(requests, [[{ id: first.id, identity: first.identity }]])
    assert.equal(scans, 2)
    assert.match(html(), /Deleted 1 folder\./)
    assert.match(html(), /SharedCache/)
    assert.equal(html().includes('Example-hash'), false)
  })
})

test('groups folders by size and supports group and missing-workspace selection', async () => {
  const current = { ...folder('active', false, 4096), name: 'Example' }
  const shared = { ...second, size: 6144 }
  await preview({
    'storage.scan': { supported: true, folders: [current, first, shared, folder('other', false, 3072)] },
  }, async (panel, html) => {
    assert.match(html(), /Shared caches[\s\S]+Example · 2 folders[\s\S]+other · 1 folder/)
    await panel.act('group:"Example"', true)
    assert.match(html(), /Review deletion \(2\)/)
    await panel.act('group:"Example"', false)
    await panel.act('group:null', true)
    await panel.act('missing')
    await panel.act('review')
    assert.match(html(), /Total known size is 7 KiB/)
  })
})

test('preserves only surviving selections on refresh and reports removal errors', async () => {
  const stale = folder('stale', true)
  const active = folder('active')
  const added = folder('added', true)
  let scans = 0
  await preview({
    'storage.scan': () => {
      if (++scans === 1) throw Error('Scan failed')
      return { supported: true, folders: scans === 2 ? [first, stale, active] : [stale, active, added] }
    },
    'storage.remove': input => {
      assert.deepEqual(input.folders, [{ id: active.id, identity: active.identity }])
      return { removed: [], errors: ['Folder could not be deleted'] }
    },
  }, async (panel, html) => {
    assert.match(html(), /Scan failed/)
    await panel.act('refresh')
    assert.match(html(), /data-action="folder:&quot;stale&quot;" checked/)
    await panel.act(folderAction('stale'), false)
    await panel.act(folderAction('active'), true)
    await panel.act('refresh')
    assert.equal(html().includes('Example-hash'), false)
    assert.match(html(), /data-action="folder:&quot;active&quot;" checked/)
    await panel.act('review')
    await panel.act('delete')
    assert.match(html(), /Folder could not be deleted/)
    assert.equal(html().includes('folder:&quot;active&quot;" checked'), false)
  })
})

test('keeps carriage-return and newline folder IDs distinct through checkbox selection', async () => {
  const carriageReturn = folder('Build\rCache')
  const newline = folder('Build\nCache')
  const requests: FolderSelection[][] = []
  await preview({
    'storage.scan': { supported: true, folders: [carriageReturn, newline] },
    'storage.remove': input => {
      requests.push(input.folders)
      return { removed: [], errors: [] }
    },
  }, async (panel, html) => {
    assert.ok(html().includes('data-action="folder:&quot;Build\\rCache&quot;"'))
    assert.ok(html().includes('data-action="folder:&quot;Build\\nCache&quot;"'))
    await panel.act(folderAction(carriageReturn.id), true)
    await panel.act('review')
    await panel.act('delete')
    assert.deepEqual(requests, [[{ id: carriageReturn.id, identity: carriageReturn.identity }]])
  })
})

test('keeps cached folders visible and disables controls while refreshing', async () => {
  let scans = 0
  let finish!: (value: { supported: boolean; folders: CacheFolder[] }) => void
  const delayed = new Promise<{ supported: boolean; folders: CacheFolder[] }>(resolve => { finish = resolve })
  await preview({
    'storage.scan': () => ++scans === 1 ? { supported: true, folders: [first] } : delayed,
  }, async (panel, html) => {
    const refresh = panel.refresh()
    assert.match(html(), /class="status-toast" role="status">Updating DerivedData/)
    assert.match(html(), /<section aria-busy="true">/)
    assert.match(html(), /data-action="folder:&quot;Example-hash&quot;" checked disabled/)
    assert.match(html(), /EAS local build/)
    finish({ supported: true, folders: [first] })
    await refresh
    assert.match(html(), /<section aria-busy="false">/)
    assert.equal(html().includes('Updating DerivedData'), false)
  })
})
