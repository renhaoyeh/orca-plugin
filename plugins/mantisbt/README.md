# MantisBT

Read-only MantisBT browser in Orca's right sidebar and editor area. Its light palette, blue
widget headers, issue table, and activities use herdr-zed's MantisBT styling
adapted for the sidebar width. Requires Orca 1.4.276+.

The plugin supports **MantisBT 2.18.0** for browsing issues, managing comments,
and changing issue status and assignment. Assignee lookup requires access to
MantisConnect at `/api/soap/mantisconnect.php`. The plugin reads the project's
`handle_bug_threshold` over REST and passes it to the SOAP method
`mc_project_get_users` to find eligible users. Assignment changes use REST.

Click **MantisBT** in the status bar to open the issue list in the editor. Selecting
an issue opens Orca's right sidebar with its fields and activity. If the sidebar
is unavailable, the editor shows the details in its own resizable pane, or in
place of the list on a narrow editor. You can also
choose **Open MantisBT in Editor** from the command palette. The launcher uses the
`workspace:write` grant to open a reusable
`.orca/MantisBT` launcher in the current local workspace, so the main tab reads
**MantisBT**. Existing `.mantisbt-view` launchers still open in the MantisBT
editor. The main launcher contains no credentials or issue data. The sidebar
and editor use the same issue detail layout. The sidebar shows the
**Open MantisBT in editor** button whenever no issue is selected. The editor
opens connection settings on first use.

## Flow

- Enter the server URL and API token, then choose **Save connection** or press Enter.
  The panel keeps the form open so you can see the save result. Browse projects
  in the editor. Closing without saving discards the draft. Orca encrypts valid
  settings locally, and the next server read reports network or permission errors.
  A failed save preserves the prior secret.
- Never reuse an old token when changing servers. Enter a token for the new server.
  Tokens are never returned to the panel, imported from herdr-zed or stored in plaintext.
- Use the arrow next to the project name to search for and switch projects in place.
  Search uses the original five-minute project cache, recursive subproject flattening,
  deduplication and multiword matching against project and parent names. It never chooses
  the first project automatically.
- Explicit project selection persists per Orca project/folder + host + Mantis server URL.
  Workspace changes restore the correct binding. Changing the server does not accidentally
  reuse a project ID from another server. Binding writes revalidate scope after the read.
- Mine sends Mantis `filter_id=assigned` and follows every page. All loads original
  20-record server pages with Load more or Fetch all issues. Stop fetching keeps the
  completed pages. Both retain exact project membership and use
  the server's `bug_resolved_status_threshold`, not a guessed hardcoded resolved status.
  An empty filtered page may still have a next page. Tab preference persists.
  The panel keeps separate Mine/All pages. The worker shares recent issue, detail,
  and relationship reads across sidebar opens and clears them on refresh or reconnect.
- Collapsible groups follow Mantis status. Text search and multi-select filters apply
  to the loaded issues. Select multiple values within Reporter, Assignee, Status,
  Category, Priority or Severity and combine filters across those fields.
- Field display saves visibility and order separately for list fields and issue
  details for each Mantis server and project. The default list shows the issue
  number, title, status, assignee, due date when set and the `PM Priority for CC4 & IC8`
  custom field when available. Its value appears beside the issue number in the
  default list and in the field section of issue details. Under Field display → PM Priority colors,
  set or reset colors for the numbered levels 00–12 and any additional project values.
  Both views support project custom fields.
- Internal details include status, priority, severity, category, resolution, reproducibility,
  reporter, visibility, project, dates, tags, attachment count and custom fields. Original
  project field definitions type custom values and convert timestamp date fields.
- Description includes reproduction steps and additional information. Comments retain
  authors/dates and original chronological ordering. Parent/child relationships navigate
  inside the plugin; child reads exclude resolved/deleted issues. Back restores prior
  detail/list context. Reopening the sidebar restores the issue that was open for
  that workspace, server and project. Returning to the list clears that selection.
  From issue details, the issue number and Open original open the original issue in the browser.
- **Start work** below the issue title opens a dialog with the Agents available for the
  focused workspace. Choose which issue details to include and add your own instructions.
  The **Agent prompt preview** updates live and shows the exact text sent by **Start session**.
  Title, link, description and Activities are selected by default. Activities adds
  the text of issue notes and can be unchecked before launch.
  The handoff uses the selected issue content, targets the workspace ID revalidated
  at launch, and opens a new Agent using the user's Chat/CLI preference.
  It requires the `agent:launch` grant;
  it does not create a worktree or change MantisBT.

Status swatches use the configured server color when it supplies a hexadecimal color,
with standard Mantis colors as fallbacks. Attachment bodies/images are not downloaded; only counts
are shown. Notes are bounded to 16,000 characters and the first 30 comments to 1,500
characters each, with a shortening notice. History is in memory and limited to 30 steps.

Not ported: wide table, in-list child expansion,
original on-disk issue caches, attachment downloads or Tasks import.

## Source and access

The MantisBT implementation builds on herdr-zed's MantisBT source and API modules.
In Orca, `src/transport.ts` owns bounded REST requests and typed endpoints.
`src/source.ts` owns field definitions, the server-resolved threshold, filters, paging
and relationships. `src/client.ts` maps those records to the panel and MCP models.

The `mcp/*.mjs` bridge, server and smoke entry point use plain Node outside Orca's TypeScript loader.

The trusted Node worker requires:

