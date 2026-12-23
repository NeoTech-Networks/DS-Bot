import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'

let rt

const TEAM = {
  version: 1,
  mainBotIds: ['chief'],
  bots: {
    chief: { id: 'chief', name: 'Chief', role: 'Lead', sessionId: 'chief', createdAt: 1 },
    writer: { id: 'writer', name: 'Writer', role: 'Write', sessionId: 'writer', createdAt: 2 },
  },
  rooms: {},
  agents: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  prefs: {},
  revision: 0,
}

async function start() {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-questions-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const ctx = fakeContext()
  const followups = []
  Object.assign(ctx, {
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: message => followups.push(message) } }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  rt = createRuntime(ctx, { home })
  let seq = 0
  const emit = (id, type, data, time) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener({ id }, { type, seq: ++seq, data, ...(time === undefined ? {} : { time }) })
    }
  }
  const ask = (sessionId, callId) => rt.teamTools.find(d => d.name === 'ask_user').execute(
    { question: 'Which name?', options: [{ label: 'Lookout' }, { label: 'Scout' }] },
    { agent: { id: sessionId }, callId, concludeTurn() {} },
  )
  const call = async (endpoint, payload) => (await route.fetch(new Request('http://localhost/api/bot', {
    method: 'POST', body: JSON.stringify({ endpoint, payload }),
  }))).json()
  const questions = async () => (await call('state', {})).value.questions
  // Loading once fills the Session-owner indexes turns.js filters events by.
  await rt.teamTools.find(d => d.name === 'list_bots').execute({}, { agent: { id: 'chief' } })
  return { emit, ask, call, questions, followups, stop: async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) } }
}

const text = value => [{ type: 'text', text: value }]

test('a card asked in a hidden Bot-to-Bot turn keeps its call id, and closing it records at that call', async (t) => {
  const { emit, ask, questions, stop } = await start()
  t.after(stop)
  emit('writer', 'turn/start', { turn: 1 })
  emit('writer', 'user/message', { content: text('[Message from Chief]\nThe user wants a new Bot; ask them for its name'), source: { kind: 'bot', role: 'request', senderSessionId: 'chief', senderName: 'Chief', exchangeId: 'x1', hop: 0 } })
  await ask('writer', 'call-1')
  const asked = (await questions()).writer
  assert.equal(asked.question, 'Which name?')
  assert.equal(asked.callId, 'call-1')
  emit('writer', 'user/message', { content: text('Call it Scout'), source: { kind: 'user' } })
  assert.equal((await questions()).writer, undefined)
  assert.deepEqual(rt.state.closedCards, { writer: { 'call-1': 'replied' } })
})

// 2026-11-28: Steve's Telegram message was queued at 17:50:12 behind a scheduled turn,
// the Bot asked its card at 17:53:28, and the same message was delivered at 17:53:50.
// The delivery closed the card, so his tap 20 seconds later reached nothing.
test('a user message queued before the card was asked does not close it when delivered', async (t) => {
  const { emit, ask, questions, stop } = await start()
  t.after(stop)
  const message = { content: text('Are skill update cards reaching telegram?'), source: { kind: 'user', rpcId: 'im:telegram:c:1:5358' }, role: 'user', id: 'm-early' }
  emit('writer', 'turn/start', { turn: 1 })
  emit('writer', 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] }, Date.now() - 196_000)
  await ask('writer', 'call-1')
  const askedAt = (await questions()).writer.askedAt
  emit('writer', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  emit('writer', 'turn/start', { turn: 2 })
  emit('writer', 'user/message', message, askedAt + 22_000)
  assert.equal((await questions()).writer?.callId, 'call-1')
  assert.equal(rt.state.closedCards?.writer?.['call-1'], undefined)

  // A message queued after the card was asked still answers it.
  const later = { content: text('Go with Scout'), source: { kind: 'user' }, role: 'user', id: 'm-later' }
  emit('writer', 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [later] }, askedAt + 30_000)
  emit('writer', 'user/message', later, askedAt + 40_000)
  assert.equal((await questions()).writer, undefined)
  assert.deepEqual(rt.state.closedCards, { writer: { 'call-1': 'replied' } })
})

