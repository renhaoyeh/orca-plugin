import { runner, readIdentity, mutateRepository, type CommandOptions, type GitOptions, type Revision } from './git.ts'
import type { PushAccount } from './protocol.ts'
import { parsePushAccount, record } from './account.ts'

type Git = ReturnType<typeof runner>
type ConfigEntry = { key: string; values: string[] }
type SavedBinding = PushAccount & { version: 1; previous: ConfigEntry[] }

const metadataKey = 'orca.githubbinding'
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')
// Same routing as herdr-zed: evaluated by Git's shell only when credentials are requested.
export function credentialConfig(account: PushAccount): ConfigEntry[] {
  const parsed = parsePushAccount(account)
  if (!parsed) throw Error('Invalid GitHub account.')
  const { host, login } = parsed
  const helper = '!f() { [ "$1" = get ] || return 0; '
    + 'protocol=; host=; while IFS= read -r line && [ -n "$line" ]; do '
    + 'case "$line" in protocol=*) protocol=${line#protocol=};; host=*) host=${line#host=};; esac; done; '
    + `[ "$protocol" = https ] && [ "$host" = '${host}' ] || return 0; `
    + 'unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN; '
    + `token=$(gh auth token --hostname '${host}' --user '${login}') || { printf 'quit=true\\n'; return 1; }; `
    + `[ -n "$token" ] || { printf 'quit=true\\n'; return 1; }; printf 'username=%s\\npassword=%s\\n' '${login}' "$token"; }; f`
  return [
    { key: `credential.https://${host}.helper`, values: ['', helper] },
    { key: `credential.https://${host}.username`, values: [login] },
    { key: `url.https://${host}/.insteadOf`, values: [`git@${host}:`, `ssh://git@${host}/`] },
  ]
}
async function values(git: Git, cwd: string, file: string, key: string) {
  const raw = await git(cwd, ['config', '--file', file, '--null', '--get-all', key])
  return raw ? raw.slice(0, -1).split('\0') : []
}
function parseSavedBinding(value: unknown): SavedBinding | undefined {
  const raw = record(value)
  const account = parsePushAccount(raw)
  if (!account || raw.version !== 1 || !Array.isArray(raw.previous)) return
  const expected = credentialConfig(account)
  if (raw.previous.length !== expected.length) return
  const previous: ConfigEntry[] = []
  for (const [index, entry] of raw.previous.entries()) {
    const { key, values } = record(entry)
    if (key !== expected[index].key || !isStringList(values)) return
    previous.push({ key, values })
  }
  return { ...account, version: 1, previous }
}
async function binding(git: Git, cwd: string, file: string): Promise<SavedBinding | null> {
  const rows = await values(git, cwd, file, metadataKey)
  if (!rows.length) return null
  try {
    if (rows.length !== 1) throw Error()
    const saved = parseSavedBinding(JSON.parse(rows[0]))
    if (!saved) throw Error()
    return saved
  } catch { throw Error('GitHub binding metadata is invalid. Inspect repository config before changing the binding.') }
}
async function intact(git: Git, cwd: string, file: string, account: PushAccount) {
  for (const entry of credentialConfig(account)) {
    if (JSON.stringify(await values(git, cwd, file, entry.key)) !== JSON.stringify(entry.values)) return false
  }
  return true
}
export async function readPushBinding(cwd: string, options: CommandOptions = {}) {
  const identity = await readIdentity(cwd, options), git = runner(options)
  const saved = await binding(git, cwd, identity.configPath)
  return saved ? { host: saved.host, login: saved.login, managed: await intact(git, cwd, identity.configPath, saved) } : null
}
export async function savePushBinding(cwd: string, input: Revision & { account: PushAccount | null }, options: GitOptions = {}) {
  if (input.account !== null && !parsePushAccount(input.account)) throw Error('Invalid GitHub account.')
  return mutateRepository(cwd, input, async (git, file) => {
    async function replace(entry: ConfigEntry) {
      await git(cwd, ['config', '--file', file, '--unset-all', entry.key])
      for (const value of entry.values) await git(cwd, ['config', '--file', file, '--add', entry.key, value])
    }
    const old = await binding(git, cwd, file)
    if (old) {
      if (!await intact(git, cwd, file, old)) throw Error('Push settings were edited outside this plugin. Refusing to overwrite them.')
      for (const entry of old.previous) await replace(entry)
      await git(cwd, ['config', '--file', file, '--unset-all', metadataKey])
    }
    if (input.account) {
      const config = credentialConfig(input.account), previous = []
      for (const entry of config) previous.push({ key: entry.key, values: await values(git, cwd, file, entry.key) })
      for (const entry of config) await replace(entry)
      await git(cwd, ['config', '--file', file, '--add', metadataKey, JSON.stringify({ version: 1, host: input.account.host, login: input.account.login, previous })])
    }
  }, { ...options, allowOverrides: true })
}