- `secrets:own`: encrypted `connection.v1`, retaining the original plugin/storage identity.
- `storage:own`: nonsecret project bindings, Mine/All preference, field layouts, the open issue ID, and the editor details width.
- `workspace:read`: repository/folder/host context; no project file reads are performed.
- `agent:launch`: run Orca's installed-agent discovery and, after the person's explicit
  click, launch a new Agent in the revalidated current workspace.

Node fetch runs outside host capability enforcement, with the user's machine access.
It sends the token only to the configured Mantis server. REST requests use the
Authorization header. The plugin retries with Bearer authentication on 401/403
for reads and on 401 for comment posts. SOAP requests send the account login
and API token in the XML body as the username and password. Use HTTPS to
protect these credentials. The worker refuses redirects and escaped API paths,
has a 12-second per-request timeout, and does not echo response bodies or tokens in errors. The project list returns all
accessible projects with metadata in one response and has a 32 MiB limit. The SOAP
user list has a 12 MiB limit. Other API responses have a 4 MiB limit.
HTTP is permitted for legacy servers but visibly warns that tokens are
unencrypted.
Review these grants before approval.

## Use MantisBT from an Orca Agent

The plugin contributes **mantisbt** to Orca's MCP server list. It reads the
sidebar's selected issue and existing encrypted connection through the plugin's
worker. The worker passes only tool results back to the Agent.

- `get_current_issue` uses the latest selection from the sidebar or editor for the Agent's Orca project.
  It reads the selection on every call. Switching issues updates the result, and
  returning to the issue list clears it.
- `list_projects` searches projects and subprojects by name.
- `list_issues` takes a project ID and returns one page. It can filter to issues
  assigned to the API token's account and can include resolved issues. Continue with
  `next_page` when present, even if the page contains no issues.
- `get_issue` reads an issue by ID, including a resolved issue, with its description,
  reproduction steps, recent comments and attachment names.
- `list_issue_statuses` takes `issue_id` and returns the current status and the
  project's configured statuses. Each status includes its ID, name, and display
  label. MantisBT determines which changes your account can make.
- `list_issue_assignees` takes `issue_id` and returns the current assignee and a
  page of project users. Each user has an `id`, `name`, and `real_name`. An
  unassigned issue has `current: null`. Use `query` to filter by login or real name. Pass
  `next_page` as `page` until `next_page` is `null`.
- `update_issue` changes one field per call. Always provide `issue_id`.
  - For status, supply a numeric `status_id` or provide only `issue_id` to choose
    a new status by label. The form excludes the current status and has no default.
  - For assignee, set `field: "assignee"` to choose a project user in the form.
    Add `query` to narrow the list. If more than 64 options remain, enter a
    login or real name in the search form before choosing a user.
    To propose a user directly, pass their ID as `assignee_id`. Use
    `assignee_id: "me"` for the connected account or `assignee_id: null` to
    clear the assignment.
  - Review the change in a client that supports MCP forms. Select the confirmation
    checkbox and submit within 40 seconds. The tool returns `updated: false` if
    you decline or cancel. On success, it returns `status: "updated"`, `issue_id`,
    and the new `status_id` or `assignee_id`.
- `add_issue_comment` posts `text` as the connected MantisBT account. Omit `issue_id` to
  use the selected issue in the Agent's workspace, or provide it to target a specific issue.
  MantisBT applies the account's permissions and the server's default comment visibility.
  The tool reports whether the comment was posted or accepted for moderation. If the write
  times out, read the issue before trying again to avoid duplicate comments.
- `edit_issue_comment` replaces a comment with `text` when you explicitly ask for
  the edit. Provide both `issue_id` and `note_id`. The tool preserves the comment's
  visibility and returns both IDs with status `updated`.
- `delete_issue_comment` requests permanent deletion of a comment. Provide both
  `issue_id` and `note_id`. In a client that supports MCP confirmation forms,
  review the comment excerpt and select the confirmation checkbox within 40 seconds.
  MantisBT checks the comment again before deleting it. The tool returns both IDs
  with status `deleted` on success or `deleted: false` if you decline or cancel the form.

Use the comment's `id` from `get_issue` as `note_id`. The MCP integration test
exercises status changes, assignments, and comment operations against a local HTTP fixture.

For a development folder, install the dependencies on the Orca host with Node.js
22+ from the repository root:

```powershell
npm ci --prefix plugins/mantisbt/mcp
```

With MCP servers enabled on the host, reload and approve the development plugin.
Orca lists `mantisbt` under **Settings → MCP servers → From plugins**. Leave it
enabled for the desired Agent and workspace, and run it per Agent so that its
working directory identifies the workspace. The Agent must run on the same host
as the sidebar. On macOS, the worker resolves local directory aliases when
matching the Agent's working directory. The bridge listens on loopback and requires a
random local key. The launch hook only supplies the workspace ID for terminal Agents.

Start a new Codex or Claude chat in that workspace, check `/mcp`, then ask
“What MantisBT issue is open in this workspace?” The Agent calls the tool on
request, so switching issues does not send a new chat message.

## Validation

```powershell
orca plugin test ./plugins/mantisbt --json
orca plugin check ./plugins/mantisbt --json
orca plugin dev reload ./plugins/mantisbt --json
npm test --prefix plugins/mantisbt/mcp
```

Tests use mock HTTP, host context, encrypted storage and sidebar state transitions.
They cover flat `/users/me`, nested projects, non-default resolved thresholds, exact
membership, assigned-filter pagination, typed dates, details/comments/relationships,
server-scoped bindings, offline saving, response limits and safe errors.
