// MantisBT API response models. Each parser runs once, where a response enters; values that do
// not match the model are dropped, and downstream code trusts the types.
import { isRecord, record } from './json.ts'
import type { IssueDetail, IssueHistoryEvent, Project as BoundProject } from './protocol'

export type ResourceId = string | number
type Person = { id?: ResourceId; name?: string; real_name?: string }
type Ref = { id: ResourceId; name?: string }
type Status = { id?: number; name?: string; label?: string; color?: string }
export type CustomField = {
  id?: ResourceId; name?: string; type?: string; value?: unknown; possible_values?: string | string[]
  field?: { id?: ResourceId; name?: string; possible_values?: string | string[] }
}
export type Project = Ref & { subProjects?: Project[]; subprojects?: Project[]; custom_fields?: CustomField[] }
export type Attachment = { id: ResourceId; filename: string; size?: number | string; content_type?: string; content?: string; created_at?: string; date_submitted?: string; reporter?: Person; user_id?: ResourceId }
type Note = { id: ResourceId; text?: string; created_at?: string; attachments?: Attachment[]; reporter?: Person; view_state?: Ref }
type Relationship = { id?: ResourceId; type?: { id?: number; name?: string }; issue: Ref & { summary?: string } }
export type Issue = {
  id: ResourceId; summary?: string; project: Ref; due_date?: string; handler?: Person; reporter?: Person
  status?: Status; priority?: Status; severity?: Status; resolution?: Status; reproducibility?: Status; view_state?: Status
  category?: { name?: string }; created_at?: string; updated_at?: string; description?: string
  version?: string; target_version?: string; fixed_in_version?: string
  steps_to_reproduce?: string; additional_information?: string; notes?: Note[]; attachments?: Attachment[]
  tags?: { name?: string }[]; custom_fields?: CustomField[]
  history?: IssueDetail['history']
  relationships?: Relationship[]
}
export type ProjectsResponse = { projects?: Project[]; project?: Project }
export type IssuesResponse = { issues?: Issue[] }
export type ConfigResponse = { configs?: { option: string; value: unknown }[] }
export type FilesResponse = { files?: Attachment[] }

type Parse<T> = (value: unknown) => T | undefined

const text = (value: unknown) => typeof value === 'string' ? value : undefined
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const resourceId = (value: unknown): ResourceId | undefined => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) ? value : undefined
const list = <T>(value: unknown, parse: Parse<T>) => Array.isArray(value) ? value.flatMap(item => parse(item) ?? []) : undefined
const choices = (value: unknown) => typeof value === 'string' ? value : Array.isArray(value) ? value.filter(item => typeof item === 'string') : undefined

const parsePerson: Parse<Person> = value => isRecord(value)
  ? { id: resourceId(value.id), name: text(value.name), real_name: text(value.real_name) } : undefined
const parseRef: Parse<Ref> = value => {
  const { id, name } = record(value)
  const parsed = resourceId(id)
  return parsed === undefined ? undefined : { id: parsed, name: text(name) }
}
const parseStatus: Parse<Status> = value => {
  return isRecord(value) ? { id: finite(value.id), name: text(value.name), label: text(value.label), color: text(value.color) } : undefined
}
const parseNameOnly: Parse<{ name?: string }> = value => isRecord(value) ? { name: text(value.name) } : undefined
const parseRelationship: Parse<Relationship> = value => {
  const { id, type, issue } = record(value)
  const target = parseRef(issue)
  const kind = record(type)
  return target && { id: resourceId(id), type: { id: finite(kind.id), name: text(kind.name) },
    issue: { ...target, summary: text(record(issue).summary) } }
}

export function relationshipResourceId(value: ResourceId | undefined) {
  const numeric = Number(value)
  return /^\d+$/.test(String(value)) && Number.isSafeInteger(numeric) && numeric > 0 ? String(numeric) : undefined
}

export function relationshipFields(relation: Relationship) {
  const id = relationshipResourceId(relation.id)
  const targetId = relationshipResourceId(relation.issue.id)
  const type = relation.type?.name
  const typeId = relation.type?.id
  if (!id || !targetId || !type?.trim()) return undefined
  return { id, type, ...(typeId !== undefined ? { typeId } : {}),
    target: { id: targetId, title: relation.issue.summary || `Issue #${targetId}` } }
}

function parseRelationships(value: unknown) {
  // Full issue responses can omit the field or emit null when no links are visible.
  if (value === undefined || value === null) return []
  const relationships = list(value, parseRelationship)
  return Array.isArray(value) && value.length && !relationships?.length ? undefined : relationships
}

export function parseRelationshipSnapshot(value: unknown, issueId: string) {
  const issue = record(value)
  if (relationshipResourceId(resourceId(issue.id)) !== issueId || !parseRef(issue.project)) return undefined
  const relations = parseRelationships(issue.relationships)
  if (!relations) return undefined
  const fields = relations.flatMap(relation => relationshipFields(relation) ?? [])
  const expected = Array.isArray(issue.relationships) ? issue.relationships.length : 0
  return fields.length === expected ? fields : undefined
}
const versionName = (value: unknown) => text(value) ?? text(record(value).version) ?? text(record(value).name)

