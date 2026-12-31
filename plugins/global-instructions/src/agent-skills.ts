import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { directory, readFile as readLocal } from './instructions.ts'
import { agentSkillIds, type AgentSkillId, type AgentSkillStatus } from './protocol.ts'

const roots = ['.agents', '.claude']
const marker = '.orca-agent-setup'
type Bundle = { markdown: Buffer; metadata: Buffer }
type Action = 'install' | 'uninstall' | 'sync' | 'inspect'

function fingerprint(id: AgentSkillId, { markdown, metadata }: Bundle) {
  return createHash('sha256').update(id + ':' + markdown.length + ':').update(markdown).update(metadata).digest('hex')
}

async function inspect(id: AgentSkillId, home: string, parts: string[]) {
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
  if (!markdown || !metadata || ownership.text !== fingerprint(id, { markdown, metadata })) return 'modified'
  return ownership.text
}

type Target = { root: string; parts: string[]; previous: string }

async function replace(id: AgentSkillId, home: string, targets: Target[], bundle?: Bundle) {
  const desired = bundle ? fingerprint(id, bundle) : 'missing'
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
      if (await inspect(id, home, parts) !== previous) throw Error('Skill changed. Refresh and try again.')
      if (previous !== 'missing') {
        await rename(target, old)
        rollback.push(() => rename(old, target))
        if (await inspect(id, stage, ['old']) !== previous) throw Error('Skill changed. Refresh and try again.')
      }
      if (bundle) {
        await rename(next, target)
        rollback.push(async () => {
          if (await inspect(id, home, parts) !== desired) throw Error('Skill changed during rollback.')
          await rename(target, next)
          if (await inspect(id, stage, ['next']) !== desired) {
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

export function createAgentSkills({ userHome = homedir(), source = new URL('../skills/', import.meta.url) } = {}) {
  async function run(id: AgentSkillId, action: Action): Promise<AgentSkillStatus> {
    const home = await realpath(userHome)
    const targets = await Promise.all(roots.map(async root => {
      const parts = [root, 'skills', id]
      return { root, parts, previous: await inspect(id, home, parts) }
    }))
    if (targets.some(t => t.previous === 'modified')) return { id, state: 'modified' }
    const missing = targets.every(t => t.previous === 'missing')
    if (action === 'inspect') return { id, state: missing ? 'missing' : 'installed' }
    if (action === 'uninstall') {
      await replace(id, home, targets)
      return { id, state: 'missing' }
    }
    // An existing managed copy also opts in installations from the Codex-only release.
    if (action === 'sync' && missing) return { id, state: 'missing' }
    const markdown = await readFile(new URL(id + '/SKILL.md', source))
    const metadata = await readFile(new URL(id + '/agents/openai.yaml', source))
    if (!markdown.length || !metadata.length) throw Error('Incomplete skill bundle.')
    await replace(id, home, targets, { markdown, metadata })
    return { id, state: 'installed' }
  }

  function status(id: AgentSkillId, action: 'sync' | 'inspect') {
    return run(id, action).catch((): AgentSkillStatus => ({ id, state: 'unavailable' }))
  }

  let pending = Promise.resolve()
  function enqueue(operation: () => Promise<AgentSkillStatus[]>) {
    const result = pending.then(operation)
    pending = result.then(() => {}, () => {})
    return result
  }
  return {
    status: () => enqueue(() => Promise.all(agentSkillIds.map(id => status(id, 'sync')))),
    manage(input: { id: string; action: string }) {
      const selectedId = agentSkillIds.find(id => id === input.id)
      const { action } = input
      if (!selectedId || (action !== 'install' && action !== 'uninstall')) throw Error('Invalid skill action.')
      return enqueue(async () => {
        const selected = await run(selectedId, action)
        return Promise.all(agentSkillIds.map(id => id === selectedId ? selected : status(id, 'inspect')))
      })
    },
  }
}
