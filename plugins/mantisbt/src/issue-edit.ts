import { isRecord, record } from './json.ts'

const fields = {
  summary: { label: 'Summary', kind: 'requiredText', limit: 128 },
  description: { label: 'Description', kind: 'requiredText', limit: 16000 },
  steps_to_reproduce: { label: 'Steps to Reproduce', kind: 'text', limit: 16000 },
  additional_information: { label: 'Additional Information', kind: 'text', limit: 16000 },
  category: { label: 'Category', kind: 'category' },
  version: { label: 'Product Version', kind: 'version' },
  fixed_in_version: { label: 'Fixed in Version', kind: 'version' },
  target_version: { label: 'Target Version', kind: 'version' },
  reporter: { label: 'Reporter', kind: 'reporter' },
  priority: { label: 'Priority', kind: 'enum' },
  severity: { label: 'Severity', kind: 'enum' },
  reproducibility: { label: 'Reproducibility', kind: 'enum' },
  resolution: { label: 'Resolution', kind: 'enum' },
  projection: { label: 'Projection', kind: 'enum', enabled: 'enable_projection' },
  eta: { label: 'ETA', kind: 'enum', enabled: 'enable_eta' },
  view_state: { label: 'Visibility', kind: 'enum' },
  os: { label: 'OS', kind: 'text', limit: 32, enabled: 'allow_freetext_in_profile_fields' },
  os_build: { label: 'OS Version', kind: 'text', limit: 32, enabled: 'allow_freetext_in_profile_fields' },
  platform: { label: 'Platform', kind: 'text', limit: 32, enabled: 'allow_freetext_in_profile_fields' },
  build: { label: 'Product Build', kind: 'text', limit: 32, enabled: 'enable_product_build' },
  sticky: { label: 'Sticky', kind: 'boolean' },
  due_date: { label: 'Due Date', kind: 'date' },
} satisfies Record<string, {
  label: string
  kind: 'requiredText' | 'text' | 'category' | 'version' | 'reporter' | 'enum' | 'boolean' | 'date'
  limit?: number
  enabled?: string
}>

type StandardField = keyof typeof fields
type Ref = { id: number }
type CustomPatch = { field: Ref; value: string }
type EditValue = string | number | boolean | null | string[]
type EditField =
  | { kind: 'standard'; key: StandardField; value: EditValue }
  | { kind: 'custom'; key: string; id: number; value: EditValue }
export type IssueFieldsPatch = Partial<Record<StandardField, string | boolean | null | Ref>> & {
  custom_fields?: CustomPatch[]
}
export type IssueEditInput = { issueId: string; fields: unknown }
type Choice = Ref & { name: string; label: string }
type Plan = {
  patch: IssueFieldsPatch
  changes: { field: string; label: string; before: string; after: string }[]
  matches: (issue: Record<string, unknown>) => boolean
}

function isStandardField(key: string): key is StandardField {
  return Object.hasOwn(fields, key)
}

function isText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)
}

function isEditValue(value: unknown): value is EditValue {
  return value === null || typeof value === 'boolean' || isText(value, 16000) ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    (Array.isArray(value) && value.length <= 100 && value.every(item => isText(item, 256)))
}

export function readEditFields(raw: unknown): EditField[] {
  if (!isRecord(raw)) throw Error('Provide MantisBT issue fields to update.')
  const entries = Object.entries(raw).sort(([a], [b]) => a.localeCompare(b, 'en'))
  if (!entries.length || entries.length > 50) throw Error('Provide 1–50 MantisBT issue fields to update.')
  const parsed = entries.map(([key, value]): EditField => {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(key)) throw Error('Invalid MantisBT field name.')
    if (!isEditValue(value)) throw Error(`Invalid value for MantisBT field ${key}.`)
    if (isStandardField(key)) return { kind: 'standard', key, value }
    const match = /^cf_([1-9]\d*)$/.exec(key)
    if (match && Number.isSafeInteger(Number(match[1]))) return { kind: 'custom', key, id: Number(match[1]), value }
    throw Error(`MantisBT issue field ${key} is unavailable for editing.`)
  })
  if (JSON.stringify(Object.fromEntries(parsed.map(item => [item.key, item.value]))).length > 32_000) {
    throw Error('MantisBT issue fields exceed the size limit.')
  }
  return parsed
}

