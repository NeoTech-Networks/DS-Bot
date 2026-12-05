// A coding owner on a CLI keeps every tool its own DSH Agent holds: the live
// Agent's scoped tools cross the loopback bridge, minus the ones that engine's
// CLI has natively, plus DSH's run_code transport when the turn declares it, and
// a bridged call is handed to DSH as a tool call in the Bot's own Session, never
// run by DS Bot itself.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'

import { bridgedAgentTool, install as installLocalAgents } from '../src/host/local-agents/index.js'
import { LocalAgentAdapter } from '../src/host/local-agents/adapter.js'
import { ENGINES } from '../src/host/local-agents/engines.js'
import { META_CALL_TOOL } from '../src/host/local-agents/mcp.js'
import { fakeContext } from './fake-ctx.js'

const schema = name => ({ name, description: name, parameters: { type: 'object', properties: {} } })

function installed(t, agentTools) {
  const ctx = fakeContext()
  const rt = {
    ctx,
    state: { bots: {}, localAgents: { custom: [{ id: 'x', name: 'X', command: process.execPath, args: [] }], sessions: {} } },
    teamTools: [{ name: 'message_bot' }, { name: 'bot_recall' }],
    warn() {},
    save: async () => {},
  }
  installLocalAgents(rt)
  t.after(() => ctx.dispose())
  const adapter = ctx.adapters?.[0]?.adapter
  assert.ok(adapter !== undefined, 'the local-agent adapter registered')
  const liveAgent = { id: 's1', session: { id: 's1' } }
  const realGet = ctx.get
  ctx.get = name => (name === 'agents' ? { get: id => (id === 's1' ? liveAgent : undefined), list: () => [liveAgent] } : realGet(name))
  ctx.tools.schemas = agent => (agent === liveAgent ? agentTools.map(schema) : [])
  return adapter
}

// What a coding owner's DSH Agent may hold today, read tools and write tools mixed.
const HELD = [
  'message_bot', 'schedule_list',
  'present',
  'mcp__context7__resolve-library-id', 'mcp__context7__query-docs',
  'mcp__mslearn__microsoft_docs_search',
  'mcp__deepwiki__ask_wiki_question', 'mcp__deepwiki__devin_session_interact', 'mcp__deepwiki__devin_session_search',
  'mcp__github__get_file_contents', 'mcp__github__pull_request_read', 'mcp__github__search_code',
  'mcp__github__merge_pull_request', 'mcp__github__create_or_update_file', 'mcp__github__push_files', 'mcp__github__add_issue_comment',
  'mcp__composio_vendors__CUSTOM_PG_ABC_LIST_SCHEMAS', 'mcp__composio_vendors__CUSTOM_PG_ABC_GET_OBJECT_DETAILS',
  'mcp__composio_vendors__CUSTOM_PG_ABC_EXECUTE_SQL', 'mcp__composio_vendors__CUSTOM_PG_ABC_EXPLAIN_QUERY',
  'mcp__composio_vendors__CUSTOM_PAGEOPTIMIZER_PRO_GET_TERMS', 'mcp__composio_vendors__CUSTOM_NOVAMIRA_RUN_ABILITY',
  'mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL', 'mcp__composio__COMPOSIO_SEARCH_TOOLS',
  'mcp__vercel__list_projects', 'mcp__playwright__browser_navigate',
  'cua_driver_native__click', 'cua_driver_native__get_window_state', 'computer_handoff',
  'terminal_open', 'terminal_send', 'user_terminal_read', 'job_kill',
  'mcp__claude-memory-bridge__memory_search',
  'pwsh', 'Read', 'Write', 'web_fetch', 'web_search', 'delegate_work',
]

// What the CLI already has natively: never bridged a second time.
const NATIVE = ['pwsh', 'Read', 'Write', 'web_fetch', 'web_search', 'mcp__claude-memory-bridge__memory_search']

test('bridge parity: every tool the Agent holds crosses except the CLI native duplicates', (t) => {
  const adapter = installed(t, HELD)
  const bridged = adapter.deps.toolsFor({}, 's1').map(tool => tool.name).sort()
  assert.deepEqual(bridged, HELD.filter(name => !NATIVE.includes(name)).sort())
})

test('bridge parity: a server the Agent is not scoped to stays off, so nothing widens', (t) => {
  const adapter = installed(t, ['message_bot', 'mcp__github__get_file_contents'])
  const bridged = adapter.deps.toolsFor({}, 's1').map(tool => tool.name).sort()
  assert.deepEqual(bridged, ['mcp__github__get_file_contents', 'message_bot'], 'nothing the Agent lacks is added')
})

