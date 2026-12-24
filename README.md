# Orca plugins

Personal plugins for Orca on Windows and macOS. Each plugin has its own
manifest, source, tests and README under `plugins/`.

| Plugin | Description |
| --- | --- |
| [Agent Setup](plugins/global-instructions/README.md) | Set up shared instructions and MCP tools for Codex and Claude Code. |
| [Asana](plugins/asana/README.md) | Personal access token connection, project picker, read-only tasks and inline details/comments. |
| [MantisBT](plugins/mantisbt/README.md) | API token connection, project picker, read-only issues and inline details/comments. |
| [Git Identity](plugins/git-identity/README.md) | Repository Git identity editing, gh account discovery and per-repo push-account binding. |
| [Pi API Manager](plugins/pi-api-manager/README.md) | Encrypted OpenAI API accounts and per-project Pi terminal launch bindings. |
| [Xcode Storage](plugins/xcode-storage/README.md) | Review Xcode DerivedData disk usage and delete selected cache folders on macOS. |
| [Adobe XD](plugins/adobe-xd/README.md) | Export and reopen interactive previews from public XD shares. Includes MCP tools for inspecting and exporting designs. |

## Install from a checkout

Requires Orca and Node.js 22.6 or later. Run from the repository root.

```sh
git clone https://github.com/renhaoyeh/orca-plugin.git
cd orca-plugin

orca plugin install ./plugins/global-instructions --json
orca plugin install ./plugins/git-identity --json
orca plugin install ./plugins/xcode-storage --json   # macOS only
```

Asana and MantisBT need their MCP dependencies, so they load from their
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

When Orca asks for approval, review the access report and rerun the command it
prints with `--approve` and the fingerprint.

### Update

```sh
git pull
npm ci --prefix plugins/asana/mcp
npm ci --prefix plugins/mantisbt/mcp
npm ci --prefix plugins/adobe-xd/mcp
npm run build --prefix plugins/adobe-xd/mcp
orca plugin update --all --json
orca plugin dev reload --json
```

An update that asks for no new access keeps its approval; one that adds access
waits for approval, and Orca prints the command to approve it.

On macOS, a desktop worker with a limited PATH finds the Orca CLI through
`ORCA_CLI_COMMAND`, then the app bundle and standard Orca.app locations, then
PATH. For a custom installation, set `ORCA_CLI_COMMAND` or add the CLI to PATH.

## Development

Tests live next to the source in `src/`; Asana and MantisBT also have stdio
smoke tests in `mcp/`. Use Node.js 22.18 or newer to run tests that import
TypeScript. Review the access report before approving a code plugin.

```sh
orca plugin dev load ./plugins/git-identity --json
orca plugin validate ./plugins/git-identity --json
orca plugin test ./plugins/git-identity --json
orca plugin check ./plugins/git-identity --json
```

Type checking needs Node types at the repository root and the generated Orca types:

```sh
npm install --no-save --no-package-lock @types/node@22
orca plugin types ./plugins/git-identity --json
npx -y -p typescript tsc -p ./plugins/git-identity
```

Only source, manifests, tests and documentation belong in Git; generated `.orca/`
files, caches and secrets are ignored. Nothing is published or installed
automatically from this repository.

### UI styles

Plugin panels and editors use the shared design tokens in `styles/tokens.css`, except Asana and MantisBT, which retain their independent styles.
Compact settings panels also share `styles/compact.css`. Normal controls use a
muted background, a 1px theme border, a 6px radius and a 30px minimum height;
primary/destructive actions and selected states remain semantically distinct.
Keep data-rich editor layouts, icon-only controls, list rows and status colors
local to the plugin. Use Orca theme variables rather than hard-coded colors.

After changing shared styles, run `node scripts/sync-styles.mjs`. The generated
blocks are checked in so every plugin remains independently installable without
accessing files outside its package. Verify they are current with
`node scripts/sync-styles.mjs --check`. Do not edit generated blocks directly.

### External skills

The skills in `.agents/skills/` are checked in, with versions in
[`skills-lock.json`](skills-lock.json); [AGENTS.md](AGENTS.md) tells agents which
to read. Manage them with the [skills CLI](https://github.com/vercel-labs/skills):

- Restore: `npx skills install -a codex`.
- Add: `npx skills add <owner/repo> -s <skill> -a codex`, then record its license
  in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Update: `npx skills update -p`.
