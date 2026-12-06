import type { OrcaWorkerApi } from 'orca/worker'
import type { ScanResult, RemovalResult } from './protocol'
import { record } from './json.ts'
import { localXcodeHome, scan, remove } from './derived-data.ts'

export default function activate(orca: OrcaWorkerApi) {
  orca.panels.handle('storage.scan', async (_, { signal }): Promise<ScanResult> => {
    const home = localXcodeHome()
    if (!home) return { folders: [], supported: false }
    return { folders: await scan(home, signal), supported: true }
  })
  orca.panels.handle('storage.remove', (input, { signal }): RemovalResult => {
    const home = localXcodeHome()
    if (!home) throw new Error('Xcode Storage requires macOS.')
    signal.throwIfAborted()
    const { confirmed, folders } = record(input)
    if (confirmed !== true || !Array.isArray(folders) || !folders.length) {
      throw new Error('Select and confirm DerivedData folders before deleting.')
    }
    return remove(home, folders)
  })
}
