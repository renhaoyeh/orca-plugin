import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectRange } from './selection.ts';

test('Shift-click selects or clears an inclusive range without altering other selections', () => {
  const ordered = ['a', 'b', 'c', 'd', 'e'];
  const selected = selectRange(ordered, new Set(['a']), undefined, 'b', false, true);
  assert.deepEqual([...selectRange(ordered, selected, 'b', 'd', true, true)], ['a', 'b', 'c', 'd']);
  assert.deepEqual([...selectRange(ordered, new Set(ordered), 'd', 'b', true, false)], ['a', 'e']);
  assert.deepEqual([...selectRange(ordered, selected, 'old', 'd', true, true)], ['a', 'b', 'd']);
});
