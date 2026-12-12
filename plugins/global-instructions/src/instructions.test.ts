import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createInstructionStore } from './instructions.ts'
import { skills, updateWorkflowPreset, updateWorkflowSkills, workflowSkills } from './instructions-preset.ts'

async function fixture(t: import('node:test').TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-instructions-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const home = await realpath(root)
  const store = createInstructionStore({ userHome: home })
  const write = async (relative: string, text: string) => {
    const file = path.join(home, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text)
    return file
  }
  return { home, store, write }
}

test('uses one shared file and connects only the selected system entry', async t => {
  const { home, store, write } = await fixture(t)
  const legacyCodex = '# Orca orchestration\n\nRead the instructions in Orca Shared.\n'
  const legacyClaude = '@C:/orca/shared/orchestration.md\n'
  const codex = await write('.codex/AGENTS.md', legacyCodex)
  const claude = await write('.claude/CLAUDE.md', legacyClaude)
  const managedCodex = await write('AppData/Roaming/orca/codex-accounts/test/home/AGENTS.md', legacyCodex)
  const managedClaude = await write('AppData/Roaming/orca/claude-profiles/test/home/CLAUDE.md', legacyClaude)
  const initial = await store.read()
  assert.equal(initial.commonExists, false)
  assert.deepEqual(initial.targets.map(({ id, state }) => [id, state]), [['codex', 'unconnected'], ['claude', 'unconnected']])
  await assert.rejects(store.preview('codex'), /Save shared instructions/)
  assert.ok(!(await readdir(home)).includes('.agents'))
  const saved = await store.save('Keep worktrees clean.\n', initial.commonRevision)
  const codexPreview = await store.preview('codex')
  assert.equal(codexPreview.path, codex)
  assert.equal(codexPreview.addition, '# Shared instructions\n\nRead and follow the instructions in `~/.agents/AGENTS.md` before starting work.')
  assert.equal(await readFile(codex, 'utf8'), legacyCodex)
  assert.equal(saved.targets[0].state, 'unconnected')
  const connected = await store.apply('codex', codexPreview.revision)
  assert.equal(connected.targets[0].state, 'connected')
  assert.equal(connected.targets[1].state, 'unconnected')
  assert.ok((await readFile(codex, 'utf8')).startsWith(legacyCodex))
  const claudePreview = await store.preview('claude')
  assert.equal(claudePreview.path, claude)
  assert.equal(claudePreview.addition, '@~/.agents/AGENTS.md')
  assert.equal((await store.apply('claude', claudePreview.revision)).targets[1].state, 'connected')
  assert.equal(await readFile(claude, 'utf8'), legacyClaude + '\n@~/.agents/AGENTS.md\n')
  assert.equal(await readFile(managedCodex, 'utf8'), legacyCodex)
  assert.equal(await readFile(managedClaude, 'utf8'), legacyClaude)
  await assert.rejects(store.apply('claude', claudePreview.revision), /cannot be connected/)
  await assert.rejects(store.preview('codex:test'), /no longer available/)
})

test('migrates an import-only legacy Claude rule into CLAUDE.md and preserves personalized rules', async t => {
  const { store, write } = await fixture(t)
  await write('.agents/AGENTS.md', 'Shared')
  const main = await write('.claude/CLAUDE.md', '# Keep my Claude rules\r\n')
  const old = await write('.claude/rules/orca-global-instructions.md', '@~/.agents/AGENTS.md\n')
  const preview = await store.preview('claude')
  assert.equal(preview.path, main)
  assert.equal(preview.removePath, old)
  assert.equal(await readFile(main, 'utf8'), '# Keep my Claude rules\r\n')
  await write('.claude/rules/orca-global-instructions.md', '@~/.agents/AGENTS.md\nKeep my extra rule.\n')
  await assert.rejects(store.apply('claude', preview.revision), /cannot be connected/)
  assert.equal(await readFile(old, 'utf8'), '@~/.agents/AGENTS.md\nKeep my extra rule.\n')
  await write('.claude/rules/orca-global-instructions.md', '@~/.agents/AGENTS.md\n')
  assert.equal((await store.apply('claude', (await store.preview('claude')).revision)).targets[1].state, 'connected')
  assert.equal(await readFile(main, 'utf8'), '# Keep my Claude rules\r\n\r\n@~/.agents/AGENTS.md\r\n')
  await assert.rejects(readFile(old), { code: 'ENOENT' })
})

test('recognizes the previous resolved-home Codex reference as connected', async t => {
  const { home, store, write } = await fixture(t)
  await write('.agents/AGENTS.md', 'Shared instructions')
  const common = path.join(home, '.agents', 'AGENTS.md').split(path.sep).join('/')
  await write('.codex/AGENTS.md', `# Shared instructions\n\nRead and follow the instructions in \`${common}\` before starting work.\n`)
  assert.equal((await store.read()).targets[0].state, 'connected')
})

