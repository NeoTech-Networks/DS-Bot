// [2026-12-09 local] Views reach IM whole: a display-only view the Bot showed, and the
// body of a card that asks. Who hears them, when, with which buttons, is unchanged.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'
import { adapters } from '../src/host/im/platforms/index.js'
import { chunkTelegram } from '../src/host/im/format.js'
import { APP_PANEL } from '../src/host/im/view-text.js'

const fakeAdapter = () => {
  const sent = []
  let nextMessage = 0
  const adapter = {
    id: 'fake',
    sent,
    handlers: null,
    async check() { return { account: { id: 'bot1', name: '@fakebot' } } },
    connect(fields, env, handlers) {
      adapter.handlers = handlers
      handlers.onStatus({ state: 'ready', account: { id: 'bot1', name: '@fakebot' } })
      return {
        send: async (chat, body) => {
          const messageId = String(++nextMessage)
          sent.push({ chat, messageId, ...body })
          return { messageId }
        },
        edit: async () => {},
        typing: async () => {},
        stop: () => {},
      }
    },
  }
  return adapter
}

const TEAM = () => ({
  version: 1,
  mainBotIds: ['a'],
  bots: {
    a: { id: 'a', name: 'Chief', role: 'Boss', sessionId: 'a', createdAt: 1 },
    b: { id: 'b', name: 'Writer', role: 'Write', sessionId: 'b', createdAt: 2 },
  },
  rooms: {},
  agents: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  prefs: {},
  revision: 0,
})

async function start({ notify = 'all' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsb-im-view-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM()))
  const ctx = fakeContext({ services: {} })
  const prompts = []
  const agents = new Map()
  const agentOf = id => {
    if (!agents.has(id)) agents.set(id, {
      id,
      session: { id, requestHeader: () => undefined },
      followup(message) {
        this.lastFollowup = message
        const session = this.session
        if (!Array.isArray(session.promptEvents)) {
          session.promptEvents = []
          session.snapshotEvents = () => [...session.promptEvents]
        }
        session.promptEvents.push({ type: 'user/message', data: { content: message.content, source: message.source ?? {} } })
      },
      steer(message) { this.followup(message) },
      cancel() {},
      inbox: { nextStep: [], nextTurn: [], remove: () => false },
      async whenIdle() {},
    })
    return agents.get(id)
  }
  Object.assign(ctx, {
    llm: { listProviders: () => [] },
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async () => ({ id: 'w1' }), archiveSession: async () => {} },
    sessionController: {
      prompt: async (request) => {
        prompts.push(request)
        const session = agentOf(request.sessionId).session
        if (!Array.isArray(session.promptEvents)) {
          session.promptEvents = []
          session.snapshotEvents = () => [...session.promptEvents]
        }
        session.promptEvents.push({ type: 'user/message', data: { content: request.content, source: { kind: 'user', rpcId: request.requestId } } })
        return { ok: true }
      },
      resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }),
      selectModel: async () => {},
    },
    sessions: { flush: async () => true },
  })
  const ctxGet = ctx.get
  ctx.get = name => (name === 'agents' ? agents : ctxGet(name))
  const fake = fakeAdapter()
  const real = adapters.telegram
  adapters.telegram = fake
  const rt = createRuntime(ctx, { home })
  let seq = 0
  const emitEvent = (sessionId, type, data) => {
    seq += 1
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener({ id: sessionId }, { type, data, time: Date.now(), seq })
    }
  }
  const stop = async () => {
    adapters.telegram = real
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
  const conn = await rt.imEndpoint('im-add', { platform: 'telegram', botId: 'a', fields: { token: 'tok-1234' } })
  const one = rt.state.im.connections[conn.id]
  one.settings.notify = notify
  one.paired.push({ id: 'u1', name: 'U1', at: 1 })
  await rt.save()
  const imTurn = (turn) => {
    emitEvent('a', 'turn/start', { turn })
    emitEvent('a', 'user/message', { source: { kind: 'user', rpcId: prompts.at(-1)?.requestId }, content: [{ type: 'text', text: 'from the chat' }] })
  }
  // A turn another Bot started: its reply, not anything the user typed.
  const peerTurn = (turn) => {
    emitEvent('a', 'turn/start', { turn })
    emitEvent('a', 'user/message', { source: { kind: 'bot', role: 'reply', botId: 'b' }, content: [{ type: 'text', text: '[Reply from Writer]' }] })
  }
  const showDisplay = (turn, title, view, callId = `call-${seq + 1}`) =>
    emitEvent('a', 'tool/call', { name: 'show_view', callId, turn, arguments: { title, view } })
  const say = (turn, text) => emitEvent('a', 'assistant/message', { turn, message: { content: [{ type: 'text', text }] } })
  const endTurn = turn => emitEvent('a', 'turn/end', { turn, reason: { kind: 'completed' } })
  return { rt, fake, prompts, agentOf, emitEvent, imTurn, peerTurn, showDisplay, say, endTurn, stop, one }
}

