import assert from 'node:assert/strict'
import test from 'node:test'
import { buildTransition, matchesTransition, readTransition, transitionPatch } from './transition.ts'
import { today } from './calendar.ts'

const definitions = [
  { id: 128, name: 'RD Review', type: 'enum', possible_values: '0.未分類|1.TBD', require_update: true },
  { id: 12, name: 'Verify Fail Number', type: { name: 'enum' }, possible_values: ['0', '1'], default_value: '0', require_update: true },
  { id: 36, name: 'Hours to Fix', type: 'float', require_resolved: true },
  { id: 83, name: 'Fix Date', type: 'date', possible_values: '{Today}', require_resolved: true },
  { id: 318, name: 'Reason', type: 'textarea', require_resolved: true, length_max: 12 },
  { id: 293, name: 'Module', type: 'enum', display_resolved: true, possible_values: 'A|B' },
  { id: 76, name: 'Close Defect Date', type: 'date', require_closed: true },
  { id: 67, name: 'Languages', type: 'enum', require_update: 'false', display_update: true },
]
const me = { id: '7', name: 'tester', real_name: 'Tester' }
const issue = { id: 42, project: { id: 12 }, status: { id: 10 },
  custom_fields: [{ field: { id: 128 }, value: '1.TBD' }], notes: [{ id: 1, text: 'Done' }] }
const resolution = { fixed: 25, options: [{ id: 25, label: 'Corrected' }, { id: 42, label: 'By design' }] }
const ctx = { issue, resolved: 80, closed: 90, resolution: null, statusId: 50, etag: 'original', me, users: [me],
  project: { projects: [{ id: 12, versions: [{ version: 'v2' }], custom_fields: definitions }] } }

test('RD Review labels hide ordering prefixes without changing the stored choice', () => {
  const { fields, revision } = buildTransition(ctx)
  assert.deepEqual(fields.find(f => f.key === 'cf_128')?.choices, [
    { value: '0.未分類', label: '未分類' }, { value: '1.TBD', label: 'TBD' },
  ])
  const patch = transitionPatch(ctx, { revision, values: { cf_128: '0.未分類', cf_12: '0' } })
  assert.equal(patch.custom_fields?.[0].value, '0.未分類')
})

test('transition fields follow project thresholds, preserve current values and distinguish blank from zero', () => {
  for (const statusId of [50, 75]) {
    const { fields } = buildTransition({ ...ctx, statusId })
    assert.deepEqual(fields.map(f => [f.key, f.value]), [['handler','7'],['cf_128','1.TBD'],['cf_12','0'],['note','']])
  }
  for (const statusId of [80, 82, 85]) {
    const { fields } = buildTransition({ ...ctx, statusId, resolution })
    assert.deepEqual(fields.filter(f => f.required).map(f => f.key), ['resolution','cf_36','cf_83','cf_318'])
    assert.equal(fields.find(f => f.key === 'cf_83')?.value, today())
    assert.ok(fields.some(f => f.key === 'cf_293'))
  }
  assert.deepEqual(buildTransition({ ...ctx, statusId: 90 }).fields.filter(f => f.required).map(f => f.key), ['cf_76'])
})

test('status submissions reject unknown fields, stale revisions, invalid dates, lengths and choices', () => {
  const target = { ...ctx, statusId: 82, resolution }
  const { revision } = buildTransition(target)
  const values = { resolution: '42', cf_36: '0.5', cf_83: '2026-12-29', cf_318: 'Done' }
  for (const [key, value] of Object.entries({ cf_36: 'NaN', cf_83: '2026-02-30', cf_318: 'x'.repeat(13),
    cf_293: 'unknown', cf_12: '0', handler: '999', fixed_version: 'v3', resolution: '20' })) {
    assert.throws(() => transitionPatch(target, { revision, values: { ...values, [key]: value } }))
  }
  assert.throws(() => transitionPatch({ ...target, etag: 'later' }, { revision, values }), /changed/)
  assert.throws(() => transitionPatch({ ...target, issue: { ...issue, resolution: { id: 10 } } }, { revision, values }), /changed/)
  assert.throws(() => transitionPatch({ ...target, resolution: { ...resolution, options: resolution.options.slice(1) } }, { revision, values }), /changed/)
  assert.throws(() => transitionPatch(target, { revision, values: { ...values, resolution: '' } }), /Required field: Resolution/)
  assert.throws(() => readTransition({ revision, values: { cf_12: 0 } }), /Invalid/)
  const patch = transitionPatch(target, readTransition({ revision, values }))
  assert.deepEqual(patch.resolution, { id: 42 })
  assert.equal(patch.custom_fields?.[1].value, String(new Date(2026, 11, 29).getTime() / 1000))
})

test('resolution suggestions use project choices and require explicit selection when fixed is unavailable', () => {
  const target = { ...ctx, statusId: 80, resolution, issue: { ...issue, resolution: { id: 42 } } }
  assert.equal(buildTransition(target).fields.find(f => f.key === 'resolution')?.value, '42')
  const unavailable = { ...target, resolution: { fixed: 20, options: resolution.options.slice(0, 1) } }
  assert.equal(buildTransition(unavailable).fields.find(f => f.key === 'resolution')?.value, '')
  assert.throws(() => transitionPatch(ctx, { revision: buildTransition(ctx).revision, values: { resolution: '25' } }), /Unknown/)
})

test('resolve submits the selected project resolution with status and verifies both IDs', () => {
  const target = { ...ctx, project: { project: { id: 12 } }, statusId: 80, resolution }
  const { fields, revision } = buildTransition(target)
  assert.deepEqual(fields.find(f => f.key === 'resolution'), {
    key: 'resolution', kind: 'select', label: 'Resolution', required: true, value: '25',
    choices: [{ value: '25', label: 'Corrected' }, { value: '42', label: 'By design' }],
  })
  const patch = transitionPatch(target, { revision, values: { resolution: '42' } })
  assert.deepEqual(patch, { status: { id: 80 }, resolution: { id: 42 } })
  const after = { ...issue, status: { id: 80 } }
  assert.equal(matchesTransition(issue, after, patch), false)
  assert.equal(matchesTransition(issue, { ...after, resolution: { id: 25 } }, patch), false)
  assert.ok(matchesTransition(issue, { ...after, resolution: { id: 42 } }, patch))
})

test('a combined status update must verify every submitted change including a new note ID', () => {
  const values = { handler: '7', cf_128: '1.TBD', cf_12: '0', note: 'Done' }
  const patch = transitionPatch(ctx, { revision: buildTransition(ctx).revision, values })
  assert.deepEqual(patch.custom_fields, [{ field: { id: 12 }, value: '0' }])
  const after = { ...issue, status: { id: 50 }, handler: { id: 7 }, custom_fields: patch.custom_fields, notes: [{ id: 2, text: 'Done' }] }
  assert.ok(matchesTransition(issue, after, patch))
  for (const partial of [{ status: issue.status }, { handler: {} }, { custom_fields: [] }, { notes: issue.notes }]) {
    assert.equal(matchesTransition(issue, { ...after, ...partial }, patch), false)
  }
})
