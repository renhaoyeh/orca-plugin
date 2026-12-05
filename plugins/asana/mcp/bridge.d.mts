import type { McpRead } from '../src/worker'

export function bridgeDirectory(): string
export function startMcpBridge(
  read: McpRead,
  directory?: string,
): Promise<() => Promise<void>>
