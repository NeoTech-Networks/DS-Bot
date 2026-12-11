import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'

const MARK = { chief: 'MARK-CHIEF-INSTR', worker: 'MARK-WORKER-INSTR', scout: 'MARK-SCOUT-INSTR', vault: 'MARK-VAULT-INSTR' }

function team(home) {
  return {
    version: 1,
    mainBotIds: ['b1'],
    bots: {
      b1: { id: 'b1', name: 'Chief', role: 'Lead', instructions: MARK.chief, workDir: join(home, 'chief'), createdAt: 1 },
      b2: { id: 'b2', name: 'Worker', role: 'Dev', instructions: MARK.worker, workDir: join(home, 'worker'), createdAt: 2 },
      b3: { id: 'b3', name: 'Scout', role: 'Solo', instructions: MARK.scout, workDir: join(home, 'scout'), createdAt: 3 },
      bp: { id: 'bp', name: 'Vault', role: 'Private', private: true, instructions: MARK.vault, workDir: join(home, 'vault'), createdAt: 3 },
    },
    rooms: { r1: { id: 'r1', name: 'Room', members: ['b1', 'b2'], createdAt: 4 } },
    exchanges: [], exchangeTurns: {}, revision: 1,
  }
}

async function startHost(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsb-api-instr-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(team(home)))
  const ctx = fakeContext()
  ctx.workspaceRegistry = { get: () => undefined, list: () => [] }
  ctx.sessions = { flush: async () => {}, rename: async () => {} }
  const rt = createRuntime(ctx, { home })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  await rt.load()
  const view = await rt.apiEndpoint('api-set', { enabled: true, port: 0, openaiCompat: true })
  return { rt, view }
}

const markerIn = text => Object.values(MARK).some(mark => text.includes(mark))

