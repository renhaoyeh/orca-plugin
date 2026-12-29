import { record } from './json.ts'

export type AttachmentLink = { id: string; name: string; url: string; hosted: boolean }
export type FileRead = { id: string; offset: number }
export type FileChunk = { data: string; next: number | null }
export type Project = { id: string; name: string; workspaceId?: string; workspaceName?: string }
export type ConnectionState = { configured: boolean; url: string; workspaceId: string | null; scope?: string; binding?: Project | null; tab?: 'mine' | 'all'; showSubtasks?: boolean; editorSidebar?: EditorSidebar }
export type Issue = { id: string; title: string; status: string; assignee: string; url: string; section?: string; due?: string; subtasks?: number; attachments?: number; assigneeId?: string; customFields?: { id: string; name: string; type: string; displayValue: string; color?: string }[]; parent?: { id: string; title: string } | null }
export type IssueDetail = Omit<Issue, 'attachments'> & {
  description: string; descriptionHtml?: string; images?: { id: string; name: string; url: string }[]
  attachments?: AttachmentLink[]
  comments: { id: string; author: string; authorId?: string | null; authorIdentified?: boolean; authorNamed?: boolean; authorPhoto?: string; text: string; at?: string | null; attachments?: AttachmentLink[] }[]; commentsError: string
  activities?: { id: string; subtype: string; author: string; authorId?: string | null; authorIdentified?: boolean; authorNamed?: boolean; authorPhoto?: string; at?: string | null; text: string; fallback: string }[]
  activitiesError?: string; activitiesTruncated?: boolean; commentsTruncated?: boolean; truncated: boolean
}
export type Page<T> = { items: T[]; next: string | null }
export type EditorTask = { id: string; project: string }
export type EditorSidebar = { workspaceId: string; task: EditorTask | null }
export function validId(value: unknown): value is string { return typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) }
export function readEditorTask(text: string): EditorTask | undefined {
  if (!text.trim()) return undefined
  const { id, project } = record(JSON.parse(text))
  if (validId(id) && validId(project)) return { id, project }
}
declare module 'orca' {
  interface PluginPanelEvents {
    'sidebar.changed': { workspaceId: string }
  }
  interface PluginRequests {
    'paths.open': { input: { path: string }; output: { opened: true } }
    'sidebar.watchEditor': { input: { workspaceId: string; project: string | null }; output: null }
    'sidebar.read': { input: { workspaceId: string }; output: EditorSidebar | null }
    'sidebar.select': { input: EditorTask & { workspaceId: string }; output: { opened: boolean } }
    'sidebar.clear': { input: EditorTask & { workspaceId: string }; output: null }
    'view.openEditor': { input: (EditorTask & { workspaceId: string; fromLinkedTask?: true }) | undefined; output: { opened: true } }
    'connection.read': { output: ConnectionState }
    'connection.save': { input: { url: string; token: string }; output: ConnectionState }
    'connection.remove': { output: ConnectionState }
    'data.refresh': { output: { ok: true } }
    'project.read': { input: { id: string }; output: Project }
    'project.bind': { input: { scope: string; id: string }; output: Project }
    'tasks.selection.save': { input: { workspaceId: string; scope: string; project: string; id: string | null; revision?: string; expectedId?: string | null; expectedRevision?: string }; output: { ok: true } }
    'view.save': { input: { tab: 'mine' | 'all' }; output: { ok: true } }
    'subtasks.preference.save': { input: { enabled: boolean }; output: { ok: true } }
    'projects.list': { input: { cursor: string | null; query?: string }; output: Page<Project> }
    'issues.subtasks': { input: { id: string }; output: Issue[] }
    'issues.detail': { input: { id: string; project?: string }; output: IssueDetail }
    'images.preview': { input: FileRead; output: FileChunk }
    'attachments.download': { input: FileRead; output: FileChunk & { name: string; mime: string } }
    'attachments.play': { input: { id: string; workspaceId: string }; output: { opened: true } }
    'issues.list': { input: { project: string; cursor: string | null; tab?: 'mine' | 'all' }; output: Page<Issue> }
    'agent.options': { output: { workspaceId: string; agents: { id: string; name: string; default: boolean }[] } }
    'agent.launch': { input: { workspaceId: string; agent: string; prompt: string }; output: { started: true } }
  }
}
