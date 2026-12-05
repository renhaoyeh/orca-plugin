import type { IssueDetail } from '../src/protocol.ts'
import type { MantisClient, McpCaller } from '../src/worker.ts'

export function bridgeDirectory(): string
export function startMcpBridge(
  api: () => Promise<MantisClient>,
  currentIssue: (caller: McpCaller) => Promise<IssueDetail | null>,
  directory?: string,
): Promise<() => Promise<void>>
