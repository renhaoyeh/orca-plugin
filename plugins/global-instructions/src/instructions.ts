import { constants } from 'node:fs'
import { link, lstat, mkdir, open, readdir, readFile as readAsset, realpath, rename, unlink } from 'node:fs/promises'
import { skills, workflowSkills } from './instructions-preset.ts'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'


import type { InstructionsView, InstructionTarget } from './protocol.ts'

type Provider = {
  id: InstructionTarget['id']; entry: string[]; override?: string[]; legacy?: string[]
  addition(common: string): string
  matches(text: string, common: string): boolean
}

const maxBytes = 256 * 1024
const claudeRuleName = 'orca-global-instructions.md'
const codexReference = (common: string) => 'Read and follow the instructions in `' + common + '` before starting work.'
const providers: Provider[] = [
  {
    id: 'codex', entry: ['.codex', 'AGENTS.md'], override: ['.codex', 'AGENTS.override.md'],
    addition: () => '# Shared instructions\n\nRead and follow the instructions in `~/.agents/AGENTS.md` before starting work.',
    matches: (text, common) => text.split(/\r?\n/).some(line => line === codexReference('~/.agents/AGENTS.md') || line === codexReference(common)),
  },
  {
    id: 'claude', entry: ['.claude', 'CLAUDE.md'], legacy: ['.claude', 'rules', claudeRuleName],
    addition: () => '@~/.agents/AGENTS.md', matches: hasClaudeImport,
  },
]

function revision(bytes: Buffer | null) {
  return createHash('sha256').update(bytes === null ? 'absent\0' : 'present\0').update(bytes || '').digest('hex')
}

function unchanged(expected: string, actual: string) {
  if (expected !== actual) throw Error('Instructions changed on disk. Refresh and try again.')
}

async function stat(file: string) {
  try { return await lstat(file) } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
    return null
  }
}

// The user home is resolved once per operation. Paths below it cannot traverse links.
export async function directory(root: string, parts: string[], create = false) {
  let current = root
  for (const part of parts) {
    current = path.join(current, part)
    let info = await stat(current)
    if (!info && create) {
      await mkdir(current).catch(cause => { if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause })
      info = await stat(current)
    }
    if (!info) return false
    if (!info.isDirectory() || info.isSymbolicLink()) throw Error('Instruction path is unavailable or contains a link.')
  }
  return true
}

const missing = { bytes: null, text: '', bom: false, eol: '\n', mode: 0o600, revision: revision(null) }

// Preserve the upstream layout so relative links, fixtures and script imports resolve.
async function installPstack(home: string) {
  const root = ['.agents', 'orca-pstack']
  async function copyTree(source: URL, parts: string[]) {
    await directory(home, parts, true)
    for (const entry of await readdir(source, { withFileTypes: true })) {
      const asset = new URL(encodeURIComponent(entry.name), source)
      if (entry.isDirectory()) {
        await copyTree(new URL(asset.href + '/'), [...parts, entry.name])
      } else if (entry.isFile()) {
        // Keep upstream tests out of Orca's plugin test discovery.
        const name = entry.name.replace(/\.test\.ts\.asset$/, '.test.ts')
        await installAsset(home, [...parts, name], asset)
      } else {
        throw Error('Unexpected link or special file in pstack.')
      }
    }
  }
  await copyTree(new URL('../pstack/upstream/', import.meta.url), root)
  await installAsset(home, [...root, 'orca.md'], new URL('../pstack/orca.md', import.meta.url))
}

async function installAsset(home: string, parts: string[], source: URL) {
  const file = path.join(home, ...parts)
  const current = await stat(file)
  if (current) {
    if (!current.isFile() || current.isSymbolicLink()) throw Error('Invalid pstack file or link.')
    return
  }
  const bytes = await readAsset(source)
  const mode = bytes[0] === 35 && bytes[1] === 33 ? 0o700 : 0o600
  await publish(home, parts, { ...missing, mode }, bytes, async () => {
    await directory(home, parts.slice(0, -1))
  })
}

