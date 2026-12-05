// Tasks source projection: field selection, pagination, filtering and display data.
import * as asanaApi from './transport.ts';
import type { CustomField, Fetch, ListPage, Task } from './transport.ts';

type Cursor = string | null | undefined;
export type ProjectBrowse = { query: string; workspace_gid?: string; cursor?: string };
export type TaskBrowse = { project_gid?: string; workspace_gid?: string; cursor?: string; assigned_to_me: boolean; include_completed: boolean };
type Comment = { gid: string; author: string; authorGid: string | null; authorIdentified: boolean; authorNamed: boolean; authorPhotoUrl: string; authorPhoto?: string; at: string | null; text: string };
type Activity = Comment & { subtype: string; fallback: string };
export type TaskRow = ReturnType<typeof normalize> & { completed?: boolean; parent?: { gid: string; name: string } | null };

const taskFields = 'name,due_on,assignee.name,assignee.gid,num_subtasks,permalink_url,memberships.project.gid,memberships.section.name,custom_fields.gid,custom_fields.name,custom_fields.resource_subtype,custom_fields.display_value,custom_fields.number_value,custom_fields.text_value,custom_fields.enum_value,custom_fields.multi_enum_values,custom_fields.date_value,custom_fields.people_value.name';
const customField = (field: CustomField) => ({ gid: String(field.gid), name: field.name || 'Custom field', type: field.resource_subtype || field.type || 'text',
  value: field.number_value ?? field.text_value ?? field.enum_value ?? field.multi_enum_values ?? field.date_value ?? field.people_value ?? null,
  displayValue: field.display_value ?? field.enum_value?.name ?? field.multi_enum_values?.map(value => value.name).join(', ') ?? field.text_value ?? (field.number_value == null ? '' : String(field.number_value)),
});

export async function projectFields(token: string, project: string, request: Fetch = fetch) {
  const body = await asanaApi.getProject(token, project, { opt_fields: 'custom_field_settings.custom_field.gid,custom_field_settings.custom_field.name,custom_field_settings.custom_field.resource_subtype' }, request);
  return (body.data?.custom_field_settings || []).map(setting => customField(setting.custom_field));
}

async function asanaList<T>(readPage: (offset: string | null) => Promise<ListPage<T>>) {
  const items = [];
  let offset: string | null = null;
  do {
    const page = await readPage(offset);
    items.push(...(page.data || []));
    offset = page.next_page?.offset || null;
  } while (offset);
  return items;
}

const normalize = (task: Task, project?: string | null) => ({
  gid: task.gid, name: task.name || 'Untitled task', url: task.permalink_url || '', due: task.due_on || null,
  assignee: task.assignee?.name || null, assigneeGid: task.assignee?.gid || null, subtasks: task.num_subtasks || 0,
  section: task.memberships?.find(item => item.project?.gid === project)?.section?.name || null,
  customFields: (task.custom_fields || []).map(customField),
});

async function workspaceBrowsePage<T>(token: string, workspace: Cursor, cursor: Cursor, request: Fetch, readPage: (workspace: string, cursor: Cursor) => Promise<ListPage<T>>) {
  if (workspace) {
    const page = await readPage(workspace, cursor);
    return { items: page.data || [], next: page.next_page?.offset || null };
  }
  const { data } = await asanaApi.getUser(token, 'me', { opt_fields: 'workspaces.gid' }, request);
  const workspaces = [...new Set((data?.workspaces || []).map(item => item.gid))].sort();
  const separator = cursor?.indexOf(':') ?? -1;
  const index = cursor ? workspaces.indexOf(cursor.slice(0, separator)) : 0;
  if (cursor && (separator < 1 || index < 0)) throw Error('Invalid Asana cursor. Restart from the first page.');
  if (!workspaces.length) return { items: [], next: null };
  const gid = workspaces[index];
  const page = await readPage(gid, cursor?.slice(separator + 1) || undefined);
  const offset = page.next_page?.offset;
  const nextWorkspace = workspaces[index + 1];
  return { items: page.data || [], next: offset ? `${gid}:${offset}` : nextWorkspace ? `${nextWorkspace}:` : null };
}

// MCP keeps the Asana cursor even on a page with no matches.
export async function projectBrowsePage(token: string, { query, workspace_gid, cursor }: ProjectBrowse, request: Fetch = fetch) {
  const { items, next } = await workspaceBrowsePage(token, workspace_gid, cursor, request, (workspace, offset) =>
    asanaApi.listProjects(token, { workspace, offset, limit: 30, opt_fields: 'name,permalink_url,workspace.gid,workspace.name,archived' }, request));
  const nameQuery = query.trim().toLowerCase();
  return {
    projects: items.filter(item => (item.name || '').toLowerCase().includes(nameQuery)).map(item => ({
      id: item.gid, name: (item.name || '').slice(0, 500), url: item.permalink_url || '',
      workspace_id: item.workspace?.gid || null, workspace: item.workspace?.name || null, archived: item.archived === true,
    })),
    next_cursor: next,
  };
}

