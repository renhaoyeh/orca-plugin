import assert from 'node:assert/strict'
import test from 'node:test'
import { pathParts } from './path-links.ts'

test('path links keep spaces in standalone and quoted paths', () => {
  const windowsPath = String.raw`C:\Project Files\render output.mp4`
  const sharePath = String.raw`\\studio\Team Share\Review Folder`
  const macPath = '/Volumes/Team Share/Review Folder'
  const relativePath = './Review Folder/notes.txt'
  const text = `影片：${windowsPath}\r\n${sharePath}\n請開「這個」 “${macPath}” 再看 \`${relativePath}\`。`
  const parts = pathParts(text)
  assert.deepEqual(parts.flatMap(part => typeof part === 'string' ? [] : [part.path]), [windowsPath, sharePath, macPath, relativePath])
  assert.equal(parts.map(part => typeof part === 'string' ? part : part.path).join(''), text)
})

test('inline file links retain percent escapes and ordinary web text', () => {
  const file = 'file:///C:/Project%20Files/render%20output.mp4'
  const share = 'smb://studio/Team%20Share/Review%20Folder'
  const text = `See (${file}) and ${share}。 https://example.test/Project%20Files`
  const parts = pathParts(text)
  assert.deepEqual(parts.flatMap(part => typeof part === 'string' ? [] : [part.path]), [file, share])
  assert.equal(parts.map(part => typeof part === 'string' ? part : part.path).join(''), text)
  assert.ok(pathParts('https://example.test/?next=file:///fake\n//example.test/web\nThis is ordinary text.').every(part => typeof part === 'string'))
})
