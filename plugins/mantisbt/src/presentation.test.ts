import { assert, test } from 'orca/testing'
import { statusTone, priorityTone, dueTone } from './presentation'
import type { Issue } from './protocol'
import { fieldOptions, normalizeLayout, resetFieldColumn } from './fields'
import { translate } from './i18n'
import { displayChoices } from './search-panel'

test('issue ID leads new and existing detail layouts until explicitly moved or hidden', () => {
  const status = { id: 'status', visible: true }
  const id = { id: 'id', name: 'Issue number', visible: true }
  assert.deepEqual(fieldOptions('detail', [])[0], id)
  assert.deepEqual(fieldOptions('detail', [], [status])[0], id)
  assert.deepEqual(fieldOptions('detail', [], [status, id])[1], id)
  assert.equal(fieldOptions('detail', [], [{ ...id, visible: false }])[0].visible, false)
})

test('the list, details and sort choices use the localized issue number label', () => {
  for (const [locale, label] of [['zh-TW', '編號'], ['zh-CN', '编号'], ['en', 'Issue number']] as const) {
    const t = (name: string) => translate(name, locale)
    assert.equal(t(fieldOptions('list', [])[0].name), label)
    assert.equal(t(fieldOptions('detail', [])[0].name), label)
    assert.deepEqual(displayChoices([], {}, t).sort.find(choice => choice.key === 'id'), { key: 'id', label })
  }
})

test('list and detail resets restore only their own built-in fields', () => {
  const custom = [{ id: 'custom:5', visible: true }, { id: 'custom:2', visible: false }]
  const list = [{ id: 'due', visible: false }, ...custom]
  const detail = [{ id: 'status', visible: false }, ...custom]
  const priorityColors = [{ value: '02', color: '#123456' }]
  const layout = { list, detail, priorityColors }
  const listReset = normalizeLayout(resetFieldColumn(layout, 'list'))
  assert.deepEqual(listReset, { list: custom, detail, priorityColors })
  assert.equal(fieldOptions('list', [], listReset.list).find(field => field.id === 'due')?.visible, true)
  const detailReset = normalizeLayout(resetFieldColumn(layout, 'detail'))
  assert.deepEqual(detailReset, { list, detail: custom, priorityColors })
  assert.equal(fieldOptions('detail', [], detailReset.detail).find(field => field.id === 'status')?.visible, true)
})

test('custom column resets preserve the other view, built-in fields and colors', () => {
  const custom = [{ id: '5', name: 'Estimate' }, { id: '2', name: 'PM Priority for CC4 & IC8' }]
  const list = [{ id: 'severity', visible: true }, { id: 'due', visible: false }]
  const detail = [{ id: 'status', visible: false }]
  const priorityColors = [{ value: '02', color: '#123456' }]
  const layout = {
    list: [...list, { id: 'custom:5', visible: true }, { id: 'custom:2', visible: false }],
    detail: [{ id: 'custom:5', visible: false }, ...detail],
    priorityColors,
  }
  const resetList = normalizeLayout(resetFieldColumn(layout, 'list', true))
  assert.deepEqual(resetList, { list, detail: layout.detail, priorityColors })
  assert.deepEqual(fieldOptions('list', custom, resetList.list).filter(field => field.visible).map(field => field.id),
    ['severity', 'id', 'custom:2', 'status', 'assignee'])
  const resetDetail = normalizeLayout(resetFieldColumn(layout, 'detail', true))
  assert.deepEqual(resetDetail, { list: layout.list, detail, priorityColors })
  assert.deepEqual(fieldOptions('detail', custom, resetDetail.detail)
    .filter(field => field.visible && field.id.startsWith('custom:')).map(field => field.id), ['custom:5', 'custom:2'])
})

