// A coding owner on a CLI keeps the read-only tools its own DSH Agent already
// holds: an exact, deny-by-default list crosses the loopback bridge, only when
// the live Agent is scoped to it, and a bridged call is handed to DSH as a tool
// call in the Bot's own Session, never run by DS Bot itself.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'

import { bridgedParityTool, install as installLocalAgents } from '../src/host/local-agents/index.js'
import { LocalAgentAdapter } from '../src/host/local-agents/adapter.js'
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

test('bridge parity: exactly the named read-only tools the Agent holds cross; every write and unproven tool stays out', (t) => {
  const adapter = installed(t, HELD)
  const bridged = adapter.deps.toolsFor({}, 's1').map(tool => tool.name).sort()
  assert.deepEqual(bridged, [
    'mcp__composio_vendors__CUSTOM_PG_ABC_GET_OBJECT_DETAILS',
    'mcp__composio_vendors__CUSTOM_PG_ABC_LIST_SCHEMAS',
    'mcp__context7__query-docs',
    'mcp__context7__resolve-library-id',
    'mcp__deepwiki__ask_wiki_question',
    'mcp__github__get_file_contents',
    'mcp__github__pull_request_read',
    'mcp__github__search_code',
    'mcp__mslearn__microsoft_docs_search',
    'message_bot',
    'present',
    'schedule_list',
  ])
})

test('bridge parity: a server the Agent is not scoped to stays off, so nothing widens', (t) => {
  const adapter = installed(t, ['message_bot', 'mcp__github__get_file_contents'])
  const bridged = adapter.deps.toolsFor({}, 's1').map(tool => tool.name).sort()
  assert.deepEqual(bridged, ['mcp__github__get_file_contents', 'message_bot'], 'context7, mslearn, pg and present are not added from the allow list')
})

test('bridge parity: a Bot holding none of them sees the same bridge as before', (t) => {
  const adapter = installed(t, ['message_bot', 'bot_recall', 'schedule_create', 'pwsh', 'delegate_work'])
  const bridged = adapter.deps.toolsFor({}, 's1').map(tool => tool.name).sort()
  assert.deepEqual(bridged, ['bot_recall', 'message_bot', 'schedule_create'])
})

test('bridge parity: the stream-tools fallback applies the same list', (t) => {
  const adapter = installed(t, [])
  const given = ['message_bot', 'present', 'mcp__github__merge_pull_request', 'mcp__mslearn__microsoft_docs_fetch', 'terminal_open'].map(schema)
  const bridged = adapter.deps.toolsFor({ tools: given }).map(tool => tool.name).sort()
  assert.deepEqual(bridged, ['mcp__mslearn__microsoft_docs_fetch', 'message_bot', 'present'])
})

test('bridge parity: names that look like reads but spend, run or write are refused', () => {
  for (const name of [
    'mcp__composio_vendors__CUSTOM_PAGEOPTIMIZER_PRO_GET_TERMS',
    'mcp__composio_vendors__CUSTOM_PG_ABC_EXECUTE_SQL',
    'mcp__composio_vendors__CUSTOM_PG_ABC_EXPLAIN_QUERY',
    'mcp__composio_vendors__CUSTOM_PG_ABC_LIST_SCHEMAS_EXTRA',
    'mcp__composio_vendors__custom_pg_abc_list_schemas',
    'mcp__composio__COMPOSIO_SEARCH_TOOLS',
    'mcp__deepwiki__devin_session_search',
    'mcp__github__merge_pull_request',
    'mcp__vercel__list_projects',
    'cua_driver_native__get_window_state',
    'terminal_open',
    'web_fetch',
    'mcp__claude-memory-bridge__memory_search',
    undefined,
    42,
  ]) assert.equal(bridgedParityTool(name), false, `${String(name)} stays out`)
  for (const name of ['present', 'mcp__context7__query-docs', 'mcp__composio_vendors__CUSTOM_PG_SIG_LIST_OBJECTS']) {
    assert.equal(bridgedParityTool(name), true, `${name} crosses`)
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
