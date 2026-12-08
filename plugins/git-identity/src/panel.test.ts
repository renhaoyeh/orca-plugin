import { assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'
import { state } from './fixtures'

const work = { host: 'github.com', login: 'work' }
const workRows = () => [{ ...work, available: true }]
const workAuthor = () => ({ name: 'Work Author', email: 'work@example.test' })
const boundState = { ...state, identity: { ...state.identity, revision: 'bound' }, pushBinding: { ...work, managed: true } }
const use = (login: string) => ({ testId: `use ${login}` })
const none = { testId: 'use None' }
const shows = (view: TestPanel, text: string | RegExp) => view.find({ text }) !== null

test('shows each account with its author and keeps technical sources and inputs out of the panel', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => state,
    'github.accounts': () => [{ ...work, available: true }, { host: 'git.example.test', login: 'corp', available: true }, { host: 'github.com', login: 'broken', available: true }, { host: 'github.com', login: 'expired', available: false }],
    'github.author': input => {
      if (input.login === 'broken') throw Error('Profile unavailable')
      return input.login === 'corp' ? { name: 'Corp Author', email: '' } : workAuthor()
    },
  } }) })
  for (const text of ['Work Author <work@example.test>', 'Corp Author · git.example.test', 'github.com · profile unavailable', 'github.com · unavailable']) assert.ok(shows(view, text), text)
  for (const type of ['Input', 'ListItem', 'KeyValue']) assert.equal(view.find({ type }), null)
  for (const text of ['demo', state.workspaceName, 'global', 'local', 'Current source', 'Remove binding', 'Use for push', 'Use Git settings', 'Unlink', state.identity.repoPath, state.identity.nameSource.origin, state.identity.emailSource.origin]) assert.equal(view.find({ text }), null)
  assert.ok(view.find(use('broken')))
  assert.equal(view.find(use('expired')), null)
  assert.ok(shows(view, 'Active'), 'None is active without a binding')
  assert.equal(view.find(none), null)
  assert.deepEqual(view.errors, []); assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('Use binds, then saves the loaded profile author with the bound revision', async () => {
  const calls: string[] = []
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => state,
    'github.accounts': workRows,
    'github.author': () => { calls.push('author'); return workAuthor() },
    'github.bind': input => {
      calls.push('bind')
      assert.deepEqual(input, { workspaceId: 'w', repoPath: state.identity.repoPath, revision: 'demo', account: work })
      return boundState
    },
    'identity.save': input => {
      calls.push('save')
      assert.deepEqual(input, { workspaceId: 'w', repoPath: state.identity.repoPath, revision: 'bound', ...workAuthor() })
      return { ...boundState, identity: { ...boundState.identity, ...workAuthor() } }
    },
  } }) })
  await view.press(use('work'))
  assert.deepEqual(calls, ['author', 'bind', 'save'])
  assert.ok(shows(view, 'Active'))
  assert.ok(view.find(none))
  assert.equal(view.find(use('work')), null)
  assert.ok(shows(view, 'Saved.'))
  await view.unmount()
})

test('opening and refreshing mark the stored account without reapplying its binding', async () => {
  let bindings = 0
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => boundState,
    'github.accounts': workRows,
    'github.author': workAuthor,
    'github.bind': () => { bindings++; return state },
  } }) })
  assert.ok(shows(view, 'Active'))
  await view.press({ label: 'Refresh identity' })
  assert.ok(shows(view, 'Active'))
  assert.equal(bindings, 0)
  await view.unmount()
})

test('None removes the binding and leaves the author alone', async () => {
  let removed: unknown
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => boundState,
    'github.accounts': workRows,
    'github.author': workAuthor,
    'github.bind': input => { removed = input.account; return { ...state, pushBinding: null } },
    'identity.save': () => { throw Error('Must not change the author') },
  } }) })
  await view.press(none)
  assert.equal(removed, null)
  assert.equal(view.find(none), null)
  assert.ok(view.find(use('work')))
  assert.ok(shows(view, 'Saved.'))
  await view.unmount()
})

