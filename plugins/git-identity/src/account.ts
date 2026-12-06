import type { PushAccount } from './protocol.ts'

export type RecordValue = Record<string, unknown>
export const isRecord = (value: unknown): value is RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value)
export const record = (value: unknown): RecordValue => isRecord(value) ? value : {}
// Error objects are records; this reads a Node error code without a cast.
export const errorCode = (cause: unknown) => record(cause).code

export function parsePushAccount(value: unknown): PushAccount | undefined {
  const { host, login } = record(value)
  return typeof host === 'string' && typeof login === 'string'
    && host.length <= 253 && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host)
    && login.length <= 100 && /^[a-z0-9][a-z0-9_.-]*$/i.test(login)
    ? { host, login } : undefined
}
