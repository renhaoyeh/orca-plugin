import test from 'node:test'
import assert from 'node:assert/strict'
import { client, connection, normalizeServer } from './transport.ts'
const saved = { url: 'https://mantis.example.test', token: 'test-only-token' }
const response = (body: unknown) => new Response(JSON.stringify(body))

const relation = { id: 17, type: { id: 0, name: 'duplicate-of' }, issue: { id: 43, summary: 'Duplicate target' } }
const issueWithRelationships = (relationships: unknown) => ({ id: 42, project: { id: 12 }, relationships })
const addRelationship = { issueId: '42', targetIssueId: '43', type: 'duplicate-of' }
const deleteRelationship = { issueId: '42', relationshipId: '17' }

test('relationship writes use the installation REST routes and verify the returned issue', async () => {
  const server = { ...saved, url: saved.url + '/tracker/api/rest/index.php' }
  const methods: string[] = []
  const api = client(server, async (url, init) => {
    methods.push(String(init.method))
    switch (init.method) {
      case 'GET':
        assert.equal(url, saved.url + '/tracker/api/rest/issues/42')
        return response({ issues: [issueWithRelationships(undefined)] })
      case 'POST':
        assert.equal(url, saved.url + '/tracker/api/rest/issues/42/relationships')
        assert.deepEqual(JSON.parse(String(init.body)), { issue: { id: 43 }, type: { name: 'duplicate-of' } })
        return Response.json({ issue: issueWithRelationships([relation]) }, { status: 201 })
      case 'DELETE':
        assert.equal(url, saved.url + '/tracker/api/rest/issues/42/relationships/17')
        assert.equal(init.body, undefined)
        return response({ issue: issueWithRelationships(undefined) })
      default:
        throw Error('Unexpected method.')
    }
  })
  assert.deepEqual(await api.addIssueRelationship(addRelationship), {
    relationship: { id: '17', type: 'duplicate-of', typeId: 0,
      target: { id: '43', title: 'Duplicate target', url: saved.url + '/tracker/view.php?id=43' } },
  })
  assert.deepEqual(await api.deleteIssueRelationship(deleteRelationship), { deleted: true })
  assert.deepEqual(methods, ['GET', 'POST', 'DELETE'])
})

test('relationship add rejects unsupported types and refuses to upsert an existing target', async () => {
  const methods: string[] = []
  const api = client(saved, async (_url, init) => {
    methods.push(String(init.method))
    return response({ issues: [issueWithRelationships([relation])] })
  })
  await assert.rejects(api.addIssueRelationship({ ...addRelationship, type: 'unknown' }), /invalid.*type/i)
  await assert.rejects(api.addIssueRelationship({ ...addRelationship, targetIssueId: '00042' }), /itself/i)
  await assert.rejects(api.addIssueRelationship({ ...addRelationship, type: 'related-to' }), /already exists/i)
  assert.deepEqual(methods, ['GET'])
})

test('relationship writes require verifiable data and do not repeat uncertain writes', async () => {
  const methods: string[] = []
  let before: unknown = 'invalid'
  const api = client(saved, async (_url, init) => {
    methods.push(String(init.method))
    if (init.method === 'GET') return response({ issues: [issueWithRelationships(before)] })
    if (init.method === 'POST') throw Error('Connection closed after sending.')
    return response({ issue: issueWithRelationships([relation]) })
  })
  await assert.rejects(api.addIssueRelationship(addRelationship), /could not read/i)
  before = [null]
  await assert.rejects(api.addIssueRelationship(addRelationship), /could not read/i)
  before = []
  await assert.rejects(api.addIssueRelationship(addRelationship), /could not be confirmed/i)
  await assert.rejects(api.deleteIssueRelationship(deleteRelationship), /could not be confirmed/i)
  assert.deepEqual(methods, ['GET', 'GET', 'GET', 'POST', 'DELETE'])
})

