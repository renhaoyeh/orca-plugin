import { createHash } from 'node:crypto'
import { isRecord, record } from './json.ts'
import { today } from './calendar.ts'
import type { Issue } from './schema.ts'

export type TransitionField = {
  key: string
  label: string
  kind: 'select' | 'text' | 'textarea' | 'number' | 'date'
  required: boolean
  value: string
  choices?: { value: string; label: string }[]
  maxLength?: number
}
export type TransitionForm = { revision: string; fields: TransitionField[] }
export type TransitionInput = { revision: string; values: Record<string, string> }
export type TransitionTarget = { issueId: string; projectId: string; previousStatusId: number; statusId: number }
type User = { id: string; name: string; real_name: string }
type Context = {
  issue: Issue; etag: string | null; statusId: number; project: unknown
  resolved: number; closed: number; users: User[]; me: User
  resolution: { fixed: number; options: { id: number; label: string }[] } | null
}
export type TransitionPatch = {
  status: { id: number }
  resolution?: { id: number }
  handler?: { id: number }
  fixed_in_version?: { name: string }
  notes?: { text: string }[]
  custom_fields?: { field: { id: number }; value: string }[]
}

export function readTransition(raw: unknown): TransitionInput {
  const { revision, values } = record(raw)
  if (typeof revision !== 'string' || !isRecord(values)) throw Error('Missing status confirmation.')
  const parsed: Record<string, string> = {}
  for (const [key, value] of Object.entries(values)) {
    if (!/^(handler|resolution|cf_[1-9]\d*|fixed_version|note)$/.test(key) || typeof value !== 'string') throw Error('Invalid status field.')
    parsed[key] = value
  }
  return { revision, values: parsed }
}

function currentField(issue: Issue, id: number) {
  const field = issue.custom_fields?.find(f => Number(f.field?.id ?? f.id) === id)
  return String(field?.value ?? '')
}

