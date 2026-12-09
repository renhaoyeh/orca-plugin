import { plugin } from 'orca'
import { assert, mockHost, mount, test, type MockRequests } from 'orca/testing'
import { createIdentityPanel } from './panel'
import { state } from './fixtures'

const work = { host: 'github.com', login: 'work' }
const workAction = JSON.stringify(['github.com', 'work'])
const otherAction = JSON.stringify(['github.com', 'other'])
const workRows = [{ ...work, available: true }]
const workAuthor = { name: 'Work Author', email: 'work@example.test' }
const boundState = { ...state, identity: { ...state.identity, revision: 'bound' }, pushBinding: { ...work, managed: true } }

async function preview(requests: MockRequests, exercise: (view: ReturnType<typeof createIdentityPanel>, html: () => string) => Promise<void>) {
  let rendered = ''
  const lifecycle = new AbortController()
  const host = mockHost({ requests: {
    'identity.read': state, 'github.accounts': workRows, 'github.author': workAuthor, ...requests,
  } })
  const mounted = await mount(() => null, { host })
  const view = createIdentityPanel({ frame: { locale: 'en-US', plugin }, signal: lifecycle.signal, draw: html => { rendered = html } })
  try {
    await view.refresh()
    await exercise(view, () => rendered)
    assert.deepEqual(mounted.errors, [])
    assert.deepEqual(mounted.refusals, [])
  } finally {
    lifecycle.abort()
    await mounted.unmount()
  }
}

test('renders native account cards with escaped authors and no editable Git config', async () => {
  await preview({
    'github.accounts': [...workRows, { host: 'git.example.test', login: 'expired', available: false }],
    'github.author': { name: '<Work Author>', email: 'work@example.test' },
  }, async (_, html) => {
    assert.match(html(), /&lt;Work Author&gt; &lt;work@example.test&gt;/)
    assert.match(html(), /git.example.test · unavailable/)
    assert.match(html(), /None<\/h2>[\s\S]*>Active<\/span>/)
    assert.equal(html().includes('value='), false)
    assert.equal(html().includes(state.identity.repoPath), false)
    assert.equal(html().includes('data-action="none"'), false)
    assert.equal((html().match(/>Use<\/button>/g) ?? []).length, 1)
  })
})

test('Use binds then saves the loaded author with the new revision and None only unbinds', async () => {
  const calls: string[] = []
  await preview({
    'github.bind': input => {
      calls.push('bind')
      assert.deepEqual(input, { workspaceId: 'w', repoPath: state.identity.repoPath, revision: input.account ? 'demo' : 'bound', account: input.account ? work : null })
      return input.account ? boundState : { ...boundState, pushBinding: null }
    },
    'identity.save': input => {
      calls.push('save')
      assert.deepEqual(input, { workspaceId: 'w', repoPath: state.identity.repoPath, revision: 'bound', ...workAuthor })
      return { ...boundState, identity: { ...boundState.identity, ...workAuthor } }
    },
  }, async (view, html) => {
    await view.act(workAction)
    assert.deepEqual(calls, ['bind', 'save'])
    assert.match(html(), /work<\/h2>[\s\S]*>Active<\/span>/)
    assert.match(html(), /Saved\./)
    await view.act('none')
    assert.deepEqual(calls, ['bind', 'save', 'bind'])
    assert.match(html(), /None<\/h2>[\s\S]*>Active<\/span>/)
  })
})

test('errors preserve the binding already applied and keep the author retry available', async () => {
  await preview({
    'github.bind': () => boundState,
    'identity.save': () => { throw Error('Config is locked') },
  }, async (view, html) => {
    await view.act(workAction)
    assert.match(html(), /The account was switched, but the author was not saved\. Config is locked/)
    assert.match(html(), /work<\/h2>[\s\S]*>Active<\/span>[\s\S]*>Use<\/button>/)
    assert.equal(html().includes('Saved.'), false)
  })
})

test('honors an externally managed binding and does not write on refresh', async () => {
  await preview({
    'identity.read': { ...boundState, pushBinding: { ...work, managed: false } },
    'github.bind': () => { throw Error('Should not call bind') },
  }, async (view, html) => {
    await view.act('refresh')
    await view.act(otherAction)
    await view.act('none')
    assert.equal(html().includes('>Use</button>'), false)
    assert.match(html(), /changed externally/)
  })
})

test('can repair the author of an already bound account without changing the binding', async () => {
  const calls: string[] = []
  await preview({
    'identity.read': boundState,
    'github.bind': () => { calls.push('bind'); return boundState },
    'identity.save': input => {
      calls.push('save')
      assert.equal(input.revision, 'bound')
      return { ...boundState, identity: { ...boundState.identity, ...workAuthor } }
    },
  }, async (view, html) => {
    await view.act(workAction)
    assert.deepEqual(calls, ['save'])
    assert.equal((html().match(/>Use<\/button>/g) ?? []).length, 1)
  })
})

test('binding skips the author write for a matching, overridden, or unavailable author', async () => {
  for (const scenario of [
    { identity: { ...state.identity, ...workAuthor }, author: workAuthor, message: /Saved\./ },
    { identity: { ...state.identity, canSave: false }, author: workAuthor, message: /overrides the repository/ },
    { identity: state.identity, author: { name: 'Private Author', email: '' }, message: /no public email/ },
  ]) {
    const calls: string[] = []
    await preview({
      'identity.read': { ...state, identity: scenario.identity },
      'github.author': scenario.author,
      'github.bind': () => {
        calls.push('bind')
        return { ...boundState, identity: { ...scenario.identity, revision: 'bound' } }
      },
      'identity.save': () => { calls.push('save'); return boundState },
    }, async (view, html) => {
      await view.act(workAction)
      assert.deepEqual(calls, ['bind'])
      assert.match(html(), scenario.message)
    })
  }
})

test('shows unavailable bindings without treating unreadable metadata as None', async () => {
  const unavailable = { host: 'github.com', login: 'gone', managed: true }
  await preview({ 'identity.read': { ...state, pushBinding: unavailable } }, async (_, html) => {
    assert.match(html(), /gone<\/h2>\s*<p class="muted">github\.com · unavailable/)
    assert.ok(html().includes('data-action="none"'))
  })
  await preview({
    'identity.read': {
      workspaceId: state.workspaceId, workspaceName: state.workspaceName, identity: state.identity,
      problem: 'GitHub binding metadata is invalid.',
    },
  }, async (_, html) => {
    assert.match(html(), /GitHub binding metadata is invalid/)
    assert.equal(html().includes('>Active</span>'), false)
    assert.equal(html().includes('data-action="none"'), false)
  })
})

test('ignores a binding response for a previous workspace', async () => {
  let finish: ((value: typeof boundState) => void) | undefined
  const pending = new Promise<typeof boundState>(resolve => { finish = resolve })
  let current = state
  let saves = 0
  await preview({
    'identity.read': () => current,
    'github.bind': () => pending,
    'identity.save': () => { saves++; return current },
  }, async (view, html) => {
    const applying = view.act(workAction)
    current = { ...state, workspaceId: 'w2', identity: { ...state.identity, name: 'Other Author', revision: 'other' } }
    await view.workspaceChanged('w2')
    finish?.(boundState)
    await applying
    assert.equal(saves, 0)
    assert.match(html(), /Other Author/)
    assert.match(html(), /None<\/h2>[\s\S]*>Active<\/span>/)
  })
})
