import { createHash } from 'node:crypto'
import { isRecord, record } from './json.ts'
import { parseConfig, parseFiles, parseIssues, parseProjects, parseRelationshipSnapshot, relationshipFields, relationshipResourceId } from './schema.ts'
import type { Issue, ResourceId } from './schema.ts'
import { commentFilesUncertain, type CommentFile, type IssueRelationship } from './protocol.ts'
import { buildTransition, transitionPatch, matchesTransition, type TransitionInput, type TransitionPatch, type TransitionTarget } from './transition.ts'
import { buildIssueEdit, editMetadata, readEditFields, type IssueEditInput, type IssueFieldsPatch } from './issue-edit.ts'

export type Fetch = (url: string, init: RequestInit) => Promise<Response>
type Query = Record<string, string | number | boolean | null | undefined>
type RelationshipBody = { issue: { id: number }; type: { name: string } }
type RelationshipRequest = { issueId: string; signal?: AbortSignal }
const writableRelationshipTypes = new Set(['related-to', 'parent-of', 'child-of', 'duplicate-of', 'has-duplicate'])
type Operation =
  | { method: 'GET'; signal?: AbortSignal }
  | { method: 'POST'; body: { text: string; files?: CommentFile[] } | RelationshipBody; uncertain: string; signal?: AbortSignal }
  | { method: 'PATCH'; body: PatchBody; etag: string | null; uncertain: string; signal?: AbortSignal; once?: true }
  | { method: 'DELETE'; uncertain: string; signal?: AbortSignal }
type CommentTarget = { issueId: string; noteId: string }
type PatchBody =
  | { notes: [{ id: number; text: string; view_state: { id: 10 | 50 } }] }
  | TransitionPatch
  | { handler: { id: number } }
  | IssueFieldsPatch
type AssigneeChange = {
  issueId: string
  projectId: string
  previousId: string | null
  targetId: string | null
  signal: AbortSignal
}
type StatusChange = TransitionTarget & { signal: AbortSignal; transition: TransitionInput }
export type Connection = { token: string; url: string }

const mebibyte = 1024 * 1024
function account(value: unknown) {
  const { id, name, real_name } = record(value)
  if (!/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id)) || typeof name !== 'string' || !name.trim()) {
    throw Error('Invalid MantisBT account.')
  }
  return { id: String(id), name, real_name: typeof real_name === 'string' ? real_name : '' }
}

function parseProjectEnum(value: unknown, kind: 'status' | 'resolution') {
  const entries: unknown[] = typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : []
  if (!entries.length) throw Error(`MantisBT did not provide the project ${kind} list.`)
  const options = entries.map(entry => {
    const match = typeof entry === 'string' ? /^\s*([1-9]\d*)\s*:(.+)$/.exec(entry) : null
    const item = match ? { id: match[1], name: match[2] } : record(entry)
    const id = Number(item.id)
    if (!Number.isSafeInteger(id) || id <= 0 || typeof item.name !== 'string' || !item.name.trim()) {
      throw Error(`Invalid MantisBT ${kind} list.`)
    }
    const name = item.name.trim()
    const label = 'label' in item && typeof item.label === 'string' ? item.label.trim() : ''
    return { id, name, label: label || name }
  })
  if (new Set(options.map(item => item.id)).size !== options.length) throw Error(`Inconsistent MantisBT ${kind} list.`)
  return options
}

export const isNotFound = (error: unknown) => error instanceof Error && 'status' in error && error.status === 404
export function normalizeServer(value: unknown) {
  try {
    const url = new URL(String(value).trim().replace(/\/+$/, '').replace(/\/api\/rest(?:\/index\.php)?$/i, ''))
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error()
    return url.href.replace(/\/+$/, '')
  } catch { throw Error('Enter a MantisBT server URL, such as https://mantis.example.com.') }
}
export const issueUrl = (connection: Connection, issue: ResourceId) => `${normalizeServer(connection.url)}/view.php?id=${id(issue)}`

