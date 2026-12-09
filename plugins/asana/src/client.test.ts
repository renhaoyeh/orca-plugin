import test from 'node:test'
import assert from 'node:assert/strict'
import { asanaClient } from './client.ts'
const json = (body: unknown) => new Response(JSON.stringify(body))
const task = (gid: string, project = '12') => ({ gid, name: 'Task ' + gid, memberships: [{ project: { gid: project }, section: { name: 'Doing' } }], due_on: '2027-01-01', assignee: { name: 'Demo' }, num_subtasks: 2, custom_fields: [{ gid: 'priority', name: 'Priority', resource_subtype: 'enum', display_value: 'High', enum_value: { name: 'High', color: 'red' } }] })
test('project search uses original Asana workspace typeahead, not a filter of an initial project page', async () => {
  const seen = []
  const api = asanaClient({ token: 'test-only-token' }, async value => {
    const url = new URL(value); seen.push(url)
    if (url.pathname.endsWith('/users/me')) return json({ data: { gid: '7', workspaces: [{ gid: '1', name: 'Work' }] } })
    assert.equal(url.pathname, '/api/1.0/workspaces/1/typeahead')
    assert.equal(url.searchParams.get('resource_type'), 'project')
    assert.equal(url.searchParams.get('query'), 'remote project')
    return json({ data: [{ gid: '12', name: 'A remotely matched project' }] })
  })
  const result = await api.projects(null, 'remote project')
  assert.equal(result.items[0].workspaceId, '1'); assert.equal(result.items[0].workspaceName, 'Work')
  assert.equal(seen.length, 2)
})
test('Mine walks the project in Asana order and keeps the tasks assigned to the token owner', async () => {
  let pages = 0
  const mine = { gid: '7', name: 'Demo' }, other = { gid: '8', name: 'Other' }
  const api = asanaClient({ token: 'test-only-token' }, async value => {
    const url = new URL(value)
    if (url.pathname.endsWith('/users/me')) return json({ data: { gid: '7' } })
    assert.equal(url.pathname, '/api/1.0/projects/12/tasks')
    assert.equal(url.searchParams.has('completed_since'), false)
    assert.match(url.searchParams.get('opt_fields')!, /attachments\.gid/)
    pages++
    return json({ data: pages === 1 ? [{ ...task('42'), assignee: mine, attachments: [{ gid: 'a' }, { gid: 'b' }] }, { ...task('90'), assignee: other }] : [{ ...task('43'), assignee: mine, completed: true }], next_page: pages === 1 ? { offset: 'next' } : null })
  })
  const result = await api.issues('12', null, 'mine')
  assert.equal(pages, 2); assert.deepEqual(result.items.map(item => item.id), ['42', '43'])
  assert.deepEqual(result.items.map(item => item.attachments), [2, 0])
  assert.deepEqual(result.items.map(item => item.status), ['Open', 'Completed'])
  assert.equal(result.items[0].section, 'Doing'); assert.equal(result.items[0].due, '2027-01-01')
  assert.equal(result.items[0].customFields[0].displayValue, 'High')
  assert.equal(result.items[0].customFields[0].color, 'red')
})
test('All loads one task page, completed included, and preserves Asana offset semantics', async () => {
  const api = asanaClient({ token: 'test-only-token' }, async value => {
    const url = new URL(value)
    assert.equal(url.pathname, '/api/1.0/projects/12/tasks')
    assert.equal(url.searchParams.has('completed_since'), false); assert.equal(url.searchParams.get('offset'), 'opaque next')
    assert.match(url.searchParams.get('opt_fields')!, /(?:^|,)completed(?:,|$)/)
    return json({ data: [task('42'), { ...task('44'), completed: true }], next_page: { offset: 'last' } })
  })
  const result = await api.issues('12', 'opaque next', 'all')
  assert.equal(result.next, 'last'); assert.equal(result.items[0].subtasks, 2)
  assert.deepEqual(result.items.map(item => item.status), ['Open', 'Completed'])
})
test('subtasks use original all-page traversal and include completed children', async () => {
  let pages = 0
  const api = asanaClient({ token: 'test-only-token' }, async value => {
    const url = new URL(value); assert.equal(url.pathname, '/api/1.0/tasks/42/subtasks')
    pages++
    return json({ data: pages === 1 ? [{ ...task('43'), completed: false }, { ...task('44'), completed: true }] : [{ ...task('45'), completed: false }], next_page: pages === 1 ? { offset: 'next' } : null })
  })
  const subtasks = await api.subtasks('42')
  assert.deepEqual(subtasks.map(item => item.id), ['43', '44', '45'])
  assert.deepEqual(subtasks.map(item => item.status), ['Open', 'Completed', 'Open'])
  assert.equal(pages, 2)
})

