type Named = { gid: string; name: string }
type Option = { name: string; color?: string }
export type CustomField = {
  gid: string; name?: string; resource_subtype?: string; type?: string; display_value?: string
  number_value?: number; text_value?: string; enum_value?: Option; multi_enum_values?: Option[]
  date_value?: { date?: string; date_time?: string }; people_value?: Named[]
}
type User = { gid?: string; workspaces?: Named[] }
type Project = Named & { permalink_url?: string; workspace?: Named; archived?: boolean; custom_field_settings?: { custom_field: CustomField }[] }
export type Task = Named & {
  permalink_url?: string; due_on?: string; assignee?: Named; num_subtasks?: number
  memberships?: { project: Named; section?: { name: string } }[]; custom_fields?: CustomField[]
  completed?: boolean; created_at?: string; notes?: string; html_notes?: string; projects?: Named[]
  parent?: Named & { permalink_url?: string }
}
type Story = { gid: string; resource_subtype?: string; text?: string; created_at?: string; created_by?: Named & { photo?: { image_36x36?: string } } }
type Attachment = Named & { resource_subtype?: string; download_url?: string; size: number }
export type ListPage<T> = { data?: T[]; next_page?: { offset: string } | null }
type RecordResponse<T> = { data: T }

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

export function connection(_kind: string, input: { token?: unknown; url?: unknown } | null | undefined): Connection {
  const token = typeof input?.token === 'string' ? input.token.trim() : ''
  if (!token || token.length > 8192 || /[\x00-\x20\x7f]/.test(token)) throw Error('Enter a valid API token.')
  return { token, url: origin }
}
export function client(_kind: string, saved: { token?: unknown; url?: unknown }, fetcher: Fetch = fetch) {
  const { token } = connection('asana', saved)
  return { async read<T = Record<string, unknown>>(resource: string, query: Query = {}) {
    const url = apiUrl(resource)
    if (typeof resource !== 'string' || !resource.startsWith('/')) throw Error('Invalid Asana API path.')
    for (const [key, value] of Object.entries(query)) if (value !== null && value !== undefined) url.searchParams.set(key, String(value))
    let response
    try {
      response = await fetcher(url.href, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(12000), headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } })
    } catch { throw Error('Could not reach Asana. Check the network and TLS certificate.') }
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
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error()
      return body as T
    } catch { await reader?.cancel().catch(() => {}); throw Error('Asana did not return valid API JSON, or the response was too large.') }
  } }
}

// Raw, read-only REST endpoints. Preserve API envelopes, values and pagination.
// Callers choose fields and filters; no Tasks UI policy or credential storage here.

const id = (value: unknown) => encodeURIComponent(String(value));
const query = (options: Query) => Object.entries(options).filter(([, value]) => value != null)
  .map(([key, value]) => `${id(key)}=${key === 'opt_fields' ? id(value).replace(/%2C/gi, ',') : id(value)}`).join('&');
export function asanaRequest<T = Record<string, unknown>>(token: string, resource: string, request: Fetch = fetch, options: Query = {}) {
  const params = query(options)
  const url = apiUrl(params ? resource + '?' + params : resource)
  return client('asana', { token }, request).read<T>(url.pathname.slice(apiPath.length), Object.fromEntries(url.searchParams))
}

export const getUser = (token: string, user: ResourceId = 'me', options: Query = {}, request: Fetch = fetch) =>
  asanaRequest<RecordResponse<User>>(token, `/users/${id(user)}`, request, options);
export const getProject = (token: string, project: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest<RecordResponse<Project>>(token, `/projects/${id(project)}`, request, options);
export const searchWorkspaceProjects = (token: string, workspace: ResourceId, text: string, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest<ListPage<Project>>(token, `/workspaces/${id(workspace)}/typeahead`, request, { resource_type: 'project', ...options, query: text });
export const listProjectTasks = (token: string, project: ResourceId | undefined, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest<ListPage<Task>>(token, `/projects/${id(project)}/tasks`, request, options);
export const listProjects = (token: string, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest<ListPage<Project>>(token, '/projects', request, options);
export const listTasks = (token: string, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest<ListPage<Task>>(token, '/tasks', request, options);
export const listSubtasks = (token: string, parent: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest<ListPage<Task>>(token, `/tasks/${id(parent)}/subtasks`, request, options);
export const getTask = (token: string, task: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest<RecordResponse<Task>>(token, `/tasks/${id(task)}`, request, options);
export const listStories = (token: string, task: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest<ListPage<Story>>(token, `/tasks/${id(task)}/stories`, request, options);
export const listAttachments = (token: string, task: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest<ListPage<Attachment> & { data: Attachment[] }>(token, '/attachments', request, { ...options, parent: task });
export const getAttachment = (token: string, attachment: ResourceId, options: Query = {}, request: Fetch = fetch) =>
  asanaRequest<RecordResponse<Attachment>>(token, `/attachments/${id(attachment)}`, request, options);
