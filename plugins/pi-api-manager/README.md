# Pi API Manager

Store OpenAI API keys once using Orca's encrypted plugin secrets, assign an
account and preferred model to individual local projects, then launch Pi in
Terminal mode. New worktrees of the same registered project use the same
assignment. Unassigned projects, other agents and remote hosts are untouched.
No API key is written to the repository, to Pi's auth file, or to the launch
command.

## Use

1. Install or dev-load the plugin in Orca and review the requested access.
2. Open **Pi API Manager**, add an account using its OpenAI Project API key,
   in the Global section, then select each local project in Orca to choose its account and model in the Project section. Global accounts are not applied automatically; the panel follows your selected workspace.
3. Launch a fresh Pi **Terminal** agent in an assigned workspace. The plugin
   uses the selected key and a dedicated per-account `PI_CODING_AGENT_DIR`
   below `~/.pi/orca-api-manager/`. This avoids a global Pi login overriding
   the assigned key. Pi can create its own profile/session files there.
4. Check OpenAI Analytics > Usage > Processing tiers to confirm
   `data sharing incentive tier` and monitor quota. The offered models were in
   the incentive list when this was built; model eligibility may change, quota
   is shared per model group. If a single request would exceed the remaining daily incentive quota, the entire request is billed at normal rates.

Manual `OPENAI_API_KEY` or `--api-key` overrides take precedence and the plugin
does not alter them. Other explicit Pi profile overrides are refused for a
managed project to prevent credential mixing. An explicitly selected supported
OpenAI model is preserved; otherwise the assigned default is used. Unsupported
explicit models are refused until a supported model is chosen or the project
is unassigned. Never bind a confidential project to a data-sharing key without
appropriate permission.

The hook is for new terminal launches, not restored sessions or Orca's native
structured Chat model catalog. Native Chat may still show a sign-in prompt
even with a project-level API key; use Terminal mode. Remote/SSH/WSL hosts are
not enabled in this version.

Removing an account clears its plugin-stored credential and local bindings;
it does not revoke the upstream API key. Existing running agents can retain
their environment until restarted. Other trusted local tools, plugins and
agent child processes may access their runtime environment; this plugin is
not a security sandbox.

## Icon attribution

The sidebar uses the official Pi logo geometry in Orca's theme color. This is
an independent integration, not an official Pi plugin. Source and MIT license:
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Development

From the repository root:

```sh
orca plugin validate ./plugins/pi-api-manager --json
orca plugin test ./plugins/pi-api-manager --json
orca plugin check ./plugins/pi-api-manager --json
orca plugin dev load ./plugins/pi-api-manager --json
```

No API request is sent by unit tests; they use synthetic credentials. Review
access and approve only when you intend to install/run it.
