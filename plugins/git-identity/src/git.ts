import { execFile, type ExecFileOptions } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, lstat, open, rename, unlink, chmod } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { localEnvironment } from './local-env.ts'
import type { Identity } from './protocol.ts'

export type CommandOptions = {
  env?: NodeJS.ProcessEnv
  execute?: (command: string, args: string[], options: Pick<ExecFileOptions, 'env' | 'windowsHide' | 'timeout' | 'maxBuffer'>) => Promise<{ stdout: string }>
}
export type GitOptions = CommandOptions & { beforeCommit?: () => void | Promise<void>; allowOverrides?: boolean }
export type Revision = Pick<Identity, 'repoPath' | 'revision'>
type CommandError = Omit<NodeJS.ErrnoException, 'code'> & { stdout?: string; stderr?: string; code?: string | number }

const execute = promisify(execFile)

// Never let the worker's inherited repository/command routing redirect a save.
export function gitEnvironment(env = localEnvironment()) {
  return Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|CONFIG|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+)$/i.test(key)))
}

export function runner(options: CommandOptions = {}) {
  return async (cwd: string, args: string[]) => {
    try {
      return (await (options.execute ?? execute)('git', ['-C', cwd, ...args], {
        env: gitEnvironment(options.env), windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024,
      })).stdout
    } catch (cause) {
      const error = cause as CommandError
      // Missing config is an ordinary unset value, not a process failure.
      if (((error.code === 1 && (args.includes('--get') || args.includes('--get-all'))) || (error.code === 5 && args.includes('--unset-all'))) && !error.stdout && !error.stderr) return ''
      throw Error('Git could not read or update this repository. Check Git installation, repository access and config locks.')
    }
  }
}

function field(output: string) {
  if (!output) return { value: '', scope: 'unset', origin: '' }
  const parts = output.split('\0')
  if (parts.length !== 4 || parts[3] !== '') throw Error('Unexpected Git config response.')
  return { scope: parts[0], origin: parts[1], value: parts[2] }
}

async function configFile(file: string) {
  try {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Repository config must be a regular file, not a symbolic link.')
    return { bytes: await readFile(file), mode: stat.mode }
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return { bytes: Buffer.alloc(0), mode: 0o600 }
    throw cause
  }
}

export async function readIdentity(cwd: string, options: CommandOptions = {}): Promise<Identity> {
  const git = runner(options)
  const repoPath = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim()
  if (!path.isAbsolute(repoPath)) throw Error('Open a local Git working tree first.')
  const common = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim()
  if (!path.isAbsolute(common)) throw Error('Git did not return an absolute config directory.')
  const configPath = path.join(common, 'config')
  const [nameOutput, emailOutput, file] = await Promise.all([
    git(cwd, ['config', '--null', '--show-scope', '--show-origin', '--get', 'user.name']),
    git(cwd, ['config', '--null', '--show-scope', '--show-origin', '--get', 'user.email']),
    configFile(configPath),
  ])
  const name = field(nameOutput), email = field(emailOutput)
  const revision = createHash('sha256').update(file.bytes).update(JSON.stringify([repoPath, name, email])).digest('hex')
  const env = options.env ?? process.env
  return {
    repoPath, configPath, name: name.value, email: email.value,
    nameSource: { scope: name.scope, origin: name.origin }, emailSource: { scope: email.scope, origin: email.origin },
    revision, canSave: ![name.scope, email.scope].some(scope => scope === 'worktree' || scope === 'command'),
    environmentOverride: ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL'].some(key => !!env[key]),
  }
}

export function validateAuthor(name: unknown, email: unknown) {
  if (typeof name !== 'string' || typeof email !== 'string' || !name.trim() || !email.trim()
    || name.length > 200 || email.length > 254 || /[\x00-\x1f\x7f<>]/.test(name + email)
    || !/^[^\s@]+@[^\s@]+$/.test(email.trim())) throw Error('Enter a name and email without control characters or angle brackets.')
  return { name: name.trim(), email: email.trim() }
}

export async function saveIdentity(cwd: string, input: Revision & { name: string; email: string }, options: GitOptions = {}) {
  const author = validateAuthor(input.name, input.email)
  return mutateRepository(cwd, input, async (git, lock) => {
    await git(cwd, ['config', '--file', lock, '--replace-all', 'user.name', author.name])
    await git(cwd, ['config', '--file', lock, '--replace-all', 'user.email', author.email])
  }, options)
}

export async function mutateRepository(cwd: string, input: Revision, edit: (git: ReturnType<typeof runner>, lock: string) => Promise<void>, options: GitOptions = {}) {
  const current = await readIdentity(cwd, options)
  if (current.repoPath !== input.repoPath || current.revision !== input.revision) throw Error('Git identity or repository changed. Refresh before saving.')
  if (!current.canSave && !options.allowOverrides) throw Error('A worktree or command-level identity overrides repository settings. Resolve that override before saving.')
  const git = runner(options), lock = current.configPath + '.lock'
  let owned = false
  try {
    // Use Git's normal config lock. Both edits are prepared off-file, then published together.
    const original = await configFile(current.configPath)
    const handle = await open(lock, 'wx', 0o600)
    owned = true
    try { await handle.writeFile(original.bytes) } finally { await handle.close() }
    // Re-read under the lock to catch changes between the initial check and lock acquisition.
    if ((await readIdentity(cwd, options)).revision !== input.revision) throw Error('Git identity changed. Refresh before saving.')
    await edit(git, lock)
    await chmod(lock, original.mode & 0o777)
    await options.beforeCommit?.()
    if (!(await configFile(current.configPath)).bytes.equals(original.bytes)) throw Error('Repository config changed. Refresh before saving.')
    await rename(lock, current.configPath)
    owned = false
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'EEXIST') throw Error('Git config is locked by another operation. Wait, then try again.')
    throw cause
  } finally {
    if (owned) await unlink(lock).catch(() => {})
  }
  return readIdentity(cwd, options)
}
