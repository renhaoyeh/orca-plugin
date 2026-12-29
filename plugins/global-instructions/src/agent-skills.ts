import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { directory, readFile as readLocal } from './instructions.ts'
import type { AgentSkillStatus } from './protocol.ts'

const id = 'mantis-update-defect'
const roots = ['.agents', '.claude']
const marker = '.orca-agent-setup'
type Bundle = { markdown: Buffer; metadata: Buffer }
type Action = 'install' | 'uninstall' | 'sync'

function fingerprint({ markdown, metadata }: Bundle) {
  return createHash('sha256').update(id + ':' + markdown.length + ':').update(markdown).update(metadata).digest('hex')
}

async function inspect(home: string, parts: string[]) {
  if (!await directory(home, parts)) return 'missing'
  const root = join(home, ...parts)
  const files = await readdir(root)
  if (files.length !== 3 || !files.includes(marker) || !files.includes('agents') || !files.includes('SKILL.md')) return 'modified'
  if (!await directory(home, [...parts, 'agents'])) return 'modified'
  const agents = await readdir(join(root, 'agents'))
  if (agents.length !== 1 || agents[0] !== 'openai.yaml') return 'modified'
  const { bytes: markdown } = await readLocal(home, [...parts, 'SKILL.md'])
  const { bytes: metadata } = await readLocal(home, [...parts, 'agents', 'openai.yaml'])
  const ownership = await readLocal(home, [...parts, marker])
  if (!markdown || !metadata || ownership.text !== fingerprint({ markdown, metadata })) return 'modified'
  return ownership.text
}

type Target = { root: string; parts: string[]; previous: string }

async function replace(home: string, targets: Target[], bundle?: Bundle) {
  const desired = bundle ? fingerprint(bundle) : 'missing'
  const stages: string[] = []
  const rollback: Array<() => Promise<void>> = []
  let cleanup = true
  try {
    for (const { root, parts, previous } of targets) {
      if (previous === desired) continue
      await directory(home, parts.slice(0, -1), true)
      const target = join(home, ...parts)
      const stage = await mkdtemp(join(home, root, '.orca-skill-'))
      stages.push(stage)
      const next = join(stage, 'next')
      const old = join(stage, 'old')
      if (bundle) {
        await mkdir(join(next, 'agents'), { recursive: true })
        await writeFile(join(next, 'SKILL.md'), bundle.markdown)
        await writeFile(join(next, 'agents', 'openai.yaml'), bundle.metadata)
        await writeFile(join(next, marker), desired)
      }
      if (await inspect(home, parts) !== previous) throw Error('Skill changed. Refresh and try again.')
      if (previous !== 'missing') {
        await rename(target, old)
        rollback.push(() => rename(old, target))
        if (await inspect(stage, ['old']) !== previous) throw Error('Skill changed. Refresh and try again.')
      }
      if (bundle) {
        await rename(next, target)
        rollback.push(async () => {
          if (await inspect(home, parts) !== desired) throw Error('Skill changed during rollback.')
          await rename(target, next)
          if (await inspect(stage, ['next']) !== desired) {
            await rename(next, target)
            throw Error('Skill changed during rollback.')
          }
        })
      }
    }
  } catch (error) {
    // Retain the backups if a concurrent edit prevents restoration.
    cleanup = false
    for (const undo of rollback.reverse()) await undo()
    cleanup = true
    throw error
  } finally {
    if (cleanup) await Promise.all(stages.map(stage => rm(stage, { recursive: true, force: true })))
  }
}

export function createAgentSkills({ userHome = homedir(), source = new URL('../skills/' + id + '/', import.meta.url) } = {}) {
  async function run(action: Action): Promise<AgentSkillStatus[]> {
    const home = await realpath(userHome)
    const targets = await Promise.all(roots.map(async root => {
      const parts = [root, 'skills', id]
      return { root, parts, previous: await inspect(home, parts) }
    }))
    if (targets.some(t => t.previous === 'modified')) return [{ id, state: 'modified' }]
    if (action === 'uninstall') {
      await replace(home, targets)
      return [{ id, state: 'missing' }]
    }
    // An existing managed copy also opts in installations from the Codex-only release.
    if (action === 'sync' && targets.every(t => t.previous === 'missing')) return [{ id, state: 'missing' }]
    const markdown = await readFile(new URL('SKILL.md', source))
    const metadata = await readFile(new URL('agents/openai.yaml', source))
    if (!markdown.length || !metadata.length) throw Error('Incomplete skill bundle.')
    await replace(home, targets, { markdown, metadata })
    return [{ id, state: 'installed' }]
  }

  let pending = Promise.resolve()
  function enqueue(action: Action) {
    const result = pending.then(() => run(action))
    pending = result.then(() => {}, () => {})
    return result
  }
  return {
    status: () => enqueue('sync').catch((): AgentSkillStatus[] => [{ id, state: 'unavailable' }]),
    manage(input: { id: string; action: string }) {
      if (input.id !== id || (input.action !== 'install' && input.action !== 'uninstall')) throw Error('Invalid skill action.')
      return enqueue(input.action)
    },
  }
}
