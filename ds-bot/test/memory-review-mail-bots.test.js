// The mail Bots read untrusted email, so their turns are never saved to memory.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: 'Chief', role: 'Chief of Staff', model: 'deepseek/v4', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: 'Writer', role: 'Writer', model: 'deepseek/v4', instructions: '', createdAt: 2 },
    b3: { id: 'b3', sessionId: 'b3', name: 'Coder', role: 'Coder', model: 'deepseek/v4', instructions: '', createdAt: 3 },
  },
  rooms: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

// Each Bot's chat holds one exchange; a turn ending queues its review.
async function reviewsFor(t, name) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-mail-review-'))
  const team = { ...TEAM, bots: { ...TEAM.bots, b2: { ...TEAM.bots.b2, name } } }
  writeFileSync(join(home, 'state.json'), JSON.stringify(team))
  const ctx = fakeContext()
  const requests = []
  const records = [
    { event: { seq: 10, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Please remember my deployment preference' }] } } },
    { event: { seq: 11, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Saved.' }] } } } },
  ]
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'v4' }],
      resolveModelInfo: async () => ({ context: { contextWindow: 128_000 }, defaultMaxTokens: 4_000 }),
      async* stream(request) {
        requests.push(request)
        yield { type: 'text-delta', index: 0, text: '{"changes":[]}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
    sessionController: {
      resolveAgent: async id => ({ agent: { id, session: { id, seq: 12 } } }),
      selectModel: async () => {},
      page: async () => ({ records, hasMore: false }),
    },
    sessions: { messageProjections: [] },
    workspaceRegistry: { archiveSession: async () => {} },
  })
  const rt = createRuntime(ctx, { home, memoryReview: true, memoryReviewDelayMs: 0, memoryReviewCatchupDelayMs: 1e9 })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  await rt.load()
  ctx.emit('agent/status', { agent: { id: 'b2' }, status: 'idle' })
  const deadline = Date.now() + 5_000
  while (requests.length === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20))
  return requests.length
}

test('a mail Bot\'s turn is never reviewed into memory', async (t) => {
  assert.ok(await reviewsFor(t, 'Writer') > 0, 'another Bot is still reviewed')
  for (const name of ['NeoTech Mail', 'ABC Mail', 'SkyDrone Mail']) assert.equal(await reviewsFor(t, name), 0, name)
})
