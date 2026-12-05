import { createHash } from 'node:crypto'

export function storageKey(namespace: string, ...parts: string[]) {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('base64url')
  return `${namespace}.v1.${hash}`
}
