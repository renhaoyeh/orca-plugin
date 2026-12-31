import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test, { type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { createAgentSkills } from './agent-skills.ts'

const id = 'mantis-triage'
const resolve = 'mantis-resolve'
const otherSkills = [resolve, 'mantis-update', 'mantis-link'] as const
const install = { id, action: 'install' }
const uninstall = { id, action: 'uninstall' }
const otherSkillsMissing = otherSkills.map(id => ({ id, state: 'missing' }))

async function writeBundle(root: string, skillId: string, markdown: string) {
  const source = join(root, skillId)
  await mkdir(join(source, 'agents'), { recursive: true })
  await writeFile(join(source, 'SKILL.md'), markdown)
  await writeFile(join(source, 'agents', 'openai.yaml'), 'new metadata')
}

async function fixture(t: TestContext) {
  const userHome = await mkdtemp(join(tmpdir(), 'orca-skills-'))
  t.after(() => rm(userHome, { recursive: true, force: true }))
  const target = join(userHome, '.agents', 'skills', id)
  const skills = createAgentSkills({ userHome })
  return { userHome, target, skills, claude: join(userHome, '.claude', 'skills', id) }
}

test('first install is manual, subsequent activations update both files until uninstall', async t => {
  const { userHome, target, skills, claude } = await fixture(t)
  assert.deepEqual(await skills.status(), [{ id, state: 'missing' }, ...otherSkillsMissing])
  assert.deepEqual(await readdir(userHome), [])
  await Promise.all([skills.manage(install), skills.manage(install)])
  const markdown = join(target, 'SKILL.md')
  assert.match(await readFile(markdown, 'utf8'), /name: mantis-triage/)
  assert.deepEqual(await readFile(join(claude, 'SKILL.md')), await readFile(markdown))
  const source = join(userHome, 'upgrade')
  await writeBundle(source, id, 'updated')
  const updated = createAgentSkills({ userHome, source: pathToFileURL(source + sep) })
  assert.deepEqual(await updated.status(), [{ id, state: 'installed' }, ...otherSkillsMissing])
  assert.equal(await readFile(markdown, 'utf8'), 'updated')
  assert.equal(await readFile(join(target, 'agents', 'openai.yaml'), 'utf8'), 'new metadata')
  assert.equal(await readFile(join(claude, 'SKILL.md'), 'utf8'), 'updated')
  await updated.manage(uninstall)
  assert.deepEqual(await readdir(join(userHome, '.claude', 'skills')), [])
  assert.deepEqual(await createAgentSkills({ userHome }).status(), [{ id, state: 'missing' }, ...otherSkillsMissing])
  assert.deepEqual(await readdir(join(userHome, '.agents', 'skills')), [])
})

test('manage changes only the selected bundle and returns all statuses', async t => {
  const { userHome, target, claude } = await fixture(t)
  const source = join(userHome, 'bundles')
  await writeBundle(source, id, 'triage v1')
  await writeBundle(source, resolve, 'resolve')
  const skills = createAgentSkills({ userHome, source: pathToFileURL(source + sep) })
  const triageInstalled = { id, state: 'installed' }
  const resolveInstalled = { id: resolve, state: 'installed' }
  const remainingSkillsMissing = otherSkills.slice(1).map(id => ({ id, state: 'missing' }))
  assert.deepEqual(await skills.manage(install), [triageInstalled, ...otherSkillsMissing])

  await writeBundle(source, id, 'triage v2')
  await rm(claude, { recursive: true })
  assert.deepEqual(await skills.manage({ id: resolve, action: 'install' }), [triageInstalled, resolveInstalled, ...remainingSkillsMissing])
  const resolveMarkdown = join(userHome, '.agents', 'skills', resolve, 'SKILL.md')
  assert.equal(await readFile(resolveMarkdown, 'utf8'), 'resolve')
  assert.equal(await readFile(join(target, 'SKILL.md'), 'utf8'), 'triage v1')
  await assert.rejects(readdir(claude), { code: 'ENOENT' })

  assert.deepEqual(await skills.status(), [triageInstalled, resolveInstalled, ...remainingSkillsMissing])
  assert.equal(await readFile(join(claude, 'SKILL.md'), 'utf8'), 'triage v2')
  assert.deepEqual(await skills.manage(uninstall), [{ id, state: 'missing' }, resolveInstalled, ...remainingSkillsMissing])
  assert.equal(await readFile(resolveMarkdown, 'utf8'), 'resolve')
})

for (const skillId of otherSkills) {
  test(`${skillId} can be managed on its own for both agents`, async t => {
    const { userHome } = await fixture(t)
    const source = join(userHome, 'bundles')
    await writeBundle(source, skillId, skillId)
    const skills = createAgentSkills({ userHome, source: pathToFileURL(source + sep) })
    const missing = [{ id, state: 'missing' }, ...otherSkillsMissing]

    assert.deepEqual(await skills.manage({ id: skillId, action: 'install' }), missing.map(status =>
      status.id === skillId ? { id: skillId, state: 'installed' } : status))
    for (const agent of ['.agents', '.claude']) {
      const installed = join(userHome, agent, 'skills')
      assert.deepEqual(await readdir(installed), [skillId])
      assert.equal(await readFile(join(installed, skillId, 'SKILL.md'), 'utf8'), skillId)
    }
    assert.deepEqual(await skills.manage({ id: skillId, action: 'uninstall' }), missing)
    for (const agent of ['.agents', '.claude']) {
      assert.deepEqual(await readdir(join(userHome, agent, 'skills')), [])
    }
  })
}

test('sync adds Claude Code to an existing managed Codex installation', async t => {
  const { userHome, skills, target, claude } = await fixture(t)
  await skills.manage(install)
  await rm(claude, { recursive: true })
  assert.deepEqual(await createAgentSkills({ userHome }).status(), [{ id, state: 'installed' }, ...otherSkillsMissing])
  assert.deepEqual(await readFile(join(claude, 'SKILL.md')), await readFile(join(target, 'SKILL.md')))
})

test('a personal Claude Code skill blocks changes to either installation', async t => {
  const { skills, claude, target } = await fixture(t)
  await mkdir(claude, { recursive: true })
  await writeFile(join(claude, 'SKILL.md'), 'personal')
  assert.deepEqual(await skills.manage(install), [{ id, state: 'modified' }, ...otherSkillsMissing])
  await assert.rejects(readdir(target), { code: 'ENOENT' })
  assert.equal(await readFile(join(claude, 'SKILL.md'), 'utf8'), 'personal')
})

for (const scenario of ['personal copy', 'edited file', 'extra file']) {
  test('preserves ' + scenario + ' during sync, install and uninstall', async t => {
    const { skills, target } = await fixture(t)
    if (scenario === 'personal copy') await mkdir(target, { recursive: true })
    else await skills.manage(install)
    const file = join(target, scenario === 'extra file' ? 'notes.md' : 'SKILL.md')
    await writeFile(file, 'mine')
    for (const result of [await skills.status(), await skills.manage(install), await skills.manage(uninstall)]) {
      assert.deepEqual(result, [{ id, state: 'modified' }, ...otherSkillsMissing])
    }
    assert.equal(await readFile(file, 'utf8'), 'mine')
  })
}

test('rejects unknown actions, arbitrary names and linked paths', async t => {
  const { skills, userHome } = await fixture(t)
  assert.throws(() => skills.manage({ id, action: 'sync' }))
  assert.throws(() => skills.manage({ id: '../other', action: 'install' }))
  const outside = join(userHome, 'other')
  await mkdir(outside)
  await symlink(outside, join(userHome, '.agents'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.deepEqual(await skills.status(), [id, ...otherSkills].map(id => ({ id, state: 'unavailable' })))
  await assert.rejects(skills.manage(install))
  assert.deepEqual(await readdir(outside), [])
})
