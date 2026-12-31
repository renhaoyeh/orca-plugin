import type { Connection, Fetch } from './transport.ts'
import type { Attachment, ResourceId } from './schema.ts'
import type { CommentFile } from './protocol.ts'
import { createSearch } from './search.ts'
type DetailRow = NonNullable<Awaited<ReturnType<typeof source.taskDetails>>>
type ChildRow = Awaited<ReturnType<typeof source.openSubtasks>>[number]
type IssueRow = Omit<ChildRow, 'parent'> & Pick<Partial<DetailRow>, 'notes' | 'comments' | 'narrative' | 'reproductionSteps' | 'attachments' | 'history' | 'relationships'> & { parent: ChildRow['parent'] | DetailRow['parent'] }
import * as source from './source.ts'
import * as api from './transport.ts'
const id = (value: ResourceId) => { if (!/^\d+$/.test(String(value))) throw Error('Invalid MantisBT ID.'); return String(value) }
const project = (item: { gid: string; name: string; workspace?: string }) => ({ id: String(item.gid), name: item.name, workspaceId: String(item.gid), workspaceName: item.workspace || '' })
const maxAttachmentBytes = 8 * 1024 * 1024
const maxDetailTextLength = 16000
const imageType = /^image\/(png|jpeg|gif|webp|avif|bmp)$/
const attachmentMime = (file: Attachment) => String(file.content_type ?? '').split(';')[0].trim().toLowerCase()
const validFiles = (attachments: Attachment[] = []) => attachments.filter(file => /^\d+$/.test(String(file.id)))
function imageFiles(attachments?: Attachment[]) {
  return validFiles(attachments).filter(file => imageType.test(attachmentMime(file)) &&
    Number(file.size) > 0 && Number(file.size) <= maxAttachmentBytes)
}
const imageList = (attachments?: Attachment[]) => imageFiles(attachments).map(file => ({ id: String(file.id), name: file.filename }))
const attachmentList = (attachments?: Attachment[]) => validFiles(attachments).map(file => ({ id: String(file.id), name: file.filename,
  image: imageType.test(attachmentMime(file)) && Number(file.size) > 0 && Number(file.size) <= maxAttachmentBytes,
  at: file.created_at || file.date_submitted || null, authorId: String(file.reporter?.id ?? file.user_id ?? ''),
  author: file.reporter?.real_name || file.reporter?.name || (file.user_id ? `User ${file.user_id}` : '') }))
function issue(item: IssueRow) {
  const { gid, name, notes, comments, customFields, parent, narrative, reproductionSteps, attachments, history, relationships, ...metadata } = item
  return { ...metadata, id: gid, title: name, status: item.section, assignee: item.assignee || '', due: item.due || '',
    customFields: (customFields || []).map(field => ({ id: field.gid, name: field.name, type: field.type, displayValue: field.displayValue })),
    parent: parent ? { id: parent.gid, title: parent.name } : null }
}
export function mantisClient(config: Connection, request: Fetch = fetch) {
  const transport = api.client(config, request)
  async function issueAttachments(issueId: string) {
    const issue = (await api.getIssue(config, id(issueId), request)).issues?.find(item => String(item.id) === issueId)
    if (!issue) throw Error('MantisBT issue not found.')
    const files = new Map<string, { file: Attachment; noteId?: string }>()
    for (const file of validFiles(issue.attachments)) files.set(String(file.id), { file })
    for (const note of issue.notes ?? []) {
      for (const file of validFiles(note.attachments)) files.set(String(file.id), { file, noteId: String(note.id) })
    }
    return files
  }
  async function readAttachment(issueId: string, fileId: string, onlyImage = false) {
    const visible = (await issueAttachments(issueId)).get(id(fileId))?.file
    if (!visible || (onlyImage && !imageFiles([visible]).length)) throw Error('Attachment unavailable.')
    if (Number(visible.size) > maxAttachmentBytes) throw Error('Attachment exceeds 8 MiB.')
    const body = await api.getIssueFile(config, issueId, fileId, request)
    const file = body.files?.find(item => String(item.id) === fileId)
    if (!file?.content || file.filename !== visible.filename || (onlyImage && !imageFiles([file]).length) ||
        file.content.length > Math.ceil(maxAttachmentBytes / 3) * 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(file.content)) throw Error('Attachment unavailable.')
    return { name: file.filename, mimeType: attachmentMime(file) || attachmentMime(visible), data: file.content }
  }
  async function projectRecord(gid: string) {
    const body = await api.getProject(config, gid, request)
    const item = body.projects?.find(item => String(item.id) === gid) || body.project
    if (!item || String(item.id) !== gid) throw Error('MantisBT project not found.')
    return item
  }
  return {
    ...createSearch(config, request),
    issueAssignees: (issueId: string) => transport.issueAssignees(id(issueId)),
    updateAssignee: transport.updateAssignee,
    issueStatuses: (issueId: string) => transport.issueStatuses(id(issueId)),
    updateIssueStatus: transport.updateIssueStatus,
    previewIssueEdit: transport.previewIssueEdit,
    updateIssueFields: transport.updateIssueFields,
    transitionForm: transport.transitionForm,
    async addIssueComment({ issueId, text, expectedIssueUrl, files }: { issueId: string; text: string; expectedIssueUrl?: string; files?: CommentFile[] }) {
      if (expectedIssueUrl !== undefined && expectedIssueUrl !== source.issueUrl(config, issueId)) {
        throw Error('The MantisBT connection changed. Resolve the selected issue again before posting.')
      }
      return transport.addIssueComment(id(issueId), text, files)
    },
    editIssueComment: transport.editIssueComment,
    deleteIssueComment: transport.deleteIssueComment,
    addIssueRelationship: transport.addIssueRelationship,
    deleteIssueRelationship: transport.deleteIssueRelationship,
    async listAttachments(issueId: string) {
      return Array.from((await issueAttachments(issueId)).values(), ({ file, noteId }) => ({
        id: String(file.id), name: file.filename, size: file.size, content_type: attachmentMime(file), note_id: noteId,
      }))
    },
    readAttachment,
    async image(issueId: string, fileId: string) {
      const file = await readAttachment(issueId, fileId, true)
      return `data:${file.mimeType};base64,${file.data}`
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

    async subtasks(gid: string) { return (await source.openSubtasks(config, id(gid), request)).map(issue) },
    async detail(gid: string, { includeResolved = false } = {}) {
      const item = await source.taskDetails(config, id(gid), null, request)
      if (!item || (!includeResolved && item.completed)) {
        throw Error('This issue was resolved or deleted in MantisBT.')
      }
      const comments = item.comments || []
      const attachments = attachmentList(item.attachments)
      const { description, steps, additionalInformation } = item.narrative
      return { ...issue(item), projectId: item.projects[0], description: item.notes.slice(0, maxDetailTextLength), reproductionSteps: item.reproductionSteps, history: item.history, ...(item.relationships && { relationships: item.relationships }), commentsError: '',
        narrative: {
          description: description.slice(0, maxDetailTextLength),
          steps: steps.slice(0, maxDetailTextLength),
          additionalInformation: additionalInformation.slice(0, maxDetailTextLength),
        },
        attachments,
        comments: comments.map(note => ({ id: note.gid, author: note.author, text: note.text, at: note.at,
          images: imageList(note.attachments), attachments: attachmentList(note.attachments) }))
          .filter(note => note.text || note.attachments.length),
        truncated: item.notes.length > maxDetailTextLength }
    },
  }
}
