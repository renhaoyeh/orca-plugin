# Git Identity

Pick the `gh` account a repository pushes with and set its commit author from that
account's profile, in Orca on macOS and Windows.
Open the Git Identity panel from its command or panel entry.

## Development

From this repository root:

```powershell
orca plugin dev load ./plugins/git-identity --json
orca plugin test ./plugins/git-identity --json
orca plugin check ./plugins/git-identity --json
```

Review approval before enabling. Requires Orca 1.4.274+, Git 2.31+, a recent GitHub
CLI, and a local Git working tree. No npm dependencies or build step.
The UI is currently English. `orca plugin types . --json` generates `.orca/types/`
for optional checking with a separately installed TypeScript (`tsc -p .`).

## Usage

1. Open the Git Identity panel. It shows one card per account discovered by
   `gh auth status`, with the commit author that account would set. The repository
   caption, technical scope, config origin and full paths stay out of the normal UI.
   Switching workspaces refreshes the current repository; Refresh also reloads external
   config changes, `gh` accounts and their profiles. No polling.
2. **Use** applies an account immediately: this repository pushes with it, and the commit
   author is set from its `gh` profile (the login when there is no public name). When the
   email is private, github.com accounts use `<id>+<login>@users.noreply.github.com`; on
   other hosts the author is left unchanged. With a worktree or command-level author
   override, only the push account changes.
3. The bound account is marked **Active** and shows the author Git uses now. If it
   switches but the author cannot be saved, or the author is changed elsewhere, the Active
   card keeps **Use** to set its profile author again without rebinding. If the profile
   itself could not be read, choose Refresh first. Display names Git cannot store (angle
   brackets, control characters, over 200 characters) are replaced by the login.
4. The last card, **None**, removes the push binding so Git uses your existing
   credentials; the author stays as it is. It is Active when no account is bound. Choose
   None before uninstalling if you want this plugin's repository routing removed.

## Git logo attribution

The sidebar icon is adapted as an inline path from the official Git logo by Jason Long,
licensed under CC BY 3.0: <https://git-scm.com/images/logos/downloads/Git-Icon-Black.svg>.

## Push routing (herdr-zed behavior)

The credential configuration follows `mods/herdr-zed-github/git-auth.js`: a host-specific
helper resets earlier helpers, answers only HTTPS `get` requests for the selected
host, clears ambient GitHub token overrides, and calls
`gh auth token --hostname <host> --user <login>` at credential-request time. `store` and
`erase` are ignored. Missing credentials fail closed. Tokens travel from gh to Git's
credential pipe, not through plugin state or Git config. `gh auth switch` is never run.

Unlike herdr-zed's per-command integration, a standalone plugin cannot inject flags
into Orca's Git implementation. These rules are therefore installed **only in the
repository's common Git config** (`.git/config`), affecting normal Git CLI operations
and all linked worktrees of this repo, not other projects or global gh selection.
The same host-specific authentication can also be used by fetch/pull, not just push.

The selected host gets two `url.https://<host>/.insteadOf` rules for `git@<host>:` and
`ssh://git@<host>/`, routing SSH-style URLs through HTTPS without modifying stored remote
URLs. A host-specific username is set alongside the helper. These are the same URL
forms supported by the original project; SSH host aliases and nonstandard ports are
not automatically converted. Existing local values for these exact keys are backed up
in `orca.githubbinding` in the same config, then restored on unbind or host change.
The backup can contain pre-existing custom helper text; it is never sent to the panel.
No token is requested or copied into that backup by the plugin. If managed values have
been edited externally, switching/removing refuses to overwrite them.

Explicit per-command credentials, other applications' own authentication, worktree
config overrides or more-specific URL rules can take precedence. Orca's native Push
has not been end-to-end verified; a config binding is not proof it uses these rules.
No push, commit, login or real credential lookup is performed when switching accounts.

## Commit author and safety

- Name/email writes affect future commits only; global/system settings and history stay
  unchanged. Worktree/command-level author overrides are read-only rather than pretending
  a repository-level write wins. Worker identity environment overrides are flagged;
  separate terminals or agents can have their own environments.
- Both author writes and push binding changes use the standard Git `config.lock`, edit
  a temporary config and publish atomically. Failed edits leave the original intact.
  Revisions, workspace changes, external locks and malformed input are checked.
- SSH/paired/WSL workspaces, bare repositories and non-Git folders are unavailable.
  Symlinked repository config is refused rather than followed or replaced.
- External config changes need Refresh; a write based on stale config is rejected.

## Access and verification

Runs a trusted Node worker with the user's OS access. Its sole host capability is
`workspace:read`, to find/revalidate the working tree. Git and gh subprocesses run
outside host capability enforcement. Repository config is written only when the user
chooses Use on a card. No terminal, agent, secret-storage or
plugin-storage capabilities are needed. The official `orca plugin open` CLI opens the
panel. The worker restores missing macOS HOME or Windows profile paths so Git and
gh can use the local user's configuration. On macOS the worker searches its
existing PATH first and then the usual Homebrew and MacPorts bin directories.
The Git credential helper later runs with the environment of the Git process
that invokes it, which must also be able to find gh.

Account discovery/profile reads require network and use gh-managed credentials; only
public account metadata is requested. Git's installed helper retrieves a token later
when Git requests credentials. Config and backup JSON do not contain a retrieved gh
token. Do not enable Git credential tracing while using real credentials.

Tests use fake host responses, disposable repositories and an isolated global config.
They cover author saves, account/profile handling, binding/switch/removal/restoration,
URL routing, stale/externally edited config, rollback and a credential protocol test
with a fake gh function. No real tokens or remote push are used in tests.
