export function droppedIssueId({ text, server }: { text: string; server: string }) {
  const link = URL.canParse(text.trim()) ? new URL(text.trim()) : undefined
  if (!link || !server) return
  const endpoint = new URL(server + '/view.php')
  if (link.origin !== endpoint.origin || link.pathname !== endpoint.pathname || link.username || link.password) return
  const ids = link.searchParams.getAll('id')
  if (ids.length === 1 && /^[1-9]\d{0,31}$/.test(ids[0])) return ids[0]
}