test('one paginated task story traversal separates comments and system activity', async () => {
  let completed = false, attachmentCalls = 0, storyCalls = 0
  const api = asanaClient({ token: 'test-only-token' }, async value => {
    const url = new URL(value)
    if (url.pathname.endsWith('/stories')) {
      storyCalls++
      assert.equal(url.searchParams.has('resource_subtype'), false)
      assert.match(url.searchParams.get('opt_fields')!, /resource_subtype/)
      assert.match(url.searchParams.get('opt_fields')!, /created_by\.name/)
      const start = url.searchParams.get('offset') === 'next' ? 30 : 0
      const end = start ? 35 : 30
      const comments = Array.from({ length: end - start }, (_, index) => {
        const number = start + index + 1
        return { gid: String(number), resource_subtype: 'comment_added', text: 'Comment ' + number, created_at: new Date(Date.UTC(2026, 0, number)).toISOString(), created_by: { name: 'Demo' } }
      })
      const system = start
        ? [
          { gid: 'section-1', resource_subtype: 'section_changed', created_at: '2026-02-02T00:00:00.000Z', created_by: { name: 'Section actor' } },
          { gid: 'empty-comment', resource_subtype: 'comment_added', text: '  ', created_by: { name: 'No comment' } },
        ]
        : [
          ...Array.from({ length: 30 }, (_, index) => ({ gid: `noise-${index + 1}`, resource_subtype: 'assigned', text: 'Assignment updated', created_at: new Date(Date.UTC(2025, 11, index + 1)).toISOString(), created_by: { name: 'History actor' } })),
          { gid: 'assignment-1', resource_subtype: 'assigned', text: 'Assigned to Demo', created_at: '2026-01-15T00:00:00.000Z', created_by: { name: 'Assigner' } },
          { gid: 'due-1', resource_subtype: 'due_date_changed', text: 'Changed due date', created_at: '2026-01-31T00:00:00.000Z', created_by: { name: 'Planner' } },
        ]
      return json({ data: [...comments, ...system], next_page: start ? null : { offset: 'next' } })
    }
    if (url.pathname.endsWith('/attachments')) { attachmentCalls++; return json({ data: [], next_page: null }) }
    return json({ data: { ...task('42'), notes: 'Original task notes', completed, parent: { gid: '41', name: 'Parent task' } } })
  })
  const detail = await api.detail('42', '12')
  assert.equal(detail.description, 'Original task notes'); assert.equal(detail.comments.length, 30)
  assert.deepEqual(detail.comments.slice(0, 2).map(comment => comment.id), ['1', '2'])
  assert.equal(detail.section, 'Doing')
  assert.equal(detail.parent!.id, '41')
  assert.equal(detail.customFields[0].name, 'Priority')
  assert.equal(detail.comments.length, 30)
  assert.equal(detail.activities.length, 30)
  assert.deepEqual(detail.activities.slice(-3).map(activity => activity.id), ['assignment-1', 'due-1', 'section-1'])
  assert.equal(detail.activities.at(-1)!.subtype, 'section_changed')
  assert.equal(detail.activities.at(-1)!.author, 'Section actor')
  assert.equal(detail.activities.at(-1)!.text, '')
  assert.equal(detail.activities.at(-1)!.fallback, 'Section Changed')
  assert.equal(detail.activitiesTruncated, true)
  assert.equal(detail.truncated, true)
  assert.equal(storyCalls, 2)
  const mcpDetail = await api.detail('42', '12', { includeAllComments: true, includeImages: false })
  assert.equal(mcpDetail.comments.length, 30)
  assert.deepEqual(mcpDetail.comments.slice(-5).map(comment => comment.id), ['31', '32', '33', '34', '35'])
  assert.equal(mcpDetail.activities.length, 30)
  assert.deepEqual(mcpDetail.activities.slice(-3).map(activity => activity.subtype), ['assigned', 'due_date_changed', 'section_changed'])
  assert.equal(storyCalls, 4)
  assert.equal(attachmentCalls, 1)
  completed = true
  assert.equal((await api.detail('42')).status, 'Completed')
})