export async function readFile(root: string, parts: string[]) {
  if (!await directory(root, parts.slice(0, -1))) return missing
  const file = path.join(root, ...parts)
  const info = await stat(file)
  if (!info) return missing
  if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) throw Error('Instruction file is unavailable or too large.')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  let bytes
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.size > maxBytes) {
      throw Error('Instruction file changed while it was being read.')
    }
    const buffer = Buffer.alloc(opened.size + 1)
    let end = 0
    while (end < buffer.length) {
      const { bytesRead } = await handle.read(buffer, end, buffer.length - end, end)
      if (!bytesRead) break
      end += bytesRead
    }
    if (end !== opened.size) throw Error('Instruction file changed while it was being read.')
    bytes = buffer.subarray(0, end)
  } finally {
    await handle.close()
  }
  if (bytes.includes(0)) throw Error('Instruction files must be UTF-8 Markdown.')
  const bom = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch { throw Error('Instruction files must be UTF-8 Markdown.') }
  return { bytes, text, bom, eol: text.includes('\r\n') ? '\r\n' : '\n', mode: info.mode & 0o777, revision: revision(bytes) }
}

function markdown(text: string, bom = false) {
  if (text.includes('\0')) throw Error('Instruction files must be UTF-8 Markdown.')
  const bytes = Buffer.from((bom ? '\ufeff' : '') + text, 'utf8')
  if (bytes.length > maxBytes) throw Error('Instruction file is unavailable or too large.')
  return bytes
}

type InstructionFile = Awaited<ReturnType<typeof readFile>>

async function publish(root: string, parts: string[], current: InstructionFile, bytes: Buffer, check: () => Promise<void>) {
  const parent = parts.slice(0, -1)
  const file = path.join(root, ...parts)
  await directory(root, parent, true)
  const temporary = path.join(path.dirname(file), `.orca-instructions-${randomUUID()}.tmp`)
  const handle = await open(temporary, 'wx', current.mode)
  try {
    try { await handle.writeFile(bytes) } finally { await handle.close() }
    await check()
    if (current.bytes === null) {
      // Publish a new entry without replacing a file another process just created.
      await link(temporary, file).catch(cause => {
        if ((cause as NodeJS.ErrnoException).code === 'EEXIST') throw Error('Instructions changed on disk. Refresh and try again.')
        throw cause
      })
    } else {
      await rename(temporary, file)
    }
  } finally {
    // A rename already removed the temporary entry. A renamed ancestor may also make it absent.
    await unlink(temporary).catch(() => {})
  }
}