test('detail defaults show native fields followed by custom fields in server order', () => {
  const custom = [{ id: '8', name: 'For PM' }, { id: '2', name: 'PM Priority for CC4 & IC8' }, { id: '1', name: 'Reference' }]
  const fields = fieldOptions('detail', custom)
  assert.deepEqual(fields.filter(field => field.visible).map(field => field.id), [
    'id', 'projectName', 'category', 'viewStatus', 'createdAt', 'updatedAt', 'reporter', 'assignee',
    'priority', 'severity', 'reproducibility', 'status', 'version', 'targetVersion', 'fixedVersion',
    'custom:8', 'custom:2', 'custom:1',
  ])
  assert.deepEqual(fields.filter(field => !field.visible).map(field => field.id), [
    'due', 'resolution', 'noteCount', 'attachmentCount', 'tags', 'subtasks',
  ])
  assert.deepEqual(fieldOptions('detail', custom, [
    { id: 'id', visible: false }, { id: 'custom:1', visible: true }, { id: 'custom:8', visible: false },
    { id: 'due', visible: true }, { id: 'custom:2', visible: true },
  ]).filter(field => field.visible).slice(0, 3).map(field => field.id), ['custom:1', 'due', 'custom:2'])
})

test('list custom defaults and explicit choices on both views retain their behavior', () => {
  const custom = [{ id: '1', name: 'Iteration' }, { id: '2', name: 'PM Priority for CC4 & IC8' }]
  assert.deepEqual(fieldOptions('list', custom).filter(field => field.id.startsWith('custom:'))
    .map(field => [field.id, field.visible]), [['custom:2', true], ['custom:1', false]])
  for (const surface of ['list', 'detail'] as const) {
    const saved = [{ id: 'custom:1', visible: true }, { id: 'custom:2', visible: false }]
    assert.deepEqual(fieldOptions(surface, custom, saved)
      .filter(field => field.visible && field.id.startsWith('custom:')).map(field => field.id), ['custom:1'])
  }
})

test('reset removes empty preference keys and leaves unrelated settings intact', () => {
  const layout = { list: [{ id: 'due', visible: false }], detail: [{ id: 'custom:5', visible: false }] }
  const hidden = normalizeLayout({ ...layout, hiddenFilterFields: ['dates'] })
  assert.deepEqual(resetFieldColumn(hidden, 'filters'), layout)
  assert.deepEqual(resetFieldColumn(hidden, 'list'), { detail: layout.detail, hiddenFilterFields: ['dates'] })
  assert.deepEqual(resetFieldColumn(resetFieldColumn(layout, 'list'), 'detail', true), {})
  assert.deepEqual(layout, { list: [{ id: 'due', visible: false }], detail: [{ id: 'custom:5', visible: false }] })
})

test('version fields follow list and detail visibility defaults and saved preferences', () => {
  for (const [id, name] of Object.entries({ version: 'Version', targetVersion: 'Target version', fixedVersion: 'Fixed in version' })) {
    assert.deepEqual(fieldOptions('list', []).find(field => field.id === id), { id, name, visible: false })
    assert.deepEqual(fieldOptions('detail', []).find(field => field.id === id), { id, name, visible: true })
    assert.deepEqual(fieldOptions('list', [], [{ id, visible: true }])[0], { id, name, visible: true })
  }
})
test('Mantis status tones follow its own status names and priorities, not Asana project Sections', () => {
  const item = { id: '42', title: 'Issue', status: 'Assigned', assignee: '', url: '' } as Issue
  assert.equal(statusTone({ ...item, statusName: 'new' }), 'danger')
  assert.equal(statusTone({ ...item, statusName: 'feedback' }), 'warning')
  assert.equal(statusTone({ ...item, statusName: 'resolved' }), 'success')
  assert.equal(priorityTone(50), 'danger')
  assert.equal(priorityTone(40), 'warning')
  assert.equal(priorityTone(30), 'neutral')
})
test('due date colors use local calendar dates, with today distinct from overdue', () => {
  const today = new Date(2027, 0, 2, 23, 30)
  assert.equal(dueTone('2027-01-01', today), 'danger')
  assert.equal(dueTone('2027-01-02', today), 'warning')
  assert.equal(dueTone('2027-01-03', today), 'neutral')
  assert.equal(dueTone('', today), 'neutral')
})
