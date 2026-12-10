import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { install, loadedSessions, sample, shouldWarn } from '../src/host/memory-watch.js'

const MB = 1024 ** 2
const heap = usedMb => ({ used_heap_size: usedMb * MB, total_heap_size: (usedMb + 10) * MB, heap_size_limit: 4096 * MB })

test('loaded Sessions are counted from whatever the Session store shows, or left out', () => {
  assert.equal(loadedSessions(new Map([['a', 1], ['b', 2]])), 2)
  assert.equal(loadedSessions({ list: () => ['a', 'b', 'c'] }), 3)
  assert.equal(loadedSessions({ values: () => new Set([1, 2]).values() }), 2)
  assert.equal(loadedSessions({ get: () => undefined }), undefined)
  assert.equal(loadedSessions({ list: () => { throw new Error('closed') } }), undefined)
  assert.equal(loadedSessions(undefined), undefined)
})

test('a sample carries heap used, heap cap and memory in MB', () => {
  const entry = sample({ heap: heap(1500), rss: 2000 * MB, sessions: new Map([['a', 1]]) })
  assert.equal(entry.heapUsedMb, 1500)
  assert.equal(entry.heapCapMb, 4096)
  assert.equal(entry.rssMb, 2000)
  assert.equal(entry.loadedSessions, 1)
  assert.ok(!('loadedSessions' in sample({ heap: heap(1), rss: MB })))
})

test('the gauge warns above 2.5 GB, then at most once an hour while it stays there', () => {
  const at = (usedMb, time) => ({ ...sample({ heap: heap(usedMb), rss: MB }), time })
  assert.equal(shouldWarn(at(2000, 0), 0), false)
  assert.equal(shouldWarn(at(2600, 1000), 0), true)
  assert.equal(shouldWarn(at(2700, 1000 + 30 * 60_000), 1000), false)
  assert.equal(shouldWarn(at(2700, 1000 + 60 * 60_000), 1000), true)
})

test('the gauge writes a sample to its own log and a crossing to diagnostics', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-memory-'))
  const effects = []
  const warnings = []
  const rt = {
    home,
    config: { memoryWatchWarnBytes: 1 },
    warn: (...args) => warnings.push(args),
    ctx: { sessions: new Map([['s1', {}]]), effect: (fn) => { effects.push(fn()) } },
  }
  install(rt)
  t.after(() => {
    for (const dispose of effects) dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  await rt.memorySample()
  const lines = readFileSync(join(home, 'logs', 'memory.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.ok(lines.length >= 1)
  assert.equal(lines.at(-1).loadedSessions, 1)
  assert.ok(lines.at(-1).heapCapMb > 0)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0][0], /memory limit/)
})
