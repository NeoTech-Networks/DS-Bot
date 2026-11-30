// [local] Operator tasks on 0.4.3: the one-way import of the old state file into the
// coordination database keeps the stack's `origin` and `ask` on each work, and those two
// fields alone do not turn an exchange shell into a work.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openCoordinationDb } from '../src/host/coordination-db.js'

const bots = {
  chief: { id: 'chief', name: 'Igor', sessionId: 'chief-chat' },
  coder: { id: 'coder', name: 'Harness Code', sessionId: 'coder-chat' },
}

test('the legacy import keeps origin and ask in the work meta', () => {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-optasks-migrate-'))
  const db = openCoordinationDb({ home })
  try {
    const state = {
      bots,
      works: {
        // A real open work (it has results), started by the operator.
        w1: { from: 'chief', to: 'coder', state: 'open', open: [], results: [{ id: 'r1', text: 'part done' }], worked: true, rounds: 0, at: 100, origin: 'operator', ask: 'Fix the sidebar card' },
        // A shell: only the exchange fields plus our two. It must still be skipped.
        w2: { from: 'chief', to: 'coder', state: 'open', open: [], results: [], worked: false, rounds: 0, at: 110, origin: 'operator', ask: 'Just a message' },
      },
    }
    db.importLegacyState({ state, hasDeliveredReply: () => true })
    const w1 = db.getWork('handoff:w1')
    assert.ok(w1, 'w1 imported')
    assert.equal(w1.meta.origin, 'operator')
    assert.equal(w1.meta.ask, 'Fix the sidebar card')
    assert.equal(w1.meta.legacyWorkId, 'w1')
    assert.equal(db.getWork('handoff:w2'), undefined)
  } finally {
    db.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('a legacy work without an origin imports with no origin', () => {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-optasks-migrate-'))
  const db = openCoordinationDb({ home })
  try {
    db.importLegacyState({
      state: { bots, works: { w3: { from: 'chief', to: 'coder', state: 'open', open: [], results: [{ id: 'r', text: 'x' }], worked: true, rounds: 0, at: 1 } } },
      hasDeliveredReply: () => true,
    })
    const w3 = db.getWork('handoff:w3')
    assert.ok(w3)
    assert.equal(w3.meta.origin, undefined)
    assert.equal(w3.meta.ask, undefined)
  } finally {
    db.close()
    rmSync(home, { recursive: true, force: true })
  }
})
