import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openCoordinationDb } from '../src/host/coordination-db.js'

const T0 = 1_700_000_000_000
const WINDOW = 5 * 60_000

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsb-batch-hold-'))
  let tick = T0
  const db = openCoordinationDb({ home: dir, now: () => (tick += 10) })
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })
  const overlord = db.ensureForegroundWork({ botId: 'overlord', sessionId: 'sess-o' }).work
  return { db, overlord }
}

function delegate(db, overlord, imOrigin) {
  const child = db.createWork({ botId: 'coder', kind: 'task', title: 'job', imOrigin }).work
  const call = db.createCall({
    parentWorkId: overlord.workId,
    childWorkId: child.workId,
    callerBotId: 'overlord',
    calleeBotId: 'coder',
    initialMessage: { bodyPreview: 'do it' },
  }).call
  return { child, call }
}

test('result batch hold: nothing unread, no window, or a note alone is never held', (t) => {
  const { db, overlord } = setup(t)
  assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: WINDOW, nowMs: T0 + 1000 }), false)
  db.receiveMessage({ workId: overlord.workId, kind: 'note', bodyPreview: 'fyi' })
  assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: WINDOW, nowMs: T0 + 1000 }), false)
  db.receiveMessage({ workId: overlord.workId, kind: 'result', bodyPreview: 'done', wake: true })
  assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: 0, nowMs: T0 + 1000 }), false)
})

test('result batch hold: a young result from another Bot is held and released after the window', (t) => {
  const { db, overlord } = setup(t)
  const { call } = delegate(db, overlord)
  db.receiveMessage({ workId: overlord.workId, kind: 'result', bodyPreview: 'W1 is done', callId: call.callId, wake: true })
  assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: WINDOW, nowMs: T0 + 60_000 }), true)
  assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: WINDOW, nowMs: T0 + WINDOW + 1000 }), false)
})

test('result batch hold: the window runs from the oldest unread result, so later results never extend it', (t) => {
  const { db, overlord } = setup(t)
  const a = delegate(db, overlord)
  const b = delegate(db, overlord)
  db.receiveMessage({ workId: overlord.workId, kind: 'result', bodyPreview: 'first', callId: a.call.callId, wake: true })
  db.receiveMessage({ workId: overlord.workId, kind: 'result', bodyPreview: 'second', callId: b.call.callId, wake: true })
  assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: WINDOW, nowMs: T0 + WINDOW - 1000 }), true)
  assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: WINDOW, nowMs: T0 + WINDOW + 1000 }), false)
})

test('result batch hold: a request, question or answer waiting beside a result is never held', (t) => {
  for (const kind of ['request', 'ask', 'revise']) {
    const { db, overlord } = setup(t)
    db.receiveMessage({ workId: overlord.workId, kind: 'result', bodyPreview: 'done', wake: true })
    db.receiveMessage({ workId: overlord.workId, kind, bodyPreview: `a ${kind}` })
    assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: WINDOW, nowMs: T0 + 1000 }), false, kind)
  }
})

test('result batch hold: a result a person is waiting on is never held', (t) => {
  const { db, overlord } = setup(t)
  const { call } = delegate(db, overlord, { connId: 'tg1', chatKey: 'c1' })
  db.receiveMessage({ workId: overlord.workId, kind: 'result', bodyPreview: 'the answer', callId: call.callId, wake: true })
  assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: WINDOW, nowMs: T0 + 1000 }), false)
})

test('result batch hold: one person-awaited result among others releases the whole batch', (t) => {
  const { db, overlord } = setup(t)
  const plain = delegate(db, overlord)
  const awaited = delegate(db, overlord, { connId: 'tg1', chatKey: 'c1' })
  db.receiveMessage({ workId: overlord.workId, kind: 'result', bodyPreview: 'plain', callId: plain.call.callId, wake: true })
  assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: WINDOW, nowMs: T0 + 1000 }), true)
  db.receiveMessage({ workId: overlord.workId, kind: 'result', bodyPreview: 'awaited', callId: awaited.call.callId, wake: true })
  assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: WINDOW, nowMs: T0 + 1000 }), false)
})

test('result batch hold: a held ready token stays in place and is claimed once the window passes, with every result in one batch', (t) => {
  const { db, overlord } = setup(t)
  const a = delegate(db, overlord)
  const b = delegate(db, overlord)
  db.receiveMessage({ workId: overlord.workId, kind: 'result', bodyPreview: 'A', callId: a.call.callId, wake: true })
  db.receiveMessage({ workId: overlord.workId, kind: 'result', bodyPreview: 'B', callId: b.call.callId, wake: true })
  let nowMs = T0 + 30_000
  const filter = candidate => !db.resultBatchHold({ workId: candidate.workId, windowMs: WINDOW, nowMs })
  assert.equal(db.claimReady({ workId: overlord.workId, candidateFilter: filter }), undefined)
  assert.equal(db.peekReady({}).some(row => row.workId === overlord.workId), true)
  nowMs = T0 + WINDOW + 1000
  const claim = db.claimReady({ workId: overlord.workId, candidateFilter: filter })
  assert.deepEqual(claim.unreadMessages.map(message => message.bodyPreview), ['A', 'B'])
})

test('result batch hold: an origin found only in the message payload, or a result with no call, is never held', (t) => {
  const { db, overlord } = setup(t)
  const { call } = delegate(db, overlord)
  db.receiveMessage({ workId: overlord.workId, kind: 'result', bodyPreview: 'x', callId: call.callId, payload: { imOrigin: { connId: 'tg1', chatKey: 'c1' } }, wake: true })
  assert.equal(db.resultBatchHold({ workId: overlord.workId, windowMs: WINDOW, nowMs: T0 + 1000 }), false)
  const second = setup(t)
  second.db.receiveMessage({ workId: second.overlord.workId, kind: 'result', bodyPreview: 'no call', wake: true })
  assert.equal(second.db.resultBatchHold({ workId: second.overlord.workId, windowMs: WINDOW, nowMs: T0 + 1000 }), false)
})