const parseCustomField: Parse<CustomField> = value => {
  if (!isRecord(value)) return undefined
  const field = record(value.field)
  // The API reports a type as either a name or an object holding the name.
  const type = text(value.type) ?? text(record(value.type).name)
  return {
    id: resourceId(value.id), name: text(value.name), type, value: value.value, possible_values: choices(value.possible_values),
    field: isRecord(value.field) ? { id: resourceId(field.id), name: text(field.name), possible_values: choices(field.possible_values) } : undefined,
  }
}

const parseAttachment: Parse<Attachment> = value => {
  const file = record(value)
  const id = resourceId(file.id), filename = text(file.filename)
  if (id === undefined || filename === undefined) return undefined
  return {
    id, filename, size: typeof file.size === 'string' ? file.size : finite(file.size), content_type: text(file.content_type),
    content: text(file.content), created_at: text(file.created_at), date_submitted: text(file.date_submitted),
    reporter: parsePerson(file.reporter), user_id: resourceId(file.user_id),
  }
}

const parseNote: Parse<Note> = value => {
  const note = record(value)
  const id = resourceId(note.id)
  if (id === undefined) return undefined
  return { id, text: text(note.text), created_at: text(note.created_at), attachments: list(note.attachments, parseAttachment),
    reporter: parsePerson(note.reporter), view_state: parseRef(note.view_state) }
}

function parseHistory(value: unknown): IssueDetail['history'] {
  if (!Array.isArray(value)) return undefined
  const events: IssueHistoryEvent[] = []
  const maxEvents = 50
  let truncated = value.length > maxEvents
  // Fixed field limits leave room for the rest of the detail reply, even after JSON escaping.
  const preview = (value: string, limit: number) => {
    if (value.length <= limit) return value
    truncated = true
    return value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
  }
  for (const item of value.slice(0, maxEvents)) {
    const { created_at, user, field, message, change } = record(item)
    const event = text(message) || text(record(field).label) || ''
    const changed = text(change) ?? ''
    if (!event && !changed) continue
    const person = parsePerson(user)
    events.push({
      at: preview(text(created_at) ?? '', 48),
      author: preview(person?.real_name || person?.name || '', 96),
      event: preview(event, 192),
      change: preview(changed, 384),
    })
  }
  if (value.length > 0 && !events.length && !truncated) return undefined
  return { events, truncated }
}

const parseIssue: Parse<Issue> = value => {
  const issue = record(value)
  const id = resourceId(issue.id), project = parseRef(issue.project)
  if (id === undefined || !project) return undefined
  return {
    id, project, summary: text(issue.summary), due_date: text(issue.due_date), handler: parsePerson(issue.handler), reporter: parsePerson(issue.reporter),
    status: parseStatus(issue.status), priority: parseStatus(issue.priority), severity: parseStatus(issue.severity),
    resolution: parseStatus(issue.resolution), reproducibility: parseStatus(issue.reproducibility), view_state: parseStatus(issue.view_state),
    category: parseNameOnly(issue.category), created_at: text(issue.created_at), updated_at: text(issue.updated_at),
    version: versionName(issue.version), target_version: versionName(issue.target_version), fixed_in_version: versionName(issue.fixed_in_version),
    description: text(issue.description), steps_to_reproduce: text(issue.steps_to_reproduce), additional_information: text(issue.additional_information),
    notes: list(issue.notes, parseNote), attachments: list(issue.attachments, parseAttachment), tags: list(issue.tags, parseNameOnly),
    custom_fields: list(issue.custom_fields, parseCustomField), history: parseHistory(issue.history),
    relationships: parseRelationships(issue.relationships),
  }
}

const parseProject: Parse<Project> = value => {
  const project = record(value)
  const ref = parseRef(project)
  if (!ref) return undefined
  return {
    ...ref, subProjects: list(project.subProjects, parseProject), subprojects: list(project.subprojects, parseProject),
    custom_fields: list(project.custom_fields, parseCustomField),
  }
}

// Stored project bindings by scope; entries that are not projects are dropped.
export function parseBindings(value: unknown): Record<string, BoundProject> {
  return Object.fromEntries(Object.entries(record(value)).flatMap(([scope, entry]) => {
    const { id, name, workspaceId, workspaceName } = record(entry)
    // Omit absent fields: storage rejects undefined values.
    return typeof id === 'string' && typeof name === 'string'
      ? [[scope, { id, name, ...(typeof workspaceId === 'string' ? { workspaceId } : {}), ...(typeof workspaceName === 'string' ? { workspaceName } : {}) }]]
      : []
  }))
}

export const parseProjects = (body: unknown): ProjectsResponse => {
  const { projects, project } = record(body)
  return { projects: list(projects, parseProject), project: parseProject(project) }
}
export const parseIssues = (body: unknown): IssuesResponse => ({ issues: list(record(body).issues, parseIssue) })
export const parseConfig = (body: unknown): ConfigResponse => ({
  configs: list(record(body).configs, config => {
    const { option, value: configured } = record(config)
    return typeof option === 'string' ? { option, value: configured } : undefined
  }),
})
export const parseFiles = (body: unknown): FilesResponse => ({ files: list(record(body).files, parseAttachment) })