const dm = (s, text) => s.fake.handlers.onMessage({ chat: { key: 'dm-u1', kind: 'direct', title: 'u1' }, sender: { id: 'u1', name: 'User u1' }, text })
const topicChat = (parent, id, name) => ({ key: `${parent}#${id}`, kind: 'direct', title: `${parent} / ${name}`, parent, thread: { id, name } })
const tm = (s, chat, text) => s.fake.handlers.onMessage({ chat, sender: { id: 'u1', name: 'User u1' }, text })
const settle = () => delay(20)
const waitFor = async (check, label) => {
  for (let i = 0; i < 400; i += 1) {
    const value = await check()
    if (value) return value
    await delay(10)
  }
  assert.fail(label)
}

const ANSWER = [
  '> 💬 **You asked:** "were any of your backlinks lost this month for the client site?"',
  '',
  'Yes. Two backlinks were lost in November, both from directory pages that were taken down.',
  '',
  'Neither link was one of the strong ones, so rankings should not move.',
].join('\n')
const ANSWER_VIEW = { type: 'stack', children: [
  { type: 'text', text: ANSWER },
  { type: 'table', columns: [{ key: 'd', label: 'Domain' }, { key: 's', label: 'Status' }], rows: [['bizlist.example', 'removed']] },
] }
const ANSWER_TEXT = `${ANSWER}\n\n- Domain: bizlist.example; Status: removed`

test('A1: the final answer in a view reaches the topic that asked, once and whole', async (t) => {
  const s = await start()
  t.after(s.stop)
  await dm(s, 'plain chat')
  await tm(s, topicChat('dm-u1', 5, 'Alpha'), 'were any backlinks lost?')
  s.imTurn(2)
  s.fake.sent.length = 0
  s.showDisplay(2, '', ANSWER_VIEW)
  await settle()
  assert.deepEqual(s.fake.sent.map(job => [job.chat.key, job.text]), [['dm-u1#5', ANSWER_TEXT]])
  assert.ok(!s.fake.sent[0].text.includes('[View card]'))
  assert.ok(!/^text: /m.test(s.fake.sent[0].text))
  s.endTurn(2)
  await settle()
  assert.equal(s.fake.sent.length, 1, 'nothing more at turn end')
})

test('A2: a completion view from a turn another Bot started still goes out, now whole', async (t) => {
  const s = await start()
  t.after(s.stop)
  await dm(s, 'please finish the job')
  s.imTurn(1)
  s.endTurn(1)
  await settle()
  s.fake.sent.length = 0
  s.peerTurn(2)
  s.say(2, 'internal note to Writer')
  s.showDisplay(2, 'Job finished', { type: 'stack', children: [{ type: 'text', text: 'Monday is working again for every service after the new key.' }] })
  s.endTurn(2)
  await settle()
  assert.deepEqual(s.fake.sent.map(job => [job.chat.key, job.text]),
    [['dm-u1', '**Job finished**\n\nMonday is working again for every service after the new key.']])
})

