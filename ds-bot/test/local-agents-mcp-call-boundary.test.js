import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LoopbackMcp, META_CALL_TOOL, META_LIST_TOOLS } from '../src/host/local-agents/mcp.js'

// tools/list narrows what the CLI sees, but DSH runs any name visible to the
// Bot's Agent, so the loopback server itself must refuse a direct call to a
// tool it does not list right now.

const tool = name => ({ name, description: `${name} tool`, parameters: { type: 'object', properties: { input: { type: 'string' } } } })

const postCall = async (mcp, name, args) => {
  const response = await fetch(mcp.url, {
    method: 'POST',
    headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, ...(args === undefined ? {} : { arguments: args }) } }),
  })
  assert.equal(response.status, 200)
  const raw = await response.text()
  const final = raw.split(/\r?\n\r?\n/u)
    .map(block => block.split(/\r?\n/u).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n'))
    .filter(Boolean)
    .map(json => JSON.parse(json))
    .find(event => event.id === 7)
  assert.ok(final, 'tools/call returned a JSON-RPC reply over SSE')
  return final.result
}

const withServer = async (listed, options, body) => {
  const calls = []
  const mcp = new LoopbackMcp(() => listed(), async (call) => {
    calls.push(call)
    return { text: `ran:${call.name}` }
  }, options)
  await mcp.listen()
  try {
    await body(mcp, calls)
  } finally {
    mcp.close()
    mcp.server.closeAllConnections()
  }
}

test('a direct call to an unlisted tool is refused and never reaches onCall', async () => {
  await withServer(() => [tool('list_bots')], {}, async (mcp, calls) => {
    const reply = await postCall(mcp, 'pwsh', { command: 'whoami' })
    assert.equal(reply.isError, true)
    assert.equal(reply.content[0].text, 'Tool "pwsh" is not available in this session.')
    assert.equal(calls.length, 0)
  })
})

test('a direct call with no tool name is refused and never reaches onCall', async () => {
  await withServer(() => [tool('list_bots')], {}, async (mcp, calls) => {
    const reply = await postCall(mcp, undefined, {})
    assert.equal(reply.isError, true)
    assert.equal(calls.length, 0)
  })
})

test('a direct call to a listed tool is forwarded with its arguments', async () => {
  await withServer(() => [tool('list_bots')], {}, async (mcp, calls) => {
    const reply = await postCall(mcp, 'list_bots', { input: 'x' })
    assert.equal(reply.isError, false)
    assert.equal(reply.content[0].text, 'ran:list_bots')
    assert.deepEqual(calls.map(call => [call.name, call.arguments]), [['list_bots', { input: 'x' }]])
  })
})

test('the live list decides: a tool added later is callable, a tool removed later is refused', async () => {
  let listed = [tool('list_bots')]
  await withServer(() => listed, {}, async (mcp, calls) => {
    assert.equal((await postCall(mcp, 'group_goal', {})).isError, true)
    listed = [tool('list_bots'), tool('group_goal')]
    assert.equal((await postCall(mcp, 'group_goal', {})).isError, false)
    listed = [tool('group_goal')]
    const removed = await postCall(mcp, 'list_bots', {})
    assert.equal(removed.isError, true)
    assert.equal(removed.content[0].text, 'Tool "list_bots" is not available in this session.')
    assert.deepEqual(calls.map(call => call.name), ['group_goal'])
  })
})

test('without a schema budget the meta tool names are not served and are refused', async () => {
  await withServer(() => [tool('list_bots')], {}, async (mcp, calls) => {
    for (const name of [META_LIST_TOOLS, META_CALL_TOOL]) {
      const reply = await postCall(mcp, name, { name: 'list_bots' })
      assert.equal(reply.isError, true)
      assert.equal(reply.content[0].text, `Tool "${name}" is not available in this session.`)
    }
    assert.equal(calls.length, 0)
  })
})

test('with a schema budget the meta tools keep working and still check the live list', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ ...tool(`deferred_${i}`), description: `deferred_${i} ${'x'.repeat(800)}` }))
  await withServer(() => many, { schemaBudget: 2_000 }, async (mcp, calls) => {
    const catalog = await postCall(mcp, META_LIST_TOOLS, {})
    assert.equal(catalog.isError, false)
    assert.equal(calls.length, 0)
    const delegated = await postCall(mcp, META_CALL_TOOL, { name: 'deferred_3', arguments: { input: 'y' } })
    assert.equal(delegated.isError, false)
    assert.deepEqual(calls.map(call => [call.name, call.arguments]), [['deferred_3', { input: 'y' }]])
    const unlisted = await postCall(mcp, META_CALL_TOOL, { name: 'pwsh', arguments: {} })
    assert.equal(unlisted.isError, true)
    assert.equal(calls.length, 1)
  })
})

test('a live tool that shadows a meta name is a direct call and is forwarded', async () => {
  await withServer(() => [tool(META_LIST_TOOLS)], { schemaBudget: 1 }, async (mcp, calls) => {
    const reply = await postCall(mcp, META_LIST_TOOLS, {})
    assert.equal(reply.isError, false)
    assert.deepEqual(calls.map(call => call.name), [META_LIST_TOOLS])
  })
})
