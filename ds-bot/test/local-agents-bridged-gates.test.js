// Synthetic gate bench for the CLI bridge (coding-memory-safe P4b). A real DSH
// tool runtime holds stub tools in a Bot's scope; a stub approval policy and a
// stub per-app ownership guard stand in for the real ones. The bench proves the
// bridge adds no route around DSH: a call made through the loopback MCP server
// reaches the same tool runtime execute, with the same Agent, as a model call,
// so the same policy and guard decide it with the same answer.
//
// What this does NOT prove: the real approval card, the real cua driver's
// foreground and ownership rules, a terminal's ownership in the user's panel,
// or the agent loop hop itself (stood in for below by calling execute with the
// Agent, which is what the loop does with an adapter tool call). Those stay
// open until the live acceptance run.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as toolExecutorNative from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import { bridgedAgentTool } from '../src/host/local-agents/index.js'
import { LoopbackMcp } from '../src/host/local-agents/mcp.js'
import { output } from '../src/host/tools.js'

const stub = (name, ran) => defineTool({
  name,
  description: `stub ${name}`,
  parameters: { app: { type: 'string' } },
  output,
  execute: async (args) => { ran.push(name); return `${name} ran${args?.app ? ` on ${args.app}` : ''}` },
})

const textOf = result => (Array.isArray(result?.content)
  ? result.content.map(part => part?.text ?? '').join('')
  : String(result?.content ?? ''))

async function bench(t) {
  const inner = new Context()
  await inner.plugin(SystemPrompt)
  await inner.plugin(ToolRuntime)
  await inner.plugin(toolExecutorNative)
  t.after(async () => inner.fiber.dispose())
  const ran = []
  const asked = []
  const approvals = []
  const appOwner = new Map([['Notepad', 'bot-a']])

  // Stub approval policy: every write-capable stub is asked; the queued answer decides.
  inner.on('tools/pre-execute', async (exec, next) => {
    if (!exec.name.startsWith('stub_write')) return next()
    asked.push([exec.agent?.id, exec.name])
    const answer = approvals.shift() ?? 'deny'
    return answer === 'allow' ? next() : { kind: 'deny', reason: 'stub approval: declined' }
  })
  // Stub per-app ownership: a second Bot is refused an app another Bot holds.
  inner.tools.guard((exec) => {
    if (exec.name !== 'stub_cua_click') return undefined
    const owner = appOwner.get(exec.arguments?.app)
    return owner !== undefined && owner !== exec.agent?.id ? 'stub ownership: the app is held by another Bot' : undefined
  })

  const agentOf = async (id) => {
    const agent = { id, session: { id, header: { id }, append() {}, snapshotEvents: () => [] } }
    const scope = createScope(inner, agent)
    t.after(() => scope.dispose())
    await scope.ctx.plugin({ inject: ['tools'], apply(scoped) { agent.ctx = scoped } })
    return agent
  }
  let seq = 0
  const native = async (agent, name, args = {}) => {
    seq += 1
    const batch = await inner.tools.execute({
      agent,
      signal: AbortSignal.timeout(5_000),
      calls: [{ type: 'tool-call', id: `call-${seq}`, name, arguments: JSON.stringify(args) }],
    })
    const { result } = batch.results[0]
    return { isError: result.isError === true, text: textOf(result) }
  }
  const bridgeFor = async (agent, engineKind) => {
    const listed = () => inner.tools.schemas(agent)
      .filter(schema => bridgedAgentTool(schema.name, engineKind))
      .map(schema => ({ name: schema.name, description: schema.description, parameters: schema.parameters }))
    // The adapter emits the call into the Agent's loop; the loop runs it through
    // the tool runtime with that Agent. That hop is stood in for here.
    const mcp = new LoopbackMcp(listed, ({ name, arguments: args }) => native(agent, name, args))
    await mcp.listen()
    t.after(() => { mcp.close(); mcp.server.closeAllConnections() })
    const call = async (name, args = {}) => {
      const response = await fetch(mcp.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } }),
      })
      const final = (await response.text()).split(/\r?\n\r?\n/u)
        .map(block => block.split(/\r?\n/u).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n'))
        .filter(Boolean).map(json => JSON.parse(json)).find(event => event.id === 3)
      return { isError: final.result.isError === true, text: final.result.content[0].text }
    }
    const list = async () => {
      const response = await fetch(mcp.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
      })
      return (await response.json()).result.tools.map(tool => tool.name).sort()
    }
    return { call, list }
  }
  return { inner, ran, asked, approvals, agentOf, native, bridgeFor }
}

