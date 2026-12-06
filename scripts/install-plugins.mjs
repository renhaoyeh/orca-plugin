import { spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'

const cwd = new URL('../', import.meta.url)
const windows = process.platform === 'win32'
const orca = windows
  ? (process.env.ORCA_CLI_COMMAND || 'orca.exe').replace(/\borca\.cmd$/i, 'orca.exe')
  : process.env.ORCA_CLI_COMMAND || 'orca'
const plugins = ['agent-usage', 'global-instructions', 'asana', 'mantisbt', 'git-identity']
if (process.platform === 'darwin') plugins.push('xcode-storage')
plugins.push('adobe-xd')

function npm(args) {
  const options = { cwd, stdio: 'inherit' }
  // Windows ships npm as a batch file. These arguments are fixed by the installer.
  const result = windows
    ? spawnSync(['npm', ...args].join(' '), { ...options, shell: true })
    : spawnSync('npm', args, options)
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`npm ${args.join(' ')} failed.`)
}

function runPlugin(args) {
  const result = spawnSync(orca, ['plugin', ...args, '--environment', 'local', '--json'], { cwd, encoding: 'utf8' })
  if (result.error) throw result.error
  try {
    return JSON.parse(result.stdout)
  } catch {
    throw new Error(result.stderr.trim() || result.stdout.trim() || 'Orca returned no JSON response.')
  }
}

async function install({ path, development }) {
  const args = [...(development ? ['dev', 'load'] : ['install']), path]
  let response = runPlugin(args)
  if (response.error?.code === 'approval_required') {
    console.log(response.error.message)
    const fingerprint = response.error.data?.approvalFingerprint
    if (!fingerprint) throw new Error('Orca did not return an approval fingerprint.')
    if (!process.stdin.isTTY) throw new Error('Run this installer in an interactive terminal to approve plugins.')
    const input = createInterface({ input: process.stdin, output: process.stdout })
    try {
      const answer = await input.question('Approve this plugin? [y/N] ')
      if (!/^y(es)?$/i.test(answer.trim())) throw new Error(`Approval declined for ${path}.`)
    } finally {
      input.close()
    }
    response = runPlugin([...args, '--approve', fingerprint])
  }
  if (!response.ok) throw new Error(response.error?.message || `Orca could not load ${path}.`)
  console.log(`${development ? 'Loaded' : 'Installed'} ${path}`)
}

try {
  const installed = runPlugin(['list'])
  if (!installed.ok) throw new Error(installed.error?.message || 'Orca could not list its plugins.')
  const devPlugins = new Set(['local.asana', 'local.mantisbt'])
  for (const plugin of installed.result.plugins) {
    if (plugin.isDev) devPlugins.add(plugin.pluginKey)
  }

  for (const plugin of ['asana', 'mantisbt', 'adobe-xd']) {
    npm(['ci', '--prefix', `plugins/${plugin}/mcp`])
  }
  npm(['run', 'build', '--prefix', 'plugins/adobe-xd/mcp'])
  for (const plugin of plugins) {
    const folder = `./plugins/${plugin}`
    await install({
      path: plugin === 'adobe-xd' ? `${folder}/mcp/dist/orca-plugin` : folder,
      development: devPlugins.has(`local.${plugin}`),
    })
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
