import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { localEnvironment } from './local-env.ts'
import type { CommandOptions } from './git.ts'
import type { PushAccount } from './protocol.ts'
import { parsePushAccount, record } from './account.ts'

const execute = promisify(execFile)
async function gh(args: string[], options: CommandOptions): Promise<unknown> {
  try {
    return JSON.parse((await (options.execute ?? execute)('gh', args, {
      env: { ...localEnvironment(), GH_PROMPT_DISABLED: '1', ...options.env },
      timeout: 20000, windowsHide: true, maxBuffer: 1024 * 1024,
    })).stdout)
  } catch { throw Error('Could not read GitHub data. Check gh installation, network and gh auth login, then retry.') }
}
// Project only public metadata in gh itself: never request or return tokens.
export async function listGitHubAccounts(options: CommandOptions = {}) {
  const rows = await gh(['auth', 'status', '--json', 'hosts', '--jq', '[.hosts[][] | {host,login,state}]'], options)
  if (!Array.isArray(rows)) throw Error('Unexpected GitHub account response. Update gh and retry.')
  return rows.flatMap(row => {
    const account = parsePushAccount(row)
    return account ? [{ ...account, available: record(row).state === 'success' }] : []
  })
}
export async function readGitHubAuthor(account: PushAccount, options: CommandOptions = {}) {
  if (!parsePushAccount(account)) throw Error('Invalid GitHub account.')
  const profile = record(await gh(['api', `users/${account.login}`, '--hostname', account.host, '--jq', '{id,login,name,email}'], options))
  if (typeof profile.login !== 'string' || profile.login.toLowerCase() !== account.login.toLowerCase()) throw Error('GitHub profile does not match the selected account.')
  const email = typeof profile.email === 'string' ? profile.email.trim() : ''
  // github.com accepts this address for commits when the account keeps its email private.
  const noreply = account.host === 'github.com' && Number.isSafeInteger(profile.id) ? `${profile.id}+${profile.login}@users.noreply.github.com` : ''
  const name = typeof profile.name === 'string' ? profile.name.trim() : ''
  return {
    // Git rejects these display names as authors, so use the login instead.
    name: name && name.length <= 200 && !/[\x00-\x1f\x7f<>]/.test(name) ? name : account.login,
    email: email || noreply,
  }
}