test('relationship verification rejects the wrong type and an incomplete issue response', async () => {
  const api = client(saved, async (_url, init) => {
    if (init.method === 'GET') return response({ issues: [issueWithRelationships([])] })
    if (init.method === 'POST') return Response.json({ issue: issueWithRelationships([relation]) }, { status: 201 })
    return response({ issue: { id: 42 } })
  })
  await assert.rejects(api.addIssueRelationship({ ...addRelationship, type: 'related-to' }), /could not be confirmed/i)
  await assert.rejects(api.deleteIssueRelationship(deleteRelationship), /could not be confirmed/i)
})

test('an independent fixed version edit reviews the diff, conditionally patches only the version and verifies with GET', async () => {
  const version = { id: 17, name: 'next' }
  let issue: Record<string, unknown> = { id: 42, project: { id: 12 }, summary: 'Title', status: { id: 10 },
    handler: { id: 7 }, description: 'Keep me', fixed_in_version: { id: 7, name: 'previous' } }
  const methods: string[] = []
  const api = client(saved, async (url, init) => {
    if (url.endsWith('/projects/12')) return response({ projects: [{ id: 12, versions: [version] }] })
    assert.ok(url.endsWith('/issues/42'))
    methods.push(String(init.method))
    if (init.method === 'PATCH') {
      assert.equal(new Headers(init.headers).get('If-Match'), 'original')
      assert.deepEqual(JSON.parse(String(init.body)), { fixed_in_version: { id: 17 } })
      issue = { ...issue, fixed_in_version: version }
      return new Response(null, { status: 204 })
    }
    return Response.json({ issues: [issue] }, { headers: { ETag: 'original' } })
  })
  const input = { issueId: '42', fields: { fixed_in_version: 'next' } }
  const preview = await api.previewIssueEdit(input)
  assert.equal(preview.title, 'Title')
  assert.deepEqual(preview.changes, [{ field: 'fixed_in_version', label: 'Fixed in Version', before: 'previous', after: 'next' }])
  assert.deepEqual(await api.updateIssueFields({ ...input, revision: preview.revision, signal: new AbortController().signal }),
    { issue_id: '42', status: 'updated', fields: ['fixed_in_version'] })
  assert.deepEqual(methods, ['GET', 'GET', 'PATCH', 'GET'])
  assert.equal(issue.description, 'Keep me')
})

test('standalone enums, date and custom fields are validated and encoded using the 2.18 API forms', async () => {
  const custom = (id: number, value: string) => ({ field: { id }, value })
  let issue = { id: 42, project: { id: 12 }, summary: 'Title', status: { id: 10 }, resolution: { id: 10 },
    due_date: '2026-12-29T00:00:00+00:00', additional_information: 'old', custom_fields: [custom(5, ''), custom(6, ''), custom(99, 'keep')] }
  let writes = 0
  const api = client(saved, async (url, init) => {
    const path = new URL(url)
    if (path.pathname.endsWith('/config')) {
      const option = path.searchParams.get('option')
      return response({ configs: [{ option, value: option === 'resolution_enum_string'
        ? [{ id: 10, name: 'open' }, { id: 20, name: 'fixed', label: 'Fixed' }]
        : 50 }] })
    }
    if (path.pathname.endsWith('/projects/12')) {
      return response({ projects: [{ id: 12, access_level: { id: 55 }, custom_fields: [
        { id: 5, name: 'Platforms', type: 'checkbox', possible_values: 'Windows|macOS', access_level_rw: { id: 25 }, require_update: true },
        { id: 6, name: 'Verified Date', type: 'date' },
      ] }] })
    }
    if (init.method === 'PATCH') {
      writes++
      assert.deepEqual(JSON.parse(String(init.body)), {
        resolution: { id: 20 }, additional_information: '', due_date: null,
        custom_fields: [{ field: { id: 5 }, value: 'Windows|macOS' }, { field: { id: 6 }, value: '1798588800' }],
      })
      issue = { ...issue, resolution: { id: 20 }, additional_information: '', due_date: '',
        custom_fields: [custom(5, 'Windows|macOS'), custom(6, '1798588800'), custom(99, 'keep')] }
    }
    return Response.json({ issues: [issue] }, { headers: { ETag: 'original' } })
  })
  const input = { issueId: '42', fields: {
    resolution: 'Fixed', additional_information: null, due_date: null, cf_5: ['Windows', 'macOS'], cf_6: '2026-12-30',
  } }
  const preview = await api.previewIssueEdit(input)
  assert.equal(preview.changes.find(change => change.field === 'cf_6')?.after, '2026-12-30T00:00:00Z')
  await api.updateIssueFields({ ...input, revision: preview.revision, signal: new AbortController().signal })
  for (const [fields, message] of [
    [{ resolution: 999 }, /Invalid value/],
    [{ cf_5: ['Linux'] }, /Invalid value/],
    [{ cf_5: [] }, /required on update/],
    [{ cf_5: null }, /required on update/],
    [{ cf_6: '2026-02-30' }, /Invalid value/],
    [{ due_date: '2026-02-30' }, /Invalid value/],
    [{ status: 20 }, /unavailable/],
    [{ summary: { text: 'arbitrary JSON' } }, /Invalid value/],
  ] satisfies [unknown, RegExp][]) {
    await assert.rejects(api.previewIssueEdit({ issueId: '42', fields }), message)
  }
  assert.equal(writes, 1)
})

