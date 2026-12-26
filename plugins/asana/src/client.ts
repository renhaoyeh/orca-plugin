import type { DeletePreview } from './confirm-delete.ts'
import type { Fetch, ResourceId } from './transport.ts'
import type { ProjectBrowse, TaskBrowse, TaskRow } from './source.ts'

type DetailOptions = { includeImages?: boolean; includeAuthorPhotos?: boolean; includeAllComments?: boolean }
import * as source from './source.ts'
import * as api from './transport.ts'
import { record } from './json.ts'
import { Buffer } from 'node:buffer'
const project = (item: { gid: string; name: string; workspaceGid?: string; workspace?: string }) => ({ id: String(item.gid), name: item.name, workspaceId: item.workspaceGid || item.workspace || '' })
const task = (item: TaskRow) => ({
  id: item.gid, title: item.name, url: /^https:\/\/app\.asana\.com\//.test(item.url || '') ? item.url : '',
  status: item.completed ? 'Completed' : 'Open', assignee: item.assignee || '', assigneeId: item.assigneeGid || '',
  section: item.section || '', due: item.due || '', subtasks: item.subtasks || 0, attachments: item.attachments || 0,
  customFields: (item.customFields || []).map(field => ({ id: field.gid, name: field.name, type: field.type, displayValue: field.displayValue, color: field.color })),
  parent: item.parent ? { id: item.parent.gid, title: item.parent.name } : null,
})
const id = (value: ResourceId) => { if (!/^\d+$/.test(String(value))) throw Error('Invalid Asana ID.'); return String(value) }
const photoHostAllowed = (host: string) => host === 'asanausercontent.com' || host.endsWith('.asanausercontent.com')
async function authorPhoto(urlValue: string, request: Fetch, signal: AbortSignal) {
  let url
  try { url = new URL(urlValue) } catch { return '' }
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.password || !photoHostAllowed(url.hostname.toLowerCase())) return ''
  try {
    const response = await request(url.href, { signal, redirect: 'manual', referrerPolicy: 'no-referrer' })
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() || ''
    const maxBytes = 96 * 1024
    if (!response.ok || response.status >= 300 || !response.body || mime !== 'image/png' || Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel()
      return ''
    }
    const chunks = []
    let size = 0
    const reader = response.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxBytes) { await reader.cancel(); return '' }
        chunks.push(value)
      }
    } finally { reader.releaseLock() }
    return `data:image/png;base64,${Buffer.concat(chunks).toString('base64')}`
  } catch { return '' }
}
// Images keep their thumbnails; every other attachment (files, links, cloud documents) becomes an openable card.
async function taskAttachments(token: string, gid: ResourceId, request: Fetch) {
  const images = [], attachments = []
  let offset
  do {
    const page = await api.listAttachments(token, gid, {
      offset, limit: 50, opt_fields: 'name,resource_subtype,download_url,view_url,permanent_url',
    }, request)
    for (const file of page.data ?? []) {
      if (file.resource_subtype === 'asana' && file.name && /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(file.name) && /^https:\/\//i.test(file.download_url ?? '')) {
        if (images.length < 24) images.push({ id: file.gid, name: file.name, url: file.download_url! })
        continue
      }
      const link = source.attachmentLink(file)
      if (link && attachments.length < 50) attachments.push(link)
    }
    offset = page.next_page?.offset
  } while (offset)
  return { images, attachments }
}
// Reads a response body, or returns null once it exceeds `maxBytes`.
async function readCapped(body: ReadableStream<Uint8Array>, maxBytes: number) {
  const chunks = []
  let size = 0
  const reader = body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}
export type DeleteRequest =
  | { method: 'delete_task'; input: { task_gid: string } }
  | { method: 'delete_comment'; input: { task_gid: string; story_gid: string } }