test('A3: a silent internal report sends nothing', async (t) => {
  const s = await start()
  t.after(s.stop)
  await dm(s, 'hi')
  s.imTurn(1)
  s.endTurn(1)
  await settle()
  s.fake.sent.length = 0
  s.peerTurn(2)
  s.say(2, 'Report to Igor: verified, nothing for the user.')
  s.endTurn(2)
  s.peerTurn(3)
  s.say(3, '[PASS]')
  s.endTurn(3)
  await settle()
  assert.deepEqual(s.fake.sent, [])
})

// show_view takes at most 2,000 characters a text and 8 KB a card, so the longest card
// a Bot can send is a few full texts; together they are more than one Telegram message.
const LONG_PARTS = [0, 1, 2, 3].map(block => Array.from({ length: 24 }, (_, index) => `Point ${block * 24 + index + 1}. The backlink audit found a change worth reading.`).join('\n\n'))
const LONG = LONG_PARTS.join('\n\n')
const DECISION = { type: 'stack', children: [
  ...LONG_PARTS.map(text => ({ type: 'text', text })),
  { type: 'options', id: 'pick', options: [
    { label: 'Ask both (Recommended)', description: 'Two short emails, drafted for your OK first.' },
    { label: 'Skip', description: 'Leave them; neither link was strong.' },
  ] },
] }

const openDecision = async (s) => {
  await dm(s, 'what now?')
  s.imTurn(1)
  s.fake.sent.length = 0
  await s.rt.teamTools.find(tool => tool.name === 'show_view').execute({ title: 'Lost backlinks', view: DECISION }, { agent: { id: 'a' }, concludeTurn() {} })
  const view = s.rt.state.views.a
  const card = await waitFor(() => s.fake.sent.find(job => job.buttons?.some(button => button.data === `v:${view.id}:0`)), 'the decision card was not sent')
  return { view, card }
}

test('A4: a long decision card keeps its whole body, descriptions and buttons', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { view, card } = await openDecision(s)
  assert.ok(card.text.includes(LONG), 'the whole question text')
  assert.ok(card.text.includes('**Lost backlinks**'))
  assert.match(card.text, /1\. Ask both \(Recommended\) - Two short emails, drafted for your OK first\./)
  assert.match(card.text, /2\. Skip - Leave them; neither link was strong\./)
  assert.ok(!card.text.includes('[View card]'))
  assert.deepEqual(card.buttons.map(button => button.data), [`v:${view.id}:0`, `v:${view.id}:1`, `t:v:${view.id}`], 'same buttons plus the typed answer')
  assert.equal(s.fake.sent.filter(job => job.buttons !== undefined).length, 1, 'one card')
  assert.ok(chunkTelegram(card.text, 4096).length > 1, 'long enough that Telegram splits it; the adapter puts the buttons on the last part')
})

test('A5: a typed number answers the card it belongs to', async (t) => {
  const s = await start()
  t.after(s.stop)
  const { view } = await openDecision(s)
  await dm(s, '2')
  await waitFor(() => s.rt.state.views.a === undefined, 'the typed answer did not close the card')
  const answer = JSON.parse(s.agentOf('a').lastFollowup.content[0].text).answers[0]
  assert.deepEqual({ id: answer.id, action: answer.action, values: answer.values }, { id: view.id, action: 'pick', values: { selected: ['Skip'] } })
  assert.equal(answer.answeredBy?.via, 'telegram')
})

