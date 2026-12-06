import type { OrcaWorkerApi } from 'orca/worker'
import { createInstructionStore } from './instructions.ts'

export default function activate(orca: OrcaWorkerApi) {
  const instructions = createInstructionStore()
  orca.panels.handle('instructions.read', instructions.read)
  orca.panels.handle('instructions.save-common', ({ content, revision }) => instructions.save(content, revision))
  orca.panels.handle('instructions.preview', ({ targetId }) => instructions.preview(targetId))
  orca.panels.handle('instructions.apply', ({ targetId, revision }) => instructions.apply(targetId, revision))
}