export async function taskBrowsePage(token: string, { project_gid: project, workspace_gid, cursor, assigned_to_me, include_completed }: TaskBrowse, request: Fetch = fetch) {
  const options = { limit: 30, completed_since: include_completed ? null : 'now',
    opt_fields: 'name,permalink_url,completed,created_at,due_on,assignee.name,num_subtasks,memberships.project.gid,memberships.project.name,memberships.section.name' };
  let items, next;
  if (assigned_to_me) {
    const workspace = project ? await projectWorkspace(token, project, request) : workspace_gid;
    if (project && !workspace) throw Error('Asana project has no workspace.');
    const page = await workspaceBrowsePage(token, workspace, cursor, request, (workspace, offset) =>
      asanaApi.listTasks(token, { ...options, offset, workspace, assignee: 'me' }, request));
    items = project ? page.items.filter(row => row.memberships?.some(item => item.project?.gid === project)) : page.items;
    next = page.next;
  } else {
    const page = await asanaApi.listProjectTasks(token, project, { ...options, offset: cursor }, request);
    items = page.data || [];
    next = page.next_page?.offset || null;
  }
  return {
    tasks: items.map(row => {
      const item = normalize(row, project);
      const projects = (row.memberships || []).filter(item => item.project?.gid).map(({ project, section }) =>
        ({ id: project.gid, name: project.name || '', section: section?.name || null }));
      const createdAt = typeof row.created_at === 'string' && Number.isFinite(Date.parse(row.created_at)) ? new Date(row.created_at).toISOString() : null;
      return { id: item.gid, title: item.name.slice(0, 500), url: item.url, completed: row.completed === true,
        created_at: createdAt, assignee: item.assignee, due: item.due, section: item.section, subtasks: item.subtasks, projects };
    }),
    next_cursor: next,
  };
}

// Asana stays the source of truth: this extension only reads it and never writes back.
export async function searchProjects(token: string, query: string, request: Fetch = fetch) {
  const me = (await asanaApi.getUser(token, 'me', { opt_fields: 'workspaces.name' }, request)).data || { workspaces: [] };
  const lists = await Promise.all((me.workspaces || []).map(workspace => asanaApi.searchWorkspaceProjects(token, workspace.gid, query, { count: 20, opt_fields: 'name' }, request)
    .then(page => (page.data || []).map(project => ({ gid: project.gid, name: project.name, workspace: workspace.name, workspaceGid: workspace.gid })))));
  return lists.flat();
}

// All: one page of the project's open tasks at a time; `next` continues it.
export async function projectTasksPage(token: string, project: string, offset: string | null = null, request: Fetch = fetch) {
  const page = await asanaApi.listProjectTasks(token, project, { completed_since: 'now', limit: 100, opt_fields: taskFields, offset: offset || null }, request);
  return { tasks: (page.data || []).map(task => normalize(task, project)), next: page.next_page?.offset || null };
}

export async function projectWorkspace(token: string, project: string, request: Fetch = fetch) {
  return (await asanaApi.getProject(token, project, { opt_fields: 'workspace.gid' }, request)).data?.workspace?.gid || null;
}

// Mine: Asana returns only the tasks assigned to the token owner; those in this project are kept.
export async function myProjectTasks(token: string, project: string, workspace: string, request: Fetch = fetch) {
  return (await asanaList(offset => asanaApi.listTasks(token, { assignee: 'me', workspace, completed_since: 'now', limit: 100, opt_fields: taskFields, offset }, request)))
    .filter(task => task.memberships?.some(item => item.project?.gid === project)).map(task => normalize(task, project));
}

export async function openSubtasks(token: string, parent: string, request: Fetch = fetch) {
  return (await asanaList(offset => asanaApi.listSubtasks(token, parent, { limit: 100, opt_fields: `completed,${taskFields}`, offset }, request)))
    .filter(task => !task.completed).map(task => normalize(task));
}

// Resolves null when the task was deleted.
export async function taskDetails(token: string, gid: string, project: string | null, request: Fetch = fetch) {
  try {
    const task = (await asanaApi.getTask(token, gid, { opt_fields: `notes,html_notes,completed,projects.gid,parent.name,parent.permalink_url,${taskFields}` }, request)).data;
    return { ...normalize({ ...task, gid }, project), notes: task.notes || '', htmlNotes: task.html_notes || '', completed: Boolean(task.completed),
      projects: (task.projects || []).map(item => item.gid),
      parent: task.parent ? { gid: task.parent.gid, name: task.parent.name || 'Untitled task', url: task.parent.permalink_url || '' } : null };
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
}

const subtypeFallback = (subtype: string) => subtype.replace(/[_-]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()).slice(0, 240) || 'Activity';

// Traverse the full task story feed once; comments retain their existing feed order.
export async function taskActivity(token: string, gid: string, request: Fetch = fetch, includeAuthorPhotos = false) {
  const authorFields = includeAuthorPhotos ? ',created_by.photo.image_36x36' : '';
  const stories = await asanaList(offset => asanaApi.listStories(token, gid, { limit: 100, opt_fields: `resource_subtype,text,created_at,created_by.name,created_by.gid${authorFields}`, offset }, request));
  const comments: Comment[] = [], activities: Activity[] = [];
  for (const story of stories) {
    const subtype = typeof story.resource_subtype === 'string' ? story.resource_subtype.trim() : '';
    if (!story.gid || !subtype) continue;
    const text = typeof story.text === 'string' ? story.text.trim() : '';
    const author = story.created_by?.name || 'Someone';
    const authorGid = story.created_by?.gid || null;
    const authorPhotoUrl = typeof story.created_by?.photo?.image_36x36 === 'string' ? story.created_by.photo.image_36x36 : '';
    const authorNamed = typeof story.created_by?.name === 'string' && !!story.created_by.name.trim();
    const authorIdentified = !!story.created_by && (!!authorGid || !!story.created_by.name || !!authorPhotoUrl);
    const at = story.created_at || null;
    if (subtype === 'comment_added') {
      if (text) comments.push({ gid: story.gid, author, authorGid, authorIdentified, authorNamed, authorPhotoUrl, text, at });
    } else {
      activities.push({ gid: story.gid, subtype, author, authorGid, authorIdentified, authorNamed, authorPhotoUrl, at, text, fallback: subtypeFallback(subtype) });
    }
  }
  return { comments, activities };
}
