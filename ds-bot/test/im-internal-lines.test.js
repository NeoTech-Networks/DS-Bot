import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stripInternalLines } from '../src/host/constants.js'

test('status and track lines are dropped, the answer stays', () => {
  assert.equal(stripInternalLines('Done, the page is live.\n\nBoard: done - Verified.'), 'Done, the page is live.')
  assert.equal(stripInternalLines('Two checks left.\n`track a-job | ask | Igor | Igor | lane | Stuck | 2026-12-18`\nRESULT: blocked - waiting'), 'Two checks left.')
})

test('a message that is only a status line keeps its sentence', () => {
  assert.equal(stripInternalLines('Board: needs Steve - Request a restart when ready.'), 'Request a restart when ready.')
})

test('ordinary text is untouched', () => {
  for (const text of ['The board: done is our label.', 'Result: 42 invoices', 'Keep track of the | pipes']) assert.equal(stripInternalLines(text), text)
})
