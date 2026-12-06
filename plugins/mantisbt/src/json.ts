export type RecordValue = Record<string, unknown>

export const isRecord = (value: unknown): value is RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value)
export const record = (value: unknown): RecordValue => isRecord(value) ? value : {}
