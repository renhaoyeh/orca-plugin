import type { Connection, Fetch } from './transport.ts'
import type { Attachment, ResourceId } from './schema.ts'
type ListRow = Awaited<ReturnType<typeof source.myProjectTasks>>[number]
type DetailRow = NonNullable<Awaited<ReturnType<typeof source.taskDetails>>>
type IssueRow = Omit<ListRow, 'parent'> & Pick<Partial<DetailRow>, 'notes' | 'comments' | 'reproductionSteps' | 'attachments'> & { parent: ListRow['parent'] | DetailRow['parent'] }
import * as source from './source.ts'
import * as api from './transport.ts'
const id = (value: ResourceId) => { if (!/^\d+$/.test(String(value))) throw Error('Invalid MantisBT ID.'); return String(value) }
const project = (item: { gid: string; name: string; workspace?: string }) => ({ id: String(item.gid), name: item.name, workspaceId: String(item.gid), workspaceName: item.workspace || '' })
const maxImageBytes = 8 * 1024 * 1024
const imageType = /^image\/(png|jpeg|gif|webp|avif|bmp)$/
const imageMime = (file: Attachment) => String(file.content_type ?? '').split(';')[0].trim().toLowerCase()
const validFiles = (attachments: Attachment[] = []) => attachments.filter(file => /^\d+$/.test(String(file.id)))
function imageFiles(attachments?: Attachment[]) {
  return validFiles(attachments).filter(file => imageType.test(imageMime(file)) &&
    Number(file.size) > 0 && Number(file.size) <= maxImageBytes)
}
const imageList = (attachments?: Attachment[]) => imageFiles(attachments).map(file => ({ id: String(file.id), name: file.filename }))
const attachmentList = (attachments?: Attachment[]) => validFiles(attachments).map(file => ({ id: String(file.id), name: file.filename,
  image: imageType.test(imageMime(file)) && Number(file.size) > 0 && Number(file.size) <= maxImageBytes,
  at: file.created_at || file.date_submitted || null, authorId: String(file.reporter?.id ?? file.user_id ?? ''),
  author: file.reporter?.real_name || file.reporter?.name || (file.user_id ? `User ${file.user_id}` : '') }))
function issue(item: IssueRow) {
  const { gid, name, notes, comments, customFields, parent, reproductionSteps, attachments, ...metadata } = item
  return { ...metadata, id: gid, title: name, status: item.section, assignee: item.assignee || '', due: item.due || '',
    customFields: (customFields || []).map(field => ({ id: field.gid, name: field.name, type: field.type, displayValue: field.displayValue })),
    parent: parent ? { id: parent.gid, title: parent.name } : null }
}
export function mantisClient(config: Connection, request: Fetch = fetch) {
  const transport = api.client(config, request)
  function validateCursor(cursor: string | null) {
    if (cursor !== null && (!/^\d+$/.test(String(cursor)) || !Number.isSafeInteger(Number(cursor)) || Number(cursor) < 1)) throw Error('Invalid issues cursor.')
  }
  async function issuesPage(gid: string, cursor: string | null = null, options?: { assignedOnly?: boolean; includeResolved?: boolean }) {
    validateCursor(cursor)
    const page = await source.projectTasksPage(config, id(gid), cursor, request, options)
    return { items: page.tasks.map(issue), next: page.next ? String(page.next) : null }
  }
  async function projectRecord(gid: string) {
    const body = await api.getProject(config, gid, request)
    const item = body.projects?.find(item => String(item.id) === gid) || body.project
    if (!item || String(item.id) !== gid) throw Error('MantisBT project not found.')
    return item
  }
  return {
    issueAssignees: (issueId: string) => transport.issueAssignees(id(issueId)),
    updateAssignee: transport.updateAssignee,
    issueStatuses: (issueId: string) => transport.issueStatuses(id(issueId)),
    updateIssueStatus: transport.updateIssueStatus,
    async addIssueComment({ issueId, text, expectedIssueUrl }: { issueId: string; text: string; expectedIssueUrl?: string }) {
      if (expectedIssueUrl !== undefined && expectedIssueUrl !== source.issueUrl(config, issueId)) {
        throw Error('The MantisBT connection changed. Resolve the selected issue again before posting.')
      }
      return transport.addIssueComment(id(issueId), text)
    },
    editIssueComment: transport.editIssueComment,
    deleteIssueComment: transport.deleteIssueComment,
    async image(issueId: string, fileId: string) {
      issueId = id(issueId)
      fileId = id(fileId)
      const issue = (await api.getIssue(config, issueId, request)).issues?.find(item => String(item.id) === issueId)
      const visibleFiles = [...imageFiles(issue?.attachments), ...(issue?.notes || []).flatMap(note => imageFiles(note.attachments))]
      if (!visibleFiles.some(file => String(file.id) === fileId)) throw Error('Image unavailable.')
      const body = await api.getIssueFile(config, issueId, fileId, request)
      const file = imageFiles(body.files).find(file => String(file.id) === fileId)
      if (!file?.content || file.content.length > Math.ceil(maxImageBytes / 3) * 4 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(file.content)) throw Error('Image unavailable.')
      return `data:${imageMime(file)};base64,${file.content}`
    },
    async projectFields(gid: string) {
      const item = await projectRecord(id(gid))
      return (item.custom_fields || []).map(entry => {
        const options = entry.possible_values ?? entry.field?.possible_values
        const values = typeof options === 'string' ? options.split('|') : options ?? []
        return {
          id: String(entry.field?.id ?? entry.id), name: entry.field?.name || entry.name || 'Custom field',
          choices: values.map(value => value.trim()).filter(Boolean),
        }
      })
    },
    async projects(_cursor = null, query = '') { return { items: (await source.searchProjects(config, query, request)).map(project), next: null } },
    async projectInfo(gid: string) {
      gid = id(gid)
      const item = await projectRecord(gid)
      return project({ gid, name: item.name ?? '' })
    },

    async issues(gid: string, cursor: string | null = null, tab = 'mine') {
      if (tab !== 'mine') return issuesPage(gid, cursor)
      validateCursor(cursor)
      gid = id(gid)
      return { items: (await source.myProjectTasks(config, gid, gid, request)).map(issue), next: null }
    },
    issuesPage,
    async subtasks(gid: string) { return (await source.openSubtasks(config, id(gid), request)).map(issue) },
    async detail(gid: string, { includeResolved = false } = {}) {
      const item = await source.taskDetails(config, id(gid), null, request)
      if (!item || (!includeResolved && item.completed)) {
        throw Error(includeResolved ? 'MantisBT issue not found.' : 'This issue was resolved or deleted in MantisBT.')
      }
      const comments = item.comments || []
      const attachments = attachmentList(item.attachments)
      return { ...issue(item), description: item.notes.slice(0, 16000), reproductionSteps: item.reproductionSteps, commentsError: '',
        attachments,
        comments: comments.map(note => ({ id: note.gid, author: note.author, text: note.text, at: note.at,
          images: imageList(note.attachments), attachments: attachmentList(note.attachments) }))
          .filter(note => note.text || note.attachments.length),
        truncated: item.notes.length > 16000 }
    },
  }
}