test('ignores Claude imports in Markdown examples and keeps the legacy rule if the fence is unclosed', async t => {
  const { store, write } = await fixture(t)
  await write('.agents/AGENTS.md', 'Shared')
  const old = await write('.claude/rules/orca-global-instructions.md', '@~/.agents/AGENTS.md\n')
  const openFence = '~~~markdown\n@~/.agents/AGENTS.md\n'
  const main = await write('.claude/CLAUDE.md', openFence)
  await assert.rejects(store.preview('claude'), /Close the Markdown/)
  assert.equal(await readFile(old, 'utf8'), '@~/.agents/AGENTS.md\n')
  assert.equal(await readFile(main, 'utf8'), openFence)
  const example = '~~~markdown\n    ~~~\n@~/.agents/AGENTS.md\n~~~\n\n- ```markdown\n  @~/.agents/AGENTS.md\n  ```\n'
  await write('.claude/CLAUDE.md', example)
  const preview = await store.preview('claude')
  assert.equal(preview.addition, '@~/.agents/AGENTS.md')
  await store.apply('claude', preview.revision)
  assert.equal(await readFile(main, 'utf8'), example + '\n@~/.agents/AGENTS.md\n')
  await assert.rejects(readFile(old), { code: 'ENOENT' })
})

test('refuses stale source or entry revisions and preserves BOM and Windows line endings', async t => {
  const { store, write } = await fixture(t)
  const shared = await write('.agents/AGENTS.md', '\ufeffOriginal\r\nNext\r\n')
  const codex = await write('.codex/AGENTS.md', '\ufeffExisting\r\n')
  const original = await store.read()
  assert.equal(original.common, 'Original\r\nNext\r\n')
  const stale = await store.preview('codex')
  const saved = await store.save('Updated\nNext\n', original.commonRevision)
  assert.equal(await readFile(shared, 'utf8'), '\ufeffUpdated\r\nNext\r\n')
  assert.notEqual(original.commonRevision, saved.commonRevision)
  await assert.rejects(store.save('Outdated', original.commonRevision), /changed on disk/)
  await assert.rejects(store.apply('codex', stale.revision), /changed on disk/)
  const next = await store.preview('codex')
  await writeFile(codex, '\ufeffEdited by another process\r\n')
  await assert.rejects(store.apply('codex', next.revision), /changed on disk/)
  const current = await store.preview('codex')
  await store.apply('codex', current.revision)
  const text = await readFile(codex, 'utf8')
  assert.ok(text.startsWith('\ufeffEdited by another process\r\n\r\n# Shared instructions\r\n'))
  assert.doesNotMatch(text, /(?<!\r)\n/)
})

test('honors the Codex override and an existing Claude import', async t => {
  const { store, write } = await fixture(t)
  await write('.agents/AGENTS.md', 'Shared')
  await write('.codex/AGENTS.override.md', 'Local override')
  await write('.claude/CLAUDE.md', '@~/.agents/AGENTS.md\n')
  assert.deepEqual((await store.read()).targets.map(target => target.state), ['overridden', 'connected'])
  await assert.rejects(store.preview('codex'), /cannot be connected/)
  await assert.rejects(store.preview('claude'), /cannot be connected/)
})

test('does not follow a directory link when inspecting or connecting global instructions', async t => {
  const { home, store, write } = await fixture(t)
  await write('.agents/AGENTS.md', 'Shared')
  const redirect = await write('elsewhere/AGENTS.md', 'Untouched')
  await symlink(path.dirname(redirect), path.join(home, '.codex'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal((await store.read()).targets[0].state, 'unavailable')
  await assert.rejects(store.preview('codex'), /cannot be connected/)
  assert.equal(await readFile(redirect, 'utf8'), 'Untouched')
})

test('only selected original pstack skills are installed', async t => {
  const { store, home } = await fixture(t)
  const folder = path.join(home, '.agents', 'orca-pstack')
  const off = Object.fromEntries(skills.map(skill => [skill.id, false]))
  const initial = await store.save(updateWorkflowPreset('', off), (await store.read()).commonRevision)
  await assert.rejects(readdir(folder), { code: 'ENOENT' })
  const content = updateWorkflowSkills(initial.common, { architect: true, swarm: true })
  const saved = await store.save(content, initial.commonRevision)
  assert.deepEqual((await readdir(folder)).sort(), ['architect', 'swarm'])
  for (const id of ['architect', 'swarm']) {
    assert.deepEqual(await readFile(path.join(folder, id, 'SKILL.md')), await readFile(new URL('../pstack/' + id + '.md', import.meta.url)))
  }
  assert.equal(updateWorkflowPreset(saved.common, off), initial.common)
  const local = path.join(folder, 'architect', 'SKILL.md')
  await writeFile(local, 'Local edits')
  await store.save(updateWorkflowSkills(saved.common, { swarm: false }), saved.commonRevision)
  assert.equal(await readFile(local, 'utf8'), 'Local edits')
})

test('template upgrade removes custom review policy and keeps skill choices and adjacent rules', () => {
  const old = updateWorkflowPreset('', { arena: true, 'poteto-mode': false })
    + '\n### Verification\n4. Start a separate read-only Orca reviewer.\n\n## Notes\nKeep me'
  const next = updateWorkflowPreset(old)
  assert.doesNotMatch(next, /Verification|reviewer|review settings|model family/)
  assert.match(next, /Keep me/)
  assert.equal(workflowSkills(next).arena, true)
  assert.equal(workflowSkills(next)['poteto-mode'], false)
  assert.equal(updateWorkflowPreset(next), next)
})
