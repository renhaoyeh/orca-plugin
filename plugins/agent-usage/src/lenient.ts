// Tolerant readers for the Orca account snapshot and stored settings: every field defaults when it is missing or malformed.
export type RecordValue = Record<string, unknown>

export const isRecord = (value: unknown): value is RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value)
export const record = (value: unknown): RecordValue => isRecord(value) ? value : {}
export const records = (value: unknown): RecordValue[] => Array.isArray(value) ? value.map(record) : []
export const text = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 240) : ''
export const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
export const number = (value: unknown) => finite(value) ? value : 0
