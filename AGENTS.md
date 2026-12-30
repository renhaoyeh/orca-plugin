# Agent instructions

## Platform support

- Maintain shared plugin functionality on Windows and macOS. A plugin with a
  documented platform-specific purpose, such as Xcode Storage on macOS, keeps
  its documented support scope.
- Use portable APIs for paths, process launches, and file handling. When the
  operating systems need different behavior, isolate it by platform and keep
  existing behavior working on both.
- Verify affected behavior on both supported platforms when available. Report
  which platforms were exercised directly, which were covered by fixtures, and
  any platform checks that remain unverified.

## MantisBT interface

- Before designing or changing the interface in `plugins/mantisbt`, consult
  `astryx.` as a design reference. Review the relevant layouts, components,
  and interactions before choosing how to implement the change.

## TypeScript

Before editing any `.ts` or `.tsx` file, read and apply
`.agents/skills/typescript-best-practices/SKILL.md`. It requires
`.agents/skills/principle-type-system-discipline/SKILL.md` first and refers to
`.agents/skills/principle-boundary-discipline/SKILL.md`. Read those too.

Also apply these when writing or changing code:

- `.agents/skills/principle-fix-root-causes/SKILL.md`
- `.agents/skills/principle-subtract-before-you-add/SKILL.md`
- `.agents/skills/principle-minimize-reader-load/SKILL.md`
