import test from 'node:test'
import assert from 'node:assert/strict'
import { asksToReachSteve, classifySource, messageText, needsSteve } from '../src/host/im/quiet.js'

// The shapes of a week of turns on the Telegram bots (12-21 replay).
test('only an order from the quiet key that does not ask for Steve is quiet', () => {
  const keys = new Set(['k1'])
  const order = { kind: 'user', rpcId: 'api:k1:run' }
  assert.equal(classifySource(order, 'Continue where you stopped. Do not message Steve about the restart.', keys), 'quiet')
  assert.equal(classifySource({ kind: 'user', rpcId: 'api:route:run' }, 'Alert.', keys), 'another key')
  for (const source of [
    { kind: 'user', rpcId: 'im:telegram:x' },
    { kind: 'user-question-reply', rpcId: 'im:telegram:x:action:1' },
    { kind: 'bot', role: 'reply' },
    { kind: 'user', rpcId: '2b6c0d6e-1111-4222-8333-944445555666' },
    { kind: 'user' },
  ]) assert.equal(classifySource(source, 'x', keys), 'not an API order')
})

test('asking for Steve, by marker or wording, keeps the answer going', () => {
  for (const text of ['[for-steve]', 'Please tell Steve on Telegram, one line per item.', 'Raise ONE card and send it to Steve.',
    'Do not message Steve unless it fails, then report to Steve.']) assert.equal(asksToReachSteve(text), true, text)
  for (const text of ['Do not message Steve about this.', 'Do not send Steve a list. Money still needs a card.',
    'Do not open or touch any mailbox, and do not message Steve.', 'Steve asked for the cards to close faster.',
    'When you finish, end your reply with one line that starts RESULT: done, RESULT: blocked or RESULT: needs Steve, followed by what proves it.',
    'never message or tell Steve']) assert.equal(asksToReachSteve(text), false, text)
})

test('an answer that needs Steve is recognised', () => {
  for (const text of ['RESULT: needs Steve - one card is open', 'Needs your yes: the move', 'This needs your approval']) assert.equal(needsSteve(text), true, text)
  for (const text of ['RESULT: blocked - no access', 'RESULT: needs input', "1. Can't do, because the login failed", 'I can\u2019t do it', 'This is blocked', 'The job is stuck']) {
    assert.equal(needsSteve(text), true, text)
  }
  assert.equal(needsSteve('RESULT: done - nothing else'), false)
})

test('message content may be a string, a list of blocks or nothing', () => {
  assert.equal(messageText('tell Steve'), 'tell Steve')
  assert.equal(messageText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a  b')
  for (const content of [undefined, null, 7, { text: 'x' }]) assert.equal(messageText(content), '')
})
