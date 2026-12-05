import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)

function cliEnvironment() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^ORCA_(ENVIRONMENT|PAIRING_CODE|REMOTE_PAIRING_CODE)$/i.test(key)))
  if (process.platform === 'win32' && !env.ORCA_USER_DATA_PATH) {
    env.ORCA_USER_DATA_PATH = join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'orca')
  }
  return env
}

function cliPath() {
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    const installed = join(base, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
    return existsSync(installed) ? installed : 'orca.exe'
  }
  return process.platform === 'linux' ? 'orca-ide' : 'orca'
}

export async function readAccountSnapshot(): Promise<unknown> {
  try {
    const { stdout } = await execute(cliPath(), ['account', 'list', '--json'], {
      env: cliEnvironment(), windowsHide: true, timeout: 10_000, maxBuffer: 2 * 1024 * 1024,
    })
    const response = JSON.parse(stdout)
    if (response?.ok === true && response.result) return response.result
  } catch (cause) {
    // Surface the failure class without publishing stdout, stderr, or account data.
    let code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : 'invalid-response'
    if (cause && typeof cause === 'object' && 'stdout' in cause && typeof cause.stdout === 'string') {
      try { code = JSON.parse(cause.stdout).error?.code || code } catch {}
    }
    console.warn('Orca account list did not complete:', /^[\w-]+$/.test(code) ? code : 'unknown')
  }
  throw Error('Could not read usage from the Orca CLI.')
}

export async function selectCodexAccount(accountId: string): Promise<unknown> {
  if (typeof accountId !== 'string' || !accountId.trim() || accountId.length > 240 || /[\u0000-\u001f\u007f]/.test(accountId)) {
    throw Error('Codex account selection was invalid.')
  }
  try {
    const { stdout } = await execute(cliPath(), ['account', 'select', '--agent', 'codex', '--account', accountId, '--json'], {
      env: cliEnvironment(), windowsHide: true, timeout: 10_000, maxBuffer: 1024 * 1024,
    })
    const response = JSON.parse(stdout)
    if (response?.ok === true) return response.result ?? null
    throw Error('Orca did not confirm the Codex account selection.')
  } catch {
    // The command can have taken effect before an error was reported. Callers must verify state
    // and must not retry this write as if it were known to have failed.
    throw Error('Codex account selection could not be confirmed.')
  }
}