test('bridge parity: a Bot holding only team tools and natives sees its team tools', (t) => {
  const adapter = installed(t, ['message_bot', 'bot_recall', 'schedule_create', 'pwsh', 'delegate_work'])
  const bridged = adapter.deps.toolsFor({}, 's1').map(tool => tool.name).sort()
  assert.deepEqual(bridged, ['bot_recall', 'delegate_work', 'message_bot', 'schedule_create'])
})

test('bridge parity: the stream-tools fallback applies the same rule', (t) => {
  const adapter = installed(t, [])
  const given = ['message_bot', 'present', 'mcp__github__merge_pull_request', 'terminal_open', 'pwsh', 'Edit', 'Skill'].map(schema)
  const bridged = adapter.deps.toolsFor({ tools: given }).map(tool => tool.name).sort()
  assert.deepEqual(bridged, ['mcp__github__merge_pull_request', 'message_bot', 'present', 'terminal_open'])
})

const SHELL_FILE = ['bash', 'pwsh', 'Read', 'Write', 'Edit', 'Glob', 'Grep']
// Only Claude Code is proven to hold these natively; every other engine keeps the Agent's.
const CLAUDE_ONLY = ['web_search', 'web_fetch', 'Skill', 'mcp__claude-memory-bridge__memory_search', 'mcp__claude-memory-bridge__memory_get_page']
const ALWAYS_CROSS = [
  'present', 'mcp__github__merge_pull_request', 'mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL',
  'mcp__composio_vendors__CUSTOM_PG_ABC_EXECUTE_SQL', 'mcp__vercel__list_projects', 'mcp__playwright__browser_navigate',
  'cua_driver_native__click', 'computer_handoff', 'terminal_open', 'job_kill', 'read_mcp_resource',
]

test('bridge parity: Claude Code (and an unnamed engine) leaves out its natives and run_code', () => {
  for (const kind of ['claude', undefined]) {
    for (const name of [...SHELL_FILE, ...CLAUDE_ONLY, 'run_code', '', undefined, 42]) {
      assert.equal(bridgedAgentTool(name, kind), false, `${String(kind)}: ${String(name)} stays out`)
    }
    for (const name of ALWAYS_CROSS) assert.equal(bridgedAgentTool(name, kind), true, `${String(kind)}: ${name} crosses`)
  }
})

test('bridge parity: another engine leaves out only shell, file and run_code', () => {
  for (const kind of ['codex', 'acp']) {
    for (const name of [...SHELL_FILE, 'run_code', '', undefined, 42]) {
      assert.equal(bridgedAgentTool(name, kind), false, `${kind}: ${String(name)} stays out`)
    }
    for (const name of [...CLAUDE_ONLY, ...ALWAYS_CROSS]) assert.equal(bridgedAgentTool(name, kind), true, `${kind}: ${name} crosses`)
  }
})

// toolsFor and the loopback server are shared by every engine. The native list
// follows the route's engine; the call boundary holds on each engine's server
// shape (Antigravity's schema budget turns on the meta tools).
const ENGINE_ROUTES = ['local-claude-code', 'local-codex-cli', 'local-devin-cli', 'local-antigravity']
const KEPT_OFF_CLAUDE = ['web_fetch', 'web_search', 'mcp__claude-memory-bridge__memory_search']

test('bridge parity: each engine gets its own Agent-scoped list and nothing outside it', (t) => {
  const adapter = installed(t, HELD)
  for (const provider of ENGINE_ROUTES) {
    const kind = ENGINES[provider].kind
    const expected = HELD.filter(name => !NATIVE.includes(name) || (kind !== 'claude' && KEPT_OFF_CLAUDE.includes(name))).sort()
    const bridged = adapter.deps.toolsFor({ provider }, 's1').map(tool => tool.name).sort()
    assert.deepEqual(bridged, expected, provider)
    assert.ok(bridged.every(name => HELD.includes(name)), `${provider}: nothing beyond the Agent's scope`)
    assert.ok(!bridged.includes('pwsh') && !bridged.includes('Read') && !bridged.includes('Write'), `${provider}: shell and file stay the CLI's`)
  }
})

