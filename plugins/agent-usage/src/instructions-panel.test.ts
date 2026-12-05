import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { orcaWorkflowPreset } from './instructions-preset'

const common = '# Shared rules'
const targetPaths = {
  codex: 'C:/Users/test/.codex/AGENTS.md',
  claude: 'C:/Users/test/.claude/rules/orca-global-instructions.md',
} as const
const view = (content = common, revision = 'rev-1') => ({
  common: content, commonRevision: revision, commonExists: true,
  targets: [
    { id: 'codex' as const, path: targetPaths.codex, exists: true, state: 'unconnected' as const },
    { id: 'claude' as const, path: targetPaths.claude, exists: false, state: 'unconnected' as const },
  ],
})

test('Global instructions edits one common file and previews before applying either of two system entries', async () => {
  const calls: string[] = []
  let current = view()
  let previewRevision = ''
  const evaluation = { code: 'disabled' as const, checkedAt: 0, lastAttemptAt: 0, lastSwitchAt: 0 }
  const mounted = await mount(panel, { locale: 'en-US', host: mockHost({ requests: {
    'usage.read': () => ({ rows: [], balance: { settings: { enabled: false, accountIds: [] }, accounts: [], currentAccountId: '', next: evaluation, evaluation } }),
    'instructions.read': () => current,
    'instructions.save-common': input => {
      calls.push('save')
      assert.deepEqual(input, { content: '# Edited shared rules', revision: 'rev-1' })
      current = view(input.content, 'rev-2')
      return current
    },
    'instructions.preview': input => {
      calls.push(`preview:${input.targetId}`)
      return { targetId: input.targetId, revision: 'preview-rev', path: targetPaths[input.targetId], addition: '# Proposed rules' }
    },
    'instructions.apply': input => {
      calls.push(`apply:${input.targetId}`)
      assert.equal(input.revision, previewRevision)
      return current
    },
  } }) })
  try {
    assert.ok(mounted.find({ text: 'Usage' }))
    assert.ok(mounted.find({ text: 'Global instructions' }))
    assert.deepEqual(mounted.findAll({ type: 'Tab' }).map(tab => tab.props.icon), ['gauge', 'book'])
    await mounted.select({ label: 'Agent Usage' }, 'instructions')
    assert.deepEqual(mounted.findAll({ type: 'Image' }).map(icon => icon.props.src), ['assets/codex.png', 'assets/claude.png'])
    assert.ok(mounted.find({ type: 'Text', text: 'Codex' }))
    assert.ok(mounted.find({ type: 'Text', text: 'Claude Code' }))
    assert.ok(mounted.find({ type: 'Badge', text: 'Not connected' }))
    assert.ok(mounted.find({ type: 'Badge', text: 'Will create on apply' }))
    assert.equal(mounted.find({ type: 'Textarea', label: 'Shared instructions' }), null)
    assert.equal(mounted.find({ text: /~\/\.agents\/AGENTS\.md/ }), null)
    assert.equal(mounted.find({ text: targetPaths.codex }), null)
    assert.equal(mounted.find({ text: targetPaths.claude }), null)
    assert.equal(mounted.find({ type: 'Button', text: 'Edit instructions' })?.props.variant, 'solid')
    assert.equal(mounted.find({ type: 'Button', text: 'Edit instructions' })?.props.tone, 'accent')
    assert.equal(mounted.find({ type: 'Button', text: 'Edit instructions' })?.props.size, 'md')
    assert.equal(mounted.find({ type: 'Button', text: 'Refresh instructions' })?.props.variant, 'outline')
    assert.equal(mounted.find({ type: 'Button', text: 'Refresh instructions' })?.props.size, 'md')
    assert.equal(mounted.find({ type: 'Button', text: 'Refresh instructions' })?.props.icon, 'refresh')
    assert.ok(mounted.findAll({ type: 'Collapsible' }).some(item => item.props.title === 'View shared instructions'))
    assert.equal(mounted.find({ type: 'Button', text: 'Insert Orca workflow' }), null)
    assert.equal(mounted.find({ type: 'Button', text: 'Preview' })?.props.variant, 'outline')
    await mounted.press({ text: 'Edit instructions' })
    assert.ok(mounted.find({ type: 'Textarea', label: 'Shared instructions' }))
    assert.ok(mounted.find({ text: /~\/\.agents\/AGENTS\.md/ }))
    await mounted.type({ label: 'Shared instructions' }, '# Edited shared rules', { replace: true })
    assert.equal(mounted.find({ type: 'Button', text: 'Save instructions' })?.props.variant, 'solid')
    assert.equal(mounted.find({ type: 'Button', text: 'Save instructions' })?.props.tone, 'accent')
    assert.equal(mounted.find({ type: 'Button', text: 'Save instructions' })?.props.size, 'md')
    assert.equal(mounted.find({ type: 'Button', text: 'Cancel editing' })?.props.variant, 'outline')
    await mounted.press({ text: 'Save instructions' })
    assert.deepEqual(calls, ['save'])
    assert.equal(mounted.find({ text: /~\/\.agents\/AGENTS\.md/ }), null)
    assert.equal(mounted.find({ text: targetPaths.codex }), null)
    assert.equal(mounted.find({ text: targetPaths.claude }), null)
    assert.ok(mounted.find({ text: 'Will create on apply' }))
    assert.ok(mounted.find({ type: 'Button', text: 'Edit instructions' }))
    await mounted.press({ text: 'Edit instructions' })
    await mounted.type({ label: 'Shared instructions' }, '# Unsaved change', { replace: true })
    await mounted.press({ text: 'Cancel editing' })
    assert.equal(mounted.find({ type: 'Textarea', label: 'Shared instructions' }), null)
    await mounted.toggle(mounted.findAll({ type: 'Collapsible' }).find(item => item.props.title === 'View shared instructions')!)
    assert.ok(mounted.find({ type: 'Code', text: '# Edited shared rules' }))
    assert.deepEqual(calls, ['save'])
    assert.equal(mounted.find({ text: 'Local accounts' }), null)
    await mounted.press({ text: 'Preview' })
    assert.deepEqual(calls, ['save', 'preview:codex'])
    previewRevision = 'preview-rev'
    assert.ok(mounted.find({ text: targetPaths.codex }))
    assert.equal(mounted.find({ text: targetPaths.claude }), null)
    assert.ok(mounted.find({ text: '# Proposed rules' }))
    assert.equal(mounted.find({ type: 'Button', text: 'Apply' })?.props.variant, 'solid')
    assert.equal(mounted.find({ type: 'Button', text: 'Apply' })?.props.tone, 'accent')
    assert.equal(mounted.find({ type: 'Button', text: 'Apply' })?.props.size, 'md')
    assert.equal(mounted.find({ type: 'Button', text: 'Apply' })?.props.icon, 'check')
    await mounted.press({ text: 'Apply' })
    assert.deepEqual(calls, ['save', 'preview:codex', 'apply:codex'])
    assert.deepEqual(mounted.errors, [])
  } finally {
    await mounted.unmount()
  }
})

