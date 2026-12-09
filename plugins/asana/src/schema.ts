// Asana API response models. Each parser runs once, where a response enters; values that do not
// match the model are dropped, and downstream code trusts the types.
import { isRecord, record } from './json.ts'
import type { Project as BoundProject } from './protocol'

type Named = { gid: string; name?: string }
type Person = { gid?: string; name?: string }
type Option = { name: string; color?: string }
export type CustomField = {
  gid: string; name?: string; resource_subtype?: string; type?: string; display_value?: string
  number_value?: number; text_value?: string; enum_value?: Option; multi_enum_values?: Option[]
  date_value?: { date?: string; date_time?: string }; people_value?: Named[]
}
type User = { gid?: string; workspaces?: Named[] }
export type Project = Named & { permalink_url?: string; workspace?: Named; archived?: boolean }
export type ProjectDetail = { gid?: string; name?: string; workspace?: Named; custom_field_settings?: { custom_field: CustomField }[] }
export type Task = Named & {
  permalink_url?: string; due_on?: string; assignee?: Person; num_subtasks?: number; attachments?: Named[]
  memberships?: { project?: Named; section?: { name?: string } }[]; custom_fields?: CustomField[]
  completed?: boolean; created_at?: string; notes?: string; html_notes?: string; projects?: Named[]
  parent?: Named & { permalink_url?: string }
}
export type Story = { gid: string; resource_subtype?: string; text?: string; created_at?: string; created_by?: Person & { photo?: { image_36x36?: string } }; attachments?: Attachment[] }
export type Attachment = Named & { resource_subtype?: string; download_url?: string; view_url?: string; permanent_url?: string; size?: number }
export type ListPage<T> = { data?: T[]; next_page?: { offset: string } | null }
export type RecordResponse<T> = { data?: T }

export type Parse<T> = (value: unknown) => T | undefined

const text = (value: unknown) => typeof value === 'string' ? value : undefined
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const list = <T>(value: unknown, parse: Parse<T>) => Array.isArray(value) ? value.flatMap(item => parse(item) ?? []) : undefined

const parseNamed: Parse<Named> = value => {
  const { gid, name } = record(value)
  return typeof gid === 'string' ? { gid, name: text(name) } : undefined
}
const parsePerson: Parse<Person> = value => isRecord(value) ? { gid: text(value.gid), name: text(value.name) } : undefined
const parseOption: Parse<Option> = value => {
  const { name, color } = record(value)
  return typeof name === 'string' ? { name, color: text(color) } : undefined
}
const parseDate: Parse<{ date?: string; date_time?: string }> = value =>
  isRecord(value) ? { date: text(value.date), date_time: text(value.date_time) } : undefined

const parseCustomField: Parse<CustomField> = value => {
  const field = record(value)
  const gid = text(field.gid)
  if (gid === undefined) return undefined
  return {
    gid, name: text(field.name), resource_subtype: text(field.resource_subtype), type: text(field.type),
    display_value: text(field.display_value), number_value: finite(field.number_value), text_value: text(field.text_value),
    enum_value: parseOption(field.enum_value), multi_enum_values: list(field.multi_enum_values, parseOption),
    date_value: parseDate(field.date_value), people_value: list(field.people_value, parseNamed),
  }
}

export const parseTask: Parse<Task> = value => {
  const task = record(value)
  const gid = text(task.gid)
  if (gid === undefined) return undefined
  const parent = parseNamed(task.parent)
  return {
    gid, name: text(task.name), permalink_url: text(task.permalink_url), due_on: text(task.due_on),
    assignee: parsePerson(task.assignee), num_subtasks: finite(task.num_subtasks), attachments: list(task.attachments, parseNamed),
    memberships: list(task.memberships, membership => {
      const { project, section } = record(membership)
      return { project: parseNamed(project), section: isRecord(section) ? { name: text(section.name) } : undefined }
    }),
    custom_fields: list(task.custom_fields, parseCustomField),
    completed: typeof task.completed === 'boolean' ? task.completed : undefined,
    created_at: text(task.created_at), notes: text(task.notes), html_notes: text(task.html_notes),
    projects: list(task.projects, parseNamed),
    parent: parent && { ...parent, permalink_url: text(record(task.parent).permalink_url) },
  }
}

export const parseProject: Parse<Project> = value => {
  const project = record(value)
  const gid = text(project.gid)
  if (gid === undefined) return undefined
  return {
    gid, name: text(project.name), permalink_url: text(project.permalink_url), workspace: parseNamed(project.workspace),
    archived: typeof project.archived === 'boolean' ? project.archived : undefined,
  }
}

export const parseProjectDetail: Parse<ProjectDetail> = value => {
  const project = record(value)
  return {
    gid: text(project.gid), name: text(project.name), workspace: parseNamed(project.workspace),
    custom_field_settings: list(project.custom_field_settings, setting => {
      const custom_field = parseCustomField(record(setting).custom_field)
      return custom_field && { custom_field }
    }),
  }
}

export const parseUser: Parse<User> = value => {
  const user = record(value)
  return { gid: text(user.gid), workspaces: list(user.workspaces, parseNamed) }
}

export const parseStory: Parse<Story> = value => {
  const story = record(value)
  const gid = text(story.gid)
  if (!gid) return undefined
  const author = record(story.created_by)
  return {
    gid, resource_subtype: text(story.resource_subtype), text: text(story.text), created_at: text(story.created_at),
    attachments: list(story.attachments, parseAttachment),
    created_by: isRecord(story.created_by)
      ? { ...parsePerson(author), photo: isRecord(author.photo) ? { image_36x36: text(author.photo.image_36x36) } : undefined }
      : undefined,
  }
}

export const parseAttachment: Parse<Attachment> = value => {
  const attachment = record(value)
  const gid = text(attachment.gid)
  if (gid === undefined) return undefined
  return {
    gid, name: text(attachment.name), resource_subtype: text(attachment.resource_subtype),
    download_url: text(attachment.download_url), view_url: text(attachment.view_url), permanent_url: text(attachment.permanent_url),
    size: finite(attachment.size),
  }
}

// Stored project bindings by workspace scope; entries that are not projects are dropped.
export function parseBindings(value: unknown): Record<string, BoundProject> {
  return Object.fromEntries(Object.entries(record(value)).flatMap(([scope, entry]) => {
    const { id, name, workspaceId, workspaceName } = record(entry)
    // Omit absent fields: storage rejects undefined values.
    return typeof id === 'string' && typeof name === 'string'
      ? [[scope, { id, name, ...(typeof workspaceId === 'string' ? { workspaceId } : {}), ...(typeof workspaceName === 'string' ? { workspaceName } : {}) }]]
      : []
  }))
}

export const listOf = <T>(parse: Parse<T>) => (body: unknown): ListPage<T> => {
  const page = record(body)
  const offset = record(page.next_page).offset
  return { data: list(page.data, parse), next_page: typeof offset === 'string' ? { offset } : null }
}
export const recordOf = <T>(parse: Parse<T>) => (body: unknown): RecordResponse<T> => ({ data: parse(record(body).data) })
