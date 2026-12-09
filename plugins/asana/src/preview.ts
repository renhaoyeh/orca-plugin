// Attachment preview: picks a renderer from the file name and returns markup the dialog can show as is.
// The libraries are plugin files (lib/), passed in so this module stays pure and testable.
export type Libraries = {
  markdownit: (options: { html: boolean; linkify: boolean }) => { render(source: string): string; disable(rules: string[]): unknown }
  hljs: { getLanguage(name: string): unknown; highlight(code: string, options: { language: string; ignoreIllegals: boolean }): { value: string } }
}
export type Preview =
  | { kind: 'markdown' | 'code'; html: string }
  | { kind: 'text'; text: string }

// highlight.js language per file extension; anything missing (or absent from the bundled build) stays plain text.
const languageByExtension: Record<string, string> = {
  py: 'python', pyw: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript', json: 'json', jsonc: 'json',
  sh: 'bash', bash: 'bash', zsh: 'bash', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  cs: 'csharp', java: 'java', kt: 'kotlin', go: 'go', rs: 'rust', swift: 'swift', rb: 'ruby', php: 'php', lua: 'lua',
  pl: 'perl', r: 'r', sql: 'sql', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', css: 'css', scss: 'scss', less: 'less',
  yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini', diff: 'diff', patch: 'diff', mk: 'makefile',
}
const markdownExtensions = new Set(['md', 'markdown', 'mdown'])

const extensionOf = (name: string) => name.slice(name.lastIndexOf('.') + 1).toLowerCase()

export function renderPreview(name: string, text: string, { markdownit, hljs }: Libraries): Preview {
  const extension = name.includes('.') ? extensionOf(name) : ''
  if (markdownExtensions.has(extension)) {
    // Raw HTML in the source is escaped and images are never fetched: the frame has no network.
    const markdown = markdownit({ html: false, linkify: false })
    markdown.disable(['image'])
    return { kind: 'markdown', html: markdown.render(text) }
  }
  const language = languageByExtension[extension] ?? (name.toLowerCase() === 'makefile' ? 'makefile' : undefined)
  if (!language || !hljs.getLanguage(language)) return { kind: 'text', text }
  const { value } = hljs.highlight(text, { language, ignoreIllegals: true })
  return { kind: 'code', html: `<pre><code class="hljs language-${language}">${value}</code></pre>` }
}
