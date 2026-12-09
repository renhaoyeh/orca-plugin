import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { readQuotaDisplay } from './quota-display'

test('retains an installed components preference until the HTML panel saves its own value', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-usage-'))
  const plugin = 'example.agent-usage'
  const stateDir = join(profile, 'plugins-data', plugin)
  const entry = join(profile, 'plugins', plugin, 'current', 'src', 'quota-display.ts')
  try {
    const missing = { get: async () => null }
    assert.equal(await readQuotaDisplay(missing, profile, entry), 'used')
    await mkdir(stateDir, { recursive: true })
    const stateFile = join(stateDir, 'panel-state.json')
    await writeFile(stateFile, JSON.stringify({ 'plugin/quota-display.v1': { version: 1, value: 'remaining' } }))
    assert.equal(await readQuotaDisplay(missing, profile, entry), 'remaining')
    assert.equal(await readQuotaDisplay({ get: async () => 'used' }, profile, entry), 'used')
    await writeFile(stateFile, '{')
    assert.equal(await readQuotaDisplay(missing, profile, entry), 'used')
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
})