test('bridge parity: an engine-kept tool the Agent loses leaves every engine', (t) => {
  const held = ['message_bot', 'web_fetch', 'Skill', 'mcp__claude-memory-bridge__memory_search']
  const adapter = installed(t, held)
  assert.deepEqual(adapter.deps.toolsFor({ provider: 'local-codex-cli' }, 's1').map(tool => tool.name).sort(),
    ['Skill', 'mcp__claude-memory-bridge__memory_search', 'message_bot', 'web_fetch'])
  held.splice(1)
  for (const provider of ENGINE_ROUTES) {
    assert.deepEqual(adapter.deps.toolsFor({ provider }, 's1').map(tool => tool.name), ['message_bot'], `${provider}: removed scope honoured`)
  }
})

test('bridge parity: a custom ACP agent and an unknown route resolve to their own rule', (t) => {
  const adapter = installed(t, ['message_bot', 'web_fetch', 'pwsh'])
  assert.deepEqual(adapter.deps.toolsFor({ provider: 'local-acp-x' }, 's1').map(tool => tool.name).sort(), ['message_bot', 'web_fetch'], 'custom agents are ACP')
  assert.deepEqual(adapter.deps.toolsFor({ provider: 'not-a-route' }, 's1').map(tool => tool.name), ['message_bot'], 'unknown keeps the narrower Claude rule')
})

const RUN_CODE_SCHEMA = { name: 'run_code', description: 'Execute a TypeScript program', parameters: { type: 'object', properties: { code: { type: 'string' }, description: { type: 'string' } }, required: ['code', 'description'] } }

test('bridge parity: run_code crosses on every engine only when the turn declares it', (t) => {
  // The Agent's own enumeration may carry run_code on newer DSH; that alone never bridges it.
  const adapter = installed(t, ['message_bot', 'run_code'])
  for (const provider of [...ENGINE_ROUTES, undefined]) {
    const declared = adapter.deps.toolsFor({ provider, tools: [RUN_CODE_SCHEMA] }, 's1')
    assert.deepEqual(declared.map(tool => tool.name), ['message_bot', 'run_code'], `${String(provider)}: declared turn`)
    assert.deepEqual(declared.at(-1), RUN_CODE_SCHEMA, `${String(provider)}: the turn's own schema, nothing else`)
    assert.deepEqual(adapter.deps.toolsFor({ provider }, 's1').map(tool => tool.name), ['message_bot'], `${String(provider)}: a native turn never gets it`)
    assert.deepEqual(adapter.deps.toolsFor({ provider, tools: [schema('message_bot')] }, 's1').map(tool => tool.name), ['message_bot'], `${String(provider)}: other declared tools do not add it`)
  }
})

test('bridge parity: a declared run_code rides every fallback the bridge has', (t) => {
  const adapter = installed(t, [])
  assert.deepEqual(adapter.deps.toolsFor({ tools: [RUN_CODE_SCHEMA, schema('present'), schema('pwsh')] }).map(tool => tool.name), ['present', 'run_code'], 'stream-tools fallback')
  assert.deepEqual(adapter.deps.toolsFor({ tools: [RUN_CODE_SCHEMA] }).map(tool => tool.name), ['run_code'], 'nothing else bridged')
  assert.deepEqual(adapter.deps.toolsFor({ tools: [] }), [], 'a turn declaring nothing bridges nothing')
})