test('a comment that only carries attachments is kept and lists them', async () => {
  const api = asanaClient({ token: 'test-only-token' }, async value => {
    const url = new URL(value)
    if (url.pathname.endsWith('/stories')) {
      assert.match(url.searchParams.get('opt_fields')!, /attachments\.view_url/)
      return json({ data: [
        { gid: 'c1', resource_subtype: 'comment_added', text: '', created_at: '2026-11-06T09:05:37.552Z', created_by: { name: 'Johnny' },
          attachments: [{ gid: 'a1', name: 'Attach.py', resource_subtype: 'asana', view_url: 'https://cdn.example/Attach.py' }, { gid: 'a2', name: 'bad', resource_subtype: 'asana', view_url: 'http://x.test/bad' }] },
        { gid: 'c2', resource_subtype: 'comment_added', text: '   ', attachments: [] },
      ], next_page: null })
    }
    if (url.pathname.endsWith('/attachments')) return json({ data: [], next_page: null })
    return json({ data: { ...task('42'), notes: '', completed: false } })
  })
  const detail = await api.detail('42')
  assert.deepEqual(detail.comments.map(item => item.id), ['c1'])
  assert.deepEqual(detail.comments[0].attachments, [{ id: 'a1', name: 'Attach.py', url: 'https://cdn.example/Attach.py', hosted: true }])
})

test('an Asana-hosted attachment downloads as base64; links and oversized files are refused', async () => {
  const api = asanaClient({ token: 'test-only-token' }, async value => {
    const url = new URL(value)
    if (url.hostname === 'cdn.example') return new Response('print(1)', { headers: { 'content-type': 'text/x-python; charset=utf-8' } })
    const gid = url.pathname.split('/').pop()
    if (gid === '1') return json({ data: { gid, name: 'Attach.py', resource_subtype: 'asana', download_url: 'https://cdn.example/Attach.py', size: 8 } })
    if (gid === '2') return json({ data: { gid, name: 'Slides', resource_subtype: 'external', download_url: 'https://cdn.example/x' } })
    return json({ data: { gid, name: 'big.bin', resource_subtype: 'asana', download_url: 'https://cdn.example/big', size: 26 * 1024 * 1024 } })
  })
  assert.deepEqual(await api.attachmentFile('1'), { name: 'Attach.py', mime: 'text/x-python', data: Buffer.from('print(1)').toString('base64') })
  await assert.rejects(api.attachmentFile('2'), /Attachment unavailable/)
  await assert.rejects(api.attachmentFile('3'), /Attachment unavailable/)
})

test('every attachment is listed: images as thumbnails, files and links as openable cards', async () => {
  const api = asanaClient({ token: 'test-only-token' }, async value => {
    const url = new URL(value)
    if (url.pathname.endsWith('/stories')) return json({ data: [], next_page: null })
    if (url.pathname.endsWith('/attachments')) {
      assert.match(url.searchParams.get('opt_fields')!, /view_url/)
      return json({ data: [
        { gid: '1', name: 'shot.png', resource_subtype: 'asana', download_url: 'https://cdn.example/shot.png' },
        { gid: '2', name: 'Pivot slides', resource_subtype: 'external', view_url: 'https://docs.google.com/presentation/d/1', permanent_url: 'https://app.asana.com/p/2' },
        { gid: '3', name: 'Attach.py', resource_subtype: 'asana', download_url: 'https://cdn.example/Attach.py' },
        { gid: '4', name: 'insecure', resource_subtype: 'external', view_url: 'http://example.test/x' },
      ], next_page: null })
    }
    return json({ data: { ...task('42'), notes: '', completed: false } })
  })
  const detail = await api.detail('42')
  assert.deepEqual(detail.images.map(item => item.id), ['1'])
  assert.deepEqual(detail.attachments, [
    { id: '2', name: 'Pivot slides', url: 'https://docs.google.com/presentation/d/1', hosted: false },
    { id: '3', name: 'Attach.py', url: 'https://cdn.example/Attach.py', hosted: true },
  ])
})

