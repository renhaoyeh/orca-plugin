import type { McpHandler } from '../src/worker'

export function bridgeDirectory(): string
export function startMcpBridge(
  dispatch: McpHandler,
  directory?: string,
): Promise<() => Promise<void>>