function dateValue(value: string) {
  if (value === '{Today}') return today()
  if (!/^\d+$/.test(value)) return value
  const date = new Date(Number(value) * 1000)
  if (!Number(value) || !Number.isFinite(date.getTime())) return ''
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

const choices = (values: string[]) => [...new Set(values.filter(Boolean))].map(value => ({ value, label: value }))
function fieldChoices(name: string, values: string[]) {
  const options = choices(values)
  if (/^RD Review$/i.test(name)) {
    const labels = options.map(({ value }) => value.replace(/^\d+\.\s*(?=[^\d\s])/, ''))
    if (new Set(labels).size === labels.length) {
      return options.map(({ value }, index) => ({ value, label: labels[index] }))
    }
  }
  return options
}
const flag = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true'

export function buildTransition(ctx: Context): TransitionForm {
  const { issue, users, me, resolved, closed, statusId } = ctx
  const mode = statusId === closed ? 'closed' : statusId >= resolved && statusId < closed ? 'resolved' : 'update'
  const body = record(ctx.project)
  const project = record(Array.isArray(body.projects) ? body.projects.find(p => String(record(p).id) === String(issue.project.id)) : body.project)
  if (String(project.id) !== String(issue.project.id)) throw Error('MantisBT project not found.')
  const current = String(issue.handler?.id ?? 0)
  const suggested = current === '0' && users.some(u => u.id === me.id) ? me.id : current
  const people = users.map(user => ({ value: user.id, label: user.real_name && user.name !== user.real_name ? user.real_name + ' (' + user.name + ')' : user.name }))
  if (current !== '0' && !people.some(p => p.value === current)) people.unshift({ value: current, label: issue.handler?.name || 'Current assignee' })
  const fields: TransitionField[] = [{ key: 'handler', label: 'Assigned to', kind: 'select', value: suggested,
    required: false, choices: [{ value: '0', label: 'Unassigned' }, ...people] }]
  if (ctx.resolution) {
    const { fixed, options } = ctx.resolution
    const preferred = Math.max(issue.resolution?.id ?? 0, fixed)
    const selected = options.find(item => item.id === preferred) ?? options.find(item => item.id === fixed)
    fields.push({ key: 'resolution', label: 'Resolution', kind: 'select', required: true,
      value: selected ? String(selected.id) : '', choices: options.map(({ id, label }) => ({ value: String(id), label })) })
  }
  for (const item of Array.isArray(project.custom_fields) ? project.custom_fields : []) {
    const def = record(item)
    const required = flag(def['require_' + mode])
    if (!required && (mode === 'update' || !flag(def['display_' + mode]))) continue
    const id = Number(def.id ?? record(def.field).id)
    const label = String(def.name ?? record(def.field).name ?? '')
    if (!label || !Number.isSafeInteger(id) || id <= 0) throw Error('Invalid project field definition.')
    const type = String(record(def.type).name ?? def.type ?? 'string').toLowerCase()
    const value = currentField(issue, id) || String(def.default_value ?? '')
    const field: TransitionField = { key: 'cf_' + id, label, required, value, kind: 'text' }
    if (type === 'date') {
      field.kind = 'date'
      field.value = dateValue(value || (def.possible_values === '{Today}' ? '{Today}' : ''))
    } else if (type === 'enum' || type === 'list') {
      field.kind = 'select'
      const options = Array.isArray(def.possible_values) ? def.possible_values.map(String) : String(def.possible_values ?? '').split('|')
      field.choices = fieldChoices(label, options.map(v => v.trim()))
      if (!field.choices.some(c => c.value === value)) field.value = ''
      if (!field.choices.length) {
        if (required) throw Error('No available options for ' + label)
        continue
      }
    } else if (['numeric','float','integer','number'].includes(type)) field.kind = 'number'
    else if (type === 'textarea') field.kind = 'textarea'
    else if (!['string','text','email','url'].includes(type)) {
      if (required) throw Error('Use MantisBT for this required field: ' + label)
      continue
    }
    const limit = Number(def.length_max)
    if (Number.isSafeInteger(limit) && limit > 0) field.maxLength = limit
    fields.push(field)
  }
  if (mode !== 'update' && Array.isArray(project.versions)) {
    const names = project.versions.map(v => String(record(v).version ?? record(v).name ?? (typeof v === 'string' ? v : '')))
    if (issue.fixed_in_version) names.push(issue.fixed_in_version)
    if (names.length) fields.push({ key: 'fixed_version', label: 'Fixed in version', kind: 'select', required: false,
      value: issue.fixed_in_version || '', choices: choices(names) })
  }
  fields.push({ key: 'note', label: 'Add note', kind: 'textarea', required: false, value: '', maxLength: 16000 })
  if (new Set(fields.map(f => f.key)).size !== fields.length) throw Error('Duplicate status field.')
  const revision = createHash('sha256').update(JSON.stringify([issue.id, issue.project.id, issue.summary, issue.status?.id,
    statusId, me.id, current, ctx.etag, issue.updated_at, issue.custom_fields, issue.resolution?.id, ctx.resolution?.fixed, fields])).digest('hex')
  return { revision, fields }
}

export function transitionPatch(ctx: Context, input: TransitionInput): TransitionPatch {
  const form = buildTransition(ctx)
  if (form.revision !== input.revision) throw Error('The issue or form changed. Review the status again.')
  const { values } = input
  if (Object.keys(values).some(k => !form.fields.some(f => f.key === k))) throw Error('Unknown status field.')
  const patch: TransitionPatch = { status: { id: ctx.statusId } }
  for (const field of form.fields) {
    const value = values[field.key]?.trim() ?? ''
    if (!value) {
      if (field.required) throw Error('Required field: ' + field.label)
      continue
    }
    if (value.length > (field.maxLength ?? 16000) || (field.choices && !field.choices.some(c => c.value === value)) ||
        (field.kind === 'number' && !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value))) throw Error('Invalid value for ' + field.label)
    if (field.key === 'handler') {
      if (Number(value) !== Number(ctx.issue.handler?.id ?? 0)) patch.handler = { id: Number(value) }
    } else if (field.key === 'resolution') {
      patch.resolution = { id: Number(value) }
    } else if (field.key === 'fixed_version') {
      if (value !== ctx.issue.fixed_in_version) patch.fixed_in_version = { name: value }
    } else if (field.key === 'note') patch.notes = [{ text: value }]
    else {
      const id = Number(field.key.slice(3))
      let encoded = value
      if (field.kind === 'date') {
        const timestamp = new Date(value + 'T00:00:00').getTime() / 1000
        if (!Number.isFinite(timestamp) || dateValue(String(timestamp)) !== value) throw Error('Invalid date for ' + field.label)
        encoded = String(timestamp)
      }
      if (encoded !== currentField(ctx.issue, id)) (patch.custom_fields ??= []).push({ field: { id }, value: encoded })
    }
  }
  return patch
}

export function matchesTransition(before: Issue, after: Issue, patch: TransitionPatch) {
  return after.status?.id === patch.status.id &&
    (!patch.resolution || after.resolution?.id === patch.resolution.id) &&
    (!patch.handler || Number(after.handler?.id ?? 0) === patch.handler.id) &&
    (!patch.fixed_in_version || after.fixed_in_version === patch.fixed_in_version.name) &&
    (!patch.custom_fields || patch.custom_fields.every(cf => currentField(after, cf.field.id) === cf.value)) &&
    (!patch.notes || patch.notes.every(note => after.notes?.some(n => n.text === note.text &&
      !before.notes?.some(old => String(old.id) === String(n.id)))))
}
