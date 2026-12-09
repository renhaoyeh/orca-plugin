# Agent Usage

Open **Agent Usage** in Orca's right sidebar. Accounts with reported usage
appear in compact cards grouped by provider.

The meters default to used percentage. The header button switches between
Used and Left percentages and remembers the selection. Health tone reflects
used percentage in either mode. The refresh button reads Orca's latest
snapshot, and the panel rereads it every 15 minutes while visible.

Automatic Codex switching is optional and starts off. Use the checkbox at
the top right of each host-managed Codex account card to include it in the pool.
Once at least two cards show a check mark, enable the **Codex** switch.
These cards can be selected while their usage is unavailable. The worker
compares the lowest remaining quota across available session,
weekly, and monthly windows; it switches only when another selected account
has positive quota and leads the current account by at least 10 percentage
points. It checks every 15 minutes, uses only recent usage attributed to the
exact host account, and observes a 15-minute cooldown after each selection
attempt. System/default, WSL, SSH, and unknown targets are excluded. Turning
the option off stops its worker timer and never changes the selected account.

The sidebar shows the account selected in Orca, the next candidate based on
the latest snapshot, and the most recent confirmed automatic switch. Select
an account in the summary to highlight its usage card in place. The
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

The [Global Instructions plugin](../global-instructions/README.md) now manages
shared instructions for Codex and Claude Code.

## Development

```powershell
orca plugin check ./plugins/agent-usage --json
orca plugin test ./plugins/agent-usage --json
orca plugin dev load ./plugins/agent-usage --json
```
