const ruleHeading = 'orca-agent-rule'
const workflow = `## ${ruleHeading}

- In an Orca worktree or with an Orca Task and Dispatch ID, use Orca's built-in orchestration guide for the dispatch procedure. Run \`orca skills get orchestration\` to read the guide shipped with the CLI.
- Follow the user's model, effort, account, and delegation preferences. The coordinator clarifies requirements, sets scope and acceptance criteria, and decides what to dispatch. The worker implements the assignment, runs focused tests, and reports results or blockers.
- Do the work inside Orca first: use Orca's browser for web pages and the \`orca\` CLI for terminals and worktrees. Control the user's computer (\`orca computer\`, Computer Use, or desktop input) only when Orca cannot do the task, and ask the user before starting.`

const workingStyle = `### Working style

- On the first message, restate the goal and the smallest change that meets it, then proceed. Open every worker brief and the final report with the goal.
- Reversible work proceeds without asking: present the result and let the user correct it. Pause only for irreversible or outward-facing actions (force-push to shared branches, deploys, deleting data, messages to others).
- When a fork can be settled by running something, run a small prototype instead of asking.
- Give a real judgment when asked whether to do something or add scope. Push back or say "this doesn't earn its place" when true; agreement is not the default.
- Reports lead with what changed for the user. Label each claim as measured, inferred, or guess. Never hand the user a check you could run yourself.`

const sameFamilyReview = 'For independent reviews, use a separate reviewer from the coordinator\'s family.'
const crossFamilyReview = 'For independent reviews, prefer the other family (Claude ↔ Codex). If the other family is unavailable, use a separate reviewer from the coordinator\'s family.'
const reviewRulePrefix = "- Keep the coordinator's model family for implementation workers. "
const reviewRule = (rule: string) =>
  reviewRulePrefix + rule + ' Use the routine tier and Standard speed. Honor explicit user choices first.'
const crossFamilyReviewRule = reviewRule(crossFamilyReview)
const crossFamilyReviewRules = [
  crossFamilyReviewRule,
  reviewRule('For independent reviews, check the other family\'s selected account with `orca account list --json`. Prefer the other family (Claude ↔ Codex) when its recent quota snapshot shows sufficient room across its reported limits. If its quota is low, exhausted, or unknown, or the other family is unavailable, use a separate reviewer from the coordinator\'s family.'),
  reviewRule("For independent reviews, prefer the other family (Claude ↔ Codex) when its quota is known to be sufficient. If its quota is low, exhausted, or unknown, or the other family is unavailable, use a separate reviewer from the coordinator's family."),
  reviewRulePrefix + 'For reviews, use the other family (Claude ↔ Codex) at the routine tier. Use Standard speed; honor explicit user choices first.',
]
const sameFamilyReviewRule = reviewRule(sameFamilyReview)

const modelSelection = (preferCrossFamilyReview: boolean) => `### Model selection

- Start with task complexity and minimize total tokens, including repeated context, reviews, and rework. Keep a tiny follow-up in the current session when handing it off would cost more. The current session's model is the coordinator; change it through Orca's model picker when appropriate.
- Keep straightforward work in one session. Move a blocked \`haiku\` / \`luna\` worker up to the routine tier if the work still warrants delegation; beyond that, follow **Escalation**.
${preferCrossFamilyReview ? crossFamilyReviewRule : sameFamilyReviewRule}

### Worker launch

This overrides the orchestration guide's "add --model only if the user named one": the tiers below count as the user naming a model.

Every \`worker-start\` and \`agent launch\` MUST pass \`--model\` and \`--effort\`. Omitting \`--model\` launches whatever default Orca lists for that agent, often a higher tier than the task needs.

- Create reviews, rechecks, and other supporting work as child Tasks of the work they support. Pass \`--run <run_id> --parent <task_id>\` when creating the child with \`worker-start --spec\` or \`task-create\`.
- If the work exists only in the current chat, create a Run for the goal if needed and create one parent Task for the user's request on the first delegation. The coordinator owns that Task, reuses it for follow-ups, and updates its status when the work is resolved.
- Run \`orca agent models --agent <agent>\` once per session before the first launch.
- Pass the tier's family alias when the list has one (Claude: \`haiku\` / \`sonnet\` / \`opus\`); otherwise pass the newest listed ID of the tier family (Codex: \`luna\` / \`sol\` / \`terra\`).
- Never copy model IDs or version numbers from memory or these instructions; Orca's list changes as models update. If a family is not listed, use the closest available model for the task's complexity.

| Task                                                          | Claude          | Codex          |
| ------------------------------------------------------------- | --------------- | -------------- |
| Small, well-defined or mechanical change                      | \`haiku\` low     | \`luna\` low     |
| Everything else, including design and review                  | \`sonnet\` medium | \`sol\` medium   |
| Browser verification of a running site through Orca's browser | \`sonnet\` medium | \`terra\` medium |
| Consultation only (see **Escalation**)                        | \`opus\` medium   | \`sol\` high     |

When unsure, use the "Everything else" row. Keep the tier's model and adjust only the effort: one step up for the hardest or subtlest work, one step down for routine work.

### Escalation

- Never start an implementation or review worker on the consultation tier unless the user asks for it.
- A mid-tier session or worker decides for itself whether to consult the higher tier. Good reasons: two failed attempts at the same problem, a design choice that is expensive to reverse, or a high-risk change (data loss, security, persisted state) it cannot verify itself.
- Before the third attempt, write down the premise the first two fixes shared and test it directly. Two failures on one premise mean the premise is wrong, not the patch.
- Consult with one narrow question and only the context needed to answer it. The consultant advises read-only; the asker still does the work.
- Consult through an Orca worker, not a built-in subagent or advisor. The coordinator starts it; a dispatched worker asks the coordinator to do so with Orca's \`ask\`.
- After two failed attempts, prefer the other family if its quota is known to be sufficient. If its quota is low, exhausted, or unknown, or the other family is unavailable, consult the same family and say so. For other reasons, consult the same family.
- If Orca is unavailable, tell the user instead of consulting another way.
- Tell the user in one line when you consult and why.`

