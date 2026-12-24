import { homedir } from 'node:os'
import { join } from 'node:path'
import type { PluginHooks } from 'orca/host'
import { isModel } from './config'
import type { StoredAccount } from './config'
import type { Binding } from './protocol'

type Launch = PluginHooks['agent.launch.before']['event']
type Decision = { kind: 'pass' } | { kind: 'deny'; reason: string } | { kind: 'inject'; event: Launch }

// Orca quotes standalone arguments on Windows and POSIX. Treat explicit
// credential/config flags as manual overrides rather than replacing them.
function hasFlag(command: string, name: string): boolean {
  const pattern = new RegExp(`(?:^|\\s)['"]?--${name}['"]?(?=\\s|=|$)`)
  return pattern.test(command)
}
function argument(command: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:^|\\s)['"]?--${name}['"]?(?:\\s+|=)(?:"([^"]*)"|'([^']*)'|([^\\s'"]+))`)
  const match = command.match(pattern)
  return match?.[1] ?? match?.[2] ?? match?.[3]
}
export function planLaunch({ event, account, binding }: { event: Launch; account: StoredAccount; binding: Binding }): Decision {
  // Explicit project or command credentials always take precedence.
  if (Object.hasOwn(event.env, 'OPENAI_API_KEY') || hasFlag(event.command, 'api-key')) return { kind: 'pass' }
  if (Object.hasOwn(event.env, 'PI_CODING_AGENT_DIR') || hasFlag(event.command, 'agent-dir')) {
    return { kind: 'deny', reason: 'Pi API Manager: this project has an explicit Pi profile. Remove the profile override or unbind the project to avoid mixing credentials.' }
  }
  const provider = argument(event.command, 'provider')
  if (hasFlag(event.command, 'provider') && provider !== 'openai') {
    return { kind: 'deny', reason: 'Pi API Manager: choose the OpenAI API provider or unbind this project.' }
  }
  const model = argument(event.command, 'model')
  if (hasFlag(event.command, 'model') && (!model || !isModel(model.replace(/^openai\//, '')))) {
    return { kind: 'deny', reason: 'Pi API Manager: choose a supported incentive-list model or unbind this project to use a different model.' }
  }
  const profile = join(homedir(), '.pi', 'orca-api-manager', account.id)
  const command = model ? event.command : `${event.command} --model openai/${binding.model}`
  return { kind: 'inject', event: {
    ...event, command,
    env: { ...event.env, OPENAI_API_KEY: account.key, PI_CODING_AGENT_DIR: profile },
  } }
}
