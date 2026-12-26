import { isRecord, record } from './json.ts'
import { listOf, parseAttachment, parseProject, parseProjectDetail, parseStory, parseTask, parseUser, recordOf } from './schema.ts'

export type Fetch = (url: string, init: RequestInit) => Promise<Response>
type Query = Record<string, string | number | boolean | null | undefined>
export type Connection = { token: string; url: string }
export type ResourceId = string | number

const origin = 'https://app.asana.com'
const apiPath = '/api/1.0'

function apiUrl(resource: string) {
  const url = new URL(origin + apiPath + resource)
  if (url.origin !== origin || !url.pathname.startsWith(apiPath + '/')) throw Error('Invalid Asana API path.')
  return url
}

export const isNotFound = (error: unknown) => error instanceof Error && 'status' in error && error.status === 404

export function connection(input: unknown): Connection {
  const { token: candidate } = record(input)
  const token = typeof candidate === 'string' ? candidate.trim() : ''
  if (!token || token.length > 8192 || /[\x00-\x20\x7f]/.test(token)) throw Error('Enter a valid API token.')
  return { token, url: origin }
}
type TaskFields = { notes?: string; assignee?: string | null; due_on?: string | null }
export type TaskWrite =
  | { method: 'add_comment'; input: { task_gid: string; text: string } }
  | { method: 'create_subtask'; input: TaskFields & { task_gid: string; name: string } }
  | { method: 'update_task'; input: TaskFields & { task_gid: string; name?: string } }

const routes = {
  add_comment: { method: 'POST', suffix: '/stories' },
  create_subtask: { method: 'POST', suffix: '/subtasks' },
  update_task: { method: 'PUT', suffix: '' },
}

export function client(saved: { token?: unknown }, fetcher: Fetch = fetch) {
  const { token } = connection(saved)
  async function send(resource: string, query: Query, write?: { method: string; data: object } | { method: 'DELETE' }) {
    const url = apiUrl(resource)
    for (const [key, value] of Object.entries(query)) if (value !== null && value !== undefined) url.searchParams.set(key, String(value))
    const hasBody = write && 'data' in write
    let response
    try {
      response = await fetcher(url.href, {
        method: write?.method ?? 'GET', redirect: 'manual', signal: AbortSignal.timeout(12000),
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...(hasBody && { 'Content-Type': 'application/json' }) },
        body: hasBody ? JSON.stringify({ data: write.data }) : undefined,
      })
    } catch {
      if (write) throw Error('Asana write outcome unknown. Check the task before retrying.')
      throw Error('Could not reach Asana. Check the network and TLS certificate.')
    }
    if (!response.ok) {
      await response.body?.cancel()
      if ([401, 403].includes(response.status)) throw Object.assign(Error('Asana rejected the token or denied access. Replace the token in Settings.'), { unauthorized: response.status === 401 })
      if (response.status === 404) throw Object.assign(Error('Item not found.'), { status: 404 })
      if (response.status === 429) throw Error('Asana rate limit reached. Wait before refreshing.')
      if (response.status >= 300 && response.status < 400) throw Error('Asana redirected the request. Tokens are never forwarded to redirects.')
      throw Error(`Asana API request failed (${response.status}).`)
    }
    const reader = response.body?.getReader(), decoder = new TextDecoder()
    let raw = '', size = 0
    try {
      if (!reader) throw Error()
      while (true) {
        const part = await reader.read()
        if (part.done) break
        size += part.value.byteLength
        if (size > 4 * 1024 * 1024) throw Error()
        raw += decoder.decode(part.value, { stream: true })
      }
      raw += decoder.decode()
      const body = JSON.parse(raw)
      if (!isRecord(body)) throw Error()
      return body
    } catch { await reader?.cancel().catch(() => {}); throw Error('Asana did not return valid API JSON, or the response was too large.') }
  }
  return {
    read: (resource: string, query: Query = {}) => send(resource, query),
    async remove(kind: 'task' | 'comment', gid: string) {
      const collection = kind === 'task' ? 'tasks' : 'stories'
      await send(`/${collection}/${id(gid)}`, {}, { method: 'DELETE' })
      return { deleted: true, gid }
    },
    async write(request: TaskWrite) {
      const { task_gid, ...data } = request.input
      const { method, suffix } = routes[request.method]
      const body = await send(`/tasks/${id(task_gid)}${suffix}`, { opt_fields: 'gid' }, { method, data })
      const { gid } = record(body.data)
      if (typeof gid !== 'string' || !gid) throw Error('Missing Asana result ID. Verify the task before retrying.')
      return { gid }
    },
  }
}

// Raw, read-only REST endpoints. Preserve API envelopes, values and pagination.
// Callers choose fields and filters; no Tasks UI policy or credential storage here.

const id = (value: unknown) => encodeURIComponent(String(value));
const query = (options: Query) => Object.entries(options).filter(([, value]) => value != null)
  .map(([key, value]) => `${id(key)}=${key === 'opt_fields' ? id(value).replace(/%2C/gi, ',') : id(value)}`).join('&');
async function asanaRequest<T>(token: string, resource: string, parse: (body: unknown) => T, request: Fetch, options: Query) {
  const params = query(options)
  const url = apiUrl(params ? resource + '?' + params : resource)
  return parse(await client({ token }, request).read(url.pathname.slice(apiPath.length), Object.fromEntries(url.searchParams)))
}

export const getUser = (token: string, user: ResourceId = 'me', options: Query = {}, request: Fetch = fetch) =>
  asanaRequest(token, `/users/${id(user)}`, recordOf(parseUser), request, options);
export const getProject = (token: string, project: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest(token, `/projects/${id(project)}`, recordOf(parseProjectDetail), request, options);
export const searchWorkspaceProjects = (token: string, workspace: ResourceId, text: string, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest(token, `/workspaces/${id(workspace)}/typeahead`, listOf(parseProject), request, { resource_type: 'project', ...options, query: text });
export const listProjectTasks = (token: string, project: ResourceId | undefined, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest(token, `/projects/${id(project)}/tasks`, listOf(parseTask), request, options);
export const listProjects = (token: string, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest(token, '/projects', listOf(parseProject), request, options);
export const listTasks = (token: string, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest(token, '/tasks', listOf(parseTask), request, options);
export const listSubtasks = (token: string, parent: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest(token, `/tasks/${id(parent)}/subtasks`, listOf(parseTask), request, options);
export const getTask = (token: string, task: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest(token, `/tasks/${id(task)}`, recordOf(parseTask), request, options);
export const listStories = (token: string, task: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest(token, `/tasks/${id(task)}/stories`, listOf(parseStory), request, options);
export const listAttachments = (token: string, task: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest(token, '/attachments', listOf(parseAttachment), request, { ...options, parent: task });
export const getAttachment = (token: string, attachment: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest(token, `/attachments/${id(attachment)}`, recordOf(parseAttachment), request, options);