async function call(view, token, path, init = {}) {
  const res = await fetch(`${view.baseUrl}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
    signal: AbortSignal.timeout(5000),
  })
  const text = await res.text()
  return { status: res.status, text, json: (() => { try { return JSON.parse(text) } catch { return undefined } })() }
}

const mcp = (view, token, id, method, params) => call(view, token, '/mcp', {
  method: 'POST',
  body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
})

test('instructions:read alone returns only id, name and instructions of authorized public Bots', async t => {
  const { rt, view } = await startHost(t)
  const { token } = await rt.apiEndpoint('api-token-create', {
    name: 'Mirror', scopes: ['instructions:read'], confirmHighRisk: true, targetScope: 'all_public',
  })
  const res = await call(view, token, '/v1/instructions')
  assert.equal(res.status, 200)
  assert.deepEqual(res.json, {
    bots: [
      { id: 'b1', name: 'Chief', instructions: MARK.chief },
      { id: 'b2', name: 'Worker', instructions: MARK.worker },
      { id: 'b3', name: 'Scout', instructions: MARK.scout },
    ],
  })
  assert.equal(res.text.includes(MARK.vault), false)
})

test('an instructions:read-only token reads nothing else and writes nothing', async t => {
  const { rt, view } = await startHost(t)
  const { token } = await rt.apiEndpoint('api-token-create', {
    name: 'Mirror', scopes: ['instructions:read'], confirmHighRisk: true, targetScope: 'all_public',
  })
  for (const path of ['/v1/bots', '/v1/bots/b1', '/v1/bots/b1/messages', '/v1/groups', '/v1/groups/r1', '/v1/groups/r1/messages', '/v1/files/abc', '/v1/runs', '/v1/runs/run_x', '/v1/events/stream']) {
    const res = await call(view, token, path)
    assert.equal(res.status, 403, `${path} -> ${res.status} ${res.text.slice(0, 120)}`)
    assert.equal(markerIn(res.text), false, path)
  }
  const scoped = await call(view, token, '/v1/bots')
  assert.equal(scoped.json?.error?.code ?? scoped.json?.code, 'api/scope-required')

  const writes = [
    ['/v1/bots', { method: 'POST', body: JSON.stringify({ name: 'New', instructions: 'x' }) }],
    ['/v1/bots/b1', { method: 'PATCH', body: JSON.stringify({ instructions: 'Overwritten' }) }],
    ['/v1/bots/b1/messages', { method: 'POST', body: JSON.stringify({ text: 'hi' }) }],
    ['/v1/groups/r1/messages', { method: 'POST', body: JSON.stringify({ text: 'hi' }) }],
  ]
  for (const [path, init] of writes) {
    const res = await call(view, token, path, init)
    assert.equal(res.status, 403, `${init.method} ${path} -> ${res.status}`)
  }
  assert.equal(rt.botOf('b1').instructions, MARK.chief)
  assert.equal(Object.keys(rt.state.bots).length, 4)

  const init = await mcp(view, token, 1, 'initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } })
  assert.equal(init.status, 200)
  const tools = await mcp(view, token, 2, 'tools/list')
  assert.deepEqual(tools.json.result.tools, [])
  const resources = await mcp(view, token, 3, 'resources/list')
  assert.deepEqual(resources.json.result.resources, [])
  for (const name of ['dsbot_list_bots', 'dsbot_read_history', 'dsbot_get_run']) {
    const res = await mcp(view, token, 4, 'tools/call', { name, arguments: { bot: 'Chief' } })
    assert.equal(markerIn(res.text), false, name)
    assert.ok(res.json?.error !== undefined || res.json?.result?.isError === true, `${name} was not refused: ${res.text.slice(0, 160)}`)
  }

  const models = await call(view, token, '/compat/openai/v1/models')
  assert.equal(models.status, 403)
  assert.equal(markerIn(models.text), false)
})

test('read alone and team:manage are unchanged: getBot never gains instructions from the new scope', async t => {
  const { rt, view } = await startHost(t)
  const { token: reader } = await rt.apiEndpoint('api-token-create', { name: 'Reader', scopes: ['read'], targetScope: 'all_public' })
  const { token: both } = await rt.apiEndpoint('api-token-create', {
    name: 'Both', scopes: ['read', 'instructions:read'], confirmHighRisk: true, targetScope: 'all_public',
  })
  const { token: manager } = await rt.apiEndpoint('api-token-create', {
    name: 'Manager', scopes: ['team:manage', 'read'], confirmHighRisk: true, targetScope: 'all_public',
  })
  const readOnly = await call(view, reader, '/v1/bots/b1')
  assert.equal(readOnly.status, 200)
  assert.equal('instructions' in readOnly.json, false)
  assert.equal((await call(view, reader, '/v1/instructions')).status, 403)
  const refusal = await call(view, reader, '/v1/instructions')
  assert.match(refusal.text, /instructions:read/)
  const withBoth = await call(view, both, '/v1/bots/b1')
  assert.equal('instructions' in withBoth.json, false)
  const managed = await call(view, manager, '/v1/bots/b1')
  assert.equal(managed.json.instructions, MARK.chief)
  for (const token of [reader, both]) {
    const list = await call(view, token, '/v1/bots')
    assert.equal(markerIn(list.text), false)
  }
})

test('private and selected isolation, and a Bot made private disappears on the next read', async t => {
  const { rt, view } = await startHost(t)
  const { token: selected } = await rt.apiEndpoint('api-token-create', {
    name: 'Selected', scopes: ['instructions:read'], confirmHighRisk: true, targetScope: 'selected', botIds: ['b3'],
  })
  const sel = await call(view, selected, '/v1/instructions')
  assert.deepEqual(sel.json.bots.map(bot => bot.id), ['b3'])
  assert.equal(sel.text.includes(MARK.chief) || sel.text.includes(MARK.worker) || sel.text.includes(MARK.vault), false)

  await assert.rejects(rt.apiEndpoint('api-token-create', {
    name: 'Sneaky', scopes: ['instructions:read'], confirmHighRisk: true, targetScope: 'selected', botIds: ['bp'],
  }), /private Bot requires explicit confirmation/)
  const { token: privateToken } = await rt.apiEndpoint('api-token-create', {
    name: 'Private', scopes: ['instructions:read'], confirmHighRisk: true, targetScope: 'selected', privateBotIds: ['bp'], confirmPrivate: true,
  })
  const priv = await call(view, privateToken, '/v1/instructions')
  assert.deepEqual(priv.json.bots, [{ id: 'bp', name: 'Vault', instructions: MARK.vault }])

  const { token: allPublic } = await rt.apiEndpoint('api-token-create', {
    name: 'Public', scopes: ['instructions:read'], confirmHighRisk: true, targetScope: 'all_public',
  })
  assert.deepEqual((await call(view, allPublic, '/v1/instructions')).json.bots.map(bot => bot.id), ['b1', 'b2', 'b3'])
  await rt.updateBot('b3', { private: true })
  const after = await call(view, allPublic, '/v1/instructions')
  assert.equal(after.status, 200)
  assert.deepEqual(after.json.bots.map(bot => bot.id), ['b1', 'b2'])
  assert.equal(after.text.includes(MARK.scout) || after.text.includes(MARK.vault), false)
  const selAfter = await call(view, selected, '/v1/instructions')
  assert.deepEqual(selAfter.json?.bots ?? [], [])
  assert.equal(selAfter.text.includes(MARK.scout), false)
})

test('creating or widening to instructions:read needs confirmation; misspelled scopes grant nothing', async t => {
  const { rt, view } = await startHost(t)
  await assert.rejects(rt.apiEndpoint('api-token-create', {
    name: 'No confirm', scopes: ['instructions:read'], targetScope: 'all_public',
  }), /instructions:read\) require explicit confirmation/)

  const { meta, token } = await rt.apiEndpoint('api-token-create', { name: 'Reader', scopes: ['read'], targetScope: 'all_public' })
  await assert.rejects(rt.apiEndpoint('api-token-update', { keyId: meta.keyId, scopes: ['read', 'instructions:read'] }), /require explicit confirmation/)
  assert.equal((await call(view, token, '/v1/instructions')).status, 403)
  await rt.apiEndpoint('api-token-update', { keyId: meta.keyId, scopes: ['read', 'instructions:read'], confirmHighRisk: true })
  assert.equal((await call(view, token, '/v1/instructions')).status, 200)

  await assert.rejects(rt.apiEndpoint('api-token-create', {
    name: 'Typo', scopes: ['instruction:read'], targetScope: 'all_public',
  }), /Select at least one scope/)
})

test('the audit records metadata only for /v1/instructions', async t => {
  const { rt, view } = await startHost(t)
  const { token } = await rt.apiEndpoint('api-token-create', {
    name: 'Mirror', scopes: ['instructions:read'], confirmHighRisk: true, targetScope: 'all_public',
  })
  assert.equal((await call(view, token, '/v1/instructions')).status, 200)
  const audit = await rt.apiEndpoint('api-audit', { limit: 50 })
  const entry = audit.entries.find(item => item.path === '/v1/instructions')
  assert.ok(entry, 'no audit entry for /v1/instructions')
  assert.equal(entry.status, 200)
  assert.equal(entry.targetKind, 'team')
  assert.equal(markerIn(JSON.stringify(audit)), false)
})