test('a failed bind keeps the previous account active and saves nothing', async () => {
  let saves = 0
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => boundState,
    'github.accounts': () => [{ ...work, available: true }, { host: 'github.com', login: 'other', available: true }],
    'github.author': workAuthor,
    'github.bind': () => { throw Error('Git config locked') },
    'identity.save': () => { saves++; return state },
  } }) })
  await view.press(use('other'))
  assert.equal(saves, 0)
  assert.ok(view.find(none))
  assert.equal(view.find(use('other'))?.props.disabled, false, 'buttons are enabled again after a failure')
  assert.ok(shows(view, /Git config locked/))
  assert.equal(view.find({ text: 'Saved.' }), null)
  await view.unmount()
})

test('an author save failure after a bind keeps the binding and says the author was not saved', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => state,
    'github.accounts': workRows,
    'github.author': workAuthor,
    'github.bind': () => boundState,
    'identity.save': () => { throw Error('Config is locked') },
  } }) })
  await view.press(use('work'))
  assert.ok(view.find(none))
  assert.ok(view.find(use('work')), 'Use stays on the active card to retry the author')
  assert.ok(shows(view, /The account was switched, but the author was not saved\. Config is locked/))
  assert.equal(view.find({ text: 'Saved.' }), null)
  await view.unmount()
})

test('a profile that cannot be read after a bind is reported the same way', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => state,
    'github.accounts': workRows,
    'github.author': () => { throw Error('Profile unavailable') },
    'github.bind': () => boundState,
  } }) })
  await view.press(use('work'))
  assert.ok(view.find(none))
  assert.ok(shows(view, /The account was switched, but the author was not saved\. Profile unavailable/))
  await view.unmount()
})

test('an overridden author still switches the account without writing the author', async () => {
  const locked = { ...state, identity: { ...state.identity, canSave: false } }
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => locked,
    'github.accounts': workRows,
    'github.author': workAuthor,
    'github.bind': () => ({ ...locked, pushBinding: { ...work, managed: true } }),
    'identity.save': () => { throw Error('Must not write an overridden author') },
  } }) })
  await view.press(use('work'))
  assert.ok(shows(view, 'Saved.'))
  assert.ok(shows(view, /overrides the repository/))
  await view.unmount()
})

test('an account without a public email binds and leaves the author with a note', async () => {
  const corp = { host: 'git.example.test', login: 'corp' }
  let bindings = 0
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => state,
    'github.accounts': () => [{ ...corp, available: true }],
    'github.author': () => ({ name: 'Corp Author', email: '' }),
    'github.bind': () => { bindings++; return { ...state, pushBinding: { ...corp, managed: true } } },
    'identity.save': () => { throw Error('Must not write an author without an email') },
  } }) })
  await view.press(use('corp'))
  assert.equal(bindings, 1)
  assert.ok(shows(view, 'This account has no public email, so the commit author was not changed.'))
  await view.unmount()
})

test('a bound account missing from gh stays listed as unavailable and None can replace it', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => ({ ...state, pushBinding: { host: 'github.com', login: 'gone', managed: true } }),
    'github.accounts': () => [],
  } }) })
  assert.ok(shows(view, 'github.com · unavailable'))
  assert.ok(shows(view, 'Active'))
  assert.ok(view.find(none))
  assert.equal(view.find(use('gone')), null)
  await view.unmount()
})

test('externally changed push settings hide every Use button', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => ({ ...state, pushBinding: { ...work, managed: false } }),
    'github.accounts': () => [{ ...work, available: true }, { host: 'github.com', login: 'other', available: true }],
    'github.author': workAuthor,
  } }) })
  assert.equal(view.find({ type: 'Button' }), null)
  assert.ok(shows(view, 'Active'))
  assert.ok(shows(view, /changed externally/))
  await view.unmount()
})

