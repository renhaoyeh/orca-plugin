import { readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { StorageApi } from 'orca/host'
import { record } from './lenient'
import { quotaDisplayKey, type QuotaDisplay } from './protocol'

export async function readQuotaDisplay(
  storage: Pick<StorageApi, 'get'>,
  userDataPath: string,
  entryPath = fileURLToPath(import.meta.url),
): Promise<QuotaDisplay> {
  const saved = await storage.get(quotaDisplayKey)
  if (saved === 'used' || saved === 'remaining') return saved

  // The components panel stored its preference in Orca's panel state, separate from plugin storage.
  // A development folder uses the local publisher; an installed copy sits under its publisher key.
  const [installedKey] = relative(join(userDataPath, 'plugins'), entryPath).split(sep)
  const pluginKey = /^[a-z0-9][a-z0-9_-]*\.agent-usage$/i.test(installedKey) ? installedKey : 'local.agent-usage'
  try {
    const raw: unknown = JSON.parse(await readFile(join(userDataPath, 'plugins-data', pluginKey, 'panel-state.json'), 'utf8'))
    const legacy = record(record(raw)[`plugin/${quotaDisplayKey}`])
    return legacy.version === 1 && legacy.value === 'remaining' ? 'remaining' : 'used'
  } catch {
    return 'used'
  }
}
