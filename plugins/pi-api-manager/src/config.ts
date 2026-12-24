import { models, type Account, type Binding, type Model } from './protocol'

export type StoredAccount = Account & { key: string }
export type Config = { accounts: StoredAccount[]; bindings: Binding[] }
export const configKey = 'configuration.v1'

export function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid configuration.')
  return Object.fromEntries(Object.entries(value))
}
export function isModel(value: unknown): value is Model {
  return typeof value === 'string' && models.some(model => model === value)
}
export function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f]/.test(value)
}
export function isAccountId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
}
export function isLabel(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 80 && !/[\x00-\x1f]/.test(value)
}
export function isKey(value: unknown): value is string {
  return typeof value === 'string' && /^sk-[A-Za-z0-9_-]{8,512}$/.test(value)
}
export function parseConfig(value: string | null): Config {
  if (value === null) return { accounts: [], bindings: [] }
  const raw: unknown = JSON.parse(value)
  const input = record(raw)
  if (!Array.isArray(input.accounts) || !Array.isArray(input.bindings)) throw Error('Invalid saved configuration.')
  const accounts = input.accounts.map((entry: unknown): StoredAccount => {
    const { id, label, key } = record(entry)
    if (!isAccountId(id) || !isLabel(label) || !isKey(key)) throw Error('Invalid saved account.')
    return { id, label, key }
  })
  const ids = new Set(accounts.map(account => account.id))
  if (ids.size !== accounts.length) throw Error('Duplicate account.')
  const bindings = input.bindings.map((entry: unknown): Binding => {
    const { projectId, accountId, model } = record(entry)
    if (!isId(projectId) || !isAccountId(accountId) || !ids.has(accountId) || !isModel(model)) throw Error('Invalid saved project binding.')
    return { projectId, accountId, model }
  })
  if (new Set(bindings.map(binding => binding.projectId)).size !== bindings.length) throw Error('Duplicate project binding.')
  return { accounts, bindings }
}
