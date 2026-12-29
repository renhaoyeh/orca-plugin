import { assert, test } from 'orca/testing'
import { detail } from './fixtures.ts'
import { handoffPrompt } from './handoff.ts'

const entry = {
  ...detail,
  description: `${detail.description}\n\nSteps to reproduce:\nOpen the old login page\n\nAdditional information:\nFirefox only`,
  reproductionSteps: 'Sign in from a bookmark',
  comments: [
    { id: '1', author: 'Ada', text: 'Initial report', at: '2026-01-01' },
    { id: '2', author: 'Sam', text: 'Confirmed regression', at: '2026-01-02' },
  ],
}

const sections = {
  link: [entry.title, entry.url],
  description: [detail.description, 'Firefox only'],
  steps: [entry.reproductionSteps],
  activities: ['Initial report', 'Confirmed regression'],
}

for (const selected of Object.keys(sections)) {
  test(`handoff includes only the selected ${selected} context`, () => {
    const prompt = handoffPrompt(entry, new Set([selected]), '')
    for (const [key, values] of Object.entries(sections)) {
      for (const value of values) assert.equal(prompt.includes(value), key === selected, value)
    }
    assert.equal(prompt.includes('Open the old login page'), false)
  })
}

test('handoff includes structured steps once even when the description repeats them', () => {
  const description = entry.description.replace('Open the old login page', entry.reproductionSteps)
  const prompt = handoffPrompt({ ...entry, description }, new Set(['description', 'steps']), '')
  assert.equal(prompt.split(entry.reproductionSteps).length - 1, 1)
})

test('handoff falls back to embedded steps without including the rest of the description', () => {
  const prompt = handoffPrompt({ ...detail, description: entry.description }, new Set(['steps']), '')
  assert.match(prompt, /Open the old login page/)
  assert.equal(prompt.includes(detail.description), false)
  assert.equal(prompt.includes('Firefox only'), false)
})

test('handoff lists notes newest first', () => {
  const prompt = handoffPrompt(entry, new Set(['activities']), '')
  assert.match(prompt, /Confirmed regression[\s\S]*Initial report/)
})

test('handoff preserves instructions within 7000 characters even with long activities', () => {
  const instructions = 'Investigate the redirect.\n' + 'Keep the existing tests. '.repeat(75) + 'Report findings.'
  const comments = [{ id: '3', author: 'Sam', text: 'Long note. '.repeat(800) }]
  const prompt = handoffPrompt({ ...entry, comments }, new Set(Object.keys(sections)), instructions)
  assert.ok(prompt.includes(instructions))
  assert.match(prompt, /Long note/)
  assert.ok(prompt.length <= 7000)
})
