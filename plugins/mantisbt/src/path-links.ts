type PathPart = string | { path: string }

const pathStart = /^(?:[a-z]:[\\/]|\\\\[^\\/\s]+[\\/][^\\/]|\/(?!\/)|\.{1,2}[\\/]|(?:file|smb):\/\/\S)/i
const inlinePaths = /"([^"\r\n]+)"|(?<![\p{L}\p{N}])'([^'\r\n]+)'|`([^`\r\n]+)`|“([^”\r\n]+)”|‘([^’\r\n]+)’|<([^<>\r\n]+)>|(?<![\w:/?@=&.%])((?:file|smb):\/\/[^\s<>"'`“”‘’[\]()，。；！？]+)/giu

export function localPathTarget(text: string): string | undefined {
  const path = text.trim()
  if (pathStart.test(path) && !/[\u0000-\u001f\u007f<>"`|]/.test(path)) return path
}

export function pathParts(text: string): PathPart[] {
  const parts: PathPart[] = []
  for (const line of text.split(/(\r\n|\n|\r)/)) {
    const label = /^[^:：\\/"'`<>\r\n]{1,50}[:：][ \t]*/.exec(line)?.[0] ?? ''
    const directPath = localPathTarget(line)
    const wholePath = directPath ?? (label ? localPathTarget(line.slice(label.length)) : undefined)
    if (wholePath) {
      const start = line.indexOf(wholePath, directPath ? 0 : label.length)
      parts.push(line.slice(0, start), { path: wholePath }, line.slice(start + wholePath.length))
      continue
    }
    let cursor = 0
    for (const match of line.matchAll(inlinePaths)) {
      const candidate = match.slice(1).find(part => part !== undefined)
      if (!candidate) continue
      const path = localPathTarget(candidate)
      if (!path) continue
      const start = match.index + match[0].indexOf(path)
      parts.push(line.slice(cursor, start), { path })
      cursor = start + path.length
    }
    parts.push(line.slice(cursor))
  }
  return parts
}

export function pathLink(path: string, label: string, open: (path: string) => void) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'local-path-link'
  button.textContent = label
  button.title = path
  button.addEventListener('click', () => open(path))
  return button
}

export function linkPaths(text: string, open: (path: string) => void) {
  return pathParts(text).map(part => typeof part === 'string' ? part : pathLink(part.path, part.path, open))
}
