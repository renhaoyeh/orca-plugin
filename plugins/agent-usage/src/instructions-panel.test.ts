import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { updateWorkflowPreset, orcaWorkflowPreset, workflowUpdateDiff } from './instructions-preset'
import { type InstructionsView } from './protocol'

const common = '# Shared rules'
const commonPath = 'C:/Users/test/.agents/AGENTS.md'
const targetPaths = {
  codex: 'C:/Users/test/.codex/AGENTS.md',
  claude: 'C:/Users/test/.claude/CLAUDE.md',
} as const
const view = (content = common, revision = 'rev-1'): InstructionsView => ({
  common: content, commonPath, commonRevision: revision, commonExists: true,
  targets: [
    { id: 'codex' as const, path: targetPaths.codex, exists: true, state: 'unconnected' as const },
    { id: 'claude' as const, path: targetPaths.claude, exists: false, state: 'unconnected' as const },
  ],
})

test('Global instructions saves one read-only preview and connects only the selected system entry', async () => {
  const calls: string[] = []
  let current = view()
  const evaluation = { code: 'disabled' as const, checkedAt: 0, lastAttemptAt: 0, lastSwitchAt: 0 }
  const mounted = await mount(panel, { locale: 'en-US', host: mockHost({ requests: {
    'usage.read': () => ({ rows: [], balance: { settings: { enabled: false, accountIds: [] }, accounts: [], currentAccountId: '', next: evaluation, evaluation } }),
    'instructions.read': () => current,
    'instructions.save-common': input => {
      calls.push('save')
      assert.deepEqual(input, { content: updateWorkflowPreset(common), revision: 'rev-1' })
      current = view(input.content, 'rev-2')
      return current
    },
    'instructions.preview': input => {
      calls.push(`preview:${input.targetId}`)
      return { targetId: input.targetId, revision: 'preview-rev', path: targetPaths[input.targetId], addition: '# Proposed rules' }
    },
    'instructions.apply': input => {
      calls.push(`apply:${input.targetId}`)
      assert.equal(input.revision, 'preview-rev')
      current = { ...current, targets: current.targets.map(target =>
        target.id === input.targetId ? { ...target, state: 'connected' } : target) }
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
    assert.equal(mounted.findAll({ type: 'Button', text: 'Connect' }).length, 2)
    assert.equal(mounted.find({ type: 'Textarea', label: 'Shared instructions' }), null)
    assert.ok(mounted.find({ text: commonPath }))
    assert.ok(mounted.find({ text: targetPaths.codex }))
    assert.ok(mounted.find({ text: targetPaths.claude }))
    assert.equal(mounted.find({ type: 'Button', text: 'Update from template' })?.props.variant, 'solid')
    assert.equal(mounted.find({ type: 'Button', text: 'Edit instructions' }), null)
    assert.equal(mounted.find({ type: 'Button', text: 'Refresh instructions' }), null)
    assert.equal(mounted.findAll({ type: 'Collapsible' }).some(item => item.props.title === 'Saved rules'), false)
    assert.equal(mounted.find({ type: 'Button', text: 'Insert Orca workflow' }), null)
    assert.equal(mounted.find({ type: 'Button', text: 'Preview' }), null)
    await mounted.press({ text: 'Update from template' })
    assert.equal(mounted.find({ type: 'Textarea' }), null)
    assert.equal(mounted.find({ type: 'CodeView' })?.props.code, workflowUpdateDiff(common, updateWorkflowPreset(common)))
    assert.ok(mounted.find({ text: commonPath }))
    assert.equal(mounted.find({ type: 'Button', text: 'Save instructions' })?.props.variant, 'solid')
    assert.equal(mounted.find({ type: 'Button', text: 'Save instructions' })?.props.tone, 'accent')
    assert.equal(mounted.find({ type: 'Button', text: 'Save instructions' })?.props.size, 'md')
    assert.equal(mounted.find({ type: 'Button', text: 'Close' })?.props.variant, 'outline')
    await mounted.press({ text: 'Close' })
    assert.deepEqual(calls, [])
    await mounted.press({ text: 'Update from template' })
    await mounted.press({ text: 'Save instructions' })
    assert.deepEqual(calls, ['save'])
    assert.ok(mounted.find({ text: commonPath }))
    assert.ok(mounted.find({ text: targetPaths.codex }))
    assert.ok(mounted.find({ text: targetPaths.claude }))
    await mounted.press({ text: 'View instructions' })
    assert.equal(mounted.find({ type: 'CodeView' })?.props.code, current.common)
    assert.equal(mounted.find({ text: 'Save instructions' }), null)
    await mounted.press({ text: 'Close' })
    assert.deepEqual(calls, ['save'])
    assert.equal(mounted.find({ text: 'Local accounts' }), null)
    await mounted.press(mounted.findAll({ type: 'Button', text: 'Connect' })[0])
    assert.deepEqual(calls, ['save', 'preview:codex', 'apply:codex'])
    assert.ok(mounted.find({ type: 'Badge', text: 'Connected' }))
    assert.equal(mounted.findAll({ type: 'Button', text: 'Connect' }).length, 1)
    assert.equal(mounted.find({ type: 'Button', text: 'Apply' }), null)
    assert.deepEqual(mounted.errors, [])
  } finally {
    await mounted.unmount()
  }
})

test('Connect asks for confirmation if a legacy Claude file would be removed', async () => {
  const legacyPath = 'C:/Users/test/.claude/rules/orca-global-instructions.md'
  const applied: string[] = []
  const evaluation = { code: 'disabled' as const, checkedAt: 0, lastAttemptAt: 0, lastSwitchAt: 0 }
  const mounted = await mount(panel, { locale: 'en-US', host: mockHost({ requests: {
    'usage.read': () => ({ rows: [], balance: { settings: { enabled: false, accountIds: [] }, accounts: [], currentAccountId: '', next: evaluation, evaluation } }),
    'instructions.read': () => view(),
    'instructions.preview': input => {
      assert.equal(input.targetId, 'claude')
      return { targetId: 'claude', revision: 'migration-rev', path: targetPaths.claude, addition: '@~/.agents/AGENTS.md', removePath: legacyPath }
    },
    'instructions.apply': input => {
      applied.push(input.targetId)
      assert.equal(input.revision, 'migration-rev')
      return view()
    },
  } }) })
  try {
    await mounted.select({ label: 'Agent Usage' }, 'instructions')
    await mounted.press(mounted.findAll({ type: 'Button', text: 'Connect' })[1])
    assert.deepEqual(applied, [])
    assert.ok(mounted.find({ type: 'Code', text: legacyPath }))
    await mounted.press({ text: 'Apply' })
    assert.deepEqual(applied, ['claude'])
    assert.deepEqual(mounted.errors, [])
  } finally {
    await mounted.unmount()
  }
})

test('workflow preview shows the changed lines and saves the complete template', async () => {
  const original = orcaWorkflowPreset
  const oldLine = 'Run focused tests and inspect visual changes at the relevant size.'
  const edited = original.replace(oldLine, 'Run every test.')
  const calls: string[] = []
  let current = view(edited)
  const evaluation = { code: 'disabled' as const, checkedAt: 0, lastAttemptAt: 0, lastSwitchAt: 0 }
  const mounted = await mount(panel, { locale: 'en-US', host: mockHost({ requests: {
    'usage.read': () => ({ rows: [], balance: { settings: { enabled: false, accountIds: [] }, accounts: [], currentAccountId: '', next: evaluation, evaluation } }),
    'instructions.read': () => current,
    'instructions.save-common': input => {
      calls.push('save')
      assert.equal(input.content, updateWorkflowPreset(original))
      current = view(input.content, 'rev-2')
      return current
    },
  } }) })
  try {
    await mounted.select({ label: 'Agent Usage' }, 'instructions')
    assert.equal(mounted.find({ type: 'Button', text: 'Insert Orca workflow' }), null)
    const insert = () => mounted.find({ type: 'Button', text: 'Update from template' })!
    assert.equal(insert().props.variant, 'solid')
    await mounted.press(insert())
    const oldRule = edited.split('\n').find(line => line.includes('Run every test.'))
    const newRule = original.split('\n').find(line => line.includes(oldLine))
    assert.ok(mounted.find({ text: 'Template changes (+ added, − removed)' }))
    assert.equal(mounted.find({ type: 'CodeView' })?.props.code, `- ${oldRule}\n+ ${newRule}`)
    assert.equal(mounted.find({ type: 'Textarea' }), null)
    assert.deepEqual(calls, [])
    assert.equal(insert(), null)
    await mounted.press({ text: 'Save instructions' })
    assert.deepEqual(calls, ['save'])
    assert.ok(mounted.find({ text: 'Shared instructions saved.' }))
    assert.ok(mounted.find({ type: 'Button', text: 'View instructions' }))
    assert.deepEqual(mounted.errors, [])
  } finally {
    await mounted.unmount()
  }
})

test('workflow preset replaces the complete CRLF workflow while preserving other sections', async () => {
  const example = '~~~markdown\r\n## Example heading\r\n### Verification\r\n~~~\r\n'
    + '\r\n<!--\r\n## Hidden example heading\r\n### Verification\r\n-->\r\n'
    + '\r\n- ~~~markdown\r\n  ## Nested example\r\n  ~~~\r\n'
  const before = '# Rules\r\n\r\n' + example + '\r\n'
  const after = '## Other rules\r\nKeep these too.\r\n'
  const crlf = before + '## Orca workflow\r\nExisting workflow details\r\n\r\n' + example
    + '\r\n### Model selection\r\nOld model preferences.\r\n\r\n' + after
  const evaluation = { code: 'disabled' as const, checkedAt: 0, lastAttemptAt: 0, lastSwitchAt: 0 }
  const mounted = await mount(panel, { locale: 'en-US', host: mockHost({ requests: {
    'usage.read': () => ({ rows: [], balance: { settings: { enabled: false, accountIds: [] }, accounts: [], currentAccountId: '', next: evaluation, evaluation } }),
    'instructions.read': () => view(crlf),
  } }) })
  try {
    await mounted.select({ label: 'Agent Usage' }, 'instructions')
    assert.equal(mounted.find({ type: 'Button', text: 'Insert Orca workflow' }), null)
    await mounted.press({ text: 'Update from template' })
    const added = before + orcaWorkflowPreset.replaceAll('\n', '\r\n') + '\r\n' + after
    const diff = mounted.find({ type: 'CodeView' })?.props.code
    assert.equal(diff, workflowUpdateDiff(crlf, added))
    assert.match(diff ?? '', /- Existing workflow details/)
    assert.equal(diff?.includes('Keep these too.'), false)
    assert.equal(/(?<!\r)\n/.test(added), false)
    assert.equal(mounted.find({ type: 'Button', text: 'Update from template' }), null)
    assert.deepEqual(mounted.errors, [])
  } finally {
    await mounted.unmount()
  }
})

test('a blank installation can see and insert the complete built-in workflow from the initial view', async () => {
  const evaluation = { code: 'disabled' as const, checkedAt: 0, lastAttemptAt: 0, lastSwitchAt: 0 }
  const mounted = await mount(panel, { locale: 'en-US', host: mockHost({ requests: {
    'usage.read': () => ({ rows: [], balance: { settings: { enabled: false, accountIds: [] }, accounts: [], currentAccountId: '', next: evaluation, evaluation } }),
    'instructions.read': () => view(''),
  } }) })
  try {
    await mounted.select({ label: 'Agent Usage' }, 'instructions')
    assert.equal(mounted.findAll({ type: 'Badge', text: 'Not connected' }).length, 2)
    assert.equal(mounted.find({ type: 'Button', text: 'Connect' }), null)
    assert.equal(mounted.find({ type: 'Button', text: 'Preview' }), null)
    assert.equal(mounted.find({ type: 'Button', text: 'Edit instructions' }), null)
    await mounted.press({ text: 'Use starter template' })
    const preview = mounted.find({ type: 'CodeView' })
    assert.equal(preview?.props.code, orcaWorkflowPreset)
    assert.equal(preview?.props.wrap, true)
    assert.equal(preview?.props.maxHeight, 'none')
    assert.equal(mounted.find({ type: 'Textarea' }), null)
    assert.match(orcaWorkflowPreset, /Model selection[\s\S]+Verification/)
    assert.ok(mounted.find({ text: 'Save instructions' }))
    assert.deepEqual(mounted.errors, [])
  } finally {
    await mounted.unmount()
  }
})

test('whole-section updates remove old markers and are idempotent', () => {
  const prefix = '# Rules\r\n\r\n'
  const old = '### Verification\n\n<!-- agent-usage:verification:d3762491 -->\nOld verification.\n<!-- /agent-usage:verification -->'
  const after = '## Other rules\r\nKeep those too.\r\n'
  const updated = updateWorkflowPreset(prefix + '## Orca workflow\r\n\r\n' + old + '\r\n\r\n' + after)
  assert.equal(updated, prefix + orcaWorkflowPreset.replaceAll('\n', '\r\n') + '\r\n' + after)
  assert.match(updated, /## orca-agent-rule\r\n/)
  assert.equal(updated.includes('## Orca workflow'), false)
  assert.equal(updated.includes('<!-- agent-usage:'), false)
  assert.equal(updateWorkflowPreset(updated), updated)
  assert.equal(updateWorkflowPreset(prefix + '## orca-agent-rule\r\n\r\nObsolete text.\r\n\r\n' + after), updated)
  for (const underline of ['---', '===']) {
    const setext = `#123 issue triage\r\n${underline}\r\nKeep those too.\r\n`
    const next = updateWorkflowPreset(prefix + '## Orca workflow\r\n\r\n' + old + '\r\n\r\n' + setext)
    assert.equal(next, prefix + orcaWorkflowPreset.replaceAll('\n', '\r\n') + '\r\n' + setext)
    assert.equal(updateWorkflowPreset(next), next)
  }
})

test('refresh rebuilds an out-of-date read-only preview with external changes intact', async () => {
  const initial = '# Original rules\n'
  const disk = initial + '\n# External changes\n'
  let current = view(initial)
  let failRead = false
  const evaluation = { code: 'disabled' as const, checkedAt: 0, lastAttemptAt: 0, lastSwitchAt: 0 }
  const mounted = await mount(panel, { locale: 'en-US', host: mockHost({ requests: {
    'usage.read': () => ({ rows: [], balance: { settings: { enabled: false, accountIds: [] }, accounts: [], currentAccountId: '', next: evaluation, evaluation } }),
    'instructions.read': () => {
      if (failRead) throw Error('Instruction file is unavailable or too large.')
      return current
    },
    'instructions.save-common': input => {
      if (input.revision !== current.commonRevision) throw Error('Instructions changed on disk. Refresh and try again.')
      current = view(input.content, 'rev-3')
      return current
    },
    'instructions.preview': () => { throw Error('This instruction file cannot be connected. Refresh and try again.') },
  } }) })
  try {
    await mounted.select({ label: 'Agent Usage' }, 'instructions')
    await mounted.press({ text: 'Update from template' })
    current = view(disk, 'rev-2')
    await mounted.press({ text: 'Save instructions' })
    assert.equal(mounted.find({ type: 'Button', text: 'Save instructions' })?.props.disabled, true)
    failRead = true
    await mounted.press({ text: 'Refresh instructions' })
    assert.equal(mounted.find({ type: 'Button', text: 'Save instructions' })?.props.disabled, true)
    assert.equal(mounted.find({ type: 'CodeView' })?.props.code, workflowUpdateDiff(initial, updateWorkflowPreset(initial)))
    failRead = false
    await mounted.press({ text: 'Refresh instructions' })
    assert.equal(mounted.find({ type: 'CodeView' })?.props.code, workflowUpdateDiff(disk, updateWorkflowPreset(disk)))
    await mounted.press({ text: 'Save instructions' })
    assert.equal(current.common, updateWorkflowPreset(disk))
    await mounted.press(mounted.findAll({ type: 'Button', text: 'Connect' })[0])
    assert.ok(mounted.find({ text: 'Refresh instructions' }))
    await mounted.press({ text: 'Refresh instructions' })
    assert.equal(mounted.find({ text: 'Refresh instructions' }), null)
  } finally {
    await mounted.unmount()
  }
})
