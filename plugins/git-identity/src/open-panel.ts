import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { accessSync, constants } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export async function openPanel() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') throw Error('Git Identity supports macOS and Windows.')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^ORCA_(ENVIRONMENT|PAIRING_CODE|REMOTE_PAIRING(?:_CODE)?)$/i.test(key)))
  if (process.platform === 'win32' && !env.ORCA_USER_DATA_PATH) {
    env.ORCA_USER_DATA_PATH = join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'orca')
  }
  await promisify(execFile)(cliPath(), ['plugin', 'open', 'local.git-identity', '--panel', 'identity', '--json'], {
    windowsHide: true, timeout: 10000, env,
  })
}

function cliPath() {
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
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
  return 'orca'
}
