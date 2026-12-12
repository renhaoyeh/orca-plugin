# Agent Setup for Codex and Claude Code

The **Agent Setup** sidebar panel manages
`~/.agents/AGENTS.md` in your home directory on the machine running Orca.
Codex and Claude Code can share this file through their system entries.

## Install

Requires Orca 1.4.274 or later. From the repository root, run
`orca plugin install ./plugins/global-instructions --json`. Review the access
report and rerun the approval command Orca prints. The trusted worker reads
and writes the shared Markdown file and provider instruction entries.

If you previously used the Global instructions tab in Agent Usage, open this
panel to pick up the same shared file and existing connections. Update Agent
Usage to the version in this checkout to remove the old tab.

## Windows tools

On Windows x64, **Agent Setup** shows a **Windows tools** section with a link
to the [latest MacKeys release on GitHub](https://github.com/renhaoyeh/mac-keys/releases/latest).

## Set up shared instructions

1. Open **Agent Setup** in Orca's right sidebar.
2. For an empty shared file, choose **Use starter template**, review the preview,
   and choose **Save instructions**.
3. Choose **Connect** for each provider you want to use. This adds a reference
   in `~/.codex/AGENTS.md` for Codex or `~/.claude/CLAUDE.md` for Claude Code.
4. Start a new agent session to load the shared instructions. Orca syncs system
   entries and rules to managed profiles at launch. An existing managed Claude
   profile can keep its own nonempty `rules` directory.

## Update the template

The starter template covers task-based model selection, escalation to a higher
tier, and verification. When
**Update from template** is available, select it to review the proposed additions
and removals, then choose **Save instructions** to write the changes.

The update replaces the entire `## orca-agent-rule` section, upgrades the older
`## Orca workflow` section, or appends the rules if neither heading exists. It
preserves the other sections. Connected providers read the updated shared file
in subsequent agent sessions.

Under **Shared instructions**, choose a **Work mode** for implementation. Lean
keeps work in the current chat, Standard delegates as needed, and Deep splits
independent work across agents. **Model budget** adjusts reasoning effort across
roles. **Restore defaults** previews Standard mode, Balanced effort and the default
review settings. Both actions preserve the models in your shared instructions.

**Automatically request independent review** is on
by default. Turn it off to have agents verify their own work and start a separate
reviewer only when you explicitly ask for one.

With automatic review on, select **Prefer cross-provider review** to prefer
Claude ↔ Codex review. Clear it to use a separate reviewer from the same provider
by default. Choose **Save instructions** to apply your choices to new sessions.

The bundled template lives in [src/instructions-preset.ts](src/instructions-preset.ts).
Reload or update the plugin to distribute template changes.

## Plugin updates

When the panel opens, it compares the installed version with the latest
[GitHub release](https://github.com/renhaoyeh/orca-plugin/releases) of this
repository. If the release is newer, a notice appears with **Update plugins**,
which starts an agent in the current workspace to follow the Update section of
the repository README. The agent asks before approving any new access. A missing
release or an unreachable GitHub never shows a notice.

To publish an update, give every plugin the same new version in its
`orca-plugin.json`, push, then create a release whose tag is `v` plus that
version, for example `gh release create v0.2.0`.

## Migrate legacy Claude rules

If Claude Code shows **Using legacy rules file**, choose **Preview migration**
to review the changes. Confirm to move the shared reference to
`~/.claude/CLAUDE.md` and remove the legacy rules file containing only that
reference.

## Development

```powershell
orca plugin check ./plugins/global-instructions --json
orca plugin test ./plugins/global-instructions --json
orca plugin dev load ./plugins/global-instructions --json
```

Provider icons come from [Lobe Icons](https://github.com/lobehub/lobe-icons)
(`@lobehub/icons-static-png` 2.10.0, MIT).
The GitHub mark comes from [Octicons](https://github.com/primer/octicons) (MIT).
