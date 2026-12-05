// A coding owner on a CLI keeps every tool its own DSH Agent holds: the live
// Agent's scoped tools cross the loopback bridge, minus the ones the CLI has
// natively and run_code, and a bridged call is handed to DSH as a tool call in
// the Bot's own Session, never run by DS Bot itself.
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

test('bridge parity: only native duplicates and run_code are left out by name', () => {
  for (const name of [
    'bash', 'pwsh', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'web_search', 'web_fetch', 'Skill',
    'mcp__claude-memory-bridge__memory_search', 'mcp__claude-memory-bridge__memory_get_page',
    'run_code', '', undefined, 42,
  ]) assert.equal(bridgedAgentTool(name), false, `${String(name)} stays out`)
  for (const name of [
    'present', 'mcp__github__merge_pull_request', 'mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL',
    'mcp__composio_vendors__CUSTOM_PG_ABC_EXECUTE_SQL', 'mcp__vercel__list_projects', 'mcp__playwright__browser_navigate',
    'cua_driver_native__click', 'computer_handoff', 'terminal_open', 'job_kill', 'read_mcp_resource',
  ]) assert.equal(bridgedAgentTool(name), true, `${name} crosses when the Agent holds it`)
})

// toolsFor and the loopback server are shared by every engine: the list does not
// depend on the route, and the call boundary holds on each engine's server shape
// (Antigravity's schema budget turns on the meta tools).
const ENGINE_ROUTES = ['local-claude-code', 'local-codex-cli', 'local-devin-cli', 'local-antigravity']

test('bridge parity: every engine gets the same Agent-scoped list and nothing outside it', (t) => {
  const adapter = installed(t, HELD)
  const expected = HELD.filter(name => !NATIVE.includes(name)).sort()
  for (const provider of ENGINE_ROUTES) {
    const bridged = adapter.deps.toolsFor({ provider }, 's1').map(tool => tool.name).sort()
    assert.deepEqual(bridged, expected, provider)
  }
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
