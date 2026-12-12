import { execFile, spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { LaunchedAgent, McpServerView, McpToolAction, McpToolId, McpToolStatus, McpToolTest, McpToolVersion } from './protocol.ts'

const execute = promisify(execFile)

const localPrograms = () => join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs')

// Orca offers each tool's MCP server to its Claude Code and Codex agents through this plugin's
// `mcpServers` manifest entries, so these prompts must never register or remove servers in a client.
const orcaNote = 'Orca already offers its MCP server to Claude Code and Codex through the Agent Setup plugin, so never register or remove an MCP server in any client yourself.'
const autonomy = 'Decide for yourself and do not ask for confirmation unless a step is blocked.'
const lines = (...rows: string[]) => rows.join('\n')

const tools: readonly { id: McpToolId; repo: string; program: () => string; args: readonly string[]; prompts: Record<McpToolAction, string> }[] = [
  {
    id: 'vs-mcp',
    repo: 'renhaoyeh/vs-mcp',
    program: () => join(localPrograms(), 'VsMcp', 'VsMcp.Launcher.exe'),
    args: [],
    prompts: {
      install: lines(
        `Please install VS MCP on Windows. ${orcaNote} Check what is already installed first and only do the missing steps. ${autonomy}`,
        '',
        '1. Target Visual Studio 2026 (version 18) by default; ignore older versions. Ask which one to use only if several Visual Studio 2026 instances are installed.',
        '2. Download VsMcp.Setup-<version>.exe from the latest stable release at https://github.com/renhaoyeh/vs-mcp/releases.',
        '3. If the selected Visual Studio is running, ask me to save my work and close it. Otherwise run Setup in silent mode so I never have to click through it: `VsMcp.Setup-<version>.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART`. Setup only discovers Visual Studio 2026, so it picks the single installation by itself; if several are installed, add `/VsInstanceId=<instanceId>` (from vswhere). Silent Setup keeps the existing extension unless you add `/ReplaceVsix=1`; add it when reinstalling the same version. Do not use GUI automation.',
        '4. Confirm that %LOCALAPPDATA%\\Programs\\VsMcp\\VsMcp.Launcher.exe exists and that the vs-mcp skill exists under %USERPROFILE%\\.claude\\skills and %USERPROFILE%\\.agents\\skills.',
        '5. Tell me to start a new agent session in Orca, where the visual-studio MCP tools appear. Then call list_vs_instances, connect_vs_instance with the selected pid and instanceId, and get_vs_info to verify. Report the installed version and the actual result, or the blocker.',
      ),
      update: lines(
        `Please update VS MCP on Windows. ${orcaNote} ${autonomy}`,
        '',
        '1. Read the installed version from the "VS MCP" entry in Windows Installed apps (DisplayVersion).',
        '2. Find the latest stable release at https://github.com/renhaoyeh/vs-mcp/releases. If it is not newer than the installed version, say it is already up to date and stop.',
        '3. If Visual Studio 2026 is running, ask me to save my work and close it.',
        '4. Download VsMcp.Setup-<version>.exe and run it silently: `VsMcp.Setup-<version>.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART`. The existing extension is upgraded in place. Do not use GUI automation.',
        '5. Confirm the new version in Installed apps and that %LOCALAPPDATA%\\Programs\\VsMcp\\VsMcp.Launcher.exe exists. Tell me to start a new agent session in Orca so the new bridge is used, and report the old and new versions.',
      ),
      uninstall: lines(
        `Please uninstall VS MCP on Windows. ${orcaNote}`,
        '',
        '1. I already chose to uninstall by pressing the button, so do not ask for confirmation. Only if Visual Studio 2026 is running, ask me to save my work and close it first.',
        '2. Run the uninstaller silently: `%LOCALAPPDATA%\\Programs\\VsMcp\\unins000.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART`. It removes the bridge and the vs-mcp skills.',
        '3. Remove the Visual Studio extension with that installation\'s VSIXInstaller: `VSIXInstaller.exe /quiet /uninstall:<id>`, where <id> is the Identity Id (it starts with "VsMcp.") in extension.vsixmanifest under %LOCALAPPDATA%\\Microsoft\\VisualStudio\\18.*\\Extensions\\*.',
        '4. Verify that %LOCALAPPDATA%\\Programs\\VsMcp, the two vs-mcp skill folders and the extension are gone, and report what was removed. Leave my solutions and unrelated Visual Studio settings alone.',
      ),
    },
  },
  {
    id: 'rl-devtools',
    repo: 'rldev2/rl-devtools',
    program: () => join(localPrograms(), 'RLDevTools', 'rl-devtools.exe'),
    args: ['mcp'],
    prompts: {
      install: lines(
        `Please install RL DevTools on Windows. ${orcaNote} Check what is already installed first and only do the missing steps. ${autonomy}`,
        '',
        '1. Download the Windows x64 rl-devtools.exe from the latest release at https://github.com/rldev2/rl-devtools/releases/latest. The repository is private, so use my GitHub access (for example the gh CLI). If I lack access, stop and tell me.',
        '2. Run the downloaded exe once with `install --client claude` and once with `install --client codex`. This installs the executable and each client\'s skills.',
        '3. Confirm that %LOCALAPPDATA%\\Programs\\RLDevTools\\rl-devtools.exe exists and that the rl-devtools skill exists under %USERPROFILE%\\.claude\\skills and %USERPROFILE%\\.agents\\skills.',
        '4. Tell me to start a new agent session in Orca, where the rl-devtools MCP tools appear. Then call list_host_installations to verify and report the actual result. Do not install the host plugin into iClone or Character Creator unless I ask.',
      ),
      update: lines(
        `Please update RL DevTools on Windows. ${orcaNote} ${autonomy}`,
        '',
        '1. Read the installed version with `%LOCALAPPDATA%\\Programs\\RLDevTools\\rl-devtools.exe --version` (fall back to the file version).',
        '2. Find the latest release at https://github.com/rldev2/rl-devtools/releases/latest with my GitHub access (for example the gh CLI; the repository is private). If it is not newer than the installed version, say it is already up to date and stop. If I lack access, stop and tell me.',
        '3. Download the Windows x64 rl-devtools.exe to a fresh folder. Stop any running rl-devtools.exe process first; if an agent session of mine may be using it, tell me before stopping it.',
        '4. Run the new exe once with `install --client claude` and once with `install --client codex`; this replaces the installed executable and the skills.',
        '5. Confirm the new version, tell me to start a new agent session in Orca, and report the old and new versions. Do not install or update the host plugin in iClone or Character Creator unless I ask.',
      ),
      uninstall: lines(
        `Please uninstall RL DevTools on Windows. ${orcaNote}`,
        '',
        '1. I already chose to uninstall by pressing the button, so do not ask for confirmation.',
        '2. Stop any running rl-devtools.exe process. Copy the installed exe to a temporary folder outside its install folder and run that copy once with `uninstall --client claude` and once with `uninstall --client codex`.',
        '3. Verify that %LOCALAPPDATA%\\Programs\\RLDevTools\\rl-devtools.exe and the rl-devtools skill folders under %USERPROFILE%\\.claude\\skills and %USERPROFILE%\\.agents\\skills are gone, and report what was removed.',
        '4. Do not delete the host plugin inside iClone or Character Creator, or the saved verification data and exploration archives under %LOCALAPPDATA%\\RLDevTools, unless I ask.',
      ),
    },
  },
]

export function isMcpToolId(value: unknown): value is McpToolId {
  return tools.some(tool => tool.id === value)
}

export function isMcpToolAction(value: unknown): value is McpToolAction {
  return value === 'install' || value === 'update' || value === 'uninstall'
}

const exists = (path: string) => access(path).then(() => true, () => false)

export async function readToolStatus(): Promise<McpToolStatus[]> {
  if (process.platform !== 'win32') return tools.map(({ id }) => ({ id, state: 'unsupported' }))
  return Promise.all(tools.map(async ({ id, program }): Promise<McpToolStatus> => {
    const found = await Promise.all([
      exists(program()),
      exists(join(homedir(), '.claude', 'skills', id)),
      exists(join(homedir(), '.agents', 'skills', id)),
    ])
    const state = found.every(Boolean) ? 'installed' : found.some(Boolean) ? 'partial' : 'missing'
    return { id, state }
  }))
}

function cliPath() {
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND
  const installed = join(localPrograms(), 'orca', 'resources', 'bin', 'orca.exe')
  return existsSync(installed) ? installed : 'orca.exe'
}

async function runOrca(args: string[], timeout: number) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^ORCA_(ENVIRONMENT|PAIRING_CODE|REMOTE_PAIRING_CODE)$/i.test(key)))
  env.ORCA_USER_DATA_PATH ||= join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'orca')
  return (await execute(cliPath(), args, { env, windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024 })).stdout
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const rows = (value: unknown) => Array.isArray(value) ? value.filter(isRecord) : []

