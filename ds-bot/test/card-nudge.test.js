import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { asksForDecision, install, NUDGE_TEXT } from '../src/host/card-nudge.js'

// Made-up replies in the shapes seen in real chats.
const PROPOSAL = '> You asked: "How do we let them do this?"\n\nI\'d add a **Paid** option to the dashboard.\n\n**Doing now:** checking the existing button.'
const PENDING = '1. **Doing now:** preparing the contract.\n\n2. **Pending approval:** Your hold remains until the final approval card.'

test('asks and proposals are recognised', () => {
  for (const text of [PROPOSAL, PENDING, '**Needs your yes:** publish the correction.', 'Do you want me to send it?', 'I recommend waiting.', '**My recommendation:** hold the draft.', 'Which option would you like?']) {
    assert.ok(asksForDecision(text), text)
  }
})

test('status, finished work, quotes, negations and bot reports are not', () => {
  for (const text of [
    'Done. The report is published.', 'Your approval is recorded. The fix is queued.', 'No decision needs your approval.',
    'Nothing is waiting on your yes.', '> You asked: "should I send it?"\n\nSent.', '**Needs your yes later:** restoring the emails.',
    'DECISION: Option 1. I recommend deferring.', 'I recommend leaving it as is.', 'Checked.\n\nBoard: blocked - needs your approval',
  ]) assert.equal(asksForDecision(text), undefined, text)
})

function harness(t, { main = true, info, exchange = [], questions = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'nudge-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const handlers = {}
  const steered = []
  const rt = {
    home,
    ctx: { on: (name, handler) => { handlers[name] = handler } },
    state: { exchangeTurns: { s1: exchange }, questions, views: {} },
    chatOwners: new Map([['s1', 'chief']]),
    live: new Map([['s1', { turn: 1, info }]]),
    isMain: () => main,
    botOf: () => ({ name: 'Chief' }),
    own: (map, key) => map[key],
    warn: () => {},
  }
  install(rt)
  const agent = { session: { id: 's1' }, steer: message => steered.push(message) }
  const event = (type, data) => handlers['session/event']({ id: 's1' }, { type, data })
  const turn = (text, { source = { kind: 'user', rpcId: 'im:telegram:1' }, tool } = {}) => {
    event('turn/start', { turn: 1 })
    event('user/message', { source })
    if (tool) event('tool/call', { name: tool })
    event('assistant/message', { message: { content: [{ type: 'text', text }] } })
    handlers['agent/turn-stopping']({ agent, turn: 1 })
  }
  return { home, rt, steered, turn, event, stop: () => handlers['agent/turn-stopping']({ agent, turn: 1 }) }
}

test('an ask with no card is pushed back once and logged', (t) => {
  const h = harness(t)
  h.turn(PROPOSAL)
  h.event('assistant/message', { message: { content: [{ type: 'text', text: 'Still I recommend it.' }] } })
  h.stop()
  assert.equal(h.steered.length, 1)
  assert.equal(h.steered[0].content[0].text, NUDGE_TEXT)
  assert.match(readFileSync(join(h.home, 'logs', 'card-gate.log'), 'utf8'), /"tool":"card-nudge"/)
})

test('a teammate result that the manager turns into an ask is pushed back', (t) => {
  const h = harness(t, { info: { kind: 'bot', role: 'reply' } })
  h.turn(PENDING, { source: { kind: 'bot', role: 'reply' } })
  assert.equal(h.steered.length, 1)
})

for (const [name, options, turn] of [
  ['a card was posted this turn', {}, { tool: 'ask_user' }],
  ['a card is already open', { questions: { s1: { id: 'q' } } }, {}],
  ['the job came from another Bot', { info: { role: 'request' } }, {}],
  ['the turn is hidden bot work', { exchange: [1] }, {}],
  ['the Bot is not a manager', { main: false }, {}],
  ['an API run asked', {}, { source: { kind: 'user', rpcId: 'api:run_1' } }],
]) {
  test(`left alone when ${name}`, (t) => {
    const h = harness(t, options)
    h.turn(PENDING, turn)
    assert.equal(h.steered.length, 0)
  })
}

test('the switch file turns it off without a restart, and a broken one does too', (t) => {
  const h = harness(t)
  const file = join(h.home, 'card-nudge.json')
  for (const [content, expected] of [['{"enabled": false}', 0], ['not json', 0], ['{"enabled": true}', 1]]) {
    writeFileSync(file, content)
    h.turn(PENDING)
    assert.equal(h.steered.length, expected, content)
  }
})

test('an error inside the check never stops the turn', (t) => {
  const h = harness(t)
  h.rt.own = () => { throw new Error('boom') }
  assert.doesNotThrow(() => h.turn(PENDING))
  assert.equal(h.steered.length, 0)
})
