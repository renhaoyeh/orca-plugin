type Named = { id: ResourceId; name: string; real_name?: string }
type Status = { id?: number; name?: string; label?: string; color?: string }
export type CustomField = {
  id?: ResourceId; name?: string; type?: string | { name?: string }
  value?: unknown; possible_values?: string | string[]
  field?: { id?: ResourceId; name?: string; possible_values?: string | string[] }
}
export type Project = Named & { subProjects?: Project[]; subprojects?: Project[]; custom_fields?: CustomField[] }
export type Attachment = { id: ResourceId; filename: string; size?: number | string; content_type?: string; content?: unknown; created_at?: string; date_submitted?: string; reporter?: Named; user_id?: ResourceId }
type Note = { id: ResourceId; text?: string; created_at?: string; attachments?: Attachment[]; reporter?: Named }
export type Issue = {
  id: ResourceId; summary?: string; project: Named; due_date?: string; handler?: Named; reporter?: Named
  status?: Status; priority?: Status; severity?: Status; resolution?: Status; reproducibility?: Status; view_state?: Status
  category?: { name: string }; created_at?: string; updated_at?: string; description?: string
  steps_to_reproduce?: string; additional_information?: string; notes?: Note[]; attachments?: Attachment[]
  tags?: { name: string }[]; custom_fields?: CustomField[]
  relationships?: { type?: { name: string }; issue: { id: ResourceId; summary?: string } }[]
}
type ProjectsResponse = { projects?: Project[]; project?: Project }
type IssuesResponse = { issues?: Issue[] }

export type Fetch = (url: string, init: RequestInit) => Promise<Response>
type Query = Record<string, string | number | boolean | null | undefined>
export type Connection = { token: string; url: string }
export type ResourceId = string | number

const text = (value: unknown) => typeof value === 'string' ? value : ''
const mebibyte = 1024 * 1024
export function normalizeServer(value: unknown) {
  try {
    const url = new URL(String(value).trim().replace(/\/+$/, '').replace(/\/api\/rest(?:\/index\.php)?$/i, ''))
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error()
    return url.href.replace(/\/+$/, '')
  } catch { throw Error('Enter a MantisBT server URL, such as https://mantis.example.com.') }
}
export function connection(_kind: string, input: { token?: unknown; url?: unknown } | null | undefined): Connection {
  const token = text(input?.token).trim()
  if (!token || token.length > 8192 || /[\x00-\x20\x7f]/.test(token)) throw Error('Enter a valid API token.')
  return { token, url: normalizeServer(input!.url) }
}
export function client(_kind: string, saved: { token?: unknown; url?: unknown }, fetcher: Fetch = fetch) {
  const config = connection('mantisbt', saved), base = config.url + '/api/rest'
  let bearer = false
  async function get<T = Record<string, unknown>>(resource: string, query: Query = {}) {
    const url = new URL(base + resource)
    if (!resource.startsWith('/') || /[\\?#]/.test(resource) || url.origin !== new URL(base).origin || !url.pathname.startsWith(new URL(base).pathname + '/')) throw Error('Invalid MantisBT API path.')
    // MantisBT returns the entire accessible project tree with project metadata in one response.
    const isIssueFile = /^\/issues\/\d+\/files\/\d+$/.test(resource)
    const limitMiB = resource === '/projects' ? 32 : isIssueFile ? 12 : 4
    for (const [key, value] of Object.entries(query)) if (value !== null && value !== undefined) url.searchParams.set(key, String(value))
    async function send() {
      try { return await fetcher(url.href, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(12000), headers: { Accept: 'application/json', Authorization: bearer ? `Bearer ${config.token}` : config.token } }) }
      catch { throw Error('Could not reach the API. Check the server address, network and TLS certificate.') }
    }
    let response = await send()
    if (!bearer && [401, 403].includes(response.status)) { await response.body?.cancel(); bearer = true; response = await send() }
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 404) throw Object.assign(Error('Issue or project not found.'), { status: 404 })
      if ([401, 403].includes(response.status)) throw Object.assign(Error('API token rejected or access denied. Check the token and account permissions.'), { unauthorized: true })
      if (response.status === 429) throw Error('API rate limit reached. Wait before refreshing.')
      if (response.status >= 300 && response.status < 400) throw Error('The API redirected the request. Enter the final server URL; tokens are never forwarded to redirects.')
      throw Error(`API request failed (${response.status}).`)
    }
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
    let body
    try { body = JSON.parse(raw) }
    catch {
      if (/^\s*</.test(raw)) throw Error('The MantisBT API returned HTML. Check the server URL and any proxy or sign-in page in front of the API.')
      throw Error('The server did not return valid API JSON.')
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('The MantisBT API returned an unexpected JSON response.')
    return body as T
  }
  return { read: get }
}

export { normalizeServer as normalizeUrl }
export function mantisRequest<T = Record<string, unknown>>(connection: Connection, path: string, request: Fetch = fetch) {
  const [resource, query = ''] = path.split('?')
  return client('mantisbt', connection, request).read<T>(resource, Object.fromEntries(new URLSearchParams(query)))
}

// Raw, read-only REST endpoints. Preserve API envelopes, values and pagination.
// Callers choose filters; no Tasks UI policy, caches or credential storage here.

const id = (value: unknown) => encodeURIComponent(String(value));
const query = (options: Query) => Object.entries(options).filter(([, value]) => value != null)
  .map(([key, value]) => `${id(key)}=${id(value)}`).join('&');

export const getUser = (connection: Connection, user: ResourceId = 'me', request: Fetch = fetch) =>
  mantisRequest<Named>(connection, `/users/${id(user)}`, request);
export const listProjects = (connection: Connection, request: Fetch = fetch) =>
  mantisRequest<ProjectsResponse>(connection, '/projects', request);
export const getProject = (connection: Connection, project: ResourceId, request: Fetch = fetch) =>
  mantisRequest<ProjectsResponse>(connection, `/projects/${id(project)}`, request);
export const getConfig = (connection: Connection, option: string, project: ResourceId, request: Fetch = fetch) =>
  mantisRequest<{ configs?: { option: string; value: unknown }[] }>(connection, `/config?${query({ option, project_id: project })}`, request);
export const listIssues = (connection: Connection, options: Query = {}, request: Fetch = fetch) => {
  const params = query(options);
  return mantisRequest<IssuesResponse>(connection, `/issues${params ? `?${params}` : ''}`, request);
};
export const getIssue = (connection: Connection, issue: ResourceId, request: Fetch = fetch) =>
  mantisRequest<IssuesResponse>(connection, `/issues/${id(issue)}`, request);
export const getIssueFile = (connection: Connection, issue: ResourceId, file: ResourceId, request: Fetch = fetch) =>
  mantisRequest<{ files?: Attachment[] }>(connection, `/issues/${id(issue)}/files/${id(file)}`, request);
