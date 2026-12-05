// A local agent CLI must not inherit a database connection string from the host
// environment: a CLI that prints its environment writes whatever it got into its
// transcript and its model context. Tokens and API keys still pass, because CLIs
// sign in with them (see local-agents-env.test.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { cleanEnv, isHostSecretEnv, probeEnv } from '../src/host/local-agents/discover.js'

const FAKE = {
  MEMORY_DB_DSN: 'postgresql://user:fake-password-for-test@db.example.invalid:5432/mem',
  PLAIN_DATABASE_URL: 'postgres://svc:another-fake-pass@host.invalid/db',
  ODBC_DSN: 'local-odbc-name',
  GH_TOKEN: 'fake-gh',
  SERVICE_API_KEY: 'fake-key',
  KEEP_ME_PLAIN: 'visible',
  PUBLIC_SITE_URL: 'https://example.invalid/path',
  USER_ONLY_URL: 'postgres://only-user@host.invalid/db',
  DSNOTE: 'not a dsn name',
  CLAUDE_CONFIG_DIR: 'C:\\profiles\\claude-a',
}

function withEnv(t, vars) {
  const before = {}
  for (const [key, value] of Object.entries(vars)) {
    before[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

test('local agent env: connection strings from the host environment never reach the CLI', (t) => {
  withEnv(t, { ...FAKE, DS_BOT_LOCAL_AGENT_ENV_ALLOW: undefined })
  for (const env of [cleanEnv(), probeEnv()]) {
    for (const name of ['MEMORY_DB_DSN', 'PLAIN_DATABASE_URL', 'ODBC_DSN']) {
      assert.equal(env[name], undefined, `${name} must be dropped`)
    }
    for (const value of Object.values(env)) {
      assert.ok(!String(value).includes('fake-password-for-test'), 'no value carries the DSN password')
      assert.ok(!String(value).includes('another-fake-pass'), 'no value carries a URL password')
    }
    assert.equal(env.GH_TOKEN, 'fake-gh', 'CLI sign-in tokens still pass')
    assert.equal(env.SERVICE_API_KEY, 'fake-key')
    assert.equal(env.KEEP_ME_PLAIN, 'visible')
    assert.equal(env.PUBLIC_SITE_URL, 'https://example.invalid/path', 'a URL without a password stays')
    assert.equal(env.USER_ONLY_URL, 'postgres://only-user@host.invalid/db')
    assert.equal(env.DSNOTE, 'not a dsn name')
    assert.equal(env.CLAUDE_CONFIG_DIR, 'C:\\profiles\\claude-a', 'profile isolation still passes')
  }
})

test('local agent env: names in DS_BOT_LOCAL_AGENT_ENV_ALLOW pass, and the allow list itself does not', (t) => {
  withEnv(t, { ...FAKE, DS_BOT_LOCAL_AGENT_ENV_ALLOW: ' memory_db_dsn , OTHER' })
  const env = cleanEnv()
  assert.equal(env.MEMORY_DB_DSN, FAKE.MEMORY_DB_DSN)
  assert.equal(env.PLAIN_DATABASE_URL, undefined)
  assert.equal(env.DS_BOT_LOCAL_AGENT_ENV_ALLOW, undefined)
})

test('local agent env: values the caller passes on purpose still reach the CLI', (t) => {
  withEnv(t, { ...FAKE, DS_BOT_LOCAL_AGENT_ENV_ALLOW: undefined })
  const env = cleanEnv({ DSBOT_MCP_TOKEN: 'per-session', CLINE_SESSION_BACKEND_MODE: 'local' })
  assert.equal(env.DSBOT_MCP_TOKEN, 'per-session')
  assert.equal(env.CLINE_SESSION_BACKEND_MODE, 'local')
})

test('local agent env: the test is a DSN name or a password inside a URL', () => {
  const none = new Set()
  assert.equal(isHostSecretEnv('CLAUDE_MEMORY_DSN', 'x', none), true)
  assert.equal(isHostSecretEnv('dsn', 'x', none), true)
  assert.equal(isHostSecretEnv('innocent_name', 'mysql://a:b@h/db', none), true)
  assert.equal(isHostSecretEnv('innocent_name', 'mysql://a@h/db', none), false)
  assert.equal(isHostSecretEnv('GITHUB_TOKEN', 'x', none), false)
  assert.equal(isHostSecretEnv('PATH', 'C:\\Windows', none), false)
  assert.equal(isHostSecretEnv('CLAUDE_MEMORY_DSN', 'x', new Set(['CLAUDE_MEMORY_DSN'])), false)
})
