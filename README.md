# Orca plugins

Personal plugins for Orca on Windows and macOS. Each plugin has its own
manifest, source, tests and README under `plugins/`.

## Agent management

| Plugin | Description |
| --- | --- |
| [Agent Usage](plugins/agent-usage/README.md) | Account usage, reset times and optional automatic Codex account switching. |
| [Agent Setup](plugins/global-instructions/README.md) | Set up shared instructions and MCP tools for Codex and Claude Code. |

## Work tracking

| Plugin | Description |
| --- | --- |
| [Asana](plugins/asana/README.md) | Personal access token connection, project picker, read-only tasks and inline details/comments. |
| [MantisBT](plugins/mantisbt/README.md) | API token connection, project picker, read-only issues and inline details/comments. |

## Development utilities

| Plugin | Description |
| --- | --- |
| [Git Identity](plugins/git-identity/README.md) | Repository Git identity editing, gh account discovery and per-repo push-account binding. |
| [Xcode Storage](plugins/xcode-storage/README.md) | Review Xcode DerivedData disk usage and delete selected cache folders on macOS. |

## Design inspection

| Plugin | Description |
| --- | --- |
| [Adobe XD](plugins/adobe-xd/README.md) | Export and reopen interactive previews from public XD shares. Includes MCP tools for inspecting and exporting designs. |

## Install from a checkout

Installation requires Orca and Node.js 22.6 or later. Run these from the
repository root.

```sh
git clone https://github.com/renhaoyeh/orca-plugin.git
cd orca-plugin
```

Plugins without dependencies:

```sh
orca plugin install ./plugins/agent-usage --json
orca plugin install ./plugins/global-instructions --json
orca plugin install ./plugins/git-identity --json
orca plugin install ./plugins/xcode-storage --json   # macOS only
```

Asana and MantisBT need their MCP dependencies and are loaded from their
development folders:

```sh
npm ci --prefix plugins/asana/mcp
orca plugin dev load ./plugins/asana --json

npm ci --prefix plugins/mantisbt/mcp
orca plugin dev load ./plugins/mantisbt --json
```

Adobe XD must be built first:

```sh
npm ci --prefix plugins/adobe-xd/mcp
npm run build --prefix plugins/adobe-xd/mcp
orca plugin install ./plugins/adobe-xd/mcp/dist/orca-plugin --json
```

When Orca requests approval, review the access report and rerun the command it
prints with `--approve` and the generated fingerprint.

### Update

Pull the changes, refresh the dependencies and the Adobe XD build, then update
the installed plugins and reload the development ones:

```sh
git pull
npm ci --prefix plugins/asana/mcp
npm ci --prefix plugins/mantisbt/mcp
npm ci --prefix plugins/adobe-xd/mcp
npm run build --prefix plugins/adobe-xd/mcp
orca plugin update --all --json
orca plugin dev reload --json
```

An update that asks for no new access keeps its approval. One that adds access
waits for approval, and Orca prints the command to approve it.

On macOS, Git Identity, Asana, MantisBT, Agent Usage and Adobe XD can locate
the bundled Orca CLI when the desktop worker has a limited PATH. The worker
uses `ORCA_CLI_COMMAND` when supplied, then checks its app bundle and standard
Orca.app locations before falling back to PATH. For a custom installation
outside those locations, make the CLI available to the worker via PATH or set
`ORCA_CLI_COMMAND` in its environment.

## Development

TypeScript tests generally live alongside source in `src/`. Asana and MantisBT
also have stdio smoke tests in `mcp/`.

Run from the repository root:

```powershell
orca plugin dev load ./plugins/git-identity --json
orca plugin validate ./plugins/git-identity --json
orca plugin test ./plugins/git-identity --json
orca plugin check ./plugins/git-identity --json
```

Review the access report before approving a code plugin. Orca can load TypeScript and
components directly. For development, use Node.js 22.18 or newer to run tests that
import TypeScript. For type checking, install Node types at the repository root,
generate the Orca types, and run TypeScript against the plugin's config.

```powershell
npm install --no-save --no-package-lock @types/node@22
orca plugin types ./plugins/git-identity --json
npx -y -p typescript tsc -p ./plugins/git-identity
```

Generated `.orca/` types and screenshots, tool caches and local secrets are ignored.
Only source, manifests, tests and documentation belong in Git. Nothing is published
or installed automatically from this repository.

### External skills

The skills in `.agents/skills/` are checked into Git, with versions recorded in
[`skills-lock.json`](skills-lock.json). A normal clone already includes them.
[AGENTS.md](AGENTS.md) tells agents, including Claude Code, which skills to read.

Use the [skills CLI](https://github.com/vercel-labs/skills) from the repository
root to manage these files and keep the lockfile in sync.

- Restore missing skills with `npx skills install -a codex`.
- Add a skill with `npx skills add <owner/repo> -s <skill> -a codex`, then
  record its license in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Update project skills with `npx skills update -p`.