test('gate bench: the bridge lists the Agent-scoped tools minus native duplicates', async (t) => {
  const { ran, agentOf, bridgeFor } = await bench(t)
  const botA = await agentOf('bot-a')
  for (const name of ['stub_write_github', 'stub_cua_click', 'computer_handoff', 'terminal_open', 'pwsh', 'Read', 'web_fetch']) {
    botA.ctx.tools.register(stub(name, ran))
  }
  // DSH reserves run_code (it cannot be registered); the bridge refuses it by name too.
  assert.equal(bridgedAgentTool('run_code'), false)
  const bridge = await bridgeFor(botA)
  assert.deepEqual(await bridge.list(), ['computer_handoff', 'stub_cua_click', 'stub_write_github', 'terminal_open'])
  const native = await bridge.call('pwsh', {})
  assert.equal(native.isError, true, 'a native duplicate is not callable through the bridge')
  assert.deepEqual(ran, [])
})

test('gate bench: an approval-gated write is asked and refused the same way through the bridge as from the model', async (t) => {
  const { ran, asked, approvals, agentOf, native, bridgeFor } = await bench(t)
  const botA = await agentOf('bot-a')
  botA.ctx.tools.register(stub('stub_write_github', ran))
  const bridge = await bridgeFor(botA)

  const fromModel = await native(botA, 'stub_write_github', {})
  const fromBridge = await bridge.call('stub_write_github', {})
  assert.equal(fromModel.isError, true)
  assert.deepEqual(fromBridge, fromModel, 'same refusal, same text')
  assert.deepEqual(asked, [['bot-a', 'stub_write_github'], ['bot-a', 'stub_write_github']], 'the policy was asked once per call, for the same Bot')
  assert.deepEqual(ran, [], 'a refused write never ran')

  approvals.push('allow')
  const allowed = await bridge.call('stub_write_github', {})
  assert.deepEqual(allowed, { isError: false, text: 'stub_write_github ran' })
  assert.deepEqual(ran, ['stub_write_github'], 'it runs only after the policy allows it')
})

test('gate bench: per-app ownership refuses a second Bot through the bridge exactly as from the model', async (t) => {
  const { ran, agentOf, native, bridgeFor } = await bench(t)
  const botA = await agentOf('bot-a')
  const botB = await agentOf('bot-b')
  botA.ctx.tools.register(stub('stub_cua_click', ran))
  botB.ctx.tools.register(stub('stub_cua_click', ran))
  const bridgeA = await bridgeFor(botA)
  const bridgeB = await bridgeFor(botB)

  const refusedModel = await native(botB, 'stub_cua_click', { app: 'Notepad' })
  const refusedBridge = await bridgeB.call('stub_cua_click', { app: 'Notepad' })
  assert.equal(refusedModel.isError, true)
  assert.match(refusedModel.text, /held by another Bot/)
  assert.deepEqual(refusedBridge, refusedModel)
  assert.deepEqual(ran, [])

  assert.deepEqual(await bridgeA.call('stub_cua_click', { app: 'Notepad' }), { isError: false, text: 'stub_cua_click ran on Notepad' })
  assert.deepEqual(ran, ['stub_cua_click'], 'the owning Bot still works through the bridge')
})

test('gate bench: computer_handoff stays reachable through the bridge', async (t) => {
  const { ran, agentOf, bridgeFor } = await bench(t)
  const botA = await agentOf('bot-a')
  botA.ctx.tools.register(stub('computer_handoff', ran))
  const bridge = await bridgeFor(botA)
  assert.deepEqual(await bridge.call('computer_handoff', {}), { isError: false, text: 'computer_handoff ran' })
})

test('gate bench: a scope change is honoured at once, both ways', async (t) => {
  const { ran, agentOf, bridgeFor } = await bench(t)
  const botA = await agentOf('bot-a')
  const bridge = await bridgeFor(botA)
  assert.equal((await bridge.call('terminal_open', {})).isError, true, 'not held, not callable')

  const dispose = botA.ctx.tools.register(stub('terminal_open', ran))
  assert.ok((await bridge.list()).includes('terminal_open'))
  assert.deepEqual(await bridge.call('terminal_open', {}), { isError: false, text: 'terminal_open ran' })

  dispose()
  assert.ok(!(await bridge.list()).includes('terminal_open'))
  const removed = await bridge.call('terminal_open', {})
  assert.equal(removed.isError, true)
  assert.equal(removed.text, 'Tool "terminal_open" is not available in this session.')
  assert.deepEqual(ran, ['terminal_open'])
})

// The tools only Claude Code holds natively: any other engine keeps the Agent's own.
const CLAUDE_ONLY_NATIVE = ['Skill', 'mcp__claude-memory-bridge__memory_search', 'web_fetch', 'web_search']