test('activity stories with missing text remain activities and a story failure reports both collections', async () => {
  let storyFailure = false
  const api = asanaClient({ token: 'test-only-token' }, async value => {
    const url = new URL(value)
    if (url.pathname.endsWith('/stories')) return storyFailure
      ? new Response('{}', { status: 503 })
      : json({ data: [
        { gid: 'comment-empty', resource_subtype: 'comment_added', text: '   ' },
        { gid: 'event-empty', resource_subtype: 'due_date_changed' },
        { gid: 'invalid-event', text: 'No subtype, so not valid activity' },
      ] })
    return json({ data: { ...task('42'), notes: '', completed: false } })
  })
  const detail = await api.detail('42')
  assert.deepEqual(detail.comments, [])
  assert.equal(detail.activities.length, 1)
  assert.equal(detail.activities[0].id, 'event-empty')
  assert.equal(detail.activities[0].text, '')
  assert.equal(detail.activities[0].fallback, 'Due Date Changed')
  assert.equal(detail.activities[0].author, 'Someone')
  assert.equal(detail.activities[0].at, null)
  storyFailure = true
  const failed = await api.detail('42')
  assert.equal(failed.commentsError, 'Comments could not be loaded. Refresh to retry.')
  assert.equal(failed.activitiesError, 'Activities could not be loaded. Refresh to retry.')
})

test('system activity truncation is separate from shortened notes and comments', async () => {
  const api = asanaClient({ token: 'test-only-token' }, async value => {
    const url = new URL(value)
    if (url.pathname.endsWith('/stories')) return json({ data: [
      { gid: 'comment', resource_subtype: 'comment_added', text: 'Short comment' },
      ...Array.from({ length: 31 }, (_, index) => ({ gid: `event-${index}`, resource_subtype: 'assigned', text: 'Short event' })),
    ] })
    return json({ data: { ...task('42'), notes: 'Short notes', completed: false } })
  })
  const detail = await api.detail('42', null, { includeImages: false })
  assert.equal(detail.comments.length, 1)
  assert.equal(detail.activities.length, 30)
  assert.equal(detail.activitiesTruncated, true)
  assert.equal(detail.commentsTruncated, false)
  assert.equal(detail.truncated, false)
})

test('sidebar details fetch bounded Asana profile photos while MCP details stay image-free', async () => {
  const photoRequests: { url: string; options: RequestInit }[] = []
  let includePhotos = false
  const api = asanaClient({ token: 'private-token' }, async (value, options = {}) => {
    const url = new URL(value)
    if (url.pathname.endsWith('/stories')) {
      assert.equal(url.searchParams.has('opt_fields') && url.searchParams.get('opt_fields')!.includes('created_by.photo.image_36x36'), includePhotos)
      return json({ data: [
        { gid: 'c1', resource_subtype: 'comment_added', text: 'A comment', created_by: { gid: '7', name: 'Alex Lee', photo: { image_36x36: 'https://cdn.asanausercontent.com/alex.png?signature=signed' } } },
        { gid: 'e1', resource_subtype: 'assigned', text: 'Alex Lee assigned this task', created_by: { gid: '7', name: 'Alex Lee', photo: { image_36x36: 'https://cdn.asanausercontent.com/alex.png?signature=signed' } } },
        { gid: 'e2', resource_subtype: 'section_changed', text: 'No image for this author', created_by: { gid: '8', name: 'Jamie', photo: { image_36x36: 'https://attacker.s3.amazonaws.com/photo.png' } } },
        { gid: 'e3', resource_subtype: 'assigned', text: 'Nonstandard port is rejected', created_by: { gid: '9', name: 'Taylor', photo: { image_36x36: 'https://cdn.asanausercontent.com:8443/photo.png' } } },
        { gid: 'e4', resource_subtype: 'assigned', text: 'Redirects are rejected', created_by: { gid: '10', name: 'Pat', photo: { image_36x36: 'https://cdn.asanausercontent.com/redirect.png' } } },
      ] })
    }
    if (url.hostname === 'cdn.asanausercontent.com') {
      photoRequests.push({ url: url.href, options })
      if (url.pathname.endsWith('/redirect.png')) return new Response(null, { status: 302, headers: { location: 'https://evil.test/photo.png' } })
      return new Response(Uint8Array.from([137, 80, 78, 71]), { headers: { 'content-type': 'image/png', 'content-length': '4' } })
    }
    if (url.pathname.endsWith('/attachments')) return json({ data: [], next_page: null })
    return json({ data: { ...task('42'), notes: 'Notes', completed: false } })
  })
  includePhotos = true
  const sidebar = await api.detail('42', null, { includeImages: false, includeAuthorPhotos: true })
  assert.equal(sidebar.comments[0].authorId, '7')
  assert.equal(sidebar.comments[0].authorIdentified, true)
  assert.match(sidebar.comments[0].authorPhoto, /^data:image\/png;base64,/)
  assert.equal(sidebar.activities[0].authorPhoto, sidebar.comments[0].authorPhoto)
  assert.equal(sidebar.activities[1].authorPhoto, '')
  assert.equal(sidebar.activities[3].authorPhoto, '')
  assert.equal(photoRequests.length, 2)
  assert.equal(photoRequests[0].url, 'https://cdn.asanausercontent.com/alex.png?signature=signed')
  assert.equal(photoRequests[0].options.redirect, 'manual')
  assert.equal(photoRequests[0].options.referrerPolicy, 'no-referrer')
  assert.equal(photoRequests[0].options.headers, undefined)
  assert.equal(photoRequests[1].options.redirect, 'manual')

  includePhotos = false
  const mcp = await api.detail('42', null, { includeImages: false, includeAuthorPhotos: false })
  assert.equal(mcp.comments[0].authorPhoto, '')
  assert.equal(mcp.activities[0].authorPhoto, '')
  assert.equal(photoRequests.length, 2)
})