test('a user message sent straight to an idle Bot after the card still closes it', async (t) => {
  const { emit, ask, questions, stop } = await start()
  t.after(stop)
  emit('writer', 'turn/start', { turn: 1 })
  emit('writer', 'user/message', { content: text('Help me name a Bot'), source: { kind: 'user' }, id: 'm1' })
  await ask('writer', 'call-1')
  const askedAt = (await questions()).writer.askedAt
  emit('writer', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  emit('writer', 'turn/start', { turn: 2 })
  emit('writer', 'user/message', { content: text('Scout'), source: { kind: 'user' }, id: 'm2' }, askedAt + 5_000)
  assert.equal((await questions()).writer, undefined)
  assert.deepEqual(rt.state.closedCards, { writer: { 'call-1': 'replied' } })
})

// The user's message already answered the card, so a later click on it is refused
// rather than sent as a second, contradicting answer (#2357).
test('answering a card after the user wrote in the chat is refused as stale and sends nothing', async (t) => {
  const { emit, ask, call, questions, followups, stop } = await start()
  t.after(stop)
  emit('writer', 'turn/start', { turn: 1 })
  emit('writer', 'user/message', { content: text('Help me name a Bot'), source: { kind: 'user' } })
  await ask('writer', 'call-1')
  const { id } = (await questions()).writer
  emit('writer', 'user/message', { content: text('Call it Scout'), source: { kind: 'user' } })
  const late = await call('answer-question', { sessionId: 'writer', questionId: id, answer: { selected: ['Lookout'] } })
  assert.equal(late.ok, false)
  assert.equal(late.error.code, 'bot/stale')
  assert.deepEqual(followups, [])
  assert.deepEqual(rt.state.closedCards, { writer: { 'call-1': 'replied' } })
})

test('a card asked over one still open closes the earlier card instead of dropping it (#2172)', async (t) => {
  const { emit, ask, questions, stop } = await start()
  t.after(stop)
  emit('writer', 'turn/start', { turn: 1 })
  emit('writer', 'user/message', { content: text('Help me name a Bot'), source: { kind: 'user' } })
  await ask('writer', 'call-1')
  emit('writer', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  // A message from another Bot, not the user, starts the next turn: the card stays open.
  emit('writer', 'turn/start', { turn: 2 })
  emit('writer', 'user/message', { content: text('[Message from Chief]\nCheck the draft'), source: { kind: 'bot', role: 'request', senderSessionId: 'chief', senderName: 'Chief', exchangeId: 'x1', hop: 0 } })
  await ask('writer', 'call-2')
  assert.equal((await questions()).writer.callId, 'call-2')
  assert.deepEqual(rt.state.closedCards, { writer: { 'call-1': 'dismissed' } })
})

test('a card asked in a visible turn stays at its call', async (t) => {
  const { emit, ask, questions, stop } = await start()
  t.after(stop)
  emit('writer', 'turn/start', { turn: 1 })
  emit('writer', 'user/message', { content: text('Help me name a Bot'), source: { kind: 'user' } })
  await ask('writer', 'call-2')
  assert.equal((await questions()).writer.callId, 'call-2')

  // A message that asks for an answer in the recipient's own chat is visible too.
  emit('writer', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  emit('writer', 'turn/start', { turn: 2 })
  emit('writer', 'user/message', { content: text('[Message from Chief · the user sees your reply here]\nIntroduce yourself'), source: { kind: 'bot', role: 'request', audience: 'user', senderSessionId: 'chief', senderName: 'Chief', exchangeId: 'x2', hop: 0 } })
  await ask('writer', 'call-3')
  assert.equal((await questions()).writer.callId, 'call-3')
})

test('a card carried from an earlier segment closes as dismissed even when the new card reuses the same callId', async (t) => {
  const { ask, questions, stop } = await start()
  t.after(stop)
  // Simulate an open question carried over from an earlier segment (`writer-old`) onto `writer`.
  rt.state.questions.writer = {
    id: 'q-carried',
    callId: 'call-dup',
    callSessionId: 'writer-old',
    question: 'Old question?',
    options: [{ label: 'A' }],
    askedAt: 1,
  }
  await ask('writer', 'call-dup')
  assert.equal((await questions()).writer.callId, 'call-dup')
  assert.equal((await questions()).writer.callSessionId, undefined)
  assert.deepEqual(rt.state.closedCards, { 'writer-old': { 'call-dup': 'dismissed' } })

  // Same-segment same-callId re-entry must NOT mark itself dismissed.
  await ask('writer', 'call-dup')
  assert.equal(rt.state.closedCards.writer, undefined)
})

// 2026-12-23: automated orders sent through the External API closed the user's unanswered
// cards, and the decisions were lost. Only the user closes a card.
const api = { kind: 'user', rpcId: 'api:key1:run_1' }

test('an API message leaves the open question and view cards open, and a typed answer then closes them', async (t) => {
  const { emit, ask, questions, stop } = await start()
  t.after(stop)
  emit('writer', 'turn/start', { turn: 1 })
  await ask('writer', 'call-1')
  rt.state.views = { writer: { id: 'v1', view: {}, callId: 'call-v', askedAt: 0 } }
  emit('writer', 'turn/end', { turn: 1 })
  emit('writer', 'turn/start', { turn: 2 })
  emit('writer', 'user/message', { content: text('[Automation] chase the stuck job'), source: api })
  emit('writer', 'turn/end', { turn: 2 })
  assert.equal((await questions()).writer.callId, 'call-1')
  assert.equal(rt.state.views.writer.id, 'v1')
  assert.equal(rt.state.closedCards?.writer, undefined)
  for (const source of [{ kind: 'user', rpcId: 'im:telegram:1' }]) {
    emit('writer', 'user/message', { content: text('Scout'), source })
  }
  assert.equal((await questions()).writer, undefined)
  assert.equal(rt.state.views.writer, undefined)
  assert.deepEqual(rt.state.closedCards.writer, { 'call-1': 'replied', 'call-v': 'replied' })
})

test('a turn started by an API message cannot replace an open card, and a later turn can', async (t) => {
  const { emit, ask, questions, stop } = await start()
  t.after(stop)
  emit('writer', 'turn/start', { turn: 1 })
  await ask('writer', 'call-1')
  emit('writer', 'turn/end', { turn: 1 })
  emit('writer', 'turn/start', { turn: 2 })
  emit('writer', 'user/message', { content: text('[Automation] order'), source: api })
  assert.match(String(await ask('writer', 'call-2')), /already waiting/)
  assert.equal((await questions()).writer.callId, 'call-1')
  emit('writer', 'turn/end', { turn: 2 })
  emit('writer', 'turn/start', { turn: 3 })
  await ask('writer', 'call-3')
  assert.equal((await questions()).writer.callId, 'call-3')
  assert.deepEqual(rt.state.closedCards.writer, { 'call-1': 'dismissed' })
})

test('a card left open across a restart survives an API message', async (t) => {
  const askedAt = 1
  const card = { id: 'q1', callId: 'call-1', question: 'Which name?', options: [{ label: 'Scout' }], askedAt }
  TEAM.questions = { writer: card }
  t.after(() => { TEAM.questions = {} })
  const { emit, questions, stop } = await start()
  t.after(stop)
  emit('writer', 'turn/start', { turn: 1 })
  emit('writer', 'user/message', { content: text('[Automation] order'), source: api })
  assert.equal((await questions()).writer.id, 'q1')
  emit('writer', 'user/message', { content: text('Scout'), source: { kind: 'user' } })
  assert.equal((await questions()).writer, undefined)
})

test('a Main Bot whose turn came from the API cannot void a card, when bot ids and chat ids differ', async (t) => {
  const bots = TEAM.bots
  const open = { id: 'q1', callId: 'call-1', question: 'Which name?', options: [{ label: 'Scout' }], askedAt: 1 }
  TEAM.bots = { chief: { ...bots.chief, sessionId: 'session-chief' }, writer: { ...bots.writer, sessionId: 'session-writer' } }
  TEAM.questions = { 'session-writer': open }
  t.after(() => { TEAM.bots = bots; TEAM.questions = {} })
  const { emit, questions, stop } = await start()
  t.after(stop)
  const voidIt = () => rt.teamTools.find(d => d.name === 'void_question').execute({ bot: 'Writer' }, { agent: { id: 'session-chief' }, callId: 'call-v' })
  emit('session-chief', 'turn/start', { turn: 1 })
  emit('session-chief', 'user/message', { content: text('[Automation] order'), source: api })
  await assert.rejects(async () => voidIt(), /already waiting/)
  assert.equal((await questions())['session-writer'].id, 'q1')
  emit('session-chief', 'turn/end', { turn: 1 })
  emit('session-chief', 'turn/start', { turn: 2 })
  await voidIt()
  assert.equal((await questions())['session-writer'], undefined)
})
