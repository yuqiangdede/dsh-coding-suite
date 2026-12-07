import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { mountSshProfiles } from '../lib/ssh-host.js'

test('SSH profile host route, conversation context, and credential boundaries', async t => {
  const home = await mkdtemp(join(tmpdir(), 'coding-suite-ssh-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  })
  const secrets = new Map()
  const credentials = {
    describeRecord: async key => ({ configured: secrets.has(key) }),
    readRecord: async key => secrets.get(key),
    modifyRecord: async (key, update) => secrets.set(key, await update(secrets.get(key))),
    deleteRecord: async key => secrets.delete(key),
  }
  let route
  let context
  const server = createServer((request, response) => route.handler(request, response))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const origin = 'http://127.0.0.1:' + server.address().port
  const host = {
    inject(names, setup) { setup(this) },
    effect(callback) { callback() },
    credentials,
    systemPrompt: { context: entry => { context = entry.text } },
    webServer: { register: entry => { route = entry }, getOrigin: () => origin },
  }
  mountSshProfiles(host)
  const call = async (data, headers = {}) => {
    const response = await fetch(origin + '/api/coding-suite/ssh-profiles', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
        origin,
        ...headers,
      },
      body: JSON.stringify(data),
    })
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return { status: response.status, body: await response.json() }
  }
  const fields = {
    name: 'Deploy', mode: 'host', address: 'example.com', user: 'deploy', port: 22,
    path: '/srv/my-service', service: 'my-service', notes: 'Staging',
  }
  assert.equal((await call({ action: 'list' }, { origin: 'https://example.com' })).status, 403)
  assert.equal((await call({ action: 'list' }, { 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await call({ action: 'save', fields: { ...fields, address: '-oProxyCommand' } })).status, 400)
  const { body: { id } } = await call({ action: 'save', fields })
  const { body: { id: other } } = await call({
    action: 'save', fields: { ...fields, name: 'QA', mode: 'alias', address: 'qa-box', notes: '' },
  })
  const password = '  test-only-secret  '
  assert.equal((await call({ action: 'password', id, value: password })).status, 200)
  assert.equal((await call({ action: 'reveal', id })).body.password, password)
  const select = (sessionId, id, enabled = true) => call({ action: 'select', sessionId, id, enabled })
  await Promise.all([select('conversation-a', id), select('conversation-a', other), select('conversation-b', other)])
  const text = id => context({ scope: { id } })
  assert.match(text('conversation-a'), /Deploy.*QA/)
  assert.match(text('conversation-b'), /QA/)
  assert.doesNotMatch(text('conversation-b'), /Deploy/)
  assert.doesNotMatch(text('conversation-a'), /test-only-secret/)
  assert.equal(text('conversation-c'), '')
  assert.equal(context({}), '')
  const { body: list } = await call({ action: 'list', sessionId: 'conversation-a' })
  assert.deepEqual(new Set(list.selected), new Set([id, other]))
  assert.equal(list.profiles[0].hasPassword, true)
  assert.doesNotMatch(JSON.stringify(list), /test-only-secret/)
  const saved = await readFile(join(home, 'coding-suite', 'ssh-profiles.json'), 'utf8')
  assert.doesNotMatch(saved, /test-only-secret/)

  await call({ action: 'save', id, fields: { ...fields, name: 'Renamed' } })
  assert.match(text('conversation-a'), /Renamed/)
  assert.equal((await call({ action: 'reveal', id })).body.password, password)
  mountSshProfiles(host)
  await call({ action: 'list' })
  assert.match(text('conversation-a'), /Renamed/)
  await select('conversation-a', other, false)
  assert.doesNotMatch(text('conversation-a'), /QA/)

  await call({ action: 'password', id, value: 'new-password' })
  assert.equal((await call({ action: 'reveal', id })).body.password, 'new-password')
  await call({ action: 'password', id, value: null })
  assert.equal((await call({ action: 'reveal', id })).body.password, null)
  await call({ action: 'password', id, value: password })
  await call({ action: 'delete', id })
  assert.equal(secrets.size, 0)
  assert.equal(text('conversation-a'), '')
  assert.equal((await call({ action: 'reveal', id })).status, 409)
  assert.match(text('conversation-b'), /QA/)
})
