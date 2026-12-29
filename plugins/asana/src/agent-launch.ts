import { execFile } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { record, type RecordValue } from './json.ts'

type Run = (args: string[]) => Promise<unknown>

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

export function runOrcaCli(args: string[], signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^ORCA_(ENVIRONMENT|PAIRING_CODE|REMOTE_PAIRING_CODE)$/i.test(key)))
    if (process.platform === 'win32' && !env.ORCA_USER_DATA_PATH) {
      env.ORCA_USER_DATA_PATH = join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'orca')
    }
    execFile(cliPath(), args, { env, signal, windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (signal?.aborted) { reject(signal.reason); return }
      let response: RecordValue = {}
      try { response = record(JSON.parse(stdout)) } catch {}
      if (!error && response.ok === true) return resolve(response.result)
      const code = String(record(response.error).code ?? error?.code ?? 'invalid-response')
      if (args[0] === 'tab') {
        console.warn('Orca Browser tab did not open:', /^[\w-]+$/.test(code) ? code : 'unknown')
        reject(new Error('Could not open the Asana video in Orca Browser.'))
        return
      }
      console.warn('Orca Agent action did not complete:', /^[\w-]+$/.test(code) ? code : 'unknown')
      const message = args[1] === 'launch'
        ? 'Launch status is unknown. Check the workspace before trying again.'
        : 'Could not find Agents.'
      reject(new Error(message))
    })
  })
}

export function workspaceSelector(workspaceId: string) {
  return /^(identity|folder|id):/.test(workspaceId) ? workspaceId : 'id:' + workspaceId
}

export async function installedAgents(run: Run, workspaceId: string) {
  const { agents } = record(await run(['agent', 'installed', '--worktree', workspaceSelector(workspaceId), '--json']))
  if (!Array.isArray(agents)) throw new Error('Orca did not return available Agents.')
  return agents.flatMap(entry => {
    const { id, name, default: isDefault } = record(entry)
    return typeof id === 'string' && typeof name === 'string' ? [{ id, name, default: Boolean(isDefault) }] : []
  })
}

export async function launchAgent(run: Run, workspaceId: string, agent: string, prompt: string): Promise<{ started: true }> {
  if (prompt.length > 7000) throw new Error('The Agent prompt is too long. Shorten it before launching.')
  await run(['agent', 'launch', '--agent', agent, '--worktree', workspaceSelector(workspaceId), '--prompt', prompt, '--focus', '--json'])
  return { started: true }
}