test('gate bench: a non-Claude engine keeps the Agent-scoped web, skill and memory tools, and DSH still decides them', async (t) => {
  const { inner, ran, agentOf, native, bridgeFor } = await bench(t)
  inner.tools.guard(exec => (exec.name === 'web_fetch' && exec.arguments?.app === 'blocked' ? 'stub policy: that address is blocked' : undefined))
  const botA = await agentOf('bot-a')
  for (const name of [...CLAUDE_ONLY_NATIVE, 'pwsh', 'Read']) botA.ctx.tools.register(stub(name, ran))
  for (const kind of ['codex', 'acp']) {
    const bridge = await bridgeFor(botA, kind)
    assert.deepEqual(await bridge.list(), CLAUDE_ONLY_NATIVE, `${kind}: kept`)
    const refusedModel = await native(botA, 'web_fetch', { app: 'blocked' })
    const refusedBridge = await bridge.call('web_fetch', { app: 'blocked' })
    assert.equal(refusedModel.isError, true)
    assert.match(refusedModel.text, /that address is blocked/)
    assert.deepEqual(refusedBridge, refusedModel, `${kind}: same refusal, same text`)
    assert.deepEqual(await bridge.call('Skill', {}), { isError: false, text: 'Skill ran' })
    const shell = await bridge.call('pwsh', {})
    assert.equal(shell.isError, true, `${kind}: shell stays the CLI's own`)
    assert.equal(shell.text, 'Tool "pwsh" is not available in this session.')
  }
  assert.deepEqual(ran, ['Skill', 'Skill'], 'only the allowed calls ran, the blocked fetch never did')
})

test('gate bench: Claude Code keeps its own web, skill and memory tools; the bridge refuses the duplicates', async (t) => {
  const { ran, agentOf, bridgeFor } = await bench(t)
  const botA = await agentOf('bot-a')
  for (const name of [...CLAUDE_ONLY_NATIVE, 'pwsh', 'present']) botA.ctx.tools.register(stub(name, ran))
  for (const kind of ['claude', undefined]) {
    const bridge = await bridgeFor(botA, kind)
    assert.deepEqual(await bridge.list(), ['present'], `${String(kind)}: only the non-native tool crosses`)
    for (const name of [...CLAUDE_ONLY_NATIVE, 'pwsh']) {
      assert.equal((await bridge.call(name, {})).isError, true, `${String(kind)}: ${name} refused`)
    }
  }
  assert.deepEqual(ran, [], 'no refused duplicate ran')
})

test('gate bench: on a non-Claude engine a removed web tool is refused at once', async (t) => {
  const { ran, agentOf, bridgeFor } = await bench(t)
  const botA = await agentOf('bot-a')
  const dispose = botA.ctx.tools.register(stub('web_fetch', ran))
  const bridge = await bridgeFor(botA, 'codex')
  assert.deepEqual(await bridge.call('web_fetch', {}), { isError: false, text: 'web_fetch ran' })
  dispose()
  assert.deepEqual(await bridge.list(), [])
  assert.deepEqual(await bridge.call('web_fetch', {}), { isError: true, text: 'Tool "web_fetch" is not available in this session.' })
  assert.deepEqual(ran, ['web_fetch'])
})

test('gate bench: a native Agent is never offered run_code', async (t) => {
  const { inner, ran, agentOf, bridgeFor } = await bench(t)
  const botA = await agentOf('bot-a')
  botA.ctx.tools.register(stub('present', ran))
  const assembled = await inner.systemPrompt.assemble({ scope: botA })
  assert.ok(!assembled.tools.some(tool => tool.name === 'run_code'), 'a native turn declares no run_code')
  const bridge = await bridgeFor(botA)
  assert.deepEqual(await bridge.list(), ['present'])
  const refused = await bridge.call('run_code', { code: 'return 1', description: 'probe' })
  assert.deepEqual(refused, { isError: true, text: 'Tool "run_code" is not available in this session.' })
  assert.deepEqual(ran, [])
})

test('gate bench: a tool another Bot holds is not bridged to this one', async (t) => {
  const { ran, agentOf, bridgeFor } = await bench(t)
  const botA = await agentOf('bot-a')
  const botB = await agentOf('bot-b')
  botB.ctx.tools.register(stub('stub_write_github', ran))
  const bridgeA = await bridgeFor(botA)
  assert.deepEqual(await bridgeA.list(), [])
  assert.equal((await bridgeA.call('stub_write_github', {})).isError, true)
  assert.deepEqual(ran, [])
})
