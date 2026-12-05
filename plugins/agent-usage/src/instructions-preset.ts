/** Optional workflow guidance users can append to their shared instructions. */
export const orcaWorkflowPreset = `## Orca workflow

- For an Orca-managed worktree or an Orca Task and Dispatch ID, follow the version-matched orchestration instructions for that environment. Find the built-in orchestration skill (for example, run "orca skills get orchestration") to locate its guide.
- Follow the user's model, effort, and account preferences; do not assume particular models, accounts, or providers.
- When delegation fits an Orca-managed implementation task, assign implementation and focused tests to one worker. Keep planning, diff review, and final verification with the coordinator. Follow any task-specific instruction to work directly instead.
- Keep implementation within the assigned scope. Review the changes and run relevant verification.
- Report what changed, what verification found, and anything left to do.
`
