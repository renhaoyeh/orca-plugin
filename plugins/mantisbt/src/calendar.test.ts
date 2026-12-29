import assert from 'node:assert/strict'
import test from 'node:test'
import { monthDays, shiftDays, shiftMonths, today } from './calendar.ts'

test('today follows the local day across midnight', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2025, 11, 31, 23, 59, 59) })
  assert.equal(today(), '2025-12-31')
  t.mock.timers.tick(1000)
  assert.equal(today(), '2026-01-01')
})

test('day shifts cross leap days, year boundaries and daylight saving changes', () => {
  assert.equal(shiftDays('2024-03-01', -1), '2024-02-29')
  assert.equal(shiftDays('2025-12-31', 1), '2026-01-01')
  assert.equal(shiftDays('2024-03-10', 1), '2024-03-11')
  assert.equal(shiftDays('2024-11-04', -1), '2024-11-03')
})

test('month shifts preserve the day when possible and clamp to the last day otherwise', () => {
  assert.equal(shiftMonths('2024-01-31', 1), '2024-02-29')
  assert.equal(shiftMonths('2025-03-31', -1), '2025-02-28')
  assert.equal(shiftMonths('2024-02-29', 12), '2025-02-28')
  assert.equal(shiftMonths('2025-01-09', -1), '2024-12-09')
})

test('the grid starts on Sunday and spans six consecutive weeks across years', () => {
  const days = monthDays('2025-01-17')
  assert.equal(days.length, 42)
  assert.equal(days[0], '2024-12-29')
  assert.equal(days[41], '2025-02-08')
  for (const [index, day] of days.entries()) {
    assert.equal(Date.parse(day), Date.UTC(2024, 11, 29 + index))
  }
  assert.equal(monthDays('2024-12-15')[0], '2024-12-01')
})
