import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openPanel } from './open-panel.ts'

test('macOS open-panel honors the CLI override and retains the local profile', {
  skip: process.platform !== 'darwin',
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'git-identity-open-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const cli = join(directory, 'orca test cli')
  const argumentsFile = join(directory, 'arguments')
  const overrides = {
    ORCA_CLI_COMMAND: cli,
    ORCA_USER_DATA_PATH: directory,
    ORCA_ENVIRONMENT: 'test-remote',
    ORCA_PAIRING_CODE: 'test-pairing',
    ORCA_REMOTE_PAIRING_CODE: 'test-pairing',
    GIT_IDENTITY_TEST_ARGUMENTS: argumentsFile,
  }
  const previous = Object.entries(overrides).map(([key, value]) => {
    const original = process.env[key]
    process.env[key] = value
    return { key, original }
  })
  t.after(() => {
    for (const { key, original } of previous) {
      if (original === undefined) delete process.env[key]
      else process.env[key] = original
    }
  })
  await writeFile(cli, [
    '#!/bin/sh',
    'test -z "$ORCA_ENVIRONMENT$ORCA_PAIRING_CODE$ORCA_REMOTE_PAIRING_CODE" || exit 1',
    'printf "%s\\n" "$ORCA_USER_DATA_PATH" "$@" > "$GIT_IDENTITY_TEST_ARGUMENTS"',
  ].join('\n'), { mode: 0o700 })
  await openPanel()
  assert.deepEqual((await readFile(argumentsFile, 'utf8')).trimEnd().split('\n'),
    [directory, 'plugin', 'open', 'local.git-identity', '--panel', 'identity', '--json'])
})
