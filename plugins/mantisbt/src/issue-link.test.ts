import { assert, test } from 'orca/testing'
import { droppedIssueId } from './issue-link'

test('dragged issue links must point at the configured Mantis installation', () => {
  const server = 'https://mantis.example.test/team/bugs'
  const drop = (text: string) => droppedIssueId({ text, server })
  assert.equal(drop(server + '/view.php?id=42#notes'), '42')
  for (const link of [
    'https://other.example.test/team/bugs/view.php?id=42',
    'https://mantis.example.test/view.php?id=42',
    'https://user@mantis.example.test/team/bugs/view.php?id=42',
    server + '/view.php?id=42&id=43', server + '/view.php?id=0', '42',
  ]) assert.equal(drop(link), undefined)
})
