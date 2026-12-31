import { on, plugin } from 'orca'
import { strict as assert } from 'node:assert'
import { mockHost, mount, test, type MockRequests, type TestPanel } from 'orca/testing'
import { createInstructionsPanel } from './panel'
import { skills, updateWorkflowPreset, orcaWorkflowPreset } from './instructions-preset'
import { agentSkillIds, type AgentSkillStatus, type InstructionsView } from './protocol'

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
  const mounted = await mount(() => null, { host: mockHost({ requests: { 'skills.status': [], 'tools.status': [], 'windows-tools.available': false, 'mcp.servers': [], 'tools.versions': [], 'plugin.version': { kind: 'current', installed: undefined }, ...requests } }) })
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

test('installs and uninstalls the Mantis skill only after saving the Skills tab', async () => {
  const calls: unknown[] = []
  await preview({
    'instructions.read': view(),
    'skills.status': [{ id: 'mantis-resolve', state: 'missing' }],
    'skills.manage': input => {
      calls.push(input)
      return [{ id: input.id, state: input.action === 'install' ? 'installed' : 'missing' }]
    },
  }, async (panel, html) => {
    assert.doesNotMatch(html(), /mantis-resolve/)
    await panel.act('skills')
    assert.match(html(), /Agent Skills/)
    assert.match(html(), /<legend>Codex and Claude Code<\/legend>/)
    assert.match(html(), /automatically updates installed skills/)
    assert.match(html(), /id="agent-mantis-resolve"/)
    await panel.act('toggle-mantis-resolve')
    await panel.act('cancel-skills')
    await panel.act('save-skills')
    assert.deepEqual(calls, [])
    await panel.act('toggle-mantis-resolve')
    await panel.act('pstack')
    assert.doesNotMatch(html(), /mantis-resolve/)
    await panel.act('skills')
    assert.match(html(), /id="agent-mantis-resolve" checked/)
    assert.deepEqual(calls, [])
    await panel.act('save-skills')
    assert.match(html(), /Skill installed for Codex and Claude Code\. Start a new session/)
    assert.match(html(), /id="agent-mantis-resolve" checked/)
    await panel.act('toggle-mantis-resolve')
    assert.match(html(), /Saving will uninstall/)
    assert.equal(calls.length, 1)
    await panel.act('save-skills')
    assert.match(html(), /Skill removed from Codex and Claude Code\. The change takes effect in new sessions/)
    assert.doesNotMatch(html(), /id="agent-mantis-resolve" checked/)
    assert.deepEqual(calls, [
      { id: 'mantis-resolve', action: 'install' },
      { id: 'mantis-resolve', action: 'uninstall' },
    ])
  })
})

test('saves skills independently and supports multiple edits at once', async () => {
  const installed = new Set<string>()
  const calls: string[] = []
  const statuses = () => agentSkillIds.map((id): AgentSkillStatus => ({ id, state: installed.has(id) ? 'installed' : 'missing' }))
  await preview({
    'instructions.read': view(),
    'skills.status': statuses,
    'skills.manage': input => {
      calls.push(input.action + ' ' + input.id)
      if (input.action === 'install') installed.add(input.id)
      else installed.delete(input.id)
      return statuses()
    },
  }, async (panel, html) => {
    await panel.act('skills')
    const independentSkills = ['mantis-update', 'mantis-link']
    const otherSkills = ['mantis-resolve', ...independentSkills]
    for (const id of otherSkills) assert.match(html(), new RegExp(`id="agent-${id}"`))
    await panel.act('toggle-mantis-triage')
    await panel.refresh()
    assert.match(html(), /id="agent-mantis-triage" checked/)
    for (const id of otherSkills) assert.doesNotMatch(html(), new RegExp(`id="agent-${id}" checked`))
    await panel.act('save-skills')
    assert.deepEqual(calls, ['install mantis-triage'])
    await panel.act('toggle-mantis-resolve')
    await panel.act('toggle-mantis-triage')
    await panel.act('save-skills')
    assert.deepEqual(calls, ['install mantis-triage', 'install mantis-resolve', 'uninstall mantis-triage'])
    assert.match(html(), /Skills saved/)
    for (const id of ['mantis-triage', ...independentSkills]) {
      calls.length = 0
      await panel.act(`toggle-${id}`)
      await panel.act('save-skills')
      assert.deepEqual(calls, [`install ${id}`])
      assert.match(html(), new RegExp(`id="agent-${id}" checked`))
      await panel.act(`toggle-${id}`)
      await panel.act('save-skills')
      assert.deepEqual(calls, [`install ${id}`, `uninstall ${id}`])
      assert.doesNotMatch(html(), new RegExp(`id="agent-${id}" checked`))
      assert.match(html(), /id="agent-mantis-resolve" checked/)
    }
  })
})

