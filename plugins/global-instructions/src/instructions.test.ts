import { createHash } from 'node:crypto'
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

test('the starter template enables writing and targeted engineering defaults', () => {
  const settings = workflowSkills(updateWorkflowPreset(''))
  assert.deepEqual(skills.filter(skill => settings[skill.id]).map(skill => skill.id).sort(), [
    'poteto-mode', 'architect', 'swarm',
    'principle-fix-root-causes', 'principle-subtract-before-you-add', 'principle-minimize-reader-load',
    'principle-guard-the-context-window', 'principle-separate-before-serializing-shared-state',
    'principle-prove-it-works', 'principle-test-behavior-not-implementation',
    'principle-type-system-discipline', 'principle-boundary-discipline',
    'unslop', 'technical-writing', 'typescript-best-practices', 'why',
    'tdd', 'benchmark-checklist', 'principle-attack-the-premise', 'principle-experience-first',
    'principle-make-operations-idempotent', 'principle-sequence-verifiable-units',
    'automate-me', 'create-verification-skill', 'maintain-verification-skill', 'principle-encode-lessons-in-structure',
  ].sort())
})

test('writing triggers work independently of Poteto Mode and preserve explicit opt-outs', () => {
  const text = updateWorkflowPreset('', { 'poteto-mode': false })
  assert.equal(workflowSkills(text).unslop, true)
  assert.match(text, /unslop for user-facing prose, including short replies/)
  const custom = updateWorkflowSkills(text, { unslop: false, recall: true })
  const saved = workflowSkills(updateWorkflowPreset(custom))
  assert.equal(saved.unslop, false)
  assert.equal(saved.recall, true)
  assert.equal(saved['poteto-mode'], false)
})

test('the complete pinned pstack installs byte-for-byte and selections only control triggers', async t => {
  const { store, home } = await fixture(t)
  const folder = path.join(home, '.agents', 'orca-pstack')
  const off = Object.fromEntries(skills.map(skill => [skill.id, false]))
  const initial = await store.save(updateWorkflowPreset('', off), (await store.read()).commonRevision)
  await assert.rejects(readdir(folder), { code: 'ENOENT' })
  const content = updateWorkflowSkills(initial.common, { architect: true, swarm: true })
  const saved = await store.save(content, initial.commonRevision)
  const catalog = path.join(folder, 'skills')
  assert.deepEqual((await readdir(catalog)).sort(), skills.map(skill => skill.id).sort())
  const digest = createHash('sha256')
  const entries = await readdir(folder, { recursive: true, withFileTypes: true })
  const names = entries.filter(entry => entry.isFile())
    .map(entry => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter(name => name !== 'orca.md').sort()
  assert.equal(names.length, 629)
  for (const name of names) {
    digest.update(name + '\0').update(await readFile(path.join(folder, name))).update('\0')
  }
  // Hash of the original claude-code tree at the revision linked by Agent Setup.
  assert.equal(digest.digest('hex'), '6958b13c26cd7a42cca932a6dbe74771aa42cf7c5d0335214a0417074e7449a1')
  assert.equal(updateWorkflowPreset(saved.common, off), initial.common)
  const local = path.join(catalog, 'architect', 'SKILL.md')
  await writeFile(local, 'Local edits')
  await store.save(updateWorkflowSkills(saved.common, { swarm: false }), saved.commonRevision)
  assert.equal(await readFile(local, 'utf8'), 'Local edits')
})

test('Poteto upgrades existing installs with all Orca playbooks and repairs missing files', async t => {
  const { home, store, write } = await fixture(t)
  const base = '.agents/orca-pstack/skills/poteto-mode'
  const root = path.join(home, base)
  const skill = await write(base + '/SKILL.md', 'Personal skill')
  const worker = await write(base + '/worker.md', 'Personal worker')
  const old = '## orca-agent-rule\n\n- Enabled pstack skills: poteto-mode\n\n## Local\nKeep'
  const content = updateWorkflowPreset(old)
  assert.match(content, /proactively delegate/)
  assert.match(content, /## Local\nKeep/)
  assert.equal(workflowSkills(content).swarm, false)
  const saved = await store.save(content, (await store.read()).commonRevision)
  assert.equal(await readFile(skill, 'utf8'), 'Personal skill')
  assert.equal(await readFile(worker, 'utf8'), 'Personal worker')
  const adapter = await readFile(path.join(root, '..', '..', 'orca.md'), 'utf8')
  assert.match(adapter, /orchestration worker-start/)
  assert.match(adapter, /--model gpt-6.2-sol/)
  const books = await readdir(path.join(root, 'playbooks'))
  assert.equal(books.length, 22)
  await readFile(path.join(root, '..', 'principle-guard-the-context-window', 'SKILL.md'))
  await readFile(path.join(root, 'references', 'bugbot-triage.md'))
  await rm(worker)
  await store.save(saved.common, saved.commonRevision)
  assert.deepEqual(await readFile(worker), await readFile(new URL('../pstack/upstream/skills/poteto-mode/worker.md', import.meta.url)))
  const disabled = updateWorkflowSkills(content, { 'poteto-mode': false })
  await rm(worker)
  await store.save(disabled, saved.commonRevision)
  await assert.rejects(readFile(worker), { code: 'ENOENT' })
})

test('Poteto refuses a linked playbook folder before publishing the template', async t => {
  const { home, store, write } = await fixture(t)
  const skill = await write('.agents/orca-pstack/skills/poteto-mode/SKILL.md', 'Existing')
  const outside = path.dirname(await write('outside/keep.md', 'Keep'))
  await symlink(outside, path.join(path.dirname(skill), 'playbooks'), process.platform === 'win32' ? 'junction' : 'dir')
  const before = await store.read()
  await assert.rejects(store.save(updateWorkflowPreset(''), before.commonRevision), /link/)
  assert.deepEqual(await readdir(outside), ['keep.md'])
  assert.equal((await store.read()).commonRevision, before.commonRevision)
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
