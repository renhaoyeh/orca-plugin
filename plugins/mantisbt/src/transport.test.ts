import test from 'node:test'
import assert from 'node:assert/strict'
import { client, connection, normalizeServer } from './transport.ts'
const saved = { url: 'https://mantis.example.test', token: 'test-only-token' }
const response = (body: unknown) => new Response(JSON.stringify(body))
test('status changes reject stale previews before loading the form', async () => {
  const changes: RequestInit[] = []
  const issue = { id: 42, project: { id: 12 }, status: { id: 10 } }
  const api = client(saved, async (url, request) => {
    if (new URL(url).pathname.endsWith('/config')) {
      assert.equal(new URL(url).searchParams.get('project_id'), '12')
      return response({ configs: [{ option: 'status_enum_string', value: '10:new,80:resolved' }] })
    }
    if (request.method === 'PATCH') changes.push(request)
    return response({ issues: [issue] })
  })
  const input = { issueId: '42', projectId: '12', previousStatusId: 10, statusId: 80, transition: { revision: 'stale', values: {} }, signal: new AbortController().signal }
  await assert.rejects(api.updateIssueStatus({ ...input, previousStatusId: 20 }), /changed/)
  await assert.rejects(api.updateIssueStatus({ ...input, projectId: '13' }), /changed/)
  await assert.rejects(api.updateIssueStatus({ ...input, statusId: 999 }), /changed/)
  assert.equal(changes.length, 0)
})
test('normalizes Mantis API roots and rejects credential URLs, query secrets and invalid tokens', () => {
  assert.equal(normalizeServer('https://mantis.example.test/path/api/rest/index.php/'), 'https://mantis.example.test/path')
  for (const url of ['file:///secret', 'https://user:pass@example.test', 'https://example.test?token=secret']) assert.throws(() => normalizeServer(url))
  assert.throws(() => connection({ ...saved, token: 'bad\r\nheader' }))
})
test('Mantis GET transport negotiates bare/Bearer auth, blocks escaped paths and never follows redirects', async () => {
  const calls: (RequestInit & { url: string })[] = []
  const api = client(saved, async (url, options) => {
    calls.push({ url, ...options })
    return calls.length === 1 ? new Response('', { status: 401 }) : response({ issues: [] })
  })
  await api.read('/issues', { project_id: '12' })
  assert.equal(calls.length, 2)
  const [bare, bearer] = calls.map(call => call.headers)
  assert.ok(bare && 'Authorization' in bare)
  assert.ok(bearer && 'Authorization' in bearer)
  assert.equal(bare.Authorization, saved.token)
  assert.equal(bearer.Authorization, 'Bearer ' + saved.token)
  assert.ok(calls.every(call => call.method === 'GET' && call.redirect === 'manual'))
  assert.equal(new URL(calls[1].url).searchParams.get('project_id'), '12')
  await assert.rejects(api.read('/../../secret'), /Invalid/)
})
test('errors never reflect server bodies or tokens; 404 metadata supports original deleted-issue handling', async () => {
  for (const status of [401, 403, 429, 302, 500, 404]) {
    await assert.rejects(client(saved, async () => new Response('secret=' + saved.token, { status })).read('/users/me'), (error: Error & { status?: number }) => !error.message.includes(saved.token) && !error.message.includes('secret=') && (status !== 404 || error.status === 404))
  }
  await assert.rejects(client(saved, async () => { throw Error(saved.token) }).read('/users/me'), (error: Error & { status?: number }) => !error.message.includes(saved.token))
})

test('accepts large project lists while bounding both project and non-project responses', async () => {
  const projects = [{ id: 1, name: 'Project', description: 'x'.repeat(4 * 1024 * 1024) }]
  const api = client(saved, async () => response({ projects }))
  assert.deepEqual((await api.read('/projects')).projects, projects)
  await assert.rejects(api.read('/projects/1'), /exceeded 4 MiB/)

  const chunk = new Uint8Array(1024 * 1024).fill(32)
  let cancelled = false
  const oversized = client(saved, async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(chunk) },
    cancel() { cancelled = true }
  })))
  await assert.rejects(oversized.read('/projects'), /exceeded 32 MiB/)
  assert.equal(cancelled, true)
})

