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
panel to pick up the same shared file and existing connections.

## Agent Skills

Open **Agent Setup → Skills**, select the skills you want and click
**Save**. Start a new session in any project with the MantisBT MCP server enabled.

| Task | Codex | Claude Code |
| --- | --- | --- |
| Prioritize issues, group candidates for a shared fix and review reopened reports | `$mantis-triage` | `/mantis-triage` |
| Fill in the Resolve form from a completed fix and test results | `$mantis-resolve` | `/mantis-resolve` |
| Change fields, assignment or status | `$mantis-update` | `/mantis-update` |
| Find, add or remove issue relationships | `$mantis-link` | `/mantis-link` |

Select each skill separately. Give triage a list of issue IDs or a saved filter
and ask which bugs to tackle together. It recommends work one engineer can
handle in a session, flags pending decisions and separately assesses whether
one change could fix several issues. It leaves issue relationships untouched.

After selecting a project, ask `$mantis-triage 幫我撿單` or
`/mantis-triage What should I pick up?` to compare your unresolved assignments
with unassigned issues in Open status. Triage recommends work and retests
without assigning issues or starting a work session.

On startup and panel refresh, Agent Setup checks the copies under
`~/.agents/skills/<skill>` and `~/.claude/skills/<skill>` independently for each skill.
A managed installation on one side enables both, including upgrades from
the previous Codex-only version. Local edits or personal copies on either
side pause changes to both. With neither installed, setup stays manual.
Uncheck the skill and save to uninstall it and stop updates. Do this before
removing Agent Setup if you also want to remove the skill.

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

The starter template combines pstack skills with Orca delegation. When
**Update from template** is available, select it to review the proposed additions
and removals, then choose **Save instructions** to write the changes.

The update replaces the entire `## orca-agent-rule` section, upgrades the older
`## Orca workflow` section, or appends the rules if neither heading exists. It
preserves the other sections. Connected providers read the updated shared file
in subsequent agent sessions.

Open the **pstack** tab in Agent Setup, expand a group and select automatic triggers for new
chats. Saving with any skill selected installs the complete library under
`~/.agents/orca-pstack/`. Full workflows can read their supporting files
without enabling every skill globally. Clearing a box leaves files in place.
**Restore defaults** selects the same 26 skills as a new template. Each
skill applies when its task comes up. Unslop covers short replies even
when Poteto Mode is inactive.

- Poteto Mode, Architect and Swarm
- Fix Root Causes, Subtract Before You Add and Minimize Reader Load
- Guard the Context Window and Separate Before Serializing Shared State
- Prove It Works and Test Behavior Not Implementation
- Type System Discipline and Boundary Discipline
- Unslop and Technical Writing
- Why for decision history and Attack the Premise for repeated failed fixes
- Experience First, TypeScript Best Practices and Make Operations Idempotent
- Sequence Verifiable Units, TDD and Benchmark Checklist
- Automate Me, Create/Maintain Verification Skill and Encode Lessons In Structure

Keep extra model panels opt-in. Automate Me proactively captures durable conventions from repeated corrections, using only authorized relevant history and asking only when a decision is genuinely ambiguous. Create/Maintain Verification Skill applies when project verification guidance is absent or has drifted, and Encode Lessons In Structure applies when a correction recurs. For
example, How dispatches a worker for a walkthrough, while Recall consults
earlier conversations. Request either directly or enable it in the panel.

Template updates preserve saved selections. Use **Restore defaults** and
**Save instructions** to adopt the new selection in an existing setup.

### Poteto Mode in Orca

Existing users should choose **Update from template** and **Save instructions**
to get the delegation rule and supporting files. The coordinator reads
[the Orca adapter](pstack/orca.md) and the relevant original playbook.
It delegates substantial implementation and debugging even with Swarm off.
It keeps design, integration, review and final verification. Simple questions
and small edits stay local. Dispatched workers do not delegate recursively.

For delegated tasks, the adapter tells the coordinator to choose a tier and
query the execution host's model catalog. Quick assignments prefer lightweight
models such as Luna or Haiku. Standard assignments prefer GPT-6.2 Sol. Deep
assignments use Astra or a model suited to complex work. The catalog supplies
the worker's agent, model ID, and supported effort levels. Explicit user choices
and per-role settings take precedence. Check the Run and Task receipts to
verify which model a worker used.

The complete [Lauren Tan pstack distribution](https://github.com/cursor/plugins/tree/ab87fbc2134ca71833bfb23e44ac4cb398960053/harness/pstack/claude-code)
([MIT license](pstack/LICENSE)) includes 60 skills, 22 playbooks, agent
definitions, scripts, tests and illustrated guides. The installer restores
the original directory structure and bytes. Only the packaged test filenames
carry an extra `.asset` suffix so Orca does not run upstream tests as plugin
tests. The installation test checks the entire tree against the pinned digest.

New sessions use `skills/<id>/SKILL.md`. Old flat copies remain untouched
and inactive. If you customized an old copy, compare it with the corresponding
file under `skills/` before transferring your edits. Saves fill missing files
and preserve existing copies. The adapter maps upstream tools to Orca and
supports per-role model preferences in `~/.agents/orca-pstack/models.md`.
External plugins, runtimes and script dependencies are not installed.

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
