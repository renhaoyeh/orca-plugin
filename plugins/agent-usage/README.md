# Agent Usage

Open **Agent Usage** in Orca's right sidebar. Accounts with reported usage
appear in compact cards grouped by provider.

The meters default to used percentage. The header button switches between
Used and Left percentages and remembers the selection. Health tone reflects
used percentage in either mode. The refresh button reads Orca's latest
snapshot, and the panel rereads it every 15 minutes while visible.

Automatic Codex switching is optional and starts off. Select at least two
host-managed Codex accounts to add them to its private pool, then enable the
switch. It compares the lowest remaining quota across available session,
weekly, and monthly windows; it switches only when another selected account
has positive quota and leads the current account by at least 10 percentage
points. It checks every 15 minutes, uses only recent usage attributed to the
exact host account, and observes a 15-minute cooldown after each selection
attempt. System/default, WSL, SSH, and unknown targets are excluded. Turning
the option off stops its worker timer and never changes the selected account.

The sidebar shows the account selected in Orca, the next candidate based on
the latest snapshot, and the most recent confirmed automatic switch. The
worker reevaluates the candidate before switching. Open Agent Usage once after
Orca starts to start the timer. It continues after the panel closes while the
worker remains alive. Agent Usage remembers the opt-in, selected pool, and
cooldown in its own plugin storage.

Requires Orca 1.4.274 or later. The trusted worker runs
`orca account list --json` on the host that runs the plugin. It reads
Orca's current and inactive account meters and returns display data to the
panel. Orca manages provider refreshes.

Provider icons come from [Lobe Icons](https://github.com/lobehub/lobe-icons)
(`@lobehub/icons-static-png` 2.10.0, MIT).

## Global instructions

The **Global instructions** tab edits one shared Markdown file at
`~/.agents/AGENTS.md` in the local user's home directory on the machine running
Orca. Save writes this common file. The panel then offers exactly two system
entries: Codex at `~/.codex/AGENTS.md` and Claude Code at
`~/.claude/rules/orca-global-instructions.md`. Preview shows the reference
that Apply adds to the selected system entry. Orca syncs system entries and
rules to managed profiles at launch. Orca can leave an existing managed
Claude profile's own nonempty `rules` directory in place. Start a new Codex or
Claude Code session to load updated instructions.

The shared instructions draft also offers **Insert Orca workflow**. This is
optional: it appends reusable guidance about version-matched Orca orchestration,
user-selected model and account preferences, scoped implementation, review, and
verification. Review the draft and choose **Save instructions** to write it;
the insertion itself does not save or apply anything. To upgrade, refresh the
plugin and use the action to add the latest preset to an existing shared file;
an existing Orca workflow section prevents insertion of another copy. Existing
Codex references created by earlier plugin versions remain recognized.

For a newly installed user, the opt-in flow is to open **Global instructions**,
choose **Insert Orca workflow**, review the shared draft, and choose **Save
instructions**. Connect a Codex or Claude Code entry separately with Preview
and Apply.

```powershell
orca plugin check ./plugins/agent-usage --json
orca plugin test ./plugins/agent-usage --json
orca plugin dev load ./plugins/agent-usage --json
```
