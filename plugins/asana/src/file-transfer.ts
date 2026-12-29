import type { FileChunk } from './protocol.ts'

export async function readFileChunks<T extends FileChunk>(request: (offset: number) => Promise<T>) {
  const first = await request(0)
  let chunk = first
  let data = chunk.data
  while (chunk.next !== null) {
    if (!chunk.data.length || chunk.next !== data.length) throw Error('Invalid attachment offset.')
    chunk = await request(chunk.next)
    data += chunk.data
  }
  return { ...first, data, next: null }
}
