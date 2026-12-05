// A Bot on Claude Code gets back, per launch, exactly the skills its own DSH
// catalog advertises to the model, and nothing else; the user's Claude Code
// settings file is never written.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { LocalAgentAdapter } from '../src/host/local-agents/adapter.js'
import { ClaudeEngine } from '../src/host/local-agents/claude.js'
import { modelSkillsOf } from '../src/host/local-agents/index.js'

const ROUTE = 'local-claude-code'

const catalogCtx = (list) => ({ get: name => (name === 'sessionSkillCatalog' ? { list } : undefined) })

test('skill overrides: only the catalog skills advertised to the model, valid names, deduped and sorted', async () => {
  const calls = []
  const ctx = catalogCtx(async (request, signal) => {
    calls.push({ request, aborted: signal?.aborted })
    return {
      skills: [
        { name: 'negan-abc', description: 'x', modelInvocable: true },
        { name: 'abc-reconcile-vendors', description: 'x', modelInvocable: true },
        { name: 'user-only-skill', description: 'x', modelInvocable: false },
        { name: 'abc-reconcile-vendors', description: 'dup', modelInvocable: true },
        { name: 'Bad Name', description: 'x', modelInvocable: true },
        { name: '../escape', description: 'x', modelInvocable: true },
        { description: 'no name', modelInvocable: true },
        null,
      ],
    }
  })
  assert.deepEqual(await modelSkillsOf(ctx, 'session-1'), ['abc-reconcile-vendors', 'negan-abc'])
  assert.deepEqual(calls.map(call => call.request), [{ sessionId: 'session-1' }])
  assert.equal(calls[0].aborted, false)
})

test('skill overrides: no catalog, a failing catalog or no Session gives nothing back', async () => {
  assert.deepEqual(await modelSkillsOf({ get: () => undefined }, 'session-1'), [])
  assert.deepEqual(await modelSkillsOf(catalogCtx(async () => { throw new Error('cold') }), 'session-1'), [])
  assert.deepEqual(await modelSkillsOf(catalogCtx(async () => ({ skills: 'nope' })), 'session-1'), [])
  let asked = false
  assert.deepEqual(await modelSkillsOf(catalogCtx(async () => { asked = true; return { skills: [] } }), undefined), [])
  assert.equal(asked, false)
})

function fixtureIn(dir) {
  const argvFile = join(dir, 'argv.json')
  const settingsCopy = join(dir, 'settings-seen.json')
  const fixture = join(dir, 'fake-claude.mjs')
  writeFileSync(fixture, `
import { readFileSync, writeFileSync } from 'node:fs'
const argv = process.argv.slice(2)
writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(argv))
const at = argv.indexOf('--settings')
if (at !== -1) writeFileSync(${JSON.stringify(settingsCopy)}, readFileSync(argv[at + 1], 'utf8'))
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let nl
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1)
    if (!line) continue
    let msg
    try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    send({ type: 'system', subtype: 'init', session_id: 'cc-' + process.pid })
    send({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 1 } } })
    send({ type: 'result', subtype: 'success', session_id: 'cc-' + process.pid, result: 'ok', usage: { input_tokens: 3, output_tokens: 1 } })
  }
})
`)
  return { fixture, argvFile, settingsCopy }
}

async function oneTurn(t, modelSkillsFor) {
  const dir = mkdtempSync(join(tmpdir(), 'dsb-claude-skills-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { fixture, argvFile, settingsCopy } = fixtureIn(dir)
  const asked = []
  const records = {}
  const adapter = new LocalAgentAdapter({
    rt: { warn: () => {} },
    customAgents: () => [],
    findExecutable: path => path,
    spawnEngine: (_kind, route, spec) => new ClaudeEngine(route, { ...spec, command: process.execPath, args: [fixture] }, {
      findExecutable: path => path,
      ...(modelSkillsFor === undefined ? {} : { modelSkillsFor: async (sessionId) => { asked.push(sessionId); return modelSkillsFor(sessionId) } }),
    }),
    record: sessionId => records[sessionId],
    saveRecord: (sessionId, record) => { records[sessionId] = record },
    presetFor: () => 'workspace-write',
    reviewFor: () => false,
    cwdFor: async () => mkdtempSync(join(tmpdir(), 'dsb-cwd-')),
    probeCwd: () => mkdtempSync(join(tmpdir(), 'dsb-probe-')),
    toolsFor: () => [],
  })
  let finish
  for await (const chunk of adapter.stream({
    provider: ROUTE,
    model: 'claude-sonnet',
    sessionId: 's1',
    messages: [{ id: 'u1', role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }],
    signal: AbortSignal.timeout(10_000),
  })) {
    if (chunk.type === 'finish') finish = chunk.reason
  }
  const argv = JSON.parse(readFileSync(argvFile, 'utf8'))
  const settingsPath = argv.includes('--settings') ? argv[argv.indexOf('--settings') + 1] : undefined
  await adapter.dispose()
  return {
    finish,
    argv,
    asked,
    settingsPath,
    seen: existsSync(settingsCopy) ? JSON.parse(readFileSync(settingsCopy, 'utf8')) : undefined,
  }
}

test('skill overrides: the launch carries a settings file naming exactly the catalog skills as on', async (t) => {
  const run = await oneTurn(t, async () => ['abc-reconcile-vendors', 'negan-abc'])
  assert.equal(run.finish?.kind, 'stop')
  assert.deepEqual(run.asked, ['s1'], 'the catalog is read for the Session being launched')
  assert.equal(run.argv.filter(arg => arg === '--settings').length, 1)
  assert.deepEqual(run.seen, { skillOverrides: { 'abc-reconcile-vendors': 'on', 'negan-abc': 'on' } })
  assert.ok(run.settingsPath.startsWith(tmpdir()), 'a private temp file, never the user settings')
  assert.equal(existsSync(run.settingsPath), false, 'the launch file is removed when the CLI goes away')
  // The existing launch patch is unchanged.
  assert.ok(run.argv.includes('--strict-mcp-config'))
  assert.equal(run.argv[run.argv.indexOf('--effort') + 1], 'high')
})

test('skill overrides: an empty catalog, a failing one or none leaves the launch as before', async (t) => {
  for (const modelSkillsFor of [async () => [], async () => { throw new Error('catalog down') }, undefined]) {
    const run = await oneTurn(t, modelSkillsFor)
    assert.equal(run.finish?.kind, 'stop')
    assert.equal(run.argv.includes('--settings'), false)
    assert.equal(run.seen, undefined)
  }
})
