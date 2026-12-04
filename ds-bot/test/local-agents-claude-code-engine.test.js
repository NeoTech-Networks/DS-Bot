// The Claude Code route on the installed stack: the engine entry is upstream's,
// and the local claude.js launch patch (high effort, strict MCP list) still
// applies when a Bot runs on it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ENGINES, engineOf, isLocalAgentRoute, legacyRoute, supportsProfiles, cliMode } from '../src/host/local-agents/engines.js'
import { probeSignIn } from '../src/host/local-agents/discover.js'
import { LocalAgentAdapter } from '../src/host/local-agents/adapter.js'
import { ClaudeEngine } from '../src/host/local-agents/claude.js'

const ROUTE = 'local-claude-code'

test('claude-code: the engine entry is registered as upstream ships it', () => {
  const spec = ENGINES[ROUTE]
  assert.ok(spec, 'local-claude-code must be a built-in engine')
  assert.equal(spec.id, 'claude-code')
  assert.equal(spec.name, 'Claude Code')
  assert.equal(spec.kind, 'claude')
  assert.equal(spec.command, 'claude')
  assert.deepEqual(spec.args, [])
  assert.deepEqual(spec.version, ['--version'])
  assert.equal(spec.signIn, 'claude')
  assert.equal(spec.profileEnv, 'CLAUDE_CONFIG_DIR')
  assert.deepEqual(spec.defaultConfigDir, ['.claude'])
  assert.deepEqual(spec.signedIn, { args: ['auth', 'status'], fallback: { file: ['.claude', '.credentials.json'], envDir: 'CLAUDE_CONFIG_DIR' } })
  assert.equal(engineOf(ROUTE), spec)
  assert.equal(isLocalAgentRoute(ROUTE), true)
  assert.equal(legacyRoute('claude-code'), ROUTE, 'old unprefixed refs still resolve')
  assert.equal(supportsProfiles(ROUTE), true)
  assert.equal(cliMode('claude', 'read-only'), 'plan')
  assert.equal(cliMode('claude', 'workspace-write'), 'acceptEdits')
  assert.equal(cliMode('claude', 'danger-full-access'), 'bypassPermissions')
})

function script(root, name, body) {
  const file = join(root, name)
  writeFileSync(file, `#!/usr/bin/env node\n${body}\n`)
  chmodSync(file, 0o755)
  if (process.platform !== 'win32') return file
  const cmd = `${file}.cmd`
  writeFileSync(cmd, `@ECHO off\r\n"${process.execPath}" "${file}" %*\r\n`)
  return cmd
}

test('claude-code: the sign-in probe runs `auth status` and reads its JSON, then the credential file', async (t) => {
  const { signedIn } = ENGINES[ROUTE]
  const root = mkdtempSync(join(tmpdir(), 'dsb-claude-code-signin-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const argvFile = join(root, 'argv.json')
  const recordArgv = `require('node:fs').writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)))`
  const inJson = script(root, 'in.cjs', `${recordArgv}\nconsole.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }))`)
  const outJson = script(root, 'out.cjs', 'console.log(JSON.stringify({ loggedIn: false }))')
  const silent = script(root, 'silent.cjs', 'console.log("ok")')

  assert.equal(await probeSignIn(inJson, signedIn, { env: {} }), true)
  assert.deepEqual(JSON.parse(readFileSync(argvFile, 'utf8')), ['auth', 'status'])
  assert.equal(await probeSignIn(outJson, signedIn, { env: {} }), false)

  const home = join(root, 'home')
  assert.equal(await probeSignIn(silent, signedIn, { home, env: {} }), null, 'no status and no file stays unknown')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', '.credentials.json'), '{}')
  assert.equal(await probeSignIn(silent, signedIn, { home, env: {} }), true)

  const profileDir = join(root, 'profile')
  mkdirSync(profileDir, { recursive: true })
  const isolated = { home, env: {}, extraEnv: { CLAUDE_CONFIG_DIR: profileDir } }
  assert.equal(await probeSignIn(silent, signedIn, isolated), null, 'an isolated profile never borrows the global file')
  writeFileSync(join(profileDir, '.credentials.json'), '{}')
  assert.equal(await probeSignIn(silent, signedIn, isolated), true)
})

test('claude-code: a Bot turn launches with high effort and only the memory bridge and team MCP servers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsb-claude-code-launch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const argvFile = join(dir, 'argv.json')
  const fixture = join(dir, 'fake-claude.mjs')
  writeFileSync(fixture, `
import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)))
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
  const records = {}
  const adapter = new LocalAgentAdapter({
    rt: { warn: () => {} },
    customAgents: () => [],
    findExecutable: path => path,
    spawnEngine: (_kind, route, spec) => new ClaudeEngine(route, { ...spec, command: process.execPath, args: [fixture] }, { findExecutable: path => path }),
    record: sessionId => records[sessionId],
    saveRecord: (sessionId, record) => { records[sessionId] = record },
    presetFor: () => 'workspace-write',
    reviewFor: () => false,
    cwdFor: async () => mkdtempSync(join(tmpdir(), 'dsb-cwd-')),
    probeCwd: () => mkdtempSync(join(tmpdir(), 'dsb-probe-')),
    toolsFor: () => [],
  })
  t.after(() => adapter.dispose())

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
  assert.equal(finish?.kind, 'stop')

  const argv = JSON.parse(readFileSync(argvFile, 'utf8'))
  const after = flag => argv[argv.indexOf(flag) + 1]
  assert.equal(after('--effort'), 'high')
  assert.ok(argv.includes('--strict-mcp-config'), 'business MCP servers stay out')
  assert.equal(argv.filter(arg => arg === '--mcp-config').length, 1)
  const servers = Object.keys(JSON.parse(after('--mcp-config')).mcpServers)
  assert.ok(servers.includes('claude-memory-bridge'))
  assert.deepEqual(servers.filter(name => name !== 'claude-memory-bridge' && name !== 'dsbot'), [], 'only the memory bridge and the team tools')
  assert.equal(after('--permission-mode'), 'acceptEdits')
})