function linkRelationship(config: Connection, relation: NonNullable<ReturnType<typeof relationshipFields>>): IssueRelationship {
  return { ...relation, target: { ...relation.target, url: issueUrl(config, relation.target.id) } }
}

export function issueRelationships(config: Connection, relations: Issue['relationships']): IssueRelationship[] | undefined {
  if (!relations) return undefined
  const complete = relations.flatMap(relation => relationshipFields(relation) ?? [])
  return relations.length && !complete.length ? undefined : complete.map(relation => linkRelationship(config, relation))
}

export function connection(input: unknown): Connection {
  const { token: candidate, url } = record(input)
  const token = typeof candidate === 'string' ? candidate.trim() : ''
  if (!token || token.length > 8192 || /[\x00-\x20\x7f]/.test(token)) throw Error('Enter a valid API token.')
  return { token, url: normalizeServer(url) }
}
export function client(saved: { token?: unknown; url?: unknown }, fetcher: Fetch = fetch) {
  const config = connection(saved), base = config.url + '/api/rest'
  let bearer = false
  async function request(resource: string, query: Query, operation: Operation = { method: 'GET' }) {
    const url = new URL(base + resource)
    if (!resource.startsWith('/') || /[\\?#]/.test(resource) || url.origin !== new URL(base).origin || !url.pathname.startsWith(new URL(base).pathname + '/')) throw Error('Invalid MantisBT API path.')
    for (const [key, value] of Object.entries(query)) if (value !== null && value !== undefined) url.searchParams.set(key, String(value))
    const { method } = operation
    const body = 'body' in operation ? JSON.stringify(operation.body) : undefined
    async function send() {
      const cancellation = 'signal' in operation ? operation.signal : undefined
      cancellation?.throwIfAborted()
      const deadline = AbortSignal.timeout(12000)
      const signal = cancellation ? AbortSignal.any([cancellation, deadline]) : deadline
      const headers = { Accept: 'application/json', Authorization: bearer ? `Bearer ${config.token}` : config.token,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(operation.method === 'PATCH' && operation.etag ? { 'If-Match': operation.etag } : {}) }
      try {
        return await fetcher(url.href, { method, body,
          redirect: 'manual', signal, headers })
      } catch {
        throw Error('uncertain' in operation ? operation.uncertain : 'Could not reach the API. Check the server address, network and TLS certificate.')
      }
    }
    let response = await send()
    if (!bearer && (response.status === 401 || (method === 'GET' && response.status === 403)) &&
        !(operation.method === 'PATCH' && (operation.once || 'status' in operation.body))) {
      await response.body?.cancel()
      bearer = true
      response = await send()
    }
    if (!response.ok) {
      if (operation.method === 'POST' && 'files' in operation.body && operation.body.files?.length) {
        if (response.status === 413) {
          await response.body?.cancel()
          throw Error('The server rejected the comment because the upload is too large.')
        }
        if ([400, 422].includes(response.status)) {
          const error = await readJson(response, 1 / 16).catch(() => null)
          const message = typeof error?.code === 'number' && typeof error.message === 'string'
            ? error.message.replaceAll(config.token, '[redacted]').trim().slice(0, 300)
            : ''
          // MantisBT 2.18 attaches files in order before creating the note.
          throw Error(commentFilesUncertain + (message || `API request failed (${response.status}).`))
        }
      }
      await response.body?.cancel()
      if (response.status === 404) throw Object.assign(Error(method === 'DELETE' ? 'Issue or comment not found.' : 'Issue or project not found.'), { status: 404 })
      if ([401, 403].includes(response.status)) throw Object.assign(Error('API token rejected or access denied. Check the token and account permissions.'), { unauthorized: true })
      if (response.status === 429) throw Error('API rate limit reached. Wait before refreshing.')
      if (response.status === 412 && method === 'PATCH') throw Error('The issue changed. Read it before trying again.')
      if (response.status >= 300 && response.status < 400) throw Error('The API redirected the request. Enter the final server URL; tokens are never forwarded to redirects.')
      if (operation.method === 'PATCH' && (operation.once || 'status' in operation.body)) throw Error(operation.uncertain)
      if ('uncertain' in operation && response.status >= 500) throw Error(operation.uncertain)
      throw Error(`API request failed (${response.status}).`)
    }
    return response
  }
  async function issueSnapshot(issueId: string) {
    const response = await request(`/issues/${id(issueId)}`, {})
    const issue = parseIssues(await readJson(response, 4)).issues?.find(item => String(item.id) === issueId)
    if (!issue) throw Error('Could not read the MantisBT issue.')
    return { issue, etag: response.headers.get('etag') }
  }
  async function projectSetting(projectId: string, option: string, signal?: AbortSignal) {
    const settings = await request('/config', { option, project_id: projectId }, { method: 'GET', signal })
    return parseConfig(await readJson(settings, 4)).configs?.find(item => item.option === option)?.value
  }
  async function statusSnapshot(issueId: string) {
    const { issue, etag } = await issueSnapshot(issueId)
    if (!issue.status?.id) throw Error('Could not read the current MantisBT status.')
    const projectId = String(issue.project.id)
    const statuses = parseProjectEnum(await projectSetting(projectId, 'status_enum_string'), 'status')
    const statusId = issue.status.id
    const current = statuses.find(status => status.id === statusId)
    if (!current) throw Error('Inconsistent MantisBT status list.')
    const preview = { issue_id: issueId, project_id: projectId, title: issue.summary ?? '', current, statuses }
    return { preview, etag, issue }
  }
  async function currentAccount(signal?: AbortSignal) {
    return account(await readJson(await request('/users/me', {}, { method: 'GET', signal }), 4))
  }
  async function projectUsers(projectId: string, access: number, me: Awaited<ReturnType<typeof currentAccount>>, signal?: AbortSignal) {
    const { projectUsersRequest, projectUsersResponse } = await import('../mcp/soap.ts')
    const endpoint = config.url + '/api/soap/mantisconnect.php'
    signal?.throwIfAborted()
    const deadline = AbortSignal.timeout(12000)
    const response = await fetcher(endpoint, {
      method: 'POST', redirect: 'manual', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${endpoint}/mc_project_get_users"` },
      body: projectUsersRequest({ username: me.name, token: config.token, projectId, access }),
    }).catch(() => { throw Error('Could not reach the MantisBT SOAP API.') })
    if (!response.ok) {
      await response.body?.cancel()
      throw Error(`MantisBT SOAP project user lookup failed (${response.status}).`)
    }
    return projectUsersResponse(await readText(response, 12))
  }
  async function assigneeSnapshot(issueId: string, snapshot?: Awaited<ReturnType<typeof issueSnapshot>>) {
    const { issue, etag } = snapshot ?? await issueSnapshot(issueId)
    const projectId = String(issue.project.id)
    const access = Number(await projectSetting(projectId, 'handle_bug_threshold'))
    if (!Number.isSafeInteger(access) || access < 1) throw Error('MantisBT did not provide a valid assignment threshold.')
    const me = await currentAccount()
    const users = await projectUsers(projectId, access, me)
    const current = issue.handler?.id ? account(issue.handler) : null
    return { projectId, title: issue.summary ?? '', current, users, etag, me }
  }
  async function editIssueSnapshot(issueId: string, signal?: AbortSignal) {
    if (!/^[1-9]\d*$/.test(issueId) || !Number.isSafeInteger(Number(issueId))) throw Error('Invalid MantisBT issue ID.')
    const response = await request(`/issues/${id(issueId)}`, {}, { method: 'GET', signal })
    const { issues } = await readJson(response, 4)
    const raw = Array.isArray(issues) ? issues.find(item => String(record(item).id) === issueId) : undefined
    const issue = record(raw)
    const projectId = String(record(issue.project).id)
    const statusId = Number(record(issue.status).id)
    if (!/^[1-9]\d*$/.test(projectId) || !Number.isSafeInteger(Number(projectId)) ||
        !Number.isSafeInteger(statusId) || statusId <= 0 || typeof issue.summary !== 'string') {
      throw Error('Could not read the current MantisBT issue.')
    }
    return { issue, projectId, statusId, title: issue.summary, etag: response.headers.get('etag') }
  }
  async function issueEditContext({ issueId, fields }: IssueEditInput, signal?: AbortSignal) {
    const input = readEditFields(fields)
    const snapshot = await editIssueSnapshot(issueId, signal)
    const { issue, projectId, title, etag } = snapshot
    if (!etag || etag === '*') throw Error('MantisBT did not provide an issue ETag. No changes were sent.')
    const metadata = editMetadata(input, issue)
    const [project, settings, reporters] = await Promise.all([
      metadata.project ? request(`/projects/${id(projectId)}`, {}, { method: 'GET', signal }).then(async response => {
        const data = await readJson(response, 12)
        const project = record(Array.isArray(data.projects) ? data.projects.find(item => String(record(item).id) === projectId) : data.project)
        if (String(project.id) !== projectId) throw Error('Could not read the MantisBT issue project.')
        return project
      }) : {},
      Promise.all(metadata.settings.map(async option => [option, await projectSetting(projectId, option, signal)] satisfies [string, unknown])),
      metadata.reporters ? currentAccount(signal).then(me => projectUsers(projectId, 0, me, signal)) : [],
    ])
    const plan = buildIssueEdit(input, issue, { project, settings: new Map(settings), reporters })
    const revision = createHash('sha256')
      .update(JSON.stringify([config.url, issueId, etag, issue, plan.patch, plan.changes])).digest('hex')
    return { snapshot, etag, plan, preview: { issue_id: issueId, title, revision, changes: plan.changes } }
  }
  async function transitionContext({ issueId, projectId, statusId, previousStatusId }: TransitionTarget) {
    const snapshot = await statusSnapshot(issueId)
    const { preview, etag, issue } = snapshot
    if (preview.project_id !== projectId || preview.current.id !== previousStatusId ||
        !preview.statuses.some(status => status.id === statusId)) {
      throw Error('The project or status changed. Review the issue again.')
    }
    if (statusId === previousStatusId) throw Error('The issue already has this status.')
    async function threshold(option: string) {
      const raw = await projectSetting(projectId, option)
      const value = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN
      if (!Number.isSafeInteger(value) || value < 1) throw Error(`Invalid MantisBT threshold for ${option}.`)
      return value
    }
    const [project, resolved, closed, { users, me }] = await Promise.all([
      request('/projects/' + id(projectId), {}).then(response => readJson(response, 12)),
      threshold('bug_resolved_status_threshold'), threshold('bug_closed_status_threshold'),
      assigneeSnapshot(issueId, snapshot),
    ])
    const context = { issue, etag, statusId, project, resolved, closed, users, me }
    if (statusId < resolved) return { ...context, resolution: null }
    const fixed = await threshold('bug_resolution_fixed_threshold')
    if (statusId >= closed && (issue.resolution?.id ?? 0) >= fixed) return { ...context, resolution: null }
    const options = parseProjectEnum(await projectSetting(projectId, 'resolution_enum_string'), 'resolution')
    return { ...context, resolution: { fixed, options } }
  }
  return {
    async previewIssueEdit(input: IssueEditInput) {
      return (await issueEditContext(input)).preview
    },
    async updateIssueFields(input: IssueEditInput & { revision: string; signal: AbortSignal }): Promise<{ issue_id: string; status: 'updated'; fields: string[] }> {
      const { issueId, revision, signal } = input
      signal.throwIfAborted()
      if (!/^[a-f0-9]{64}$/.test(revision)) throw Error('Invalid MantisBT issue edit revision. Review the issue again.')
      const { snapshot, etag, plan, preview } = await issueEditContext(input, signal)
      if (revision !== preview.revision) throw Error('The issue or edit changed. Review the issue again.')
      if (!plan.changes.length) throw Error('The MantisBT issue already has these values.')
      const uncertain = 'Could not verify the issue edit. Some fields may have changed. Read the issue before trying again.'
      const response = await request(`/issues/${id(issueId)}`, {}, {
        method: 'PATCH', body: plan.patch, etag, signal, once: true, uncertain,
      })
      const updated = await Promise.resolve(response.body?.cancel())
        .then(() => editIssueSnapshot(issueId, signal)).catch(() => undefined)
      if (!updated || updated.projectId !== snapshot.projectId || updated.statusId !== snapshot.statusId ||
          String(record(updated.issue.handler).id ?? 0) !== String(record(snapshot.issue.handler).id ?? 0) ||
          (!Object.hasOwn(plan.patch, 'due_date') && updated.issue.due_date !== snapshot.issue.due_date) ||
          !plan.matches(updated.issue)) throw Error(uncertain)
      return { issue_id: issueId, status: 'updated', fields: plan.changes.map(change => change.field) }
    },
    issueAssignees: assigneeSnapshot,
    async updateAssignee({ issueId, projectId, previousId, targetId, signal }: AssigneeChange) {
      signal.throwIfAborted()
      const snapshot = await assigneeSnapshot(issueId)
      if (snapshot.projectId !== projectId || (snapshot.current?.id ?? null) !== previousId ||
          (targetId !== null && !snapshot.users.some(user => user.id === targetId))) {
        throw Error('The project or assignee changed. Review the issue again.')
      }
      if (targetId === previousId) throw Error('The issue already has this assignment.')
      const uncertain = 'Could not verify the assignment. Read the issue before trying again.'
      const response = await request(`/issues/${id(issueId)}`, {}, {
        method: 'PATCH', body: { handler: { id: targetId === null ? 0 : Number(targetId) } },
        etag: snapshot.etag, signal, uncertain,
      })
      const updated = parseIssues(await readJson(response, 4).catch(() => null)).issues?.find(item => String(item.id) === issueId)
      if (!updated || (updated.handler?.id ? String(updated.handler.id) : null) !== targetId) throw Error(uncertain)
      return { issue_id: issueId, assignee_id: targetId, status: 'updated' }
    },
    async issueStatuses(issueId: string) {
      return (await statusSnapshot(issueId)).preview
    },
    async transitionForm(target: TransitionTarget) {
      return buildTransition(await transitionContext(target))
    },
    async updateIssueStatus(change: StatusChange) {
      const { issueId, statusId, signal, transition } = change
      signal.throwIfAborted()
      const ctx = await transitionContext(change)
      const body = transitionPatch(ctx, transition)
      const uncertain = 'Could not verify the status change. Some fields may have changed. Read the issue before trying again.'
      const response = await request(`/issues/${id(issueId)}`, {}, {
        method: 'PATCH', body, etag: ctx.etag, signal, uncertain,
      })
      const updated = parseIssues(await readJson(response, 4).catch(() => null)).issues?.find(item => String(item.id) === issueId)
      if (!updated || !matchesTransition(ctx.issue, updated, body)) throw Error(uncertain)
      return { issue_id: issueId, status_id: statusId, status: 'updated' }
    },
    read: async (resource: string, query: Query = {}) => {
      // MantisBT returns the entire accessible project tree with metadata in one response.
      const isIssueFile = /^\/issues\/\d+\/files\/\d+$/.test(resource)
      return readJson(await request(resource, query), resource === '/projects' ? 32 : isIssueFile ? 12 : 4)
    },
    async addIssueRelationship({ issueId, targetIssueId, type, signal }: RelationshipRequest & { targetIssueId: string; type: string }): Promise<{ relationship: IssueRelationship }> {
      const sourceId = relationshipResourceId(issueId), targetId = relationshipResourceId(targetIssueId)
      if (!sourceId || !targetId) throw Error('Invalid MantisBT issue ID.')
      if (sourceId === targetId) throw Error('An issue cannot have a relationship to itself.')
      if (!writableRelationshipTypes.has(type)) throw Error('Invalid MantisBT relationship type.')

      const resource = `/issues/${sourceId}`
      const { issues } = await readJson(await request(resource, {}, { method: 'GET', signal }), 4)
      const original = Array.isArray(issues) ? issues.find(item => String(record(item).id) === sourceId) : undefined
      const relations = parseRelationshipSnapshot(original, sourceId)
      if (!relations) throw Error('Could not read the current MantisBT relationships. Read the issue before trying again.')
      if (relations.some(relation => relation.target.id === targetId)) throw Error('A relationship to this issue already exists.')

      const uncertain = 'The relationship addition could not be confirmed. Read the issue before trying again.'
      const response = await request(`${resource}/relationships`, {}, {
        method: 'POST', body: { issue: { id: Number(targetId) }, type: { name: type } }, signal, uncertain,
      })
      const body = await readJson(response, 4).catch(() => null)
      const updated = parseRelationshipSnapshot(body?.issue, sourceId)
      const relation = updated?.find(item => item.target.id === targetId && item.type === type)
      if (response.status !== 201 || !relation) throw Error(uncertain)
      return { relationship: linkRelationship(config, relation) }
    },
    async deleteIssueRelationship({ issueId, relationshipId, signal }: RelationshipRequest & { relationshipId: string }): Promise<{ deleted: true }> {
      const sourceId = relationshipResourceId(issueId), relationId = relationshipResourceId(relationshipId)
      if (!sourceId || !relationId) throw Error('Invalid MantisBT issue or relationship ID.')
      const uncertain = 'The relationship deletion could not be confirmed. Read the issue before trying again.'
      const response = await request(`/issues/${sourceId}/relationships/${relationId}`, {}, { method: 'DELETE', signal, uncertain })
      const body = await readJson(response, 4).catch(() => null)
      const updated = parseRelationshipSnapshot(body?.issue, sourceId)
      if (response.status !== 200 || !updated || updated.some(item => item.id === relationId)) throw Error(uncertain)
      return { deleted: true }
    },
    async addIssueComment(issueId: ResourceId, text: string, files?: CommentFile[]): Promise<CommentResult> {
      const uncertain = 'The comment may have been posted. Read the issue before trying again.'
      const response = await request(`/issues/${id(issueId)}/notes`, {}, { method: 'POST',
        body: { text, ...(files?.length ? { files } : {}) }, uncertain })
      if (response.status === 201) {
        const body = await readJson(response, 4).catch(() => null)
        const noteId = record(body?.note).id
        return { status: 'posted', note_id: (typeof noteId === 'string' || typeof noteId === 'number') && /^[1-9]\d*$/.test(String(noteId)) ? String(noteId) : null }
      }
      await response.body?.cancel()
      if (response.status === 202) return { status: 'pending_moderation' }
      throw Error(uncertain)
    },
    async editIssueComment({ issueId, noteId, text }: CommentTarget & { text: string }): Promise<{ status: 'updated' }> {
      const resource = `/issues/${id(issueId)}`
      const original = await request(resource, {})
      const issue = parseIssues(await readJson(original, 4)).issues?.find(item => String(item.id) === issueId)
      const note = issue?.notes?.find(item => String(item.id) === noteId)
      if (!note) throw Error('Comment not found on this issue.')
      if (note.text === text) return { status: 'updated' }

      // Older MantisBT releases reset the note's visibility when view_state is omitted.
      const visibility = Number(note.view_state?.id)
      if (visibility !== 10 && visibility !== 50) throw Error('Could not determine the comment visibility safely.')
      const uncertain = 'The comment update could not be confirmed. Read the issue before trying again.'
      const response = await request(resource, {}, {
        method: 'PATCH', etag: original.headers.get('etag'), uncertain,
        body: { notes: [{ id: Number(noteId), text, view_state: { id: visibility } }] },
      })
      const updated = parseIssues(await readJson(response, 4).catch(() => null)).issues?.find(item => String(item.id) === issueId)
      if (!updated?.notes?.some(item => String(item.id) === noteId && item.text === text)) throw Error(uncertain)
      return { status: 'updated' }
    },
    async deleteIssueComment({ issueId, noteId, signal }: CommentTarget & { signal?: AbortSignal }): Promise<{ status: 'deleted' }> {
      const uncertain = 'The comment deletion could not be confirmed. Read the issue before trying again.'
      const response = await request(`/issues/${id(issueId)}/notes/${id(noteId)}`, {}, { method: 'DELETE', uncertain, signal })
      if (response.status === 204) return { status: 'deleted' }
      const body = await readJson(response, 4).catch(() => null)
      const issue = parseIssues({ issues: [body?.issue] }).issues?.[0]
      if (response.status !== 200 || String(issue?.id) !== issueId || issue?.notes?.some(item => String(item.id) === noteId)) throw Error(uncertain)
      return { status: 'deleted' }
    },
  }
}

type CommentResult = { status: 'posted'; note_id: string | null } | { status: 'pending_moderation' }

async function readText(response: Response, limitMiB: number) {
  const reader = response.body?.getReader()
  if (!reader) throw Error('The MantisBT API returned an empty response.')
  const decoder = new TextDecoder()
  let raw = '', size = 0
  while (true) {
    const part = await reader.read().catch(() => {
      throw Error('Could not finish reading the MantisBT API response. Check the network and try again.')
    })
    if (part.done) break
    size += part.value.byteLength
    if (size > limitMiB * mebibyte) {
      void reader.cancel().catch(() => {})
      throw Error(`The MantisBT API response exceeded ${limitMiB} MiB.`)
    }
    raw += decoder.decode(part.value, { stream: true })
  }
  raw += decoder.decode()
  if (!raw.trim()) throw Error('The MantisBT API returned an empty response.')
  return raw
}

async function readJson(response: Response, limitMiB: number) {
  const raw = await readText(response, limitMiB)
  let body: unknown
  try { body = JSON.parse(raw) }
  catch {
    if (/^\s*</.test(raw)) throw Error('The MantisBT API returned HTML. Check the server URL and any proxy or sign-in page in front of the API.')
    throw Error('The server did not return valid API JSON.')
  }
  if (!isRecord(body)) throw Error('The MantisBT API returned an unexpected JSON response.')
  return body
}

async function mantisRequest<T>(connection: Connection, path: string, parse: (body: unknown) => T, request: Fetch) {
  const [resource, query = ''] = path.split('?')
  return parse(await client(connection, request).read(resource, Object.fromEntries(new URLSearchParams(query))))
}

// Raw, read-only REST endpoints. Preserve API envelopes, values and pagination.
// Callers choose filters; no Tasks UI policy, caches or credential storage here.

const id = (value: unknown) => encodeURIComponent(String(value));
const query = (options: Query) => Object.entries(options).filter(([, value]) => value != null)
  .map(([key, value]) => `${id(key)}=${id(value)}`).join('&');

export const listProjects = (connection: Connection, request: Fetch = fetch) =>
  mantisRequest(connection, '/projects', parseProjects, request);
export const getProject = (connection: Connection, project: ResourceId, request: Fetch = fetch) =>
  mantisRequest(connection, `/projects/${id(project)}`, parseProjects, request);
export const getConfig = (connection: Connection, option: string, project: ResourceId, request: Fetch = fetch) =>
  mantisRequest(connection, `/config?${query({ option, project_id: project })}`, parseConfig, request);
export const getIssue = (connection: Connection, issue: ResourceId, request: Fetch = fetch) =>
  mantisRequest(connection, `/issues/${id(issue)}`, parseIssues, request);
export const getIssueFile = (connection: Connection, issue: ResourceId, file: ResourceId, request: Fetch = fetch) =>
  mantisRequest(connection, `/issues/${id(issue)}/files/${id(file)}`, parseFiles, request);
