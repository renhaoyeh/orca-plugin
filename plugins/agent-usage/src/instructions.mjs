import { constants } from 'node:fs'
import { link, lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'

/** @typedef {import('./protocol').InstructionTarget} InstructionTarget */
/** @typedef {import('./protocol').InstructionsView} InstructionsView */

const maxBytes = 256 * 1024
const claudeRuleName = 'orca-global-instructions.md'
const codexReference = common => 'Read and follow the instructions in `' + common + '` before starting work.'
const providers = [
  {
    id: 'codex', entry: ['.codex', 'AGENTS.md'], override: ['.codex', 'AGENTS.override.md'],
    addition: () => '# Shared instructions\n\nRead and follow the instructions in `~/.agents/AGENTS.md` before starting work.',
    matches: (text, common) => text.split(/\r?\n/).some(line => line === codexReference('~/.agents/AGENTS.md') || line === codexReference(common)),
  },
  {
    id: 'claude', entry: ['.claude', 'rules', claudeRuleName], alternate: ['.claude', 'CLAUDE.md'],
    addition: () => '@~/.agents/AGENTS.md', matches: hasClaudeImport,
  },
]

function revision(bytes) {
  return createHash('sha256').update(bytes === null ? 'absent\0' : 'present\0').update(bytes || '').digest('hex')
}

function unchanged(expected, actual) {
  if (expected !== actual) throw Error('Instructions changed on disk. Refresh and try again.')
}

async function stat(file) {
  try { return await lstat(file) } catch (cause) {
    if (cause.code !== 'ENOENT') throw cause
    return null
  }
}

// The user home is resolved once per operation. Paths below it cannot traverse links.
async function directory(root, parts, create = false) {
  let current = root
  for (const part of parts) {
    current = path.join(current, part)
    let info = await stat(current)
    if (!info && create) {
      await mkdir(current).catch(cause => { if (cause.code !== 'EEXIST') throw cause })
      info = await stat(current)
    }
    if (!info) return false
    if (!info.isDirectory() || info.isSymbolicLink()) throw Error('Instruction path is unavailable or contains a link.')
  }
  return true
}

const missing = { bytes: null, text: '', bom: false, eol: '\n', mode: 0o600, revision: revision(null) }

async function readFile(root, parts) {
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

function markdown(text, bom = false) {
  if (typeof text !== 'string' || text.includes('\0')) throw Error('Instruction files must be UTF-8 Markdown.')
  const bytes = Buffer.from((bom ? '\ufeff' : '') + text, 'utf8')
  if (bytes.length > maxBytes) throw Error('Instruction file is unavailable or too large.')
  return bytes
}

async function publish(root, parts, current, bytes, check) {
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
        if (cause.code === 'EEXIST') throw Error('Instructions changed on disk. Refresh and try again.')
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

function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function hasClaudeImport(text, common) {
  return text.split(/\r?\n/).some(line => {
    const imported = line.trim().replace(/^-\s+/, '').replace(/\\ /g, ' ')
    return imported === '@~/.agents/AGENTS.md' || samePath(imported.replaceAll('\\', '/'), `@${common}`)
  })
}

function appendBlock(current, addition) {
  const separator = !current.text ? '' : current.text.endsWith('\n\n') || current.text.endsWith('\r\n\r\n') ? '' :
    current.text.endsWith('\n') ? current.eol : current.eol.repeat(2)
  return markdown(current.text + separator + addition.replaceAll('\n', current.eol) + current.eol, current.bom)
}

export function createInstructionStore({ userHome = homedir() } = {}) {
  let writes = Promise.resolve()
  const commonParts = ['.agents', 'AGENTS.md']

  /** @template Result @param {() => Promise<Result>} action @returns {Promise<Result>} */
  function exclusive(action) {
    const result = writes.then(action)
    writes = result.then(() => {}, () => {})
    return result
  }

  async function context() {
    const home = await realpath(userHome)
    return { home, common: path.join(home, ...commonParts).split(path.sep).join('/') }
  }

  async function inspect({ home, common }, provider) {
    const row = { id: provider.id, path: path.join(home, ...provider.entry), exists: null, state: 'unavailable' }
    try {
      if (provider.override) {
        const override = await readFile(home, provider.override)
        if (override.text.trim()) {
          return { ...row, path: path.join(home, ...provider.override), exists: true,
            state: provider.matches(override.text, common) ? 'connected' : 'overridden' }
        }
      }
      if (provider.alternate) {
        const alternate = await readFile(home, provider.alternate)
        if (provider.matches(alternate.text, common)) {
          return { ...row, state: 'connected', path: path.join(home, ...provider.alternate), exists: true }
        }
      }
      const current = await readFile(home, provider.entry)
      return { ...row, exists: current.bytes !== null,
        state: provider.matches(current.text, common) ? 'connected' : 'unconnected', current }
    } catch { return row }
  }

  /** @returns {Promise<InstructionsView>} */
  async function read() {
    const paths = await context()
    const common = await readFile(paths.home, commonParts)
    return {
      common: common.text, commonRevision: common.revision, commonExists: common.bytes !== null,
      targets: await Promise.all(providers.map(async provider => {
        const { id, path, exists, state } = await inspect(paths, provider)
        return /** @type {InstructionTarget} */ ({ id, path, exists, state })
      })),
    }
  }

  async function operation(id) {
    const paths = await context()
    const common = await readFile(paths.home, commonParts)
    if (!common.text.trim()) throw Error('Save shared instructions before connecting an account.')
    const target = providers.find(provider => provider.id === id)
    if (!target) throw Error('This account is no longer available.')
    const entry = await inspect(paths, target)
    if (entry.state !== 'unconnected' || !entry.current) throw Error('This instruction file cannot be connected. Refresh and try again.')
    const addition = target.addition(paths.common)
    const key = revision(Buffer.from(JSON.stringify([entry.path, common.revision, entry.current.revision, addition])))
    return { home: paths.home, target, entry, addition, key }
  }

  return {
    read,
    save: (content, expected) => exclusive(async () => {
      const { home } = await context()
      const current = await readFile(home, commonParts)
      unchanged(expected, current.revision)
      if (typeof content !== 'string') throw Error('Instruction files must be UTF-8 Markdown.')
      const bytes = markdown(content.replace(/\r?\n/g, current.eol), current.bom)
      if (!current.bytes?.equals(bytes)) {
        await publish(home, commonParts, current, bytes, async () => {
          unchanged(expected, (await readFile(home, commonParts)).revision)
        })
      }
      return read()
    }),
    /** @param {InstructionTarget['id']} id */
    async preview(id) {
      const { entry, addition, key } = await operation(id)
      return { targetId: id, path: entry.path, addition, revision: key }
    },
    apply: (id, expected) => exclusive(async () => {
      const { home, target, entry, addition, key } = await operation(id)
      unchanged(expected, key)
      await publish(home, target.entry, entry.current, appendBlock(entry.current, addition), async () => {
        unchanged(expected, (await operation(id)).key)
      })
      return read()
    }),
  }
}
