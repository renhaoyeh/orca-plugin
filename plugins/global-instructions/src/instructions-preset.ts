const ruleHeading = 'orca-agent-rule'
export const skillGroups = ['Core workflow', 'Use when relevant', 'Advanced skills'] as const
export const skills = [
  { id: 'poteto-mode', label: 'Poteto Mode', group: 'Core workflow', enabled: true },
  { id: 'principle-fix-root-causes', label: 'Fix Root Causes', group: 'Use when relevant', enabled: true },
  { id: 'principle-subtract-before-you-add', label: 'Subtract Before You Add', group: 'Use when relevant', enabled: true },
  { id: 'principle-minimize-reader-load', label: 'Minimize Reader Load', group: 'Use when relevant', enabled: true },
  { id: 'architect', label: 'Architect', group: 'Advanced skills', enabled: false },
  { id: 'swarm', label: 'Swarm', group: 'Advanced skills', enabled: false },
  { id: 'arena', label: 'Arena', group: 'Advanced skills', enabled: false },
  { id: 'interrogate', label: 'Interrogate', group: 'Advanced skills', enabled: false },
] as const
export type SkillId = typeof skills[number]['id']
export type SkillChoices = Partial<Record<SkillId, boolean>>
export const defaultSkills: SkillChoices = {
  ...Object.fromEntries(skills.map(skill => [skill.id, skill.enabled])),
}
const skillPrefix = '- Enabled pstack skills: '
function skillLine(settings: SkillChoices) {
  return skillPrefix + (skills.filter(skill => settings[skill.id]).map(skill => skill.id).join(', ') || 'none')
}

const workflowPreset = (settings: SkillChoices) => `## ${ruleHeading}

### pstack

${skillLine(settings)}
- Read enabled skills at \`~/.agents/orca-pstack/<id>/SKILL.md\` once per session when needed. Read Poteto Mode when starting substantive engineering work. Skip it for simple questions and small follow-ups.
- Read the enabled principles as needed: Fix Root Causes for debugging, Subtract Before You Add for additions or refactors, and Minimize Reader Load for code that is hard to follow.
- Advanced skills: Architect for interface and module design, Swarm for parallel investigation, Arena for comparing independent solutions, and Interrogate for challenging a proposed design. Load an advanced skill only when enabled and relevant. You may suggest enabling an unchecked skill when it would help.
- Skip unselected skills, missing playbooks and external plugins. Never install dependencies automatically.

### Orca

- For browser tasks in Orca, use Orca's built-in Browser first for local and external pages. Load the \`orca-cli\` skill and use the session's \`ORCA_CLI_COMMAND\` when set (otherwise follow the skill's CLI resolution). Use \`orca tab list\` or \`orca tab create\` to get a page, then \`orca snapshot\` to inspect it. Use another browser only if explicitly requested or if Orca Browser cannot complete the task. State the blocker before falling back.
- Use Orca's orchestration guide (\`orca skills get orchestration\`) in place of Cursor and Claude Code adapters. Respect the user's model, effort and delegation preferences.
- Use Orca workers for delegated work. Create reviews, rechecks and other supporting work as child Tasks with \`--run <run_id> --parent <task_id>\`. Keep worker reports concise.
- User instructions, project rules and tool permissions take priority over skill defaults. Skills do not authorize messaging others, publishing changes or modifying external services.
`
export const orcaWorkflowPreset = workflowPreset(defaultSkills)
function markdownHeadings(text: string) {
  const headings: { level: number; title: string; start: number }[] = []
  const options: { start: number; end: number; value: SkillChoices }[] = []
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
    const rule = line[0].trimEnd()
    const range = { start: line.index, end: line.index + rule.length }
    if (rule.startsWith(skillPrefix)) {
      const ids = rule.slice(skillPrefix.length).split(', ')
      const value = Object.fromEntries(skills.map(skill => [skill.id, ids.includes(skill.id)]))
      if (skillLine(value) === rule) options.push({ ...range, value })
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
  return { headings, options, end: fence?.start ?? commentStart ?? text.length }
}

function workflowSection(text: string) {
  const { headings, options, end } = markdownHeadings(text)
  const current = headings.findIndex(heading => heading.level === 2 && heading.title === ruleHeading)
  const index = current >= 0 ? current : headings.findIndex(heading => heading.level === 2 && heading.title === 'orca workflow')
  const start = headings[index]?.start
  const boundary = headings[index + 1]?.start ?? text.length
  const fields = start === undefined ? [] : options.filter(field => field.start > start && field.end <= boundary)
  const saved = fields.at(-1)?.value ?? {}
  return { end, start, boundary, fields, saved }
}

export function workflowSkills(text: string): SkillChoices {
  return workflowSection(text).saved
}

export function updateWorkflowSkills(text: string, settings: SkillChoices): string {
  const { start, fields, saved } = workflowSection(text)
  if (start === undefined) return updateWorkflowPreset(text, settings)
  const replacement = skillLine({ ...saved, ...settings })
  let updated = text
  for (const field of fields.reverse()) {
    updated = updated.slice(0, field.start) + replacement + updated.slice(field.end)
  }
  return updated
}

export function updateWorkflowPreset(text: string, settings: SkillChoices = {}): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const { end, start, boundary, saved } = workflowSection(text)
  const preset = workflowPreset({
    ...defaultSkills,
    ...saved,
    ...settings,
  }).replace(/\n/g, eol)
  if (start === undefined) {
    const before = text.slice(0, end)
    const separator = !before || /\r?\n\r?\n$/.test(before) ? '' : /\r?\n$/.test(before) ? eol : eol + eol
    return before + separator + preset + (end < text.length ? eol : '') + text.slice(end)
  }
  const existing = text.slice(start, boundary)
  if (existing.trimEnd() === preset.trimEnd()) return text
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