function samePath(left: string, right: string) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function hasClaudeImport(text: string, common: string) {
  let fence: { marker: string; maxIndent: number } | undefined
  let comment = false
  return text.split(/\r?\n/).some(line => {
    if (comment) {
      if (line.includes('-->')) comment = false
      return false
    }
    if (fence) {
      const marker = /^( *)(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (marker && marker[1].length <= fence.maxIndent && marker[2][0] === fence.marker[0] &&
        marker[2].length >= fence.marker.length) fence = undefined
      return false
    }
    const marker = /^( {0,3})((?:[-+*]|\d{1,9}[.)]) +)?(`{3,}|~{3,})/.exec(line)
    if (marker) {
      fence = { marker: marker[3], maxIndent: 3 + (marker[2] ? marker[1].length + marker[2].length : 0) }
      return false
    }
    if (/^ {0,3}<!--/.test(line)) {
      comment = !line.includes('-->')
      return false
    }
    if (/^(?: {4}|\t)/.test(line)) return false
    const imported = line.trim().replace(/^-\s+/, '').replace(/\\ /g, ' ')
    return imported === '@~/.agents/AGENTS.md' || samePath(imported.replaceAll('\\', '/'), `@${common}`)
  })
}

function appendBlock(current: InstructionFile, addition: string) {
  const separator = !current.text ? '' : current.text.endsWith('\n\n') || current.text.endsWith('\r\n\r\n') ? '' :
    current.text.endsWith('\n') ? current.eol : current.eol.repeat(2)
  return markdown(current.text + separator + addition.replaceAll('\n', current.eol) + current.eol, current.bom)
}

export function createInstructionStore({ userHome = homedir() } = {}) {
  let writes = Promise.resolve()
  const commonParts = ['.agents', 'AGENTS.md']

  function exclusive<Result>(action: () => Promise<Result>) {
    const result = writes.then(action)
    writes = result.then(() => {}, () => {})
    return result
  }

  async function context() {
    const home = await realpath(userHome)
    return { home, common: path.join(home, ...commonParts).split(path.sep).join('/') }
  }

  async function inspect({ home, common }: Awaited<ReturnType<typeof context>>, provider: Provider): Promise<InstructionTarget & {
    current?: InstructionFile; migration?: { parts: string[]; path: string; revision: string }; hasReference?: boolean
  }> {
    const row: InstructionTarget = { id: provider.id, path: path.join(home, ...provider.entry), exists: null, state: 'unavailable' }
    try {
      if (provider.override) {
        const override = await readFile(home, provider.override)
        if (override.text.trim()) {
          return { ...row, path: path.join(home, ...provider.override), exists: true,
            state: provider.matches(override.text, common) ? 'connected' : 'overridden' }
        }
      }
      const current = await readFile(home, provider.entry)
      const hasReference = provider.matches(current.text, common)
      if (provider.legacy) {
        const legacy = await readFile(home, provider.legacy)
        if (provider.matches(legacy.text, common)) {
          const legacyPath = path.join(home, ...provider.legacy)
          if (legacy.text.trim() === provider.addition(common)) {
            return { ...row, state: 'migration', exists: current.bytes !== null, current, hasReference,
              migration: { parts: provider.legacy, path: legacyPath, revision: legacy.revision } }
          }
          if (!hasReference) return { ...row, state: 'connected', path: legacyPath, exists: true }
        }
      }
      return { ...row, exists: current.bytes !== null,
        state: hasReference ? 'connected' : 'unconnected', current }
    } catch { return row }
  }

  async function read(): Promise<InstructionsView> {
    const paths = await context()
    const common = await readFile(paths.home, commonParts)
    return {
      common: common.text, commonPath: path.join(paths.home, ...commonParts),
      commonRevision: common.revision, commonExists: common.bytes !== null,
      targets: await Promise.all(providers.map(async provider => {
        const { id, path, exists, state } = await inspect(paths, provider)
        return { id, path, exists, state }
      })),
    }
  }

  async function operation(id: string) {
    const paths = await context()
    const common = await readFile(paths.home, commonParts)
    if (!common.text.trim()) throw Error('Save shared instructions before connecting an account.')
    const target = providers.find(provider => provider.id === id)
    if (!target) throw Error('This account is no longer available.')
    const entry = await inspect(paths, target)
    if ((entry.state !== 'unconnected' && entry.state !== 'migration') || !entry.current) throw Error('This instruction file cannot be connected. Refresh and try again.')
    const addition = entry.hasReference ? '' : target.addition(paths.common)
    if (target.id === 'claude' && addition &&
      !target.matches(appendBlock(entry.current, addition).toString('utf8').replace(/^\ufeff/, ''), paths.common)) {
      throw Error('Close the Markdown code block or comment in CLAUDE.md before connecting.')
    }
    const key = revision(Buffer.from(JSON.stringify([entry.path, common.revision, entry.current.revision, addition, entry.migration?.revision])))
    return { home: paths.home, target, entry: { ...entry, current: entry.current }, addition, key }
  }

  return {
    read,
    save: (content: string, expected: string) => exclusive(async () => {
      const { home } = await context()
      const current = await readFile(home, commonParts)
      unchanged(expected, current.revision)
      if (typeof content !== 'string') throw Error('Instruction files must be UTF-8 Markdown.')
      const bytes = markdown(content.replace(/\r?\n/g, current.eol), current.bom)
      const selected = workflowSkills(content)
      if (skills.some(({ id }) => selected[id])) await installPstack(home)
      if (!current.bytes?.equals(bytes)) {
        await publish(home, commonParts, current, bytes, async () => {
          unchanged(expected, (await readFile(home, commonParts)).revision)
        })
      }
      return read()
    }),
    async preview(id: string) {
      const { target, entry, addition, key } = await operation(id)
      return { targetId: target.id, path: entry.path, addition, revision: key,
        ...(entry.migration && { removePath: entry.migration.path }) }
    },
    apply: (id: InstructionTarget['id'], expected: string) => exclusive(async () => {
      const { home, target, entry, addition, key } = await operation(id)
      unchanged(expected, key)
      if (addition) {
        await publish(home, target.entry, entry.current, appendBlock(entry.current, addition), async () => {
          unchanged(expected, (await operation(id)).key)
        })
      }
      if (entry.migration) {
        const paths = await context()
        if (!target.matches((await readFile(paths.home, target.entry)).text, paths.common)) {
          throw Error('Instructions changed on disk. Refresh and try again.')
        }
        unchanged(entry.migration.revision, (await readFile(home, entry.migration.parts)).revision)
        await unlink(entry.migration.path)
      }
      return read()
    }),
  }
}