/** Every MCP server Orca offers to its agents, with the state of the plugin that provides it. */
export async function readMcpServers(): Promise<McpServerView[]> {
  try {
    const [servers, plugins]: unknown[] = (await Promise.all([
      runOrca(['mcp', 'list', '--json'], 10_000), runOrca(['plugin', 'list', '--json'], 10_000),
    ])).map(stdout => JSON.parse(stdout))
    const listed = rows(isRecord(servers) && isRecord(servers.result) ? servers.result.servers : undefined)
    const owners = rows(isRecord(plugins) && isRecord(plugins.result) ? plugins.result.plugins : undefined)
    return listed.flatMap(server => {
      if (typeof server.name !== 'string') return []
      const owner = owners.find(plugin => plugin.pluginKey === server.pluginKey)
      const agentsOff = Array.isArray(server.agentsOff) ? server.agentsOff.filter(agent => typeof agent === 'string') : []
      return [{
        name: server.name,
        plugin: typeof owner?.name === 'string' ? owner.name : undefined,
        pluginStatus: typeof owner?.status === 'string' ? owner.status : undefined,
        state: server.enabledForNewWorkspaces === false ? 'off' : agentsOff.length ? 'partial' : 'on',
        agentsOff,
      } satisfies McpServerView]
    })
  } catch {
    return []
  }
}

