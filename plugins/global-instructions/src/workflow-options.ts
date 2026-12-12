export const modes = [
  { label: 'Lean', hint: 'Handle implementation in the current session unless you ask for help.',
    rule: '- Handle implementation in the current session unless the user requests delegation. Follow the independent review policy separately.' },
  { label: 'Standard', hint: 'Delegate when it helps. Keep simple tasks in one session.',
    rule: '- Keep straightforward work in one session. Move a blocked `haiku` / `luna` worker up to the routine tier if the work still warrants delegation; beyond that, follow **Escalation**.' },
  { label: 'Deep', hint: 'Split independent work across agents and cross-check results.',
    rule: '- Proactively delegate independent parts of complex work in parallel and cross-check their results. Follow the independent review policy separately.' },
]
const providers: ('Claude' | 'Codex')[] = ['Claude', 'Codex']
type Provider = typeof providers[number]
const efforts = ['low', 'medium', 'high', 'xhigh']
export const budgets = ['Economy', 'Balanced', 'Quality']
export const roles = [
  { task: 'Small, well-defined or mechanical change', Claude: 'haiku', Codex: 'luna', effort: { Claude: 0, Codex: 0 } },
  { task: 'Everything else, including design and review', Claude: 'sonnet', Codex: 'sol', effort: { Claude: 1, Codex: 1 } },
  { task: "Browser verification of a running site through Orca's browser", Claude: 'sonnet', Codex: 'terra', effort: { Claude: 1, Codex: 1 } },
  { task: 'Consultation only (see **Escalation**)', Claude: 'opus', Codex: 'sol', effort: { Claude: 1, Codex: 2 } },
]
type ModelChoice = { family: string; effort: string }
type ModelTable = Record<Provider, ModelChoice>[]
export type WorkflowOptions = { mode?: string; models?: ModelTable }

function budgetEffort(index: number, provider: Provider, budget: string) {
  const balanced = roles[index].effort[provider]
  return efforts[Math.max(0, Math.min(2, balanced + budgets.indexOf(budget) - 1))]
}

export function applyBudget(budget: string, models?: ModelTable): ModelTable {
  return roles.map((role, index) => {
    const choice = (provider: Provider) => ({
      family: models?.[index][provider].family ?? role[provider],
      effort: budgetEffort(index, provider, budget),
    })
    return { Claude: choice('Claude'), Codex: choice('Codex') }
  })
}

export function selectedBudget(models: ModelTable) {
  return budgets.find(budget => models.every((row, index) =>
    providers.every(provider => row[provider].effort === budgetEffort(index, provider, budget))))
}

export const defaultOptions = { mode: 'Standard', models: applyBudget('Balanced') }

export function modelRows(models: ModelTable, eol = '\n') {
  return models.map((row, index) => {
    const cell = ({ family, effort }: ModelChoice) => '`' + family + '` ' + effort
    return '| ' + roles[index].task.padEnd(61) + ' | ' + cell(row.Claude).padEnd(15) + ' | ' + cell(row.Codex).padEnd(14) + ' |'
  }).join(eol)
}

// The panel only edits effort. Keep the original model IDs and Markdown spacing.
export function updateModelEfforts(table: string, models: ModelTable) {
  let row = 0
  return table.replace(/^\|[^\r\n]+/gm, line => {
    const choices = models[row++]
    const cells = line.split('|')
    cells[2] = cells[2].replace(/\w+(?=\s*$)/, choices.Claude.effort)
    cells[3] = cells[3].replace(/\w+(?=\s*$)/, choices.Codex.effort)
    return cells.join('|')
  })
}

function parseChoice(cell: string) {
  const match = /^`([a-zA-Z0-9][a-zA-Z0-9._-]*)` (\w+)$/.exec(cell.trim())
  if (!match || !efforts.includes(match[2])) return
  return { family: match[1], effort: match[2] }
}

export function parseModels(lines: string[]): ModelTable | undefined {
  const rows: ModelTable = []
  for (const [index, role] of roles.entries()) {
    const line = lines[index]
    const cells = line?.split('|')
    if (!cells || cells.length !== 5 || cells[1].trim() !== role.task || cells[4].trim()) return
    const Claude = parseChoice(cells[2])
    const Codex = parseChoice(cells[3])
    if (!Claude || !Codex) return
    rows.push({ Claude, Codex })
  }
  return rows
}