test('shows local edits detected during uninstall without claiming success', async () => {
  await preview({
    'instructions.read': view(),
    'skills.status': [{ id: 'mantis-resolve', state: 'installed' }],
    'skills.manage': [{ id: 'mantis-resolve', state: 'modified' }],
  }, async (panel, html) => {
    await panel.act('skills')
    await panel.act('toggle-mantis-resolve')
    await panel.act('save-skills')
    assert.match(html(), /Modified locally/)
    assert.doesNotMatch(html(), /Skill removed from Codex and Claude Code/)
  })
})

test('modified and unavailable skills reject even stale install and uninstall clicks', async () => {
  for (const state of ['modified', 'unavailable'] as const) {
    let changes = 0
    await preview({
      'instructions.read': view(),
      'skills.status': [{ id: 'mantis-resolve', state }],
      'skills.manage': () => { changes++; return [] },
    }, async (panel, html) => {
      await panel.act('skills')
      assert.match(html(), state === 'modified' ? /Modified locally/ : /Unavailable/)
      assert.match(html(), /id="agent-mantis-resolve"[^>]*disabled/)
      await panel.act('toggle-mantis-resolve')
      await panel.act('save-skills')
      assert.equal(changes, 0)
    })
  }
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
      { name: 'mantisbt', plugin: 'MantisBT', pluginStatus: 'running', state: 'on', agentsOff: [] },
    ],
    'tools.test': ({ toolId }) => {
      tested.push(toolId)
      return toolId === 'rl-devtools'
        ? { connected: true, server: 'rl-devtools', version: '0.3.0' }
        : { connected: false, reason: 'no-response' }
    },
  }, async (panel, html) => {
    assert.match(html(), /Other MCP servers/)
    assert.match(html(), /Browse and update issues in MantisBT 2\.18\.0\./)
    assert.doesNotMatch(html(), /MantisConnect SOAP/)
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
    assert.match(html(), /pstack[\s\S]+Orca/)
    assert.match(html(), /--run &lt;run_id&gt; --parent &lt;task_id&gt;/)
    assert.match(orcaWorkflowPreset, /pstack[\s\S]+Orca/)
    assert.match(html(), /Save instructions/)
  })
})

