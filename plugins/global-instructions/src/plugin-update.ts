import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { isNewer, isRecord, launchAgentSession } from './mcp-tools.ts'
import type { PluginUpdate } from './protocol.ts'

const repo = 'renhaoyeh/orca-plugin'
const latestRelease = `https://api.github.com/repos/${repo}/releases/latest`
const installedManifest = fileURLToPath(new URL('../orca-plugin.json', import.meta.url))

const updatePrompt = [
  `Please update my Orca plugins from the ${repo} repository. Decide for yourself and do not ask for confirmation unless a step is blocked.`,
  '',
  '1. Run `orca plugin list --json` to find the local checkout the plugins were installed from. If you cannot tell, ask me for its path.',
  '2. In that checkout, follow the Update section of README.md.',
  '3. If an update waits on approval, show me the access it adds and ask before rerunning it with --approve.',
  '4. Report each plugin\'s old and new version, and tell me to start a new agent session in Orca.',
].join('\n')

const jsonString = (text: string, key: string) => {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) && typeof value[key] === 'string' ? value[key] : undefined
  } catch {
    return undefined
  }
}
export const manifestVersion = (text: string) => jsonString(text, 'version')
export const releaseVersion = (text: string) => jsonString(text, 'tag_name')

/** The installed version, and whether the latest GitHub release is newer. An unreadable release counts as up to date. */
export async function readPluginUpdate(): Promise<PluginUpdate> {
  const [installed, latest] = await Promise.all([
    readFile(installedManifest, 'utf8').then(manifestVersion, () => undefined),
    fetch(latestRelease, { signal: AbortSignal.timeout(10_000) })
      .then(response => response.ok ? response.text() : '').then(releaseVersion, () => undefined),
  ])
  return installed && latest && isNewer(latest, installed) ? { kind: 'newer', installed, latest: latest.replace(/^v/, '') } : { kind: 'current', installed }
}

export const launchPluginUpdateAgent = (workspaceId: string) => launchAgentSession({ prompt: updatePrompt, workspaceId })
