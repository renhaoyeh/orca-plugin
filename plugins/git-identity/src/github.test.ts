import test from 'node:test'
import assert from 'node:assert/strict'
import { listGitHubAccounts, readGitHubAuthor } from './github.ts'
test('lists all gh accounts as safe metadata only and does not switch accounts or request tokens', async () => {
  let command
  const accounts = await listGitHubAccounts({ execute: async (bin, args) => {
    command = [bin, ...args]
    return { stdout: JSON.stringify([{ host: 'github.com', login: 'personal', state: 'success', token: 'never-return' }, { host: 'github.com', login: 'work', state: 'failure' }, { host: '--bad', login: 'bad', state: 'success' }]) }
  } })
  assert.deepEqual(accounts, [{ host: 'github.com', login: 'personal', available: true }, { host: 'github.com', login: 'work', available: false }])
  assert.deepEqual(command, ['gh', 'auth', 'status', '--json', 'hosts', '--jq', '[.hosts[][] | {host,login,state}]'])
})
test('loads the selected public profile even if it is not the active gh account', async () => {
  const author = await readGitHubAuthor({ host: 'github.com', login: 'work' }, { execute: async (bin, args) => {
    assert.deepEqual(args, ['api', 'users/work', '--hostname', 'github.com', '--jq', '{id,login,name,email}'])
    return { stdout: JSON.stringify({ id: 42, login: 'work', name: 'Work Name', email: 'work@example.test' }) }
  } })
  assert.deepEqual(author, { name: 'Work Name', email: 'work@example.test' })
  await assert.rejects(readGitHubAuthor({ host: 'github.com', login: 'work' }, { execute: async () => ({ stdout: '{"login":"wrong"}' }) }), /does not match/)
})
test('a private email becomes the noreply address on github.com and stays blank on other hosts', async () => {
  const execute = async () => ({ stdout: JSON.stringify({ id: 42, login: 'Work', name: null, email: null }) })
  assert.deepEqual(await readGitHubAuthor({ host: 'github.com', login: 'work' }, { execute }), { name: 'work', email: '42+Work@users.noreply.github.com' })
  assert.deepEqual(await readGitHubAuthor({ host: 'git.example.test', login: 'work' }, { execute }), { name: 'work', email: '' })
  const noId = async () => ({ stdout: JSON.stringify({ id: 'x', login: 'work', name: null, email: null }) })
  assert.deepEqual(await readGitHubAuthor({ host: 'github.com', login: 'work' }, { execute: noId }), { name: 'work', email: '' })
})
test('a display name Git cannot store as an author falls back to the login', async () => {
  for (const name of ['Jane <JD>', 'Tab\tName', 'x'.repeat(201)]) {
    const execute = async () => ({ stdout: JSON.stringify({ id: 1, login: 'jane', name, email: 'jane@example.test' }) })
    assert.deepEqual(await readGitHubAuthor({ host: 'github.com', login: 'jane' }, { execute }), { name: 'jane', email: 'jane@example.test' })
  }
})
test('invalid account input never executes a command; CLI failures do not leak output', async () => {
  let ran = false
  await assert.rejects(readGitHubAuthor({ host: 'github.com', login: '../bad' }, { execute: async () => { ran = true; throw Error('Unexpected command') } }), /Invalid/)
  assert.equal(ran, false)
  await assert.rejects(listGitHubAccounts({ execute: async () => { throw Error('token=SECRET') } }), (error: Error) => !error.message.includes('SECRET'))
})