test('shows only the changed template lines and saves the entire updated file', async () => {
  const line = 'Keep worker reports concise.'
  const original = orcaWorkflowPreset.replace(line, 'Run every test.') + '\n## Other rules\nKeep this line.\n'
  let saved = ''
  await preview({
    'instructions.read': view(original),
    'instructions.save-common': input => { saved = input.content; return view(saved, 'rev-2') },
  }, async (panel, html) => {
    await panel.act('review')
    assert.match(html(), /class="removed">- .*Run every test\./)
    assert.match(html(), /class="added">\+ .*Keep worker reports concise\./)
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

test('the first click on return works while a slow refresh is in flight', async () => {
  let reads = 0
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await preview({
    'instructions.read': async () => {
      if (++reads > 1) await pending
      return view(orcaWorkflowPreset)
    },
  }, async (panel, html, _mounted, opened) => {
    await panel.act('pstack')
    const refreshing = panel.refresh()
    try {
      await panel.act('docs-arena')
      assert.equal(opened.length, 1)
      panel.chooseSkill('arena', true)
      assert.match(html(), /id="skill-arena" checked/)
    } finally {
      release()
      await refreshing
    }
    assert.match(html(), /id="skill-arena" checked/)
  })
})

test('a late focus refresh cannot undo a successful save', async () => {
  let delay = false
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await preview({
    'instructions.read': async () => {
      if (delay) await pending
      return view(orcaWorkflowPreset)
    },
    'instructions.save-common': input => view(input.content, 'rev-saved'),
  }, async (panel, html) => {
    await panel.act('pstack')
    delay = true
    const refreshing = panel.refresh()
    panel.chooseSkill('arena', true)
    await panel.act('save')
    release()
    await refreshing
    assert.match(html(), /Shared instructions saved/)
    assert.match(html(), /id="skill-arena" checked/)
  })
})

test('each skill opens its pinned upstream documentation without changing the draft', async () => {
  await preview({ 'instructions.read': view(orcaWorkflowPreset) }, async (panel, html, _mounted, opened) => {
    await panel.act('pstack')
    panel.chooseSkill('arena', true)
    const before = html()
    for (const { id } of skills) {
      assert.ok(before.includes(`data-action="docs-${id}"`))
      await panel.act('docs-' + id)
    }
    await panel.act('docs-../unknown')
    assert.deepEqual(opened, skills.map(({ id }) =>
      `https://github.com/cursor/plugins/blob/ab87fbc2134ca71833bfb23e44ac4cb398960053/harness/pstack/claude-code/skills/${id}/SKILL.md`))
    assert.equal(html(), before)
  })
})

test('pstack keeps the same toolbar and list when the first and last edits toggle', async () => {
  await preview({ 'instructions.read': view(orcaWorkflowPreset) }, async (panel, html) => {
    await panel.act('pstack')
    const toolbar = () => html().match(/<div class="row actions skill-actions">[\s\S]*?<fieldset/)?.[0]
    const idle = toolbar()
    assert.ok(idle)
    assert.match(idle, /disabled>Cancel/)
    assert.match(idle, /disabled>Save/)
    panel.chooseSkill('arena', true)
    assert.equal(toolbar(), idle.replaceAll('disabled>', '>'))
    assert.doesNotMatch(html(), /class="preview"/)
    panel.chooseSkill('arena', false)
    assert.equal(toolbar(), idle)
  })
})

test('pstack toggles only the skill instruction', async () => {
  const original = orcaWorkflowPreset.replaceAll('\n', '\r\n') + '\r\n## Local\r\nKeep\r\n'
  let current = view(original)
  await preview({
    'instructions.read': () => current,
    'instructions.save-common': input => { current = view(input.content, 'rev-next'); return current },
  }, async (panel, html) => {
    assert.match(html(), /id="general"[^>]+aria-selected="true"/)
    assert.doesNotMatch(html(), /id="skill-|Restore defaults/)
    await panel.act('pstack')
    assert.match(html(), /id="pstack"[^>]+aria-selected="true"/)
    assert.doesNotMatch(html(), /System instruction files|<h2>MCP|Windows tools/)
    const checked = /id="skill-arena"[^>]* checked/
    assert.doesNotMatch(html(), checked)
    assert.doesNotMatch(html(), /Work mode|Model budget|automatic-review|cross-family-review|<h3>Review/)
    assert.equal(html().match(/id="skill-/g)?.length, skills.length)
    await panel.act('group-Principles')
    panel.chooseSkill('principle-guard-the-context-window', true)
    assert.match(html(), /data-action="group-Principles" aria-expanded="true"/)
    panel.chooseSkill('principle-guard-the-context-window', false)
    panel.chooseSkill('poteto-mode', false)
    panel.chooseSkill('arena', true)
    await panel.act('general')
    assert.match(html(), /System instruction files/)
    assert.doesNotMatch(html(), /id="skill-/)
    assert.equal(current.common, original)
    await panel.act('pstack')
    assert.match(html(), checked)
    assert.match(html(), /data-action="group-Principles" aria-expanded="true"/)
    await panel.act('save')
    await panel.refresh()
    assert.match(html(), checked)
    assert.match(current.common, /, arena, /)
    await panel.act('reset')
    await panel.act('save')
    assert.equal(current.common, original)
  })
})