const verification = `### Verification

1. Define the expected result and what existing behavior to preserve before editing. Reproduce bugs yourself first, on the surface where they occur. Ask the user only when you can state why you cannot reach it.
2. Verify against the real artifact (run the feature, read the actual value, inspect the diff), not a proxy such as "it compiles". Exercise the normal entry point and affected edge cases. Run focused tests and inspect visual changes at the relevant size. Script a check when you can. When a check fails, suspect how you observed before suspecting the system.
3. For a bug, fix the first place the system went wrong and ship only what the evidence justifies: a change that "might help" is a hypothesis, not a fix. The original repro must now pass; a unit test shows branch behavior, not that the bug is gone. Land the failing repro or test before the fix.
4. Check small, low-risk changes directly. For changes to behavior, interfaces, persisted state, or component interactions, use a separate read-only Orca reviewer. Share the exact change scope, acceptance criteria, and existing test evidence.
5. Fix blocking findings and recheck affected behavior. The coordinator verifies the final diff and reports what passed, what was tested with fixtures, and what remains unverified. An inconclusive result or a check on the wrong surface is not a pass: list it as unverified. For a bug, paste the failing-then-passing output.`

const workflowPreset = (preferCrossFamilyReview: boolean) =>
  [workflow, workingStyle, modelSelection(preferCrossFamilyReview), verification].join('\n\n') + '\n'