function numericId(raw: unknown) {
  const id = typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw)) ? Number(raw) : NaN
  return Number.isSafeInteger(id) && id >= 0 ? id : undefined
}

function rows(raw: unknown): Record<string, unknown>[] {
  return Array.isArray(raw) ? raw.filter(isRecord) : []
}

function choices(raw: unknown): Choice[] {
  const options = typeof raw === 'string' ? raw.split(',').map(entry => {
    const match = /^\s*(\d+)\s*:(.+)$/.exec(entry)
    return { id: match?.[1], name: match?.[2].trim() }
  }) : rows(raw)
  return options.flatMap(option => {
    const id = numericId(option.id)
    return id !== undefined && typeof option.name === 'string'
      ? [{ id, name: option.name, label: 'label' in option && typeof option.label === 'string' ? option.label : option.name }]
      : []
  })
}

function selectedChoice(options: Choice[], value: unknown) {
  const exact = typeof value === 'string' ? options.filter(option => option.name === value) : []
  if (exact.length) return exact.length === 1 ? exact[0] : undefined
  const id = numericId(value)
  if (id !== undefined) return options.find(option => option.id === id)
  const labels = options.filter(option => option.label === value)
  return labels.length === 1 ? labels[0] : undefined
}

function referenceValue(raw: unknown, options: Choice[]) {
  const ref = record(raw)
  return numericId(ref.id) ?? selectedChoice(options, typeof raw === 'string' ? raw : ref.name)?.id
}

function flag(raw: unknown) {
  return raw === true || raw === 1 || raw === '1' || raw === 'true'
}

function dateValue(raw: string) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw + 'T00:00:00Z' : raw
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/i.test(date)) return undefined
  const time = Date.parse(date)
  const day = new Date(date.slice(0, 10) + 'T00:00:00Z')
  if (!Number.isFinite(time) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date.slice(0, 10)) return undefined
  return time / 1000
}

function formatDate(seconds: number) {
  return new Date(seconds * 1000).toISOString().replace('.000Z', 'Z')
}

const projectFieldKinds = new Set(['category', 'version', 'date'])
function editSettingKeys({ key, value }: Extract<EditField, { kind: 'standard' }>) {
  const field = fields[key]
  return [
    ...(field.kind === 'enum' ? [key + '_enum_string'] : []),
    ...('enabled' in field ? [field.enabled] : []),
    ...(key === 'category' && (value === null || value === '') ? ['allow_no_category'] : []),
    ...(key === 'target_version' ? ['roadmap_update_threshold'] : []),
  ]
}

export function editMetadata(input: EditField[], issue: Record<string, unknown>) {
  const standard = input.filter(row => row.kind === 'standard')
  const needsDueDateAccess = typeof issue.due_date === 'string' || standard.some(row => row.key === 'due_date')
  return {
    project: needsDueDateAccess || input.some(row => row.kind === 'custom' ||
      projectFieldKinds.has(fields[row.key].kind)),
    settings: [...new Set([
      ...standard.flatMap(editSettingKeys),
      ...(needsDueDateAccess ? ['due_date_update_threshold'] : []),
    ])],
    reporters: standard.some(row => row.key === 'reporter'),
  }
}

type Metadata = {
  project: Record<string, unknown>
  settings: Map<string, unknown>
  reporters: unknown
}

function hasProjectAccess(access: number | undefined, threshold: unknown) {
  if (access === undefined) return false
  if (Array.isArray(threshold)) return threshold.some(level => numericId(level) === access)
  const minimum = numericId(threshold)
  return minimum !== undefined && minimum !== 100 && access >= minimum
}

