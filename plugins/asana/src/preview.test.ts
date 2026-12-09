import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { renderPreview, type Libraries } from './preview.ts'

// The real bundled builds, not stand-ins.
const require = createRequire(import.meta.url)
const libraries: Libraries = { markdownit: require('../lib/markdown-it.min.js'), hljs: require('../lib/highlight.min.js') }

test('markdown renders structure, escapes raw HTML and drops images and unsafe links', () => {
  const preview = renderPreview('notes.MD', '# Title\n\n**bold** <script>alert(1)</script> [ok](https://a.example) [bad](javascript:alert(1)) ![pic](https://x.example/p.png)', libraries)
  assert.equal(preview.kind, 'markdown')
  const html = 'html' in preview ? preview.html : ''
  assert.match(html, /<h1>Title<\/h1>/)
  assert.match(html, /<strong>bold<\/strong>/)
  assert.match(html, /&lt;script&gt;/)
  assert.doesNotMatch(html, /<script|<img|href="javascript/)
  assert.match(html, /<a href="https:\/\/a\.example">ok<\/a>/)
})

test('code is highlighted by file extension and keeps its text escaped', () => {
  const preview = renderPreview('Attach.py', 'def f():\n    return "<b>"  # note', libraries)
  assert.equal(preview.kind, 'code')
  const html = 'html' in preview ? preview.html : ''
  assert.match(html, /language-python/)
  assert.match(html, /hljs-keyword/)
  assert.match(html, /hljs-string/)
  assert.match(html, /&lt;b&gt;/)
  assert.doesNotMatch(html, /<b>/)
  assert.equal(renderPreview('app.tsx', 'const a = 1', libraries).kind, 'code')
  assert.equal(renderPreview('Makefile', 'all:\n\techo hi', libraries).kind, 'code')
})

test('unknown or missing extensions stay plain text', () => {
  assert.deepEqual(renderPreview('notes.txt', 'a < b', libraries), { kind: 'text', text: 'a < b' })
  assert.deepEqual(renderPreview('README', 'x', libraries), { kind: 'text', text: 'x' })
  assert.deepEqual(renderPreview('run.ps1', 'Get-Item', libraries), { kind: 'text', text: 'Get-Item' })
})