test('generic editing rejects changed reviews, sends no second PATCH, and detects readback status and value mismatches', async () => {
  const input = { issueId: '42', fields: { summary: 'new summary' } }
  const signal = new AbortController().signal
  for (const cause of ['stale', 'tampered', 'missing ETag', 'conflict', 'unauthorized', 'status', 'value']) {
    const issue = { id: 42, project: { id: 12 }, summary: 'Title', status: { id: 10 }, description: 'Original description' }
    let writes = 0
    const api = client(saved, async (_url, init) => {
      if (init.method === 'PATCH') {
        writes++
        if (cause === 'conflict') return new Response(null, { status: 412 })
        if (cause === 'unauthorized') return new Response(null, { status: 401 })
        if (cause === 'status') {
          issue.summary = 'new summary'
          issue.status.id = 20
        }
        return new Response(null, { status: 204 })
      }
      return Response.json({ issues: [issue] }, { headers: cause === 'missing ETag' ? {} : { ETag: 'original' } })
    })
    if (cause === 'missing ETag') {
      await assert.rejects(api.previewIssueEdit(input), /ETag/)
      assert.equal(writes, 0)
      continue
    }
    const { revision } = await api.previewIssueEdit(input)
    if (cause === 'stale') issue.description = 'Concurrent edit'
    const target = cause === 'tampered' ? { ...input, fields: { summary: 'unreviewed' } } : input
    await assert.rejects(api.updateIssueFields({ ...target, revision, signal }), /changed|verify|denied/)
    assert.equal(writes, cause === 'stale' || cause === 'tampered' ? 0 : 1, cause)
  }
})

test('a 2.18 version clear or an edit that would drop a visible due date stops before PATCH', async () => {
  let writes = 0
  const api = client(saved, async (url, init) => {
    if (init.method === 'PATCH') writes++
    if (url.endsWith('/projects/12')) return response({ projects: [{ id: 12, access_level: { id: 55 } }] })
    if (url.includes('/config?')) return response({ configs: [{ option: 'due_date_update_threshold', value: 70 }] })
    return Response.json({ issues: [{ id: 42, project: { id: 12 }, summary: 'Title', status: { id: 10 },
      due_date: '2026-12-29T00:00:00Z' }] }, { headers: { ETag: 'original' } })
  })
  await assert.rejects(api.previewIssueEdit({ issueId: '42', fields: { summary: 'new summary' } }), /cannot preserve/)
  const noDueDate = client(saved, async (url, init) => {
    if (init.method === 'PATCH') writes++
    if (url.endsWith('/projects/12')) return response({ projects: [{ id: 12 }] })
    return Response.json({ issues: [{ id: 42, project: { id: 12 }, summary: 'Title', status: { id: 10 },
      version: { id: 3, name: 'current' } }] }, { headers: { ETag: 'original' } })
  })
  await assert.rejects(noDueDate.previewIssueEdit({ issueId: '42', fields: { version: null } }), /cannot clear/)
  assert.equal(writes, 0)
})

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
