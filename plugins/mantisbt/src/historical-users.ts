import type { RecordValue } from './json.ts'
import { requestCache } from './request-cache.ts'
import { parseIssues } from './schema.ts'
import type { Option } from './search-types.ts'

// SOAP headers contain account IDs, even after someone leaves the project.
// A single visible issue can supply that person's name for the rest of the page.
export function historicalUsers(read: (path: string) => Promise<unknown>) {
  const cache = requestCache<string>()
  return async (project: string, rows: RecordValue[], current: Option[]) => {
    const known = new Set(current.map(user => user.id))
    const missing = new Map<string, string>()
    for (const row of rows) {
      if (row.project !== project || typeof row.id !== 'string' || !/^[1-9]\d*$/.test(row.id)) continue
      for (const id of [row.handler, row.reporter]) {
        if (typeof id === 'string' && /^[1-9]\d*$/.test(id) && !known.has(id)) missing.set(id, row.id)
      }
    }
    if (!missing.size) return current
    const result = [...current]
    const requests = requestCache<ReturnType<typeof parseIssues>>()
    let lookups = 0
    await Promise.all([...missing].map(async ([id, issueId]) => {
      const name = await cache.load(project + '/' + id, async () => {
        if (++lookups > 4) return ''
        const data = await requests.load(issueId, async () => parseIssues(await read('/issues/' + issueId)))
        const issue = data.issues?.find(item => String(item.id) === issueId && String(item.project.id) === project)
        const person = [issue?.handler, issue?.reporter].find(user => String(user?.id) === id)
        return person?.real_name || person?.name || ''
      }, Boolean).catch(() => '')
      if (name) result.push({ id, name })
    }))
    return result
  }
}
