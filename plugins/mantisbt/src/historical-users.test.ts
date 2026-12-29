import assert from 'node:assert/strict'
import test from 'node:test'
import { historicalUsers } from './historical-users.ts'

test('header names use only matching visible issues, with bounded and shared lookups', async () => {
  const paths: string[] = []
  const names = historicalUsers(async path => {
    paths.push(path)
    return { issues: [{ id: 42, project: { id: 5 }, reporter: { id: 17, name: 'Lee' }, handler: { id: 16, real_name: 'Sam' } }] }
  })
  const row = { id: '42', project: '5', reporter: '17', handler: '16' }
  const current = [{ id: '3', name: 'Pat' }]
  const result = await names('5', [row, row, { ...row, project: '6', id: '43' }], current)
  assert.deepEqual(result.map(user => user.name).sort(), ['Lee', 'Pat', 'Sam'])
  assert.equal(current.length, 1)
  await names('5', [row], current)
  assert.deepEqual(paths, ['/issues/42'])
  assert.deepEqual(await names('6', [{ ...row, project: '6' }], current), current)
  paths.length = 0
  const unknown = Array.from({ length: 50 }, (_, i) => ({ id: String(i + 100), project: '5', handler: String(i + 100) }))
  assert.deepEqual(await names('5', unknown, current), current)
  assert.equal(paths.length, 4)
})