test('bridge parity: the call boundary forwards a declared run_code and refuses it once undeclared', async (t) => {
  const adapter = new LocalAgentAdapter({
    customAgents: () => [],
    findExecutable: () => process.execPath,
    spawnEngine: () => ({ close: async () => {} }),
    record: () => undefined,
    saveRecord: () => {},
    cwdFor: async () => tmpdir(),
    probeCwd: () => tmpdir(),
  })
  t.after(() => adapter.dispose())
  const pushed = []
  let listed = [schema('message_bot'), RUN_CODE_SCHEMA]
  const live = { spec: ENGINES['local-claude-code'], pending: new Map(), push: event => pushed.push(event) }
  const mcp = await adapter.ensureMcp(live, () => listed)
  t.after(() => { mcp.close(); mcp.server.closeAllConnections() })
  const ac = new AbortController()
  t.after(() => ac.abort())
  const post = (id, name, args) => fetch(mcp.url, {
    method: 'POST',
    headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
    signal: ac.signal,
  })
  const program = { code: 'return 1', description: 'probe' }
  const forwarded = post(8, 'run_code', program).catch(() => undefined)
  for (let i = 0; i < 100 && pushed.length === 0; i += 1) await new Promise(r => setTimeout(r, 20))
  assert.equal(pushed.length, 1)
  assert.equal(pushed[0].name, 'run_code')
  assert.deepEqual(pushed[0].args, program, 'the program crosses unchanged')
  live.pending.get(pushed[0].dshCallId).resolve({ text: '1' })
  await forwarded

  listed = [schema('message_bot')]
  const refused = await post(9, 'run_code', program)
  const body = (await refused.text()).trim()
  const final = body.startsWith('{') ? JSON.parse(body) : body.split(/\r?\n\r?\n/u)
    .map(block => block.split(/\r?\n/u).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n'))
    .filter(Boolean).map(json => JSON.parse(json)).find(event => event.id === 9) ?? {}
  assert.equal(final.result?.isError, true, 'an undeclared run_code is refused')
  assert.equal(pushed.length, 1, 'and never reaches DSH')
})

test('bridge parity: on every engine an unlisted name is refused before it reaches DSH', async (t) => {
  for (const route of ENGINE_ROUTES) {
    const adapter = new LocalAgentAdapter({
      customAgents: () => [],
      findExecutable: () => process.execPath,
      spawnEngine: () => ({ close: async () => {} }),
      record: () => undefined,
      saveRecord: () => {},
      cwdFor: async () => tmpdir(),
      probeCwd: () => tmpdir(),
    })
    t.after(() => adapter.dispose())
    const pushed = []
    const live = { spec: ENGINES[route], pending: new Map(), push: event => pushed.push(event) }
    const listed = ['message_bot', 'present'].map(schema)
    const mcp = await adapter.ensureMcp(live, () => listed)
    t.after(() => { mcp.close(); mcp.server.closeAllConnections() })
    const call = async (name, args) => {
      const response = await fetch(mcp.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name, arguments: args } }),
      })
      const final = (await response.text()).split(/\r?\n\r?\n/u)
        .map(block => block.split(/\r?\n/u).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n'))
        .filter(Boolean).map(json => JSON.parse(json)).find(event => event.id === 5)
      return final.result
    }
    assert.equal((await call('pwsh', { command: 'whoami' })).isError, true, `${route}: direct unlisted refused`)
    if (ENGINES[route].mcpSchemaBudget !== undefined) {
      assert.equal((await call(META_CALL_TOOL, { name: 'pwsh', arguments: {} })).isError, true, `${route}: meta unlisted refused`)
    }
    assert.deepEqual(pushed, [], `${route}: nothing reached DSH`)
  }
})

test('bridge parity: a bridged call is queued for DSH in the Bot Session, not run by DS Bot', async (t) => {
  const listed = ['present', 'mcp__context7__query-docs'].map(schema)
  const adapter = new LocalAgentAdapter({
    customAgents: () => [],
    findExecutable: () => process.execPath,
    spawnEngine: () => ({
      async open() { return { cliSessionId: 'cli-1', resumed: false, next: () => new Promise(() => {}) } },
      prompt: () => Promise.resolve('t1'),
      canSteer: () => true,
      close: async () => {},
    }),
    record: () => undefined,
    saveRecord: () => {},
    presetFor: () => 'workspace-write',
    cwdFor: async () => tmpdir(),
    toolsFor: () => listed,
  })
  t.after(() => adapter.dispose())
  const live = await adapter.liveFor({ sessionId: 's1', provider: 'local-codex-cli', model: 'gpt-5.1-codex' }, 'workspace-write')
  const pushed = []
  const push = live.push.bind(live)
  live.push = (event) => { pushed.push(event); return push(event) }
  const mcp = await adapter.ensureMcp(live, () => listed)

  const ac = new AbortController()
  t.after(() => ac.abort())
  const response = fetch(mcp.url, {
    method: 'POST',
    headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'mcp__context7__query-docs', arguments: { libraryId: '/x/y', query: 'q' } } }),
    signal: ac.signal,
  }).catch(() => undefined)
  for (let i = 0; i < 100 && pushed.length === 0; i += 1) await new Promise(r => setTimeout(r, 20))
  assert.equal(pushed.length, 1)
  assert.equal(pushed[0].type, 'call')
  assert.equal(pushed[0].name, 'mcp__context7__query-docs')
  assert.deepEqual(pushed[0].args, { libraryId: '/x/y', query: 'q' })
  assert.match(pushed[0].dshCallId, /^dsbot-/)
  // DSH's answer is what settles it: nothing ran here.
  const pending = live.pending.get(pushed[0].dshCallId)
  assert.ok(pending !== undefined, 'the call waits for DSH')
  pending.resolve({ text: 'docs' })
  await response
})
