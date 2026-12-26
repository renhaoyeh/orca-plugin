export type DeletePreview =
  | { kind: 'task'; gid: string; name: string; projects: string[]; subtasks: number }
  | { kind: 'comment'; gid: string; taskId: string; task: string; author: string; text: string }

function excerpt(value: string) {
  const line = value.replace(/[\s\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim()
  const chars = Array.from(line)
  return chars.length > 60 ? chars.slice(0, 60).join('') + '…' : line
}

export function deletionMessage(target: DeletePreview) {
  if (target.kind === 'task') {
    const question = `確定要刪除「${excerpt(target.name)}」嗎？`
    return target.subtasks > 0 ? `${question}\n此任務包含 ${target.subtasks} 個子任務。` : question
  }
  return `確定要刪除這則留言嗎？\n\n「${excerpt(target.text) || '無文字內容'}」`
}
