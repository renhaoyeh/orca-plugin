import type { SearchCatalog, SearchQuery } from './search-types.ts'
import { record } from './json.ts'

export type Project = { id: string; name: string; workspaceId?: string; workspaceName?: string }
export type ConnectionState = { configured: boolean; url: string; workspaceId?: string | null; editorSource?: string; scope?: string; binding?: Project | null; tab?: 'mine' | 'all' }
export type Issue = { completed?: boolean; statusId?: number; statusName?: string; statusColor?: string; priority?: string; priorityId?: number; severity?: string; category?: string; version?: string; targetVersion?: string; fixedVersion?: string; resolution?: string; reproducibility?: string; reporter?: string; viewStatus?: string; projectName?: string; createdAt?: string; updatedAt?: string; noteCount?: number; attachmentCount?: number; tags?: string[]; id: string; title: string; status: string; assignee: string; url: string; section?: string; due?: string; subtasks?: number; assigneeId?: string; customFields?: { id: string; name: string; type: string; displayValue: string; color?: string }[]; parent?: { id: string; title: string } | null }
type IssueImage = { id: string; name: string }
type IssueAttachment = IssueImage & { image?: boolean; at?: string | null; author?: string; authorId?: string }
export type IssueHistoryEvent = { at: string; author: string; event: string; change: string }
export type IssueRelationship = { id: string; type: string; typeId?: number; target: { id: string; title: string; url: string } }
export type IssueDetail = Issue & { relationships?: IssueRelationship[]; projectId?: string; description: string; narrative?: { description: string; steps: string; additionalInformation: string }; reproductionSteps?: string; attachments?: IssueAttachment[]; comments: { id: string; author: string; text: string; at?: string | null; images?: IssueImage[]; attachments?: IssueAttachment[] }[]; history?: { events: IssueHistoryEvent[]; truncated: boolean }; commentsError: string; truncated: boolean }
export type Page<T> = { items: T[]; next: string | null }
export type ActivityOrder = 'oldest' | 'newest'
export type FieldSurface = 'list' | 'detail'
export type FieldOption = { id: string; name: string; choices?: string[] }
export type FieldPreference = { id: string; visible: boolean }
export type PriorityColor = { value: string; color: string }
export const builtInFilterFields = {
  statusIds: 'Status', handlerIds: 'Assignee', reporterIds: 'Reporter', categories: 'Category',
  priorityIds: 'Priority', severityIds: 'Severity', resolutionIds: 'Resolution', versions: 'Version',
  targetVersions: 'Target version', fixedVersions: 'Fixed in version', dates: 'Date range',
} as const
export type BuiltInFilterKey = keyof typeof builtInFilterFields
export function isBuiltInFilterKey(key: string): key is BuiltInFilterKey {
  return Object.hasOwn(builtInFilterFields, key)
}
export const groupFields = {
  status: 'Status', assignee: 'Assignee', priority: 'Priority', severity: 'Severity',
  category: 'Category', reporter: 'Reporter', resolution: 'Resolution', version: 'Version', targetVersion: 'Target version',
} as const
type StandardGroupKey = keyof typeof groupFields
export type GroupKey = StandardGroupKey | `custom:${string}`
export function isStandardGroupKey(key: string): key is StandardGroupKey {
  return Object.hasOwn(groupFields, key)
}
export function isGroupKey(key: unknown): key is GroupKey {
  return typeof key === 'string' && (isStandardGroupKey(key) || /^custom:.+/s.test(key))
}
export type FieldLayout = Partial<Record<FieldSurface, FieldPreference[]>> & {
  hiddenFilterFields?: BuiltInFilterKey[]
  priorityColors?: PriorityColor[]
  groupOrders?: Partial<Record<GroupKey, string[]>>
  defaultStatusGroupOrder?: string[]
}
type FieldProject = { project: string; url: string }
type ViewKey = IssueSelection & { tab: 'mine' | 'all' }
export type IssueView = { filters: import('./panel-state').Filters; query: string; collapsedSections?: string[] }
type IssueSelection = { project: string; scope: string }
export type IssueTarget = IssueSelection & { id: string; url: string }
export type CommentFile = { name: string; content: string }
export type IssueChange = { kind: 'comment'; text: string; uploadId?: string }
export const commentFileLimit = 10
export const commentFileLimitMiB = 8
export const commentFileLimitBytes = commentFileLimitMiB * 1024 * 1024
// Orca's panel request admission allows 64 KiB of structured-clone data.
export const commentFileChunkLength = 40 * 1024
export const commentFilesUncertain = 'Comment attachments may have been saved. '
export type SidebarIssue = IssueSelection & { id: string; workspaceId: string }
export type EditorIssue = { id: string; project: string; source: string }
export function validIssueId(value: unknown): value is string { return typeof value === 'string' && /^\d+$/.test(value) }
export function readEditorIssue(text: string): EditorIssue | undefined {
  if (!text.trim()) return undefined
  const { id, project, source } = record(JSON.parse(text))
  if (validIssueId(id) && validIssueId(project) && typeof source === 'string' && /^[a-f0-9]{64}$/.test(source)) return { id, project, source }
}
declare module 'orca' {
  interface PluginPanelEvents {
    'sidebar.issueSelected': SidebarIssue
  }
  interface PluginRequests {
    'paths.open': { input: { path: string }; output: { opened: true } }
    'view.openSidebar': { input: SidebarIssue; output: { opened: boolean } }
    'view.openEditor': { input: (IssueSelection & { id: string; workspaceId: string }) | undefined; output: { opened: true } }
    'connection.read': { output: ConnectionState }
    'connection.save': { input: { url: string; token: string }; output: ConnectionState }
    'connection.remove': { output: ConnectionState }
    'data.refresh': { output: { ok: true } }
    'project.bind': { input: { scope: string; id: string }; output: Project }
    'view.read': { input: ViewKey; output: IssueView | null }
    'view.remember': { input: ViewKey & { view: IssueView }; output: { ok: true } }
    'view.save': { input: { tab: 'mine' | 'all' }; output: { ok: true } }
    'projects.list': { input: { cursor: string | null; query?: string }; output: Page<Project> }
    'fields.read': { input: FieldProject; output: FieldLayout }
    'fields.catalog': { input: FieldProject; output: FieldOption[] }
    'fields.save': { input: FieldProject & { layout: FieldLayout }; output: FieldLayout }
    'fields.groupOrder.save': { input: FieldProject & { groupBy: GroupKey; order: string[] }; output: FieldLayout }
    'fields.statusGroupOrder.default.save': { input: FieldProject & { order: string[] }; output: FieldLayout }
    'issues.subtasks': { input: { id: string; source?: string }; output: Issue[] }
    'issues.detail': { input: { id: string; project?: string; source?: string }; output: IssueDetail }
    'activities.order.read': { output: ActivityOrder }
    'activities.order.save': { input: ActivityOrder; output: { ok: true } }
    'issues.change': { input: IssueTarget & { change: IssueChange }; output: { status: 'posted' | 'pending_moderation' } }
    'issues.commentFiles.stage': { input: { target: IssueTarget; uploadId: string; offset: number; chunk: string }; output: { ok: true } }
    'images.preview': {
      input: { issueId: string; fileId: string; source?: string; offset?: number }
      output: { data: string; next: number | null }
    }
    'issues.selection.read': { input: IssueSelection; output: { id: string | null; revision?: string } }
    'issues.selection.save': { input: IssueSelection & { id: string | null; revision?: string; expectedId?: string; expectedRevision?: string }; output: { ok: true } }
    'issues.search': { input: { project: string; cursor: string | null; query: SearchQuery }; output: Page<Issue> }
    'issues.catalog': { input: { project: string }; output: SearchCatalog }
    'issues.count': { input: { project: string; query: SearchQuery }; output: number }
    'agent.options': { output: { workspaceId: string; agents: { id: string; name: string; default: boolean }[] } }
    'agent.launch': { input: { workspaceId: string; agent: string; prompt: string }; output: { started: true } }
  }
}
