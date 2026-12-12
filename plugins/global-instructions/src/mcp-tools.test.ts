import { assert, test } from 'orca/testing'
import { isMcpToolId, launchAgentSession, readLaunchedAgent, readToolStatus } from './mcp-tools'

test('launches the workspace default without overriding model or effort', async () => {
  const calls: string[][] = []
  const result = await launchAgentSession({ workspaceId: 'folder:demo', prompt: 'Update' }, async args => {
    calls.push(args)
    return JSON.stringify({ result: args[1] === 'installed'
      ? { agents: [{ id: 'other', default: false }, { id: 'preferred', default: true }] }
      : { outcome: { tabId: 'tab' } } })
  })
  assert.deepEqual(calls, [
    ['agent', 'installed', '--worktree', 'folder:demo', '--json'],
    ['agent', 'launch', '--agent', 'preferred', '--worktree', 'folder:demo', '--prompt', 'Update', '--focus', '--json'],
  ])
  assert.deepEqual(result, { tabId: 'tab' })
})

test('does not launch an arbitrary agent when no default is available', async () => {
  const calls: string[][] = []
  await assert.rejects(launchAgentSession({ workspaceId: 'demo', prompt: 'Install' }, async args => {
    calls.push(args)
    return JSON.stringify({ result: { agents: [{ id: 'other', default: false }] } })
  }), /No default agent/)
  assert.deepEqual(calls, [['agent', 'installed', '--worktree', 'id:demo', '--json']])
})

test('reads the launched tab from orca agent launch --json and tolerates other replies', () => {
  // Trimmed from a real `orca agent launch --json` reply for a chat.
  const chat = JSON.stringify({
    id: 'request', ok: true,
    result: { outcome: { kind: 'structured', sessionId: 's-1', handle: 'structured-agent-session-s-1', tabId: 'structured-agent-session-s-1' }, receipt: { mode: 'structured' } },
  })
  assert.deepEqual(readLaunchedAgent(chat), { tabId: 'structured-agent-session-s-1' })
  assert.deepEqual(readLaunchedAgent(JSON.stringify({ ok: true, result: { agentTerminalHandle: 'term_1' } })), { tabId: null })
  assert.deepEqual(readLaunchedAgent('not json'), { tabId: null })
})

test('recognizes only the supported tool ids', () => {
  assert.equal(isMcpToolId('vs-mcp'), true)
  assert.equal(isMcpToolId('rl-devtools'), true)
  assert.equal(isMcpToolId('constructor'), false)
  assert.equal(isMcpToolId(undefined), false)
})

test('reports one status for each tool', async () => {
  const statuses = await readToolStatus()
  assert.deepEqual(statuses.map(status => status.id), ['vs-mcp', 'rl-devtools'])
  for (const { state } of statuses) assert.ok(['installed', 'partial', 'missing', 'unsupported'].includes(state))
})
