import { isRecord, record } from './json.ts'
import { parseConfig, parseFiles, parseIssues, parseProjects } from './schema.ts'
import type { ResourceId } from './schema.ts'

export type Fetch = (url: string, init: RequestInit) => Promise<Response>
type Query = Record<string, string | number | boolean | null | undefined>
export type Connection = { token: string; url: string }

const mebibyte = 1024 * 1024
export const isNotFound = (error: unknown) => error instanceof Error && 'status' in error && error.status === 404
export function normalizeServer(value: unknown) {
  try {
    const url = new URL(String(value).trim().replace(/\/+$/, '').replace(/\/api\/rest(?:\/index\.php)?$/i, ''))
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error()
    return url.href.replace(/\/+$/, '')
  } catch { throw Error('Enter a MantisBT server URL, such as https://mantis.example.com.') }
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
  const uncertainWrite = 'The comment may have been posted. Read the issue before trying again.'
  async function request(resource: string, query: Query, body?: { text: string }) {
    const url = new URL(base + resource)
    if (!resource.startsWith('/') || /[\\?#]/.test(resource) || url.origin !== new URL(base).origin || !url.pathname.startsWith(new URL(base).pathname + '/')) throw Error('Invalid MantisBT API path.')
    for (const [key, value] of Object.entries(query)) if (value !== null && value !== undefined) url.searchParams.set(key, String(value))
    async function send() {
      const headers = { Accept: 'application/json', Authorization: bearer ? `Bearer ${config.token}` : config.token,
        ...(body ? { 'Content-Type': 'application/json' } : {}) }
      try {
        return await fetcher(url.href, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
          redirect: 'manual', signal: AbortSignal.timeout(12000), headers })
      } catch {
        throw Error(body ? uncertainWrite : 'Could not reach the API. Check the server address, network and TLS certificate.')
      }
    }
    let response = await send()
    if (!bearer && (response.status === 401 || (!body && response.status === 403))) {
      await response.body?.cancel()
      bearer = true
      response = await send()
    }
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 404) throw Object.assign(Error('Issue or project not found.'), { status: 404 })
      if ([401, 403].includes(response.status)) throw Object.assign(Error('API token rejected or access denied. Check the token and account permissions.'), { unauthorized: true })
      if (response.status === 429) throw Error('API rate limit reached. Wait before refreshing.')
      if (response.status >= 300 && response.status < 400) throw Error('The API redirected the request. Enter the final server URL; tokens are never forwarded to redirects.')
      if (body && response.status >= 500) throw Error(uncertainWrite)
      throw Error(`API request failed (${response.status}).`)
    }
    return response
  }
  return {
    read: async (resource: string, query: Query = {}) => {
      // MantisBT returns the entire accessible project tree with metadata in one response.
      const isIssueFile = /^\/issues\/\d+\/files\/\d+$/.test(resource)
      return readJson(await request(resource, query), resource === '/projects' ? 32 : isIssueFile ? 12 : 4)
    },
    async addIssueComment(issueId: ResourceId, text: string): Promise<CommentResult> {
      const response = await request(`/issues/${id(issueId)}/notes`, {}, { text })
      if (response.status === 201) {
        const body = await readJson(response, 4).catch(() => null)
        const noteId = record(body?.note).id
        return { status: 'posted', note_id: (typeof noteId === 'string' || typeof noteId === 'number') && /^[1-9]\d*$/.test(String(noteId)) ? String(noteId) : null }
      }
      await response.body?.cancel()
      if (response.status === 202) return { status: 'pending_moderation' }
      throw Error(uncertainWrite)
    },
  }
}

type CommentResult = { status: 'posted'; note_id: string | null } | { status: 'pending_moderation' }

async function readJson(response: Response, limitMiB: number) {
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
export const listIssues = (connection: Connection, options: Query = {}, request: Fetch = fetch) => {
  const params = query(options);
  return mantisRequest(connection, `/issues${params ? `?${params}` : ''}`, parseIssues, request);
};
export const getIssue = (connection: Connection, issue: ResourceId, request: Fetch = fetch) =>
  mantisRequest(connection, `/issues/${id(issue)}`, parseIssues, request);
export const getIssueFile = (connection: Connection, issue: ResourceId, file: ResourceId, request: Fetch = fetch) =>
  mantisRequest(connection, `/issues/${id(issue)}/files/${id(file)}`, parseFiles, request);
