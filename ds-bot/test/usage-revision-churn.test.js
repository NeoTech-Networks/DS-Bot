// Upgrade-load regression (2026-12-01, 0.4.5 rollback): the usage scan must not re-read
// unchanged Session logs because an old-format (v2/v3) file's persisted revision carries a
// corpus hash that moves whenever ANY session file is written.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { install as installUsage } from '../src/host/usage.js'
import { fakeContext } from './fake-ctx.js'

const HOUR = 3_600_000
const header = (provider, model) => ({ type: 'request/header', data: { header: { config: { provider, model } }, reason: 'change' } })
const message = (turn, step, usage, time = 0) => ({ type: 'assistant/message', time, data: { turn, step, message: { role: 'assistant', content: [] }, stream: [], usage } })
const usage = (inputTokens, outputTokens) => ({ inputTokens, outputTokens, cacheReadTokens: 0 })
const sum = view => view.rows.reduce((total, [, , , , input, cacheRead, cacheWrite, output]) => total + input + cacheRead + cacheWrite + output, 0)

function start(home, { sessions, state }) {
  const observed = []
  const persistence = {
    list: async () => Object.entries(sessions).map(([id, entry]) => ({
      header: { id, createdAt: entry.updatedAt ?? 1, cwd: '/workspace' },
      revision: entry.revision,
      sizeBytes: 1024,
    })),
  }
  const sessionQuery = {
    observeSession: async (sessionId) => {
      observed.push(sessionId)
      const entry = sessions[sessionId]
      const events = entry.events.map((event, seq) => ({ ...event, seq }))
      return { source: 'prepared', header: { id: sessionId, createdAt: 1, cwd: '/workspace' }, events, cursor: events.length - 1, revision: entry.revision, [Symbol.dispose]() {} }
    },
  }
  const ctx = fakeContext({ services: { sessionPersistence: persistence, sessionQuery, sessions: { get: () => undefined, list: () => [] } } })
  ctx.sessionController = {
    list: async () => ({ items: Object.entries(sessions).map(([sessionId, entry]) => ({ sessionId, updatedAt: entry.updatedAt ?? 1, agentAvailable: false, running: false, blank: false })) }),
    projections: async () => null,
    page: async () => ({ records: [], hasMore: false }),
  }
  const rt = {
    ctx,
    home,
    config: { usageRescanAfterMs: 0 },
    state: { revision: 1, bots: {}, rooms: {}, agents: {}, ...state },
    load: async () => {},
    hasLoaded: () => true,
    readOnly: () => undefined,
    chatOf: id => id,
    roomOf: () => undefined,
    botOf: () => undefined,
    own: (obj, key) => (obj && Object.hasOwn(obj, key) ? obj[key] : undefined),
    cachedCatalog: () => [],
    warn: () => {},
  }
  installUsage(rt)
  return { rt, ctx, observed }
}

const oldFormat = (n, corpus) => `1:${n}:400:1000:1000:${corpus}`

test('old-format cold sessions are not re-read when only the corpus part of their revision moves', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-usage-churn-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const sessions = {}
  for (let i = 0; i < 20; i++) {
    sessions[`s-v3-${i}`] = { revision: oldFormat(i, 'corpus-A'), updatedAt: 100 + i, events: [header('deepseek', 'v4-flash'), message(1, 0, usage(10, 1), HOUR)] }
  }
  const run = start(home, { sessions })
  const before = await run.rt.usageView({ timeZone: 'UTC' })
  assert.equal(run.observed.length, 20)
  // A live Session elsewhere appends: every old-format revision's corpus hash changes, the files do not.
  for (const entry of Object.values(sessions)) entry.revision = entry.revision.replace('corpus-A', 'corpus-B')
  run.observed.length = 0
  const after = await run.rt.usageView({ timeZone: 'UTC' })
  assert.deepEqual(run.observed, [], `re-read ${run.observed.length} unchanged old-format sessions`)
  assert.equal(sum(after), sum(before))
  await run.ctx.dispose()
})
