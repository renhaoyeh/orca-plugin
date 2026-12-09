import { plugin } from 'orca'
import { assert, mockHost, mount, test, type MockRequests } from 'orca/testing'
import { createInstructionsPanel } from './panel'
import { updateWorkflowPreset, orcaWorkflowPreset } from './instructions-preset'
import type { InstructionsView } from './protocol'

const common = '# Shared rules'
const targetPaths = { codex: 'C:/Users/test/.codex/AGENTS.md', claude: 'C:/Users/test/.claude/CLAUDE.md' }
const view = (content = common, revision = 'rev-1'): InstructionsView => ({
  common: content, commonPath: 'C:/Users/test/.agents/AGENTS.md', commonRevision: revision, commonExists: true,
  targets: [
    { id: 'codex', path: targetPaths.codex, exists: true, state: 'unconnected' },
    { id: 'claude', path: targetPaths.claude, exists: false, state: 'unconnected' },
  ],
})

async function preview(requests: MockRequests, exercise: (view: ReturnType<typeof createInstructionsPanel>, html: () => string) => Promise<void>) {
  let rendered = ''
  const lifecycle = new AbortController()
  const mounted = await mount(() => null, { host: mockHost({ requests }) })
  const panel = createInstructionsPanel({ frame: { locale: 'en-US', plugin }, signal: lifecycle.signal, draw: html => { rendered = html } })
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

test('reviews the read-only template before saving and connects only the selected target', async () => {
  let current = view()
  const calls: string[] = []
  await preview({
    'instructions.read': () => current,
    'instructions.save-common': input => {
      calls.push('save')
      assert.deepEqual(input, { content: updateWorkflowPreset(common), revision: 'rev-1' })
      current = view(input.content, 'rev-2')
      return current
    },
    'instructions.preview': input => {
      calls.push('preview:' + input.targetId)
      return { targetId: input.targetId, revision: 'preview-rev', path: targetPaths[input.targetId], addition: '# Proposed rules' }
    },
    'instructions.apply': input => {
      calls.push('apply:' + input.targetId)
      assert.equal(input.revision, 'preview-rev')
      current = { ...current, targets: current.targets.map(target => target.id === input.targetId ? { ...target, state: 'connected' } : target) }
      return current
    },
  }, async (panel, html) => {
    assert.match(html(), /assets\/codex\.png/)
    assert.match(html(), /assets\/claude\.png/)
    await panel.act('review')
    assert.match(html(), /Template changes/)
    assert.match(html(), /<pre class="preview"><code>/)
    assert.equal(html().includes('<textarea'), false)
    await panel.act('close')
    assert.deepEqual(calls, [])
    await panel.act('review')
    await panel.act('save')
    assert.deepEqual(calls, ['save'])
    assert.match(html(), /Shared instructions saved\./)
    await panel.act('review')
    assert.match(html(), /Current shared file/)
    assert.equal(html().includes('Save instructions'), false)
    await panel.act('close')
    await panel.act('codex')
    assert.deepEqual(calls, ['save', 'preview:codex', 'apply:codex'])
    assert.match(html(), /Connected/)
    assert.equal((html().match(/>Connect<\/button>/g) ?? []).length, 1)
  })
})

test('preserves confirmation when connecting would remove legacy rules', async () => {
  const removePath = 'C:/Users/test/.claude/rules/orca-global-instructions.md'
  let applied = 0
  await preview({
    'instructions.read': view(),
    'instructions.preview': ({ targetId }) => ({ targetId, revision: 'migration-rev', path: targetPaths.claude, addition: '@~/.agents/AGENTS.md', removePath }),
    'instructions.apply': input => {
      applied++
      assert.deepEqual(input, { targetId: 'claude', revision: 'migration-rev' })
      return view()
    },
  }, async (panel, html) => {
    await panel.act('claude')
    assert.equal(applied, 0)
    assert.match(html(), /Legacy file to remove/)
    assert.ok(html().includes(removePath))
    await panel.act('cancel')
    assert.equal(applied, 0)
    await panel.act('claude')
    await panel.act('apply')
    assert.equal(applied, 1)
  })
})

test('previews a complete starter template before allowing a new connection', async () => {
  await preview({ 'instructions.read': view('') }, async (panel, html) => {
    assert.equal(html().includes('>Connect</button>'), false)
    await panel.act('review')
    assert.match(html(), /Model selection[\s\S]+Verification/)
    assert.match(orcaWorkflowPreset, /Model selection[\s\S]+Verification/)
    assert.match(html(), /Save instructions/)
  })
})

test('shows only the changed template lines and saves the entire updated file', async () => {
  const line = 'Run focused tests and inspect visual changes at the relevant size.'
  const original = orcaWorkflowPreset.replace(line, 'Run every test.') + '\n## Other rules\nKeep this line.\n'
  let saved = ''
  await preview({
    'instructions.read': view(original),
    'instructions.save-common': input => { saved = input.content; return view(saved, 'rev-2') },
  }, async (panel, html) => {
    await panel.act('review')
    assert.match(html(), /class="removed">- .*Run every test\./)
    assert.match(html(), /class="added">\+ .*Run focused tests and inspect visual changes at the relevant size\./)
    assert.equal(html().includes('Keep this line.'), false)
    await panel.act('save')
    assert.equal(saved, updateWorkflowPreset(original))
    assert.match(saved, /Keep this line\./)
  })
})

test('refresh restores a stale preview with external changes intact', async () => {
  let current = view('# Original rules\n')
  let failRead = false
  const disk = '# Original rules\n\n# External changes\n'
  await preview({
    'instructions.read': () => {
      if (failRead) throw Error('Instruction file is unavailable or too large.')
      return current
    },
    'instructions.save-common': input => {
      if (input.revision !== current.commonRevision) throw Error('Instructions changed on disk. Refresh and try again.')
      current = view(input.content, 'rev-3')
      return current
    },
  }, async (panel, html) => {
    await panel.act('review')
    current = view(disk, 'rev-2')
    await panel.act('save')
    assert.match(html(), /disabled>Save instructions/)
    failRead = true
    await panel.act('refresh')
    assert.match(html(), /disabled>Save instructions/)
    failRead = false
    await panel.act('refresh')
    assert.match(html(), /Refresh instructions|Save instructions/)
    await panel.act('save')
    assert.equal(current.common, updateWorkflowPreset(disk))
  })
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
