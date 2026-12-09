import { assert, test } from 'orca/testing'
import { isMcpToolId, readToolStatus } from './mcp-tools'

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
