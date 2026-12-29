import { XMLBuilder, XMLParser } from 'fast-xml-parser'
import { z } from 'zod'
import { isRecord, record } from '../src/json.ts'
import { requestCache } from '../src/request-cache.ts'
import type { Option, SearchQuery } from '../src/search-types.ts'
import { client, connection, type Connection, type Fetch } from '../src/transport.ts'
import { projectUsersRequest, projectUsersResponse } from './soap.ts'

const builder = new XMLBuilder()
const parser = new XMLParser({
  removeNSPrefix: true, parseTagValue: false, trimValues: false, htmlEntities: true,
  ignoreAttributes: name => !/(^|:)arrayType$/.test(name),
  isArray: name => name === 'item',
  maxNestedTags: 64,
})
const invalid = 'Invalid MantisBT SOAP search response.'
const invalidXmlCharacter = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u
const id = z.string().regex(/^[1-9]\d*$/).refine(value => Number.isSafeInteger(Number(value)))
const option = z.object({ id, name: z.string().trim().min(1) })
const account = option.extend({ id: z.union([id, z.number().int().positive().transform(String)]) })

function dateParts(prefix: string, date?: string) {
  if (!date) return {}
  const [year, month, day] = date.split('-').map(Number)
  return { [prefix + '_year']: year, [prefix + '_month']: month, [prefix + '_day']: day }
}

function searchFilter(project: string, query: SearchQuery) {
  const items = (item?: unknown[]) => item?.length ? { item } : undefined
  return {
    project_id: items([project]), search: query.search, category: items(query.categories),
    severity_id: items(query.severityIds), status_id: items(query.statusIds), priority_id: items(query.priorityIds),
    reporter_id: items(query.reporterIds), handler_id: items(query.handlerIds), resolution_id: items(query.resolutionIds),
    product_version: items(query.versions), target_version: items(query.targetVersions), fixed_in_version: items(query.fixedVersions),
    sort: query.sort, sort_direction: query.direction,
    ...dateParts('start', query.createdFrom), ...dateParts('end', query.createdTo),
    ...dateParts('last_update_start', query.updatedFrom), ...dateParts('last_update_end', query.updatedTo),
    custom_fields: items(query.customFields?.map(field => ({ field: { id: field.id }, value: items(field.values) }))),
  }
}

function unwrap(value: unknown): unknown {
  if (typeof value === 'string') return value
  if (!isRecord(value)) throw Error(invalid)
  const { item, '@_arrayType': type, '#text': text, ...fields } = value
  if (text !== undefined && (typeof text !== 'string' || text.trim())) throw Error(invalid)
  if (type !== undefined || item !== undefined) {
    const entries: unknown = item ?? []
    if (!Array.isArray(entries) || Object.keys(fields).length) throw Error(invalid)
    if (type !== undefined && (typeof type !== 'string' || Number(type.match(/\[(\d+)\]$/)?.[1]) !== entries.length)) {
      throw Error(invalid)
    }
    return entries.map(unwrap)
  }
  return Object.fromEntries(Object.entries(fields).map(([key, child]) => [key, unwrap(child)]))
}

function results(xml: string, method: string): unknown[] {
  let document: unknown
  try {
    document = parser.parse(xml, true)
  } catch {
    throw Error(invalid)
  }
  const body = record(record(record(document).Envelope).Body)
  if ('Fault' in body) throw Error('MantisBT SOAP search failed. Check the filter and account permissions.')
  const result = unwrap(record(body[method + 'Response']).return)
  if (result === '') return []
  if (!Array.isArray(result)) throw Error(invalid)
  return result
}

async function readXml(response: Response) {
  const limit = 32 * 1024 * 1024
  const reader = response.body?.getReader()
  if (!reader) throw Error(invalid)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let xml = '', size = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > limit) {
        void reader.cancel().catch(() => {})
        throw Error(invalid)
      }
      xml += decoder.decode(part.value, { stream: true })
    }
    xml += decoder.decode()
  } catch {
    throw Error(size > limit ? 'MantisBT SOAP response exceeded 32 MiB.' : invalid)
  }
  const length = response.headers.get('content-length')
  if (length !== null && !response.headers.has('content-encoding') && Number(length) !== size) throw Error(invalid)
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || invalidXmlCharacter.test(xml)) throw Error(invalid)
  return xml
}

export function createSoapSearch(config: Connection, request: Fetch) {
  const { url, token } = connection(config)
  const endpoint = url + '/api/soap/mantisconnect.php'
  const rest = client({ url, token }, request)
  const identity = requestCache<Option>()
  function me() {
    return identity.load('me', async () => {
      const result = account.safeParse(await rest.read('/users/me'))
      if (!result.success) throw Error('Invalid MantisBT account.')
      return result.data
    })
  }

  async function post(method: string, body: string) {
    if (invalidXmlCharacter.test(body)) throw Error('Invalid XML character in MantisBT request.')
    let response: Response
    try {
      response = await request(endpoint, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(12000),
        headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${endpoint}/${method}"` },
        body,
      })
    } catch {
      throw Error('Could not reach the MantisBT SOAP API.')
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      throw Error(`MantisBT SOAP request failed (${response.status}).`)
    }
    return readXml(response)
  }

  async function search(method: string, params: Record<string, unknown>) {
    const { name } = await me()
    const args = builder.build({ username: name, password: token, ...params })
    const body = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://futureware.biz/mantisconnect">
      <s:Body><m:${method} s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">${args}</m:${method}></s:Body>
    </s:Envelope>`
    return results(await post(method, body), method)
  }

  return {
    me,
    async users(project: string, access: number) {
      const { name } = await me()
      const body = projectUsersRequest({ username: name, token, projectId: project, access })
      return projectUsersResponse(await post('mc_project_get_users', body))
    },
    async filters(project: string): Promise<Option[]> {
      const filters = option.array().safeParse(await search('mc_filter_get', { project_id: project }))
      if (!filters.success) throw Error(invalid)
      return filters.data
    },
    async rows(project: string, query: SearchQuery, page: number, size: number, kind: 'ids' | 'headers' | 'full'): Promise<Record<string, unknown>[]> {
      const paging = { page_number: page, per_page: size }
      const methods = { ids: 'mc_filter_search_issue_ids', headers: 'mc_filter_search_issue_headers', full: 'mc_filter_search_issues' }
      // MantisConnect has no IDs-only operation for saved filters.
      const rows = query.savedFilterId
        ? await search(kind === 'full' ? 'mc_filter_get_issues' : 'mc_filter_get_issue_headers',
          { project_id: project, filter_id: query.savedFilterId, ...paging })
        : await search(methods[kind], { filter: searchFilter(project, query), ...paging })
      if (rows.length > size) throw Error(invalid)
      return rows.map(row => {
        const issue = kind === 'ids' && typeof row === 'string' ? { id: row } : record(row)
        if (!id.safeParse(issue.id).success) throw Error(invalid)
        if (kind === 'ids') return issue.project === undefined ? { id: issue.id } : { id: issue.id, project: issue.project }
        return issue
      })
    },
  }
}
