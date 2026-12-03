// A legacy `state.works` entry left at `need_input` after its migrated work settled must not
// make the re-run import throw: that rolled back the whole import and aborted restart recovery
// on every start, so interrupted task works were never requeued (live 2026-11-30 to 2026-12-03).
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openCoordinationDb } from '../src/host/coordination-db.js'

function makeDb(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsb-legacy-terminal-'))
  let tick = 1_700_000_000_000
  const db = openCoordinationDb({ home: dir, now: () => (tick += 10) })
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return db
}

const legacyState = () => ({
  bots: {
    botA: { id: 'botA', name: 'Alice', sessionId: 'sess-a', tasks: [] },
    botB: { id: 'botB', name: 'Bob', sessionId: 'sess-b', tasks: [] },
  },
  works: {
    w_ask: { ref: 'W56', state: 'need_input', from: 'botA', to: 'botB', goal: 'ORDER from Alice', worked: true, rounds: 2, open: [], results: [] },
  },
})

test('re-importing a need_input legacy work whose migrated work is done does not throw', (t) => {
  const db = makeDb(t)
  db.importLegacyState({ state: legacyState() })
  const work = db.getWork('handoff:w_ask')
  assert.ok(work, 'first import creates the handoff work')
  assert.equal(db.listWaits({ workId: 'handoff:w_ask', status: 'open', limit: null }).some(w => w.kind === 'ask'), true)

  const settled = db.settleWork({ workId: 'handoff:w_ask', outcome: 'done', force: true, summary: 'answered' })
  assert.equal(settled.settled, true)
  assert.equal(db.getWork('handoff:w_ask').status, 'done')

  // state.json still carries the stale need_input entry; the next start re-runs the import.
  assert.doesNotThrow(() => db.importLegacyState({ state: legacyState() }))
  assert.equal(db.getWork('handoff:w_ask').status, 'done', 'the settled work stays settled')
  assert.equal(db.listWaits({ workId: 'handoff:w_ask', status: 'open', limit: null }).length, 0, 'no wait is added to a settled work')
})

test('the rest of the legacy state still imports alongside the stale entry', (t) => {
  const db = makeDb(t)
  db.importLegacyState({ state: legacyState() })
  db.settleWork({ workId: 'handoff:w_ask', outcome: 'done', force: true, summary: 'answered' })

  const next = legacyState()
  next.works.w_new = { ref: 'W57', state: 'need_input', from: 'botA', to: 'botB', goal: 'second order', worked: true, rounds: 1, open: [], results: [] }
  db.importLegacyState({ state: next })
  assert.ok(db.getWork('handoff:w_new'), 'a live entry in the same import is not rolled back')
  assert.equal(db.listWaits({ workId: 'handoff:w_new', status: 'open', limit: null }).some(w => w.kind === 'ask'), true)
})