test('Use skips the author write when the profile already matches', async () => {
  const calls: string[] = []
  const matching = { ...state, identity: { ...state.identity, ...workAuthor() } }
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => matching,
    'github.accounts': workRows,
    'github.author': workAuthor,
    'github.bind': () => { calls.push('bind'); return { ...matching, pushBinding: { ...work, managed: true } } },
    'identity.save': () => { calls.push('save'); return matching },
  } }) })
  await view.press(use('work'))
  assert.deepEqual(calls, ['bind'])
  assert.ok(shows(view, 'Saved.'))
  await view.unmount()
})

test('the active card offers Use only for a savable profile author with an email', async () => {
  const cases = [
    { identity: { ...boundState.identity, canSave: false }, author: workAuthor() },
    { identity: boundState.identity, author: { name: 'Work Author', email: '' } },
  ]
  for (const { identity, author } of cases) {
    const view = await mount(panel, { host: mockHost({ requests: {
      'identity.read': () => ({ ...boundState, identity }),
      'github.accounts': workRows,
      'github.author': () => author,
    } }) })
    assert.ok(shows(view, 'Active'))
    assert.equal(view.find(use('work')), null)
    await view.unmount()
  }
})

test('a failed author save on the active card does not claim an account switch', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => boundState,
    'github.accounts': workRows,
    'github.author': workAuthor,
    'identity.save': () => { throw Error('Config is locked') },
  } }) })
  await view.press(use('work'))
  assert.ok(shows(view, /Config is locked/))
  assert.equal(view.find({ text: /account was switched/ }), null)
  await view.unmount()
})

test('a binding that cannot be read does not mark None active or offer it', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => ({ ...state, pushBinding: undefined, problem: 'GitHub binding metadata is invalid. Inspect repository config before changing the binding.' }),
    'github.accounts': workRows,
    'github.author': workAuthor,
  } }) })
  assert.equal(view.find({ text: 'Active' }), null)
  assert.equal(view.find(none), null)
  await view.unmount()
})

test('a response for a previous workspace is ignored after the workspace changes', async () => {
  let finishBind: ((value: unknown) => void) | undefined
  let saves = 0
  const tick = () => new Promise(resolve => setTimeout(resolve, 0))
  const within = <T,>(promise: Promise<T>) => Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(Error('Timed out')), 5000))])
  const other = { ...state, workspaceId: 'w2', identity: { ...state.identity, name: 'Other Author', revision: 'other' } }
  let current: typeof state = state
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => current,
    'github.accounts': workRows,
    'github.author': workAuthor,
    'github.bind': () => new Promise(resolve => { finishBind = resolve }),
    'identity.save': () => { saves++; return current },
  } }) })
  // Neither press nor emit settles while bind is pending, so resolve bind before awaiting them.
  const pressing = view.press(use('work'))
  for (let i = 0; !finishBind && i < 100; i++) await tick()
  assert.ok(finishBind, 'bind was requested')
  current = other
  const emitting = view.emit('workspace.changed', { context: { workspaceId: 'w2', branch: 'main', displayName: 'Other', terminals: [] } })
  await tick()
  finishBind(boundState)
  await within(Promise.all([pressing, emitting]))
  await within(view.settled())
  assert.equal(saves, 0)
  assert.ok(shows(view, 'Other Author <demo@example.test>'))
  assert.equal(view.find({ text: 'Active' }) !== null && view.find(none) === null, true, 'None stays active for the new workspace')
  assert.equal(view.find(use('work'))?.props.disabled, false)
  await view.unmount()
})

test('Use on the active card restores its author without binding again', async () => {
  const calls: string[] = []
  const view = await mount(panel, { host: mockHost({ requests: {
    'identity.read': () => boundState,
    'github.accounts': workRows,
    'github.author': workAuthor,
    'github.bind': () => { calls.push('bind'); return boundState },
    'identity.save': input => {
      calls.push('save')
      assert.equal(input.revision, 'bound')
      return { ...boundState, identity: { ...boundState.identity, ...workAuthor() } }
    },
  } }) })
  await view.press(use('work'))
  assert.deepEqual(calls, ['save'])
  assert.equal(view.find(use('work')), null)
  assert.ok(shows(view, 'Work Author <work@example.test>'))
  await view.unmount()
})
