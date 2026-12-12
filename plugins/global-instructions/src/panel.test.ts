import { on, plugin } from 'orca'
import { strict as assert } from 'node:assert'
import { mockHost, mount, test, type MockRequests, type TestPanel } from 'orca/testing'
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

async function preview(requests: MockRequests, exercise: (view: ReturnType<typeof createInstructionsPanel>, html: () => string, mounted: TestPanel, opened: string[]) => Promise<void>) {
  let rendered = ''
  const opened: string[] = []
  const lifecycle = new AbortController()
  const mounted = await mount(() => null, { host: mockHost({ requests: { 'tools.status': [], 'windows-tools.available': false, 'mcp.servers': [], 'tools.versions': [], 'plugin.version': { kind: 'current', installed: undefined }, ...requests } }) })
  const panel = createInstructionsPanel({ frame: { locale: 'en-US', plugin, on, shell: { openExternal: async url => { opened.push(url); return { opened: true } } } }, signal: lifecycle.signal, draw: html => { rendered = html } })
  try {
    await panel.refresh()
    await exercise(panel, () => rendered, mounted, opened)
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

test('shows installed tools and starts the install agent for the chosen one', async () => {
  const launched: string[] = []
  await preview({
    'instructions.read': view(),
    'tools.status': [{ id: 'vs-mcp', state: 'installed' }, { id: 'rl-devtools', state: 'missing' }],
    'mcp.servers': [{ name: 'visual-studio', plugin: 'Agent Setup', pluginStatus: 'running', state: 'on', agentsOff: [] }],
    'tools.versions': [{ id: 'vs-mcp', version: '0.6.6', updateAvailable: true }],
    'tools.manage': ({ toolId, action }) => { launched.push(`${action}:${toolId}`); return { tabId: null } },
  }, async (panel, html, _mounted, opened) => {
    assert.match(html(), /<h2>MCP<\/h2>/)
    assert.match(html(), /badge installed">Installed/)
    assert.match(html(), /badge missing">Not installed/)
    assert.match(html(), /data-action="update-vs-mcp"[^>]*>Update</)
    assert.match(html(), /data-action="uninstall-vs-mcp"[^>]*>Uninstall</)
    assert.doesNotMatch(html(), /data-action="update-rl-devtools"/)
    assert.match(html(), /data-action="github-vs-mcp" aria-label="GitHub" title="GitHub"><svg [^>]*aria-hidden="true">.*<\/svg><\/button>/)
    await panel.act('github-rl-devtools')
    assert.deepEqual(opened, ['https://github.com/rldev2/rl-devtools'])
    await panel.act('install-rl-devtools')
    await panel.act('uninstall-vs-mcp')
    assert.deepEqual(launched, ['install:rl-devtools', 'uninstall:vs-mcp'])
    assert.match(html(), /An agent session started/)
  })
})

test('reloads the tool status when the agent it started finishes, and ignores other agents', async () => {
  let installed = false
  const agent = (paneKey: string, state: 'working' | 'done') => ({ workspaceId: 'ws', paneKey, state, receivedAt: 0 })
  await preview({
    'instructions.read': view(),
    'tools.status': () => [{ id: 'vs-mcp', state: 'installed' }, { id: 'rl-devtools', state: installed ? 'installed' : 'partial' }],
    'tools.manage': () => ({ tabId: 'tab-1' }),
  }, async (panel, html, mounted) => {
    assert.match(html(), /badge partial">Needs attention/)
    await panel.act('install-rl-devtools')
    installed = true
    await mounted.emit('agent.status.changed', agent('other-tab:leaf', 'done'))
    await mounted.emit('agent.status.changed', agent('tab-1:leaf', 'working'))
    await mounted.settled()
    assert.match(html(), /badge partial">Needs attention/)
    await mounted.emit('agent.status.changed', agent('tab-1:leaf', 'done'))
    await mounted.settled()
    assert.match(html(), /data-action="test-rl-devtools"/)
  })
})

test('shows only the MacKeys GitHub link in Windows tools when supported', async () => {
  await preview({ 'instructions.read': view() }, async (panel, html, _mounted, opened) => {
    assert.equal(html().includes('<h2>Windows tools</h2>'), false)
    await panel.act('github-mac-keys')
    assert.deepEqual(opened, [])
  })
  await preview({ 'instructions.read': view(), 'windows-tools.available': true }, async (panel, html, _mounted, opened) => {
    const section = html().match(/<h2>Windows tools<\/h2>([\s\S]*?)<\/section>/)?.[1] ?? ''
    assert.deepEqual([...section.matchAll(/data-action="([^"]+)"/g)].map(match => match[1]), ['github-mac-keys'])
    assert.equal(section.includes('class="badge'), false)
    await panel.act('github-mac-keys')
    assert.deepEqual(opened, ['https://github.com/renhaoyeh/mac-keys/releases/latest'])
  })
})

test('offers a plugin update only when GitHub has a newer version, and starts the update agent', async () => {
  await preview({ 'instructions.read': view() }, async (_panel, html) => {
    assert.doesNotMatch(html(), /upgrade-plugin/)
    assert.doesNotMatch(html(), /<h1>[^<]*<span class="version">/)
    assert.match(html(), /<h1>Agent Setup<button [^>]*data-action="github-plugin"/)
  })
  await preview({ 'instructions.read': view(), 'plugin.version': { kind: 'current', installed: '0.2.0' } }, async (panel, html, _mounted, opened) => {
    assert.match(html(), /<h1>Agent Setup<span class="version">0\.2\.0<\/span><button [^>]*data-action="github-plugin"/)
    assert.doesNotMatch(html(), /upgrade-plugin/)
    await panel.act('github-plugin')
    assert.equal(opened.at(-1), 'https://github.com/renhaoyeh/orca-plugin')
  })
  let started = 0
  await preview({
    'instructions.read': view(),
    'plugin.version': { kind: 'newer', installed: '0.1.0', latest: '0.2.0' },
    'plugin.upgrade': () => { started++; return { tabId: null } },
  }, async (panel, html) => {
    assert.match(html(), /A newer version of Agent Setup is available\./)
    assert.match(html(), /0\.1\.0 → 0\.2\.0/)
    assert.match(html(), /<h1>Agent Setup<span class="version">0\.1\.0<\/span><button /)
    await panel.act('upgrade-plugin')
    assert.equal(started, 1)
    assert.match(html(), /An agent session started/)
  })
})

test('offers Update only for tools with a newer release', async () => {
  await preview({
    'instructions.read': view(),
    'tools.status': [{ id: 'vs-mcp', state: 'installed' }, { id: 'rl-devtools', state: 'installed' }],
    'tools.versions': [{ id: 'vs-mcp', version: '0.6.6', updateAvailable: false }, { id: 'rl-devtools', version: '0.3.0', updateAvailable: true }],
  }, async (_panel, html) => {
    assert.doesNotMatch(html(), /data-action="update-vs-mcp"/)
    assert.match(html(), /data-action="update-rl-devtools"/)
    assert.match(html(), /data-action="uninstall-vs-mcp"/)
  })
})

test('shows how Orca offers each server and tests the connection on demand', async () => {
  const tested: string[] = []
  await preview({
    'instructions.read': view(),
    'tools.status': [{ id: 'vs-mcp', state: 'installed' }, { id: 'rl-devtools', state: 'installed' }],
    'mcp.servers': [
      { name: 'rl-devtools', plugin: 'Agent Setup', pluginStatus: 'running', state: 'on', agentsOff: [] },
      { name: 'visual-studio', plugin: 'Agent Setup', pluginStatus: 'running', state: 'partial', agentsOff: ['codex'] },
      { name: 'asana', plugin: 'Asana', pluginStatus: 'idle', state: 'on', agentsOff: [] },
    ],
    'tools.test': ({ toolId }) => {
      tested.push(toolId)
      return toolId === 'rl-devtools'
        ? { connected: true, server: 'rl-devtools', version: '0.3.0' }
        : { connected: false, reason: 'no-response' }
    },
  }, async (panel, html) => {
    assert.match(html(), /Other MCP servers/)
    assert.match(html(), /item-title">Asana</)
    assert.match(html(), /<code>asana<\/code>/)
    assert.match(html(), /badge ">Idle</)
    assert.match(html(), /badge installed">Installed/)
    assert.match(html(), /badge partial">Partly off/)
    assert.match(html(), /Off for codex/)
    await panel.act('toggle-others')
    assert.equal(html().includes('<code>asana</code>'), false)
    await panel.act('toggle-others')
    // The test button carries the result, so no extra line appears in the layout.
    assert.match(html(), /data-action="test-rl-devtools" class="ghost test " >Test connection</)
    const before = html().split('\n').length
    await panel.act('test-rl-devtools')
    await panel.act('test-vs-mcp')
    assert.deepEqual(tested, ['rl-devtools', 'vs-mcp'])
    assert.match(html(), /class="ghost test success" >Connected</)
    assert.match(html(), /class="version">0.3.0</)
    assert.match(html(), /class="ghost test danger" >No response</)
    assert.equal(html().split('\n').length, before)
  })
})

test('hides the MCP tools section where they are unsupported', async () => {
  await preview({
    'instructions.read': view(),
    'tools.status': [{ id: 'vs-mcp', state: 'unsupported' }, { id: 'rl-devtools', state: 'unsupported' }],
  }, async (_panel, html) => {
    assert.equal(html().includes('<h2>MCP</h2>'), false)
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
    assert.match(html(), /--run &lt;run_id&gt; --parent &lt;task_id&gt;/)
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

test('combines mode, budget and review changes, then restores defaults', async () => {
  const original = orcaWorkflowPreset.replaceAll('\n', '\r\n') + '\r\n## Local\r\nKeep me.\r\n'
  let current = view(original)
  await preview({
    'instructions.read': () => current,
    'instructions.save-common': input => { current = view(input.content, 'rev-next'); return current },
  }, async (panel, html) => {
    assert.doesNotMatch(html(), /Models and effort|<select/)
    assert.match(html(), /id="mode-Standard" value="Standard" checked/)
    assert.match(html(), /id="budget-Balanced" value="Balanced" checked/)
    panel.chooseOption('mode', 'Deep')
    panel.chooseOption('budget', 'Quality')
    panel.chooseReviewSetting('automaticReview', false)
    assert.equal(current.common, original)
    await panel.act('save')
    await panel.refresh()
    assert.match(current.common, /Proactively delegate/)
    assert.match(current.common, /`sol` high/)
    assert.match(current.common, /only when the user explicitly requests/)
    assert.equal(updateWorkflowPreset(current.common), current.common)
    assert.match(html(), /id="budget-Quality" value="Quality" checked/)
    panel.chooseOption('budget', 'Economy')
    await panel.act('close')
    assert.match(html(), /id="mode-Deep" value="Deep" checked/)
    await panel.act('reset')
    await panel.act('save')
    assert.equal(current.common, original)
  })
})

test('budget changes and reset preserve versioned models and external changes', async () => {
  const original = orcaWorkflowPreset.replace('`sol` medium', '`gpt-6.2-sol` medium')
  let current = view(original)
  await preview({
    'instructions.read': () => current,
    'instructions.save-common': input => {
      if (input.revision !== current.commonRevision) throw Error('Instructions changed on disk. Refresh and try again.')
      current = view(input.content, 'rev-saved')
      return current
    },
  }, async (panel, html) => {
    assert.doesNotMatch(html(), /Models and effort|<select/)
    assert.match(updateWorkflowPreset(original), /`gpt-6.2-sol` medium/)
    panel.chooseOption('budget', 'Quality')
    current = view(original.replace('`opus` medium', '`fable` medium'), 'rev-external')
    await panel.act('save')
    await panel.act('refresh')
    await panel.act('save')
    assert.match(current.common, /`fable` high/)
    assert.match(current.common, /`gpt-6.2-sol` high/)
    await panel.act('reset')
    await panel.act('save')
    assert.equal(current.common, original.replace('`opus` medium', '`fable` medium'))
  })
})

test('previews and persists the reviewer preference without changing other shared rules', async () => {
  const original = orcaWorkflowPreset.replace('Run focused tests', 'Run the checks you listed')
    .replace('Honor explicit user choices first.\n', 'Honor explicit user choices first.  \n').replaceAll('\n', '\r\n')
  let current = view(original)
  await preview({
    'instructions.read': () => current,
    'instructions.save-common': input => { current = view(input.content, 'rev-next'); return current },
  }, async (panel, html) => {
    const checked = /id="cross-family-review"[^>]* checked/
    assert.doesNotMatch(html(), checked)
    panel.chooseReviewSetting('crossFamilyReview', true)
    assert.match(html(), checked)
    assert.match(html(), /class="added">\+ .*prefer the other family/)
    assert.doesNotMatch(html(), /Run the checks you listed/)
    await panel.act('close')
    assert.equal(current.common, original)
    assert.doesNotMatch(html(), checked)

    panel.chooseReviewSetting('crossFamilyReview', true)
    await panel.act('save')
    await panel.refresh()
    assert.match(html(), checked)
    assert.match(current.common, /For independent reviews, prefer the other family/)
    assert.doesNotMatch(current.common, /orca account list --json/)
    assert.doesNotMatch(current.common, /(?<!\r)\n/)

    panel.chooseReviewSetting('crossFamilyReview', false)
    await panel.act('save')
    await panel.refresh()
    assert.doesNotMatch(html(), checked)
    assert.equal(current.common, original)
  })
})

test('turns off automatic review, keeps the provider preference, and restores both after re-enabling', async () => {
  const original = updateWorkflowPreset('', { crossFamilyReview: true }).replaceAll('\n', '\r\n')
    + '\r\n## Other rules\r\nKeep this line.\r\n'
  let current = view(original)
  await preview({
    'instructions.read': () => current,
    'instructions.save-common': input => { current = view(input.content, 'rev-next'); return current },
  }, async (panel, html) => {
    const automaticReviewChecked = /id="automatic-review"[^>]* checked/
    const crossProviderChecked = /id="cross-family-review"[^>]* checked/
    assert.match(html(), automaticReviewChecked)
    panel.chooseReviewSetting('automaticReview', false)
    assert.equal(automaticReviewChecked.test(html()), false)
    assert.match(html(), /id="cross-family-review"[^>]* checked[^>]* disabled/)
    assert.match(html(), /class="added">\+ .*only when the user explicitly requests an independent review/)
    await panel.act('close')
    assert.match(html(), automaticReviewChecked)
    assert.equal(current.common, original)

    panel.chooseReviewSetting('automaticReview', false)
    await panel.act('save')
    await panel.refresh()
    assert.equal(automaticReviewChecked.test(html()), false)
    assert.match(current.common, /only when the user explicitly requests an independent review/)
    assert.match(current.common, /prefer the other family/)
    assert.match(current.common, /\r\n## Other rules\r\nKeep this line\.\r\n$/)
    assert.equal(/(?<!\r)\n/.test(current.common), false)
    assert.equal(updateWorkflowPreset(current.common), current.common)

    panel.chooseReviewSetting('automaticReview', true)
    await panel.act('save')
    await panel.refresh()
    assert.match(html(), automaticReviewChecked)
    assert.match(html(), crossProviderChecked)
    assert.equal(/id="cross-family-review"[^>]* disabled/.test(html()), false)
    assert.equal(current.common, original)
  })
})

test('edits the legacy step in place and keeps a template update open when a setting changes', async () => {
  const legacy = orcaWorkflowPreset.replace('4. Check small, low-risk changes directly.', '3. Check small, low-risk changes directly.')
    .replace('Run focused tests', 'Run every test')
  let current = view(legacy)
  await preview({
    'instructions.read': () => current,
    'instructions.save-common': input => { current = view(input.content, 'rev-next'); return current },
  }, async (panel, html) => {
    assert.match(html(), /id="automatic-review"[^>]* checked/)
    panel.chooseReviewSetting('automaticReview', false)
    await panel.act('save')
    assert.match(current.common, /^3\. Verify changes directly\./m)
    assert.match(current.common, /Run every test/)

    await panel.act('review')
    panel.chooseReviewSetting('automaticReview', true)
    assert.match(html(), /class="added">\+ .*Run focused tests/)
    await panel.act('save')
    assert.equal(current.common, orcaWorkflowPreset)
  })
})

test('leaves a customized review rule alone unless the user previews a template update', async () => {
  const original = orcaWorkflowPreset.replace('For independent reviews, use a separate reviewer from the coordinator\'s family.',
    'Use a human reviewer for independent reviews.')
  await preview({ 'instructions.read': view(original) }, async (panel, html) => {
    assert.doesNotMatch(html(), /id="cross-family-review"/)
    panel.chooseReviewSetting('crossFamilyReview', true)
    assert.doesNotMatch(html(), /Save instructions/)
    await panel.act('review')
    assert.match(html(), /class="removed">\- .*Use a human reviewer/)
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
