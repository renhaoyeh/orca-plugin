import { execFile } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { record } from './lenient'

const execute = promisify(execFile)

export function orcaUserDataPath() {
  if (process.env.ORCA_USER_DATA_PATH) return process.env.ORCA_USER_DATA_PATH
  if (process.env.ORCA_DEV_USER_DATA_PATH) return process.env.ORCA_DEV_USER_DATA_PATH
  if (process.platform === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'orca')
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'orca')
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'orca')
}

function cliEnvironment() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^ORCA_(ENVIRONMENT|PAIRING_CODE|REMOTE_PAIRING_CODE)$/i.test(key)))
  if (process.platform === 'win32' && !env.ORCA_USER_DATA_PATH) {
    env.ORCA_USER_DATA_PATH = orcaUserDataPath()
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
  if (process.platform === 'darwin') {
    // GUI workers can have no Orca on PATH. Prefer their own app bundle when recognizable.
    const contents = /^(.*\.app\/Contents)\/(?:MacOS\/Orca|Helpers\/Orca Agents\.app\/Contents\/MacOS\/Orca Agents)$/.exec(process.execPath)?.[1]
    for (const base of [contents, '/Applications/Orca.app/Contents', join(homedir(), 'Applications', 'Orca.app', 'Contents')]) {
      if (!base) continue
      const cli = join(base, 'Resources', 'bin', 'orca')
      try { accessSync(cli, constants.X_OK); return cli } catch {}
    }
  }
  return process.platform === 'linux' ? 'orca-ide' : 'orca'
}

export async function readAccountSnapshot(): Promise<unknown> {
  try {
    const { stdout } = await execute(cliPath(), ['account', 'list', '--json'], {
      env: cliEnvironment(), windowsHide: true, timeout: 10_000, maxBuffer: 2 * 1024 * 1024,
    })
    const response = record(JSON.parse(stdout))
    if (response.ok === true && response.result) return response.result
  } catch (cause) {
    // Surface the failure class without publishing stdout, stderr, or account data.
    const failure = record(cause)
    let code = 'code' in failure ? String(failure.code) : 'invalid-response'
    if (typeof failure.stdout === 'string') {
      try {
        const reported = record(record(JSON.parse(failure.stdout)).error).code
        if (typeof reported === 'string' && reported) code = reported
      } catch {}
    }
    console.warn('Orca account list did not complete:', /^[\w-]+$/.test(code) ? code : 'unknown')
  }
  throw Error('Could not read usage from the Orca CLI.')
}

export async function selectCodexAccount(accountId: string): Promise<unknown> {
  if (!accountId.trim() || accountId.length > 240 || /[\u0000-\u001f\u007f]/.test(accountId)) {
    throw Error('Codex account selection was invalid.')
  }
  try {
    const { stdout } = await execute(cliPath(), ['account', 'select', '--agent', 'codex', '--account', accountId, '--json'], {
      env: cliEnvironment(), windowsHide: true, timeout: 10_000, maxBuffer: 1024 * 1024,
    })
    const response = record(JSON.parse(stdout))
    if (response.ok === true) return response.result ?? null
    throw Error('Orca did not confirm the Codex account selection.')
  } catch {
    // The command can have taken effect before an error was reported. Callers must verify state
    // and must not retry this write as if it were known to have failed.
    throw Error('Codex account selection could not be confirmed.')
  }
}