// Whole outbound messages: what the card draws goes out, what it does not draw never does.
const HIDDEN = { summary: 'HIDDENSUMMARY3386', markup: 'HIDDENMARKUP2275', unusedLet: 'HIDDENLET1164', placeholder: 'HIDDENPLACEHOLDER8842' }
// A card with inputs answers by !card code; one without them answers by buttons.
const PRIVACY_INPUTS = [
  { type: 'number', id: 'price', label: 'Price', value: 12.5 },
  { type: 'number', id: 'qty', label: 'Qty', value: 3 },
]
const PRIVACY_PARTS = [
  { type: 'text', text: 'Visible lead text for the privacy check.' },
  { type: 'metric', label: 'Total', value: { '=': 'total' } },
  { type: 'table', columns: [{ key: 'd', label: 'Domain' }], rows: [['visible-row.example']] },
  { type: 'html', html: `<p>${HIDDEN.markup}</p>`, summary: `A panel whose accessible title is ${HIDDEN.summary}` },
]
const PRIVACY_LET = { unused: `'${HIDDEN.unusedLet}'`, total: 'fixed(12.5 * 3, 2)' }
const outbound = s => s.fake.sent.map(job => job.text ?? '').join('\n')
const assertNothingHidden = text => { for (const [name, marker] of Object.entries(HIDDEN)) assert.ok(!text.includes(marker), `${name} reached IM`) }

test('A7: a display-only view sends what it draws and nothing it does not', async (t) => {
  const s = await start()
  t.after(s.stop)
  await dm(s, 'privacy?')
  s.imTurn(1)
  s.fake.sent.length = 0
  s.showDisplay(1, 'Privacy', { type: 'stack', let: PRIVACY_LET, children: [...PRIVACY_INPUTS, ...PRIVACY_PARTS] })
  await settle()
  assert.equal(s.fake.sent.length, 1)
  assert.equal(s.fake.sent[0].chat.key, 'dm-u1')
  assert.equal(outbound(s), ['**Privacy**', 'Price: 12.5', 'Qty: 3', 'Visible lead text for the privacy check.', '**Total:** 37.50', '- Domain: visible-row.example', APP_PANEL].join('\n\n'))
  assertNothingHidden(outbound(s))
})

test('A8: a decision card sends its whole drawn body and buttons, and nothing it does not draw', async (t) => {
  const s = await start()
  t.after(s.stop)
  await dm(s, 'privacy card?')
  s.imTurn(1)
  s.fake.sent.length = 0
  await s.rt.teamTools.find(tool => tool.name === 'show_view').execute({ title: 'Privacy', view: { type: 'stack', let: PRIVACY_LET, children: [
    ...PRIVACY_PARTS,
    { type: 'options', id: 'pick', options: [{ label: 'Go', description: 'Visible option description.' }, { label: 'Stop' }] },
  ] } }, { agent: { id: 'a' }, concludeTurn() {} })
  const view = s.rt.state.views.a
  const card = await waitFor(() => s.fake.sent.find(job => job.buttons?.length), 'the card was not sent')
  assert.equal(s.fake.sent.length, 1)
  for (const shown of ['**Privacy**', 'Visible lead text for the privacy check.', '**Total:** 37.50', '- Domain: visible-row.example', APP_PANEL, 'Go - Visible option description.']) assert.ok(card.text.includes(shown), `${shown}\nin: ${card.text}`)
  assert.deepEqual(card.buttons.map(button => button.data), [`v:${view.id}:0`, `v:${view.id}:1`, `t:v:${view.id}`])
  assertNothingHidden(outbound(s))
})