test('distinguishes unreadable, empty, HTML and malformed API responses without exposing content', async () => {
  const cases: [Response, RegExp][] = [
    [new Response(new ReadableStream({ start(controller) { controller.error(Error(saved.token)) } })), /finish reading/],
    [new Response(null), /empty response/],
    [new Response('  '), /empty response/],
    [new Response(' <html>' + saved.token), /returned HTML/],
    [new Response('{"value":' + saved.token), /valid API JSON/],
    [response([]), /unexpected JSON/]
  ]
  for (const [result, message] of cases) {
    const api = client(saved, async () => result)
    await assert.rejects(api.read('/users/me'), (error: Error & { status?: number }) => message.test(error.message) && !error.message.includes(saved.token))
  }
})

test('comments use one notes POST with default visibility and optional base64 files', async () => {
  const files = [{ name: '截圖.png', content: 'AP8=' }, { name: 'trace.log', content: 'YWJj' }]
  const bodies: unknown[] = []
  const api = client(saved, async (url, request) => {
    assert.equal(url, 'https://mantis.example.test/api/rest/issues/42/notes')
    assert.equal(request.method, 'POST')
    bodies.push(JSON.parse(String(request.body)))
    return Response.json({ note: { id: 9 } }, { status: 201 })
  })
  assert.deepEqual(await api.addIssueComment('42', 'Test result', files), { status: 'posted', note_id: '9' })
  assert.deepEqual(await api.addIssueComment('42', 'Text only'), { status: 'posted', note_id: '9' })
  assert.deepEqual(bodies, [{ text: 'Test result', files }, { text: 'Text only' }])
})

test('attachment validation errors preserve the server reason and signal a possible partial write', async () => {
  const files = [{ name: 'first.log', content: 'YQ==' }, { name: 'blocked.exe', content: 'Yg==' }]
  let attempts = 0
  const api = client(saved, async () => {
    attempts++
    return Response.json({ code: 11, message: "File 'blocked.exe' type not allowed" }, { status: 400 })
  })
  await assert.rejects(api.addIssueComment('42', 'Test result', files), /attachments may have been saved.*blocked\.exe.*not allowed/)
  assert.equal(attempts, 1)
  const proxy = client(saved, async () => new Response(null, { status: 413 }))
  await assert.rejects(proxy.addIssueComment('42', 'Test result', files), /upload is too large/)
})

test('a comment POST is sent once when its outcome is uncertain', async () => {
  for (const send of [() => { throw Error(saved.token) }, () => new Response(saved.token, { status: 502 })]) {
    let attempts = 0
    const api = client(saved, async () => { attempts++; return send() })
    await assert.rejects(api.addIssueComment('42', 'Test result', [{ name: 'trace.log', content: 'YWJj' }]), /may have been posted/)
    assert.equal(attempts, 1)
  }
})

test('comment deletion stops on cancellation and does not retry on access denial or uncertain failure', async () => {
  const target = { issueId: '42', noteId: '9' }
  const requests: RequestInit[] = []
  const api = client(saved, async (_url, request) => {
    requests.push(request)
    return new Response(null, { status: requests.length === 1 ? 403 : 502 })
  })
  await assert.rejects(api.deleteIssueComment({ ...target, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.equal(requests.length, 0)
  await assert.rejects(api.deleteIssueComment(target), /access denied/)
  assert.equal(requests.length, 1)
  await assert.rejects(api.deleteIssueComment(target), /could not be confirmed/)
  assert.equal(requests.length, 2)
  assert.ok(requests.every(request => request.method === 'DELETE'))
})
