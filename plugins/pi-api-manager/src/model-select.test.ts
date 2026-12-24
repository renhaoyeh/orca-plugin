import { assert, test } from 'orca/testing'
import { modelSelectHtml, nextOption, typeaheadOption } from './model-select'

test('model Select uses an accessible closed listbox with one checked item', () => {
  const html = modelSelectHtml('gpt-6-astra', false)
  assert.match(html, /role="combobox"/)
  assert.match(html, /aria-expanded="false"/)
  assert.match(html, /role="listbox"/)
  assert.match(html, /aria-controls="project-model-options"/)
  assert.match(html, /data-model-option="gpt-6-astra" aria-selected="true"/)
  assert.equal((html.match(/aria-selected="true"/g) ?? []).length, 1)
  assert.match(html, /data-model-option="gpt-6.1-sol" aria-selected="false"/)
  assert.match(html, /id="project-model-value">GPT-6 Astra/)
  assert.equal(html.includes('<select'), false)
  assert.match(modelSelectHtml('gpt-6-luna', true), /aria-controls="project-model-options" disabled/)
})
test('keyboard navigation moves through options and respects list boundaries', () => {
  assert.equal(nextOption('ArrowDown', 1, 4), 2)
  assert.equal(nextOption('ArrowDown', 3, 4), 3)
  assert.equal(nextOption('ArrowUp', 1, 4), 0)
  assert.equal(nextOption('ArrowUp', 0, 4), 0)
  assert.equal(nextOption('Home', 2, 4), 0)
  assert.equal(nextOption('End', 1, 4), 3)
  assert.equal(nextOption('Escape', 1, 4), undefined)
  assert.equal(nextOption('ArrowDown', 0, 0), undefined)
})
test('typeahead finds matching model labels without selecting unmatched items', () => {
  const labels = ['GPT-6.1 Sol', 'GPT-6 Astra', 'GPT-6 Sol', 'GPT-6 Luna']
  assert.equal(typeaheadOption(labels, 'gpt-6 a', 0), 1)
  assert.equal(typeaheadOption(labels, 'gpt-6 l', 2), 3)
  assert.equal(typeaheadOption(labels, 'gpt', 3), 0)
  assert.equal(typeaheadOption(labels, 'claude', 1), undefined)
})