test('a rejected Asana photo story field retries the same feed without photos', async () => {
  let storyRequests = 0
  const api = asanaClient({ token: 'private-token' }, async value => {
    const url = new URL(value)
    if (url.pathname.endsWith('/stories')) {
      storyRequests++
      if (url.searchParams.get('opt_fields')!.includes('created_by.photo')) return new Response('{}', { status: 400 })
      return json({ data: [{ gid: 'comment-1', resource_subtype: 'comment_added', text: 'Still visible', created_by: { name: 'Alex', gid: '7' } }] })
    }
    if (url.pathname.endsWith('/attachments')) return json({ data: [], next_page: null })
    return json({ data: { ...task('42'), notes: '', completed: false } })
  })
  const detail = await api.detail('42', null, { includeImages: false, includeAuthorPhotos: true })
  assert.equal(storyRequests, 2)
  assert.equal(detail.comments[0].text, 'Still visible')
  assert.equal(detail.comments[0].authorPhoto, '')
  assert.equal(detail.commentsError, '')
})

test('sidebar photos cover all displayed authors with bounded parallel work', async () => {
  let active = 0, maximum = 0, photoCalls = 0
  const api = asanaClient({ token: 'private-token' }, async value => {
    const url = new URL(value)
    if (url.pathname.endsWith('/stories')) return json({ data: [
      ...Array.from({ length: 35 }, (_, index) => ({ gid: `comment-${index}`, resource_subtype: 'comment_added', text: 'Comment', created_by: { gid: `commenter-${index}`, name: `Commenter ${index}`, photo: { image_36x36: `https://cdn.asanausercontent.com/${index}.png?sig=abc` } } })),
      ...Array.from({ length: 35 }, (_, index) => ({ gid: `event-${index}`, resource_subtype: 'assigned', text: 'Event', created_by: { gid: `actor-${index}`, name: `Actor ${index}`, photo: { image_36x36: `https://cdn.asanausercontent.com/event-${index}.png?sig=abc` } } })),
    ] })
    if (url.pathname.endsWith('/attachments')) return json({ data: [], next_page: null })
    if (url.hostname === 'cdn.asanausercontent.com') {
      photoCalls++
      active++
      maximum = Math.max(maximum, active)
      await new Promise(resolve => setTimeout(resolve, 1))
      active--
      return new Response(Uint8Array.from([137, 80, 78, 71]), { headers: { 'content-type': 'image/png', 'content-length': '4' } })
    }
    return json({ data: { ...task('42'), notes: '', completed: false } })
  })
  const detail = await api.detail('42', null, { includeImages: false, includeAuthorPhotos: true })
  assert.equal(detail.comments.length, 30)
  assert.equal(detail.activities.length, 30)
  assert.equal(photoCalls, 60)
  assert.ok(maximum <= 6)
  assert.ok(maximum > 1)
})