test('workflow preset appends to the draft, stays unsaved until Save, and cannot be inserted twice', async () => {
  const original = '# Keep these rules\n'
  const calls: string[] = []
  let current = view(original)
  const evaluation = { code: 'disabled' as const, checkedAt: 0, lastAttemptAt: 0, lastSwitchAt: 0 }
  const mounted = await mount(panel, { locale: 'en-US', host: mockHost({ requests: {
    'usage.read': () => ({ rows: [], balance: { settings: { enabled: false, accountIds: [] }, accounts: [], currentAccountId: '', next: evaluation, evaluation } }),
    'instructions.read': () => current,
    'instructions.save-common': input => {
      calls.push('save')
      assert.equal(input.content, original + '\n' + orcaWorkflowPreset)
      current = view(input.content, 'rev-2')
      return current
    },
  } }) })
  try {
    await mounted.select({ label: 'Agent Usage' }, 'instructions')
    assert.equal(mounted.find({ type: 'Button', text: 'Insert Orca workflow' }), null)
    await mounted.press({ text: 'Edit instructions' })
    const insert = () => mounted.find({ type: 'Button', text: 'Insert Orca workflow' })!
    assert.equal(insert().props.variant, 'outline')
    await mounted.press(insert())
    assert.equal(mounted.find({ label: 'Shared instructions' })?.props.value, original + '\n' + orcaWorkflowPreset)
    assert.deepEqual(calls, [])
    assert.equal(insert().props.disabled, true)
    await mounted.press({ text: 'Save instructions' })
    assert.deepEqual(calls, ['save'])
    assert.ok(mounted.find({ text: 'Shared instructions saved.' }))
    assert.deepEqual(mounted.errors, [])
  } finally {
    await mounted.unmount()
  }
})

test('workflow preset detection prevents duplicate insertion in CRLF drafts', async () => {
  const crlf = '# Rules\r\n\r\n## Orca workflow\r\nExisting workflow details\r\n'
  const evaluation = { code: 'disabled' as const, checkedAt: 0, lastAttemptAt: 0, lastSwitchAt: 0 }
  const mounted = await mount(panel, { locale: 'en-US', host: mockHost({ requests: {
    'usage.read': () => ({ rows: [], balance: { settings: { enabled: false, accountIds: [] }, accounts: [], currentAccountId: '', next: evaluation, evaluation } }),
    'instructions.read': () => view(crlf),
  } }) })
  try {
    await mounted.select({ label: 'Agent Usage' }, 'instructions')
    assert.equal(mounted.find({ type: 'Button', text: 'Insert Orca workflow' }), null)
    await mounted.press({ text: 'Edit instructions' })
    assert.equal(mounted.find({ type: 'Button', text: 'Insert Orca workflow' })?.props.disabled, true)
    assert.equal(mounted.find({ label: 'Shared instructions' })?.props.value, crlf)
    assert.deepEqual(mounted.errors, [])
  } finally {
    await mounted.unmount()
  }
})
