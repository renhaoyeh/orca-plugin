# Asana

Read-only Asana task browser in Orca's sidebar and editor area. The view follows Orca's
light or dark setting and uses a dedicated stylesheet for the project list,
task details, and loading placeholders.

## Open Asana

Select **Asana** in Orca's right sidebar. Click **Open Asana in editor** to open
the active workspace's Asana tab. You can also click **Asana** in the status bar.
The editor shows the selected project's tasks. Click the project name to search
for and select another project from the dropdown above the list.
Selecting a task opens its details in Orca's right sidebar and keeps the list
in place. Use **Open in Asana** in the task toolbar to open its web page.
Closing the details returns the sidebar to its editor button. The same button
is shown when the active workspace has no task selected in its editor.
Use the chevron next to a parent task to expand its subtasks in the list.
If Orca's sidebar cannot be opened, the editor uses its own task details pane.
Asana restores the editor's task details width when you open the editor again. You can
also choose **Open Asana in Editor** from the command palette.
The launcher uses the `workspace:write` grant to open a reusable
`.orca/Asana.asana-view` launcher in the current local workspace. The launcher
contains no credentials or task data. The sidebar and editor share the task detail layout.
In the sidebar, **Open task in editor** opens that task in a separate
editor tab using a local launcher with only the task and project IDs.

## Core behavior

- Personal access token edits save automatically after 650 ms without further edits;
  Enter saves immediately. Closing the panel flushes an idle pending draft. Like the
  original Asana source, saving a nonempty token does not itself perform an API login
  check; subsequent reads report authentication/access errors. Failed encrypted saves
  never fall back to plaintext or erase the prior token.
- Project search calls Asana workspace typeahead, as in the original implementation.
  It is not a filter of a previously loaded first page. Results show workspace names.
- Selecting a project saves a binding for the current Orca repository/folder and host.
  Reopening restores it; switching workspaces reloads the appropriate binding. Binding
  writes revalidate the scope after reading project information. A linked worktree uses
  the parent Orca project identity when available, matching the host project's scope.
- Mine is the default. It reads assigned open tasks across all pages of the Asana
  workspace, then filters project membership. All loads project open tasks a page at a
  time. Both use the original `completed_since=now` policy. Mine/All preference persists;
  the panel caches their loaded pages separately until refresh, reconnect or scope change.
- Tasks group by collapsible Asana Sections, retaining source order. Searching
  reveals matching tasks in every section. Dates are red when overdue and amber
  when due today. The active Mine/All
  control is accented. Search matches all typed words against loaded task names,
  assignees and sections. Rows include assignee, due date and subtask count.
- Clicking a task opens its notes, assignee, due date, Section, project, all returned
  custom fields, comments and Activity history inside the plugin. Enum fields use semantic colors when
  Asana provides an option color. Parent links and open subtasks navigate internally;
  Back restores the prior detail or filtered list. Comment dates are displayed.
  Comments and subtasks use the original all-page/open-item policies. Completed/deleted
  task previews are rejected. Detail history is in memory only.
- **Start work** below the task title opens a dialog with the Agents available for the
  focused workspace. Choose the task details or share its title and link, then select
  **Start session**.
  The handoff targets the workspace ID revalidated at launch and opens a new Agent using
  the user's Chat/CLI preference. It requires the `agent:launch` grant; it does not create
  a worktree or change Asana.
- Only an explicit **Open in Asana** press launches the browser. The panel uses
  read-only API requests and keeps a short-lived in-memory cache in the worker.
  Disconnect clears this plugin's local token.

## Source layout

The Asana implementation builds on herdr-zed's Asana source and API modules.
In Orca, `src/transport.ts` owns bounded GET requests and typed REST endpoints.
`src/source.ts` owns project typeahead, open-task policy, Mine membership, pagination
and comment filtering. `src/client.ts` maps those records to the panel and MCP models.

The `mcp/*.mjs` bridge, server and smoke entry point use plain Node outside Orca's TypeScript loader.

The first-version MantisBT plugin remains separate. Their panel/domain logic is no
longer a shared implementation; do not overwrite Asana with the Mantis source copies.

Not yet ported: configurable custom-field display/order, remembered selected task,
all-project aggregation and Tasks import.
Custom-field and due-date colors use accessible palettes for each theme.

## Access and security

Requires Orca 1.4.259+ and its trusted Node worker. Host capabilities:

- `secrets:own`: this plugin's encrypted token (`connection.v1`), never returned to the panel.
- `storage:own`: nonsecret repository/project bindings, Mine/All preference, and the editor's task details width.
- `workspace:read`: identify the active repository/folder/host, not read project files.
- `agent:launch`: list installed Agents and launch a new Agent in the current workspace
  only after the person reviews the prompt and clicks Launch.

The worker uses read-only Node fetch outside host capability enforcement, only to
`https://app.asana.com/api/1.0`. Every request rejects redirects, uses normal TLS,
has a 12-second timeout and a 4 MiB JSON-response limit. API errors do not echo bodies,
headers or tokens. No terminal/agent permissions and no herdr-zed credential migration.

Preview text is bounded to 16,000 notes characters, 30 comments and 30 recent Activity
events of 1,500 characters each; shortening is marked. Images and attachments are not downloaded.

## Read-only MCP tools

- `get_current_task` reads the latest task selection from the sidebar or editor
  in the caller's Orca workspace.
- `list_projects` lists projects, with optional `workspace_gid` and a case-insensitive
  project name filter (`query`).
- `list_tasks` lists incomplete tasks in a project (`project_gid`). Set
  `assigned_to_me` to limit the list to your tasks or `include_completed` to include
  completed tasks. Set `assigned_to_me` without a project to list your tasks across
  workspaces, including tasks without a project. Use `workspace_gid` to limit that
  view to one workspace. Summaries include creation time (`created_at` as an ISO timestamp or
  `null`), assignee, due date, project and completion state.
- `get_task` reads a task by `task_gid`, including completed tasks. Its reply includes
  the description, assignee, due date, and recent task history.

Pass Asana GIDs as strings. The list tools read one page at a time. Pass a non-null
`next_cursor` back as `cursor` with the same filters, even if the last page was empty.
Both detail tools default to 5 comments and 10 activity events. Use `comment_limit`
and `activity_limit` to request 0–30 of each. Truncation flags mark shortened history.

The tools use the encrypted Asana connection already saved by the plugin. The new
list and GID-based reads can access projects and tasks visible to that connection.
Agents must be in a recognized Orca workspace on the same host. On macOS, the
worker resolves local directory aliases when matching the Agent's working directory. When multiple
workspaces share a folder, the launch-provided workspace identity disambiguates them.
Requires Orca 1.4.276+ and Node.js 22+. Install MCP dependencies with
`npm ci --prefix plugins/asana/mcp` before loading the plugin.

## Development

```powershell
orca plugin dev load ./plugins/asana --json
orca plugin test ./plugins/asana --json
orca plugin check ./plugins/asana --json
orca plugin open local.asana --panel issues --json
```

Inspect/review the approval before enabling. Tests use mock HTTP/storage/host context,
not a real token. Live project discovery has also been verified on the local Orca host;
read-only task/detail API reads have also succeeded, including returned custom fields.
Real parent/subtask UI navigation still has only mocked coverage and depends on permissions.
Panel state tests cover token settings, project search, task navigation, view
caching and switching between worktrees with the same binding.
