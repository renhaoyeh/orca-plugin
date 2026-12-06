# Agent instructions

## TypeScript

Before editing any `.ts` or `.tsx` file, read and apply
`.agents/skills/typescript-best-practices/SKILL.md`. It requires
`.agents/skills/principle-type-system-discipline/SKILL.md` first and refers to
`.agents/skills/principle-boundary-discipline/SKILL.md`. Read those too.

Also apply these when writing or changing code:

- `.agents/skills/principle-fix-root-causes/SKILL.md`
- `.agents/skills/principle-subtract-before-you-add/SKILL.md`
- `.agents/skills/principle-minimize-reader-load/SKILL.md`

## External skills

Skills from other projects are managed with the [skills CLI](https://github.com/vercel-labs/skills)
and pinned in `skills-lock.json`. Do not copy or edit them by hand.

- Restore after cloning: `npx skills install -a codex`
- Add: `npx skills add <owner/repo> -s <skill> -a codex`, then add its license to
  `THIRD_PARTY_NOTICES.md`
- Update: `npx skills update -p`

`-a codex` installs only into `.agents/skills/`. Claude reads them through this file.