const initializeRequest = JSON.stringify({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'orca-global-instructions', version: '0.1.0' } },
}) + '\n'

function readServerInfo(line: string): McpToolTest {
  try {
    const message: unknown = JSON.parse(line)
    const info = isRecord(message) && isRecord(message.result) ? message.result.serverInfo : undefined
    if (isRecord(info) && typeof info.name === 'string') {
      return { connected: true, server: info.name, version: typeof info.version === 'string' ? info.version : '' }
    }
  } catch {}
  return { connected: false, reason: 'invalid-response' }
}

/** Starts the tool's own MCP server and completes one initialize handshake, the way an agent would. */
export function testMcpTool(toolId: McpToolId): Promise<McpToolTest> {
  const tool = tools.find(entry => entry.id === toolId)
  if (!tool || !existsSync(tool.program())) return Promise.resolve({ connected: false, reason: 'not-installed' })
  return new Promise(resolve => {
    const child = spawn(tool.program(), [...tool.args], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    let output = ''
    let settled = false
    const finish = (result: McpToolTest) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill()
      resolve(result)
    }
    const timer = setTimeout(() => finish({ connected: false, reason: 'no-response' }), 10_000)
    child.on('error', () => finish({ connected: false, reason: 'not-installed' }))
    child.on('exit', () => finish({ connected: false, reason: 'no-response' }))
    child.stdout.on('data', chunk => {
      output += String(chunk)
      const line = output.split('\n').find(text => text.trimStart().startsWith('{'))
      if (line) finish(readServerInfo(line))
    })
    child.stdin.on('error', () => {})
    child.stdin.write(initializeRequest)
  })
}

const versionParts = (version: string) => version.replace(/^v/, '').split('.').map(part => Number.parseInt(part, 10) || 0)

export function isNewer(latest: string, installed: string) {
  const a = versionParts(latest)
  const b = versionParts(installed)
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference) return difference > 0
  }
  return false
}

/** The version each installed tool's MCP server reports, and whether its latest GitHub release is newer. Unknown releases count as up to date. */
export async function readToolVersions(): Promise<McpToolVersion[]> {
  const found = await Promise.all(tools.map(async ({ id, repo }): Promise<McpToolVersion | undefined> => {
    const test = await testMcpTool(id)
    if (!test.connected || !test.version) return undefined
    try {
      const { stdout } = await execute('gh', ['api', `repos/${repo}/releases/latest`, '--jq', '.tag_name'], { windowsHide: true, timeout: 15_000 })
      return { id, version: test.version, updateAvailable: isNewer(stdout.trim(), test.version) }
    } catch {
      return { id, version: test.version, updateAvailable: false }
    }
  }))
  return found.filter(entry => entry !== undefined)
}

/** The tab `orca agent launch --json` reports in `result.outcome.tabId`, for a chat or a terminal. */
export function readLaunchedAgent(stdout: string): LaunchedAgent {
  try {
    const reply: unknown = JSON.parse(stdout)
    const outcome = isRecord(reply) && isRecord(reply.result) ? reply.result.outcome : undefined
    return { tabId: isRecord(outcome) && typeof outcome.tabId === 'string' ? outcome.tabId : null }
  } catch {
    return { tabId: null }
  }
}

export async function launchAgentSession(
  { prompt, workspaceId }: { prompt: string; workspaceId: string },
  run = runOrca,
): Promise<LaunchedAgent> {
  const worktree = /^(identity|folder|id):/.test(workspaceId) ? workspaceId : 'id:' + workspaceId
  const installed: unknown = JSON.parse(await run(['agent', 'installed', '--worktree', worktree, '--json'], 20_000))
  const agents = isRecord(installed) && isRecord(installed.result) ? rows(installed.result.agents) : []
  const agent = agents.find(item => item.default === true)?.id
  if (typeof agent !== 'string' || !agent.trim()) {
    throw new Error('No default agent is available in this workspace. Check Orca Settings → Agents.')
  }
  let stdout: string
  try {
    stdout = await run([
      'agent', 'launch', '--agent', agent, '--worktree', worktree,
      '--prompt', prompt, '--focus', '--json',
    ], 60_000)
  } catch {
    throw new Error('Launch status is unknown. Check the workspace before trying again.')
  }
  return readLaunchedAgent(stdout)
}

export const launchToolAgent = ({ toolId, action, workspaceId }: { toolId: McpToolId; action: McpToolAction; workspaceId: string }) =>
  launchAgentSession({ prompt: tools.find(tool => tool.id === toolId)?.prompts[action] ?? '', workspaceId })
