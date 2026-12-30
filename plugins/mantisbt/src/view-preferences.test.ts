import { assert, test } from 'orca/testing'
import { readView } from './view-preferences'

test('restores exact statuses, user shortcuts, date ranges and custom display options', () => {
  const view = {
    query: '  中文 #42  ',
    filters: {
      statusIds: [10, 20], handlerIds: [-1, -2, 8], reporterIds: [-1, 9],
      priorityIds: [30], severityIds: [40], resolutionIds: [10],
      categories: ['UI'], versions: ['1'], targetVersions: ['2'], fixedVersions: ['3'],
      createdFrom: '2024-02-29', createdTo: '2024-03-01', updatedFrom: '2025-01-01', updatedTo: '2025-01-01',
      customFields: [{ id: '3', values: ['A', 'B'] }], customSortId: '4', direction: 'DESC', groupBy: 'custom:3',
    },
  }
  assert.deepEqual(readView(view), view)
})

test('restores presets, built-in ordering and standalone saved filters', () => {
  for (const filters of [
    { scope: 'open', handlerIds: [-1] }, { scope: 'all' },
    { scope: 'resolved', sort: 'last_updated', direction: 'ASC', groupBy: 'assignee' }, { savedFilterId: '5' },
  ]) {
    assert.deepEqual(readView({ filters, query: '' }), { filters, query: '' })
  }
})

test('accepts legacy views and views with collapsed or expanded sections', () => {
  const legacy = { filters: { groupBy: 'category' }, query: '' }
  assert.deepEqual(readView(legacy), legacy)
  for (const collapsedSections of [[], ['category:', 'category:UI: Desktop']]) {
    const view = { ...legacy, collapsedSections }
    assert.deepEqual(readView(view), view)
  }
  for (const collapsedSections of [null, 'category:UI', [1], [''], Array(1)]) {
    assert.equal(readView({ ...legacy, collapsedSections }), undefined)
  }
})

test('rejects malformed views, extra keys and incompatible saved searches', () => {
  for (const value of [
    null, [], {}, { filters: {} }, { filters: [], query: '' }, { filters: new Date(), query: '' },
    { filters: {}, query: 1 }, { filters: {}, query: '', extra: true }, { filters: { savedFilterId: '2' }, query: 'bug' },
  ]) assert.equal(readView(value), undefined)
})

test('rejects invalid fields and combinations without restoring a partial view', () => {
  for (const filters of [
    { full: false }, { search: 'bug' }, { unknown: undefined }, { scope: 'mine' }, { scope: 'open', statusIds: [10] },
    { statusIds: [-1] }, { handlerIds: ['-1'] }, { reporterIds: [-2] }, { priorityIds: [0] }, { severityIds: [1.5] },
    { versions: [' '] }, { categories: [2] }, { statusIds: Array(1) }, { createdFrom: '2023-02-29' }, { updatedTo: '2024-1-1' },
    { createdFrom: '2024-03-01', createdTo: '2024-02-29' }, { updatedFrom: '2025-01-01', updatedTo: '2024-12-31' },
    { customFields: [{ id: '1', values: [] }] }, { customFields: [{ id: '1', values: ['A'], extra: 1 }] },
    { customFields: [{ id: '2', values: ['A'] }, { id: '2', values: ['B'] }] },
    { sort: 'assignee' }, { direction: 'ASC' }, { sort: 'id', direction: 'asc' }, { sort: 'id', customSortId: '3' },
    { customSortId: '0' }, { groupBy: 'constructor' }, { groupBy: 'custom:abc' },
    { savedFilterId: 5 }, { savedFilterId: '5', scope: 'all' },
  ]) assert.equal(readView({ filters, query: '' }), undefined, JSON.stringify(filters))
})