test('A9: a form card adds its reply lines without what the card does not draw', async (t) => {
  // The !card reply lines (view-form.js) list each field's default; that output is
  // unchanged here and tracked separately, so this checks only the markers above.
  const s = await start()
  t.after(s.stop)
  await dm(s, 'privacy form?')
  s.imTurn(1)
  s.fake.sent.length = 0
  await s.rt.teamTools.find(tool => tool.name === 'show_view').execute({ title: 'Privacy', view: { type: 'stack', let: PRIVACY_LET, children: [
    ...PRIVACY_INPUTS,
    ...PRIVACY_PARTS,
    { type: 'form', id: 'f', fields: [{ id: 'name', label: 'Name', placeholder: HIDDEN.placeholder }] },
  ] } }, { agent: { id: 'a' }, concludeTurn() {} })
  const card = await waitFor(() => s.fake.sent.find(job => /Card V\d+/.test(job.text ?? '')), 'the form card was not sent')
  assert.equal(s.fake.sent.length, 1)
  for (const shown of ['**Privacy**', 'Visible lead text for the privacy check.', '**Total:** 37.50', APP_PANEL, '1: Price', '3: Name']) assert.ok(card.text.includes(shown), `${shown}\nin: ${card.text}`)
  assertNothingHidden(outbound(s))
})

test('A10: a card with inputs and options keeps each description once, and a typed !card answers it', async (t) => {
  const s = await start()
  t.after(s.stop)
  await tm(s, topicChat('dm-u1', 7, 'Pricing'), 'mixed card?')
  s.imTurn(1)
  s.fake.sent.length = 0
  await s.rt.teamTools.find(tool => tool.name === 'show_view').execute({ title: 'Privacy', view: { type: 'stack', let: PRIVACY_LET, children: [
    ...PRIVACY_INPUTS,
    ...PRIVACY_PARTS,
    { type: 'options', id: 'pick', options: [{ label: 'Go', description: 'Visible option description.' }, { label: 'Stop', description: 'Second visible description.' }] },
  ] } }, { agent: { id: 'a' }, concludeTurn() {} })
  const view = s.rt.state.views.a
  const card = await waitFor(() => s.fake.sent.find(job => /Card V\d+/.test(job.text ?? '')), 'the mixed card was not sent')
  assert.deepEqual(s.fake.sent.map(job => job.chat.key), ['dm-u1#7'], 'one message, to the topic that asked')
  for (const about of ['Visible option description.', 'Second visible description.']) {
    assert.equal(card.text.split(about).length - 1, 1, `${about} once\nin: ${card.text}`)
  }
  for (const shown of ['**Privacy**', '**Total:** 37.50', APP_PANEL, '- Go: Visible option description.', '1. Go', '2. Stop', '1: Price']) assert.ok(card.text.includes(shown), `${shown}\nin: ${card.text}`)
  assert.ok(card.text.indexOf('- Go: Visible option description.') < card.text.indexOf('Card V'), 'descriptions sit with the body, before the reply lines')
  assertNothingHidden(outbound(s))
  const code = /Card (V\d+)/.exec(card.text)[1]
  await tm(s, topicChat('dm-u1', 7, 'Pricing'), `!card ${code} 2\n2: 4`)
  await waitFor(() => s.rt.state.views.a === undefined, 'the typed !card answer did not close the card')
  const answer = JSON.parse(s.agentOf('a').lastFollowup.content[0].text).answers[0]
  assert.deepEqual({ id: answer.id, action: answer.action, values: answer.values }, { id: view.id, action: 'pick', values: { selected: ['Stop'], inputs: { price: 12.5, qty: 4 } } })
})

test('A6: on first-and-last, a view still goes out at once, after the text it followed', async (t) => {
  const s = await start({ notify: 'bookends' })
  t.after(s.stop)
  assert.equal(s.one.settings.notify, 'bookends')
  await dm(s, 'status?')
  s.imTurn(1)
  s.fake.sent.length = 0
  s.say(1, 'Checking the links now.')
  s.showDisplay(1, '', ANSWER_VIEW)
  await settle()
  assert.deepEqual(s.fake.sent.map(job => job.text), ['Checking the links now.', ANSWER_TEXT], 'held text first, then the whole view')
  s.say(1, 'Done.')
  s.endTurn(1)
  await settle()
  assert.deepEqual(s.fake.sent.map(job => job.text), ['Checking the links now.', ANSWER_TEXT, 'Done.'])
})