export const orcaWorkflowPreset = workflowPreset(false)
function markdownHeadings(text: string) {
  const headings: { level: number; title: string; start: number }[] = []
  const reviewRules: { start: number; end: number; crossFamily: boolean }[] = []
  let fence: { marker: string; start: number; maxIndent: number } | undefined
  let commentStart: number | undefined
  let paragraph: { start: number; end: number; title: string } | undefined
  for (const line of text.matchAll(/[^\r\n]+/g)) {
    if (paragraph && !/^\r?\n$/.test(text.slice(paragraph.end, line.index))) paragraph = undefined
    if (commentStart !== undefined) {
      if (line[0].includes('-->')) commentStart = undefined
      continue
    }
    if (fence) {
      const close = /^( *)(`{3,}|~{3,})[ \t]*$/.exec(line[0])
      if (close && close[1].length <= fence.maxIndent && close[2][0] === fence.marker[0] &&
        close[2].length >= fence.marker.length) fence = undefined
      continue
    }
    const marker = /^( {0,3})((?:[-+*]|\d{1,9}[.)]) +)?(`{3,}|~{3,})/.exec(line[0])
    if (marker) {
      paragraph = undefined
      fence = { marker: marker[3], start: line.index, maxIndent: 3 + (marker[2] ? marker[1].length + marker[2].length : 0) }
      continue
    }
    if (/^ {0,3}<!--/.test(line[0])) {
      paragraph = undefined
      if (!line[0].includes('-->')) commentStart = line.index
      continue
    }
    if (line[0].startsWith(reviewRulePrefix)) {
      const rule = line[0].trimEnd()
      const crossFamily = crossFamilyReviewRules.includes(rule)
      if (crossFamily || rule === sameFamilyReviewRule) {
        reviewRules.push({ start: line.index, end: line.index + rule.length, crossFamily })
      }
    }
    const heading = /^ {0,3}(#{1,2})(?:[ \t]+(.*)|$)/.exec(line[0])
    const underline = /^ {0,3}(=+|-+)[ \t]*$/.exec(line[0])
    if (heading) {
      const title = (heading[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim().toLowerCase()
      headings.push({ level: heading[1].length, title, start: line.index })
      paragraph = undefined
    } else if (underline) {
      if (paragraph) headings.push({ level: underline[1][0] === '=' ? 1 : 2, title: paragraph.title, start: paragraph.start })
      paragraph = undefined
    } else if (/^(?: {4}|\t)|^ {0,3}(?:[><]|#{3,6}(?:[ \t]|$)|(?:[-+*]|\d{1,9}[.)])[ \t])/.test(line[0]) || !line[0].trim()) {
      paragraph = undefined
    } else {
      const title = line[0].trim().toLowerCase()
      paragraph = { start: paragraph?.start ?? line.index, end: line.index + line[0].length,
        title: paragraph ? paragraph.title + ' ' + title : title }
    }
  }
  return { headings, reviewRules, end: fence?.start ?? commentStart ?? text.length }
}

function workflowSection(text: string) {
  const { headings, reviewRules, end } = markdownHeadings(text)
  const current = headings.findIndex(heading => heading.level === 2 && heading.title === ruleHeading)
  const index = current >= 0 ? current : headings.findIndex(heading => heading.level === 2 && heading.title === 'orca workflow')
  const start = headings[index]?.start
  const boundary = headings[index + 1]?.start ?? text.length
  const review = start === undefined ? undefined : reviewRules.find(rule => rule.start > start && rule.start < boundary)
  return { end, start, boundary, review }
}

export function workflowReviewPreference(text: string): boolean | undefined {
  const { start, review } = workflowSection(text)
  return start === undefined ? false : review?.crossFamily
}

export function updateWorkflowReviewPreference(text: string, preferCrossFamilyReview: boolean): string {
  const { start, review } = workflowSection(text)
  if (start === undefined) return updateWorkflowPreset(text, preferCrossFamilyReview)
  if (!review) return text
  return text.slice(0, review.start) + (preferCrossFamilyReview ? crossFamilyReviewRule : sameFamilyReviewRule) + text.slice(review.end)
}

export function updateWorkflowPreset(text: string, preferCrossFamilyReview?: boolean): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const { end, start, boundary, review } = workflowSection(text)
  const selected = workflowPreset(preferCrossFamilyReview ?? review?.crossFamily ?? false)
  const preset = selected.replace(/\n/g, eol)
  if (start === undefined) {
    const before = text.slice(0, end)
    const separator = !before || /\r?\n\r?\n$/.test(before) ? '' : /\r?\n$/.test(before) ? eol : eol + eol
    return before + separator + preset + (end < text.length ? eol : '') + text.slice(end)
  }
  const existing = text.slice(start, boundary)
  if (existing.replaceAll('\r\n', '\n').trimEnd() === selected.trimEnd()) return text
  return text.slice(0, start) + preset + (boundary < text.length ? eol : '') + text.slice(boundary)
}

export function workflowUpdateDiff(current: string, updated: string): string {
  const before = current.split(/\r?\n/)
  const after = updated.split(/\r?\n/)
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let oldEnd = before.length
  let newEnd = after.length
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--
    newEnd--
  }
  const removed = before.slice(start, oldEnd)
  const added = after.slice(start, newEnd)
  // With the shared prefix and suffix trimmed, the new side is bounded by the starter template.
  const width = added.length + 1
  const matches = new Uint32Array((removed.length + 1) * width)
  for (let i = removed.length - 1; i >= 0; i--) {
    for (let j = added.length - 1; j >= 0; j--) {
      const cell = i * width + j
      matches[cell] = removed[i] === added[j] ? 1 + matches[cell + width + 1]
        : Math.max(matches[cell + width], matches[cell + 1])
    }
  }
  const changes: string[] = []
  let i = 0
  let j = 0
  while (i < removed.length || j < added.length) {
    const cell = i * width + j
    if (i < removed.length && j < added.length && removed[i] === added[j]) {
      i++
      j++
    } else if (i < removed.length && (j === added.length || matches[cell + width] >= matches[cell + 1])) {
      changes.push('- ' + removed[i++])
    } else {
      changes.push('+ ' + added[j++])
    }
  }
  return changes.join('\n')
}