function customValue(definition: Record<string, unknown>, value: EditValue, label: string) {
  const typeNames = ['string', 'numeric', 'float', 'enum', 'email', 'checkbox', 'list', 'multilist', 'date', 'radio', 'textarea']
  const type = typeNames[numericId(definition.type) ?? -1] ?? definition.type
  const typeName = typeof type === 'string' ? type : ''
  const multiple = typeName === 'checkbox' || typeName === 'multilist'
  const selectable = multiple || ['enum', 'list', 'radio'].includes(typeName)
  const invalid = () => Error(`Invalid value for MantisBT custom field ${label}.`)
  if (!typeNames.includes(typeName)) throw Error(`MantisBT custom field ${label} uses an unsupported type.`)
  const possible = definition.possible_values
  const options = typeof possible === 'string' && !possible.startsWith('=') ? possible.split('|') : undefined
  if (value === null || value === '') return ''
  if (multiple) {
    if (!Array.isArray(value) || new Set(value).size !== value.length || value.some(item =>
      !item || item.includes('|') || (options && !options.includes(item)))) throw invalid()
    const joined = value.join('|')
    if ([...joined].length > 255) throw invalid()
    return joined
  }
  if (typeName === 'date') {
    const seconds = typeof value === 'string' ? dateValue(value) : value
    if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || !Number.isFinite(new Date(seconds * 1000).getTime())) throw invalid()
    return String(seconds)
  }
  const numeric = typeName === 'numeric' || typeName === 'float'
  const text = numeric && typeof value === 'number' ? String(value) : value
  if (typeof text !== 'string' || (selectable && options && !options.includes(text))) throw invalid()
  if (numeric && (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ||
      !Number.isFinite(Number(text)) || (typeName === 'numeric' && !Number.isSafeInteger(Number(text))))) throw invalid()
  if (typeName === 'email' && !/^[^\s@]+@[^\s@]+$/.test(text)) throw invalid()
  const length = [...text].length
  const min = numericId(definition.length_min) ?? 0
  const max = numericId(definition.length_max) || Infinity
  if ((typeName !== 'textarea' && length > 255) ||
      ((numeric || typeName === 'string' || typeName === 'textarea') && (length < min || length > max))) throw invalid()
  return text
}

function readCustom(issue: Record<string, unknown>, id: number) {
  return rows(issue.custom_fields).find(row => numericId(record(row.field).id ?? row.id) === id)
}

function displayCustom(definition: Record<string, unknown>, value: string) {
  if ((definition.type === 'date' || numericId(definition.type) === 8) && /^-?\d+$/.test(value) &&
      Number.isFinite(new Date(Number(value) * 1000).getTime())) return formatDate(Number(value))
  if (['checkbox', 'multilist'].includes(String(definition.type)) || [5, 7].some(id => id === numericId(definition.type))) {
    return value ? JSON.stringify(value.split('|')) : ''
  }
  return value
}

