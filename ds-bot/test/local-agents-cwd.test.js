// Where a local agent CLI starts. DSH keys a working directory to the live Session
// object and answers its default folder for anything else (dsh-working-directory:
// `stateOf(session) ?? this.defaultDirectory`, initialised from header.cwd). A cold
// Session read from its header must therefore start in the header's folder, not in
// DSH's default, or the CLI loses the project's rules and memory (it ran a Bot's turns
// in the team workspace instead of the Bot's repository).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install } from '../src/host/local-agents/index.js'

const TEAM = 'C:\\team-workspace'
const REPO = 'C:\\repos\\the-bots-repo'
const MOVED = 'C:\\repos\\moved-by-working-directory'

// The DSH working-directory service as it behaves: state for a Session it tracks,
// the default folder for any other object.
function workingDirectory(tracked) {
  return { get: session => tracked.get(session) ?? TEAM }
}

function setup(t, { header, liveSession, tracked = new WeakMap(), sessionFolderOverride } = {}) {
  let adapter
  const wd = workingDirectory(tracked)
  const rt = {
    state: { bots: { b: { model: 'local-claude-code/default' } } },
    ctx: {
      llm: {
        listProviders: () => [],
        registerAdapter(routes, value) { adapter = value; return Object.assign(() => {}, { replace() {} }) },
      },
      effect() {},
      get(name) {
        if (name === 'llm') return this.llm
        if (name === 'agents') return { get: id => (liveSession !== undefined && id === liveSession.id ? { session: liveSession } : undefined) }
        return {}
      },
    },
    readSessionHeader: async () => header,
    sessionFolder: sessionFolderOverride ?? (session => wd.get(session)),
    teamFolder: () => TEAM,
    resolveAgent: async () => { throw new Error('a cold Session must not be loaded to find its folder') },
  }
  install(rt)
  t.after(() => adapter.dispose())
  return adapter
}

test('cold Session: the CLI starts in the folder the Session header records, not DSH\'s default', async t => {
  const adapter = setup(t, { header: { cwd: REPO } })
  assert.equal(await adapter.deps.cwdFor('s1'), REPO)
})

test('live Session: a folder changed with working_directory wins over the header', async t => {
  const liveSession = { id: 's1', header: { cwd: REPO } }
  const tracked = new WeakMap([[liveSession, MOVED]])
  const adapter = setup(t, { header: { cwd: REPO }, liveSession, tracked })
  assert.equal(await adapter.deps.cwdFor('s1'), MOVED)
})

test('cold Session with no recorded folder still falls back to DS Bot\'s choice, then the team folder', async t => {
  const fromDsBot = setup(t, { header: {}, sessionFolderOverride: () => REPO })
  assert.equal(await fromDsBot.deps.cwdFor('s1'), REPO)
  const nothing = setup(t, { header: undefined, sessionFolderOverride: () => undefined })
  assert.equal(await nothing.deps.cwdFor('s1'), TEAM)
})

test('a Session object the caller already holds keeps its existing path', async t => {
  const session = { id: 's2', header: { cwd: REPO } }
  const tracked = new WeakMap([[session, MOVED]])
  const adapter = setup(t, { header: { cwd: REPO }, tracked })
  assert.equal(await adapter.deps.cwdFor('s2', session), MOVED)
})
