import type { IssueDetail } from '../src/protocol.ts'
import type { MantisClient, McpCaller, PrepareIssueWork } from '../src/worker.ts'

export function bridgeDirectory(): string
export function startMcpBridge(
  api: () => Promise<MantisClient>,
  currentIssue: (caller: McpCaller) => Promise<IssueDetail | null>,
  options?: { prepareIssueWork?: PrepareIssueWork; directory?: string },
): Promise<() => Promise<void>>
