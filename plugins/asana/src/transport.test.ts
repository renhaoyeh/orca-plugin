import test from 'node:test'
import assert from 'node:assert/strict'
import { client, connection } from './transport.ts'
const saved = { token: 'test-only-token' }
test('validates tokens without persisting or reflecting them', () => {
  for (const token of ['', 'bad\r\nheader', 'with space']) assert.throws(() => connection({ token }))
  assert.equal(connection(saved).url, 'https://app.asana.com')
})
test('reads use GET, fixed Asana origin and manual redirects', async () => {
  let headers: HeadersInit | undefined
  const api = client(saved, async (value, options) => {
    headers = options.headers
    assert.equal(new URL(value).origin, 'https://app.asana.com')
    assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'manual')
    return new Response('{"data":{"gid":"7"}}')
  })
  await api.read('/users/me')
  assert.ok(headers && 'Authorization' in headers)
  assert.equal(headers.Authorization, 'Bearer ' + saved.token)
  await assert.rejects(api.read('/../../../escape'), /Invalid/)
})
test('an interrupted comment is never automatically retried', async () => {
  let attempts = 0
  const api = client(saved, async () => { attempts++; throw Error(saved.token) })
  await assert.rejects(api.write({ method: 'add_comment', input: { task_gid: '42', text: 'Ready' } }),
    /Check the task before retrying/)
  assert.equal(attempts, 1)
})
test('denied, rate-limited, redirects, network and malformed responses never leak server bodies or tokens', async () => {
  for (const status of [401, 403, 429, 302, 500]) {
    await assert.rejects(client(saved, async () => new Response('secret=' + saved.token, { status })).read('/users/me'), (error: Error & { status?: number }) => !error.message.includes(saved.token) && !error.message.includes('secret='))
  }
  await assert.rejects(client(saved, async () => new Response('<html>Login</html>')).read('/users/me'), /valid API JSON/)
  await assert.rejects(client(saved, async () => { throw Error(saved.token) }).read('/users/me'), (error: Error & { status?: number }) => !error.message.includes(saved.token))
  await assert.rejects(client(saved, async () => new Response('', { status: 404 })).read('/tasks/42'), (error: Error & { status?: number }) => error.status === 404)
})