export function asanaClient(config: { token: string }, request: Fetch = fetch) {
  const token = config.token
  const rest = api.client(config, request)
  return {
    write: rest.write,
    remove: rest.remove,
    async deletionPreview(action: DeleteRequest): Promise<DeletePreview> {
      const taskId = action.input.task_gid
      if (action.method === 'delete_task') {
        const { data } = await api.getTask(token, taskId, { opt_fields: 'name,projects.name,num_subtasks' }, request)
        if (data?.gid !== taskId || !data.name || typeof data.num_subtasks !== 'number' || !data.projects) {
          throw Error('Cannot verify the task for deletion.')
        }
        return { kind: 'task', gid: taskId, name: data.name, projects: data.projects.map(p => p.name || p.gid), subtasks: data.num_subtasks }
      }
      const gid = action.input.story_gid
      const [response, user] = await Promise.all([
        rest.read('/stories/' + encodeURIComponent(gid), { opt_fields: 'resource_subtype,text,target.gid,target.name,created_by.gid,created_by.name' }),
        api.getUser(token, 'me', { opt_fields: 'gid' }, request),
      ])
      const story = record(response.data)
      const target = record(story.target)
      const author = record(story.created_by)
      if (story.gid !== gid || story.resource_subtype !== 'comment_added' || target.gid !== taskId ||
          typeof target.name !== 'string' || typeof story.text !== 'string') throw Error('Cannot verify this comment on the specified task.')
      if (!user.data?.gid || author.gid !== user.data.gid || typeof author.name !== 'string') {
        throw Error('Only comments created by the connected Asana user can be deleted.')
      }
      return { kind: 'comment', gid, taskId, task: target.name, author: author.name, text: story.text }
    },
    async image(gid: string) {
      const file = (await api.getAttachment(token, id(gid), { opt_fields: 'resource_subtype,download_url,size' }, request)).data
      const maxBytes = 8 * 1024 * 1024
      if (file?.resource_subtype !== 'asana' || (file.size ?? 0) > maxBytes ||
          !file.download_url?.startsWith('https://')) throw Error('Image unavailable.')
      const response = await request(file.download_url, { signal: AbortSignal.timeout(15000) })
      const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() || ''
      if (!response.ok || !response.body || !/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(mime) ||
          Number(response.headers.get('content-length')) > maxBytes) {
        await response.body?.cancel()
        throw Error('Image unavailable.')
      }
      const bytes = await readCapped(response.body, maxBytes)
      if (!bytes) throw Error('Image unavailable.')
      return `data:${mime};base64,${bytes.toString('base64')}`
    },
    // Asana-hosted files only; linked documents have no bytes to fetch and are opened by URL instead.
    async attachmentFile(gid: string) {
      const file = (await api.getAttachment(token, id(gid), { opt_fields: 'name,resource_subtype,download_url,size' }, request)).data
      const maxBytes = 25 * 1024 * 1024
      if (file?.resource_subtype !== 'asana' || (file.size ?? 0) > maxBytes ||
          !file.download_url?.startsWith('https://')) throw Error('Attachment unavailable.')
      const response = await request(file.download_url, { signal: AbortSignal.timeout(60000) })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw Error('Attachment unavailable.')
      }
      const bytes = await readCapped(response.body, maxBytes)
      if (!bytes) throw Error('Attachment unavailable.')
      return { name: file.name || 'attachment', mime: response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream', data: bytes.toString('base64') }
    },
    async projectInfo(gid: string) {
      const item = (await api.getProject(token, id(gid), { opt_fields: 'name,workspace.gid' }, request)).data
      if (!item || item.gid !== gid) throw Error('Asana project was not found.')
      return { id: item.gid, name: item.name || item.gid, workspaceId: item.workspace?.gid || '' }
    },
    async projects(_cursor = null, query = '') { return { items: (await source.searchProjects(token, query, request)).map(item => ({ ...project(item), workspaceName: item.workspace })), next: null } },
    browseProjects(options: ProjectBrowse) { return source.projectBrowsePage(token, options, request) },
    browseTasks(options: TaskBrowse) { return source.taskBrowsePage(token, options, request) },

    async issues(gid: string, cursor: string | null = null, scope = 'mine') {
      gid = id(gid)
      if (scope === 'mine') return { items: (await source.myProjectTasks(token, gid, request)).map(task), next: null }
      const page = await source.projectTasksPage(token, gid, cursor, request)
      return { items: page.tasks.map(task), next: page.next }
    },
    async subtasks(gid: string) { return (await source.taskSubtasks(token, id(gid), request)).map(task) },

    async detail(gid: string, projectId: string | null = null, options: DetailOptions = {}) {
      const item = await source.taskDetails(token, id(gid), projectId ? id(projectId) : null, request)
      if (!item) throw Error('This task was deleted in Asana.')
      let { comments, activities }: Awaited<ReturnType<typeof source.taskActivity>> = { comments: [], activities: [] }
      let commentsError = '', activitiesError = ''
      const attachmentsRequest = options.includeImages === false ? Promise.resolve({ images: [], attachments: [] }) : taskAttachments(token, gid, request).catch(() => ({ images: [], attachments: [] }))
      try { ({ comments, activities } = await source.taskActivity(token, gid, request, options.includeAuthorPhotos === true)) }
      catch (error) {
        if (options.includeAuthorPhotos === true && error instanceof Error && /Asana API request failed \(400\)/.test(error.message)) {
          try { ({ comments, activities } = await source.taskActivity(token, gid, request, false)) }
          catch { commentsError = 'Comments could not be loaded. Refresh to retry.'; activitiesError = 'Activities could not be loaded. Refresh to retry.' }
        } else {
          commentsError = 'Comments could not be loaded. Refresh to retry.'
          activitiesError = 'Activities could not be loaded. Refresh to retry.'
        }
      }
      const displayedComments = options.includeAllComments ? comments.slice(-30) : comments.slice(0, 30)
      const displayedActivities = activities.slice(-30)
      if (options.includeAuthorPhotos === true) {
        const photoUrls = new Map<string, string>()
        for (const item of [...displayedComments, ...displayedActivities]) {
          const photoKey = item.authorGid || item.authorPhotoUrl
          if (photoKey && item.authorPhotoUrl && !photoUrls.has(photoKey) && photoUrls.size < 60) photoUrls.set(photoKey, item.authorPhotoUrl)
        }
        const photos = new Map<string, string>()
        const photoEntries = [...photoUrls]
        const signal = AbortSignal.timeout(2500)
        let nextPhoto = 0
        await Promise.all(Array.from({ length: Math.min(6, photoEntries.length) }, async () => {
          while (!signal.aborted) {
            const index = nextPhoto++
            if (index >= photoEntries.length) return
            const [userId, url] = photoEntries[index]
            photos.set(userId, await authorPhoto(url, request, signal))
          }
        }))
        for (const item of [...displayedComments, ...displayedActivities]) item.authorPhoto = photos.get(item.authorGid || item.authorPhotoUrl) || ''
      }
      const commentsTruncated = comments.length > 30 || comments.some(item => item.text.length > 1500)
      const activitiesTruncated = activities.length > 30 || activities.some(item => item.text.length > 1500)
      return { ...task(item), ...await attachmentsRequest, description: item.notes.slice(0, 16000),
        descriptionHtml: item.htmlNotes.length <= 64_000 && item.notes.length <= 16_000 ? item.htmlNotes : '',
        comments: displayedComments.map(item => ({ id: item.gid, author: item.author, authorId: item.authorGid, authorIdentified: item.authorIdentified, authorNamed: item.authorNamed, authorPhoto: item.authorPhoto || '', text: item.text.slice(0, 1500), at: item.at, attachments: item.attachments })), commentsError,
        activities: displayedActivities.map(item => ({ id: item.gid, subtype: item.subtype, author: item.author, at: item.at,
          authorId: item.authorGid, authorIdentified: item.authorIdentified, authorNamed: item.authorNamed, authorPhoto: item.authorPhoto || '', text: item.text.slice(0, 1500), fallback: item.fallback })), activitiesError,
        commentsTruncated, activitiesTruncated,
        truncated: item.notes.length > 16000 || commentsTruncated }
    },
  }
}