export function buildIssueEdit(input: EditField[], issue: Record<string, unknown>, metadata: Metadata): Plan {
  const { project, settings, reporters } = metadata
  const patch: IssueFieldsPatch = {}
  const changes: Plan['changes'] = []
  const verifications: Plan['matches'][] = []
  const projectAccess = numericId(record(project.access_level).id)
  const canUpdateDueDate = hasProjectAccess(projectAccess, settings.get('due_date_update_threshold'))
  // 2.18's SOAP updater clears a due date when the current account lacks update access.
  if (typeof issue.due_date === 'string' && issue.due_date && !canUpdateDueDate) {
    throw Error('MantisBT cannot preserve the current due date with this account. No changes were sent.')
  }
  for (const edit of input) {
    const { key, value } = edit
    if (edit.kind === 'custom') {
      const current = readCustom(issue, edit.id)
      const definition = rows(project.custom_fields).find(row => numericId(row.id ?? record(row.field).id) === edit.id)
      if (!definition || !current) throw Error(`MantisBT custom field ${key} is unavailable on this issue.`)
      const label = String(definition.name ?? record(current.field).name ?? key)
      const writeAccess = numericId(record(definition.access_level_rw).id ?? definition.access_level_rw)
      if (writeAccess !== undefined && !hasProjectAccess(projectAccess, writeAccess)) {
        throw Error(`This account cannot update MantisBT custom field ${label}.`)
      }
      const before = String(current.value ?? '')
      const next = customValue(definition, value, label)
      if (before === next) continue
      if (!next.trim() && flag(definition.require_update)) {
        throw Error(`MantisBT custom field ${label} is required on update.`)
      }
      const customFields = patch.custom_fields ??= []
      customFields.push({ field: { id: edit.id }, value: next })
      changes.push({ field: key, label, before: displayCustom(definition, before), after: displayCustom(definition, next) })
      verifications.push(updated => {
        const field = readCustom(updated, edit.id)
        return !!field && String(field.value ?? '') === next
      })
      continue
    }
    const { label, kind } = fields[edit.key]
    const field = fields[edit.key]
    if ('enabled' in field && !flag(settings.get(field.enabled))) {
      throw Error(`MantisBT field ${label} is disabled for this project.`)
    }
    const invalid = () => Error(`Invalid value for MantisBT field ${label}.`)
    const current = issue[edit.key]
    let body: string | boolean | null | Ref
    let before: string
    let after: string
    let matches: (raw: unknown) => boolean
    if (kind === 'date') {
      if (!canUpdateDueDate) {
        throw Error('This account cannot update the MantisBT due date.')
      }
      const isClear = value === null || value === ''
      const seconds = typeof value === 'string' ? dateValue(value) : undefined
      if (!isClear && (seconds === undefined || seconds === 0 || seconds === 1)) throw invalid()
      body = seconds === undefined ? null : formatDate(seconds)
      const previous = typeof current === 'string' ? dateValue(current) : undefined
      before = previous === undefined ? '' : formatDate(previous)
      after = body ?? ''
      matches = raw => seconds === undefined ? raw === undefined || raw === null || raw === '' :
        typeof raw === 'string' && dateValue(raw) === seconds
    } else if (kind === 'boolean') {
      if (typeof value !== 'boolean') throw invalid()
      body = value
      before = String(flag(current))
      after = String(value)
      matches = raw => ['0', '1', 'true', 'false'].includes(String(raw)) && flag(raw) === value
    } else if (kind === 'text' || kind === 'requiredText') {
      const text = value === null && kind === 'text' ? '' : value
      if (!isText(text, 16000) || !('limit' in field) || [...text].length > field.limit ||
          (kind === 'requiredText' && !text.trim())) throw invalid()
      body = text
      before = typeof current === 'string' ? current : ''
      after = text
      matches = raw => raw === text || (text === '' && (raw === null || raw === undefined))
    } else {
      const optionSource = kind === 'enum' ? settings.get(edit.key + '_enum_string')
        : kind === 'category' ? project.categories : kind === 'version' ? project.versions : reporters
      const options = choices(optionSource)
      const isClear = value === null || value === ''
      if (kind === 'version' && isClear) throw Error(`MantisBT 2.18 cannot clear ${label} through REST.`)
      if (edit.key === 'target_version' && !hasProjectAccess(projectAccess, settings.get('roadmap_update_threshold'))) {
        throw Error('This account cannot update the MantisBT target version.')
      }
      const target = selectedChoice(options, value)
      const clearCategory = kind === 'category' && isClear && flag(settings.get('allow_no_category'))
      if (!target && !clearCategory) throw invalid()
      const previous = referenceValue(current, options)
      body = target ? { id: target.id } : null
      const currentName = record(current).label ?? record(current).name ?? current
      before = options.find(option => option.id === previous)?.label ??
        (typeof currentName === 'string' || typeof currentName === 'number' ? String(currentName) : '')
      after = target?.label ?? ''
      matches = raw => target ? referenceValue(raw, options) === target.id :
        raw === undefined || raw === null || referenceValue(raw, options) === 0
    }
    if (matches(current)) continue
    patch[edit.key] = body
    changes.push({ field: key, label, before, after })
    verifications.push(updated => matches(updated[edit.key]))
  }
  return { patch, changes, matches: updated => verifications.every(matches => matches(updated)) }
}
