import { env, Box, Image } from 'orca'
import { type Provider } from './protocol'

export function ProviderIcon({ provider }: { provider: Provider }) {
  const base = provider === 'opencodeGo' ? 'opencode' : provider
  const theme = ['cursor', 'grok', 'opencode', 'zcode'].includes(base) ? `-${env.theme.colorScheme}` : ''
  return <Box width={16} shrink={false}><Image src={`assets/${base}${theme}.png`} size="xs" alt="" /></Box>
}
