import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
  const origin = 'http://127.0.0.1:3080'
  const host = {
    inject(names, setup) { setup(this) },
    effect(callback) { callback() },
    credentials,
    systemPrompt: { context: entry => { context = entry.text } },
    webServer: { host: '127.0.0.1' },
    connection: {
      allowsRemoteAuthorities: false,
      fetch: { register: entry => { route = entry } },
    },
  }
  mountSshProfiles(host)
  assert.equal(route.path, '/api/coding-suite/ssh-profiles')
  assert.deepEqual(route.methods, ['POST'])
  assert.equal(route.requestBody, 'buffered')
  const call = async (data, headers = {}, body = JSON.stringify(data)) => {
    // The authenticated Desktop carrier strips Origin and Sec-Fetch-Site.
    const response = await route.fetch(new Request(origin + route.path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...headers,
      },
      body,
    }))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return { status: response.status, body: await response.json() }
  }
  const fields = {
    name: 'Deploy', mode: 'host', address: 'example.com', user: 'deploy', port: 22,
    path: '/srv/my-service', service: 'my-service', notes: 'Staging',
  }
  assert.equal((await call({ action: 'list' })).status, 200)
  host.connection.allowsRemoteAuthorities = true
  assert.deepEqual(await call({ action: 'list' }), { status: 403, body: { error: 'local-only' } })
  host.connection.allowsRemoteAuthorities = false
  host.webServer.host = '0.0.0.0'
  assert.equal((await call({ action: 'list' })).status, 403)
  host.webServer.host = '127.0.0.1'
  assert.equal((await call({ action: 'list' }, { 'content-type': 'text/plain' })).status, 400)
  assert.deepEqual(await call(null, {}, '{'), { status: 400, body: { error: 'invalid-request' } })
  assert.equal((await call({ action: 'save', fields: { ...fields, address: '-oProxyCommand' } })).status, 400)
  const password = '  test-only-secret  '
  const screenshotFields = { ...fields, name: '1.1.1.1', address: '1.1.1.1', user: 'root', notes: '' }
  const modifyRecord = credentials.modifyRecord
  credentials.modifyRecord = async () => { throw new SyntaxError('Credential storage parse failed') }
  assert.deepEqual(await call({ action: 'save', fields: screenshotFields, password }), {
    status: 500, body: { error: 'storage-error' },
  })
  credentials.modifyRecord = modifyRecord
  const { status: saveStatus, body: { id } } = await call({
    action: 'save', fields: { ...screenshotFields, name: fields.name }, password,
  }, { 'content-type': 'application/json; charset=UTF-8' })
  assert.equal(saveStatus, 200)
  const { body: { id: other } } = await call({
    action: 'save', fields: { ...fields, name: 'QA', mode: 'alias', address: 'qa-box', notes: '' },
  })
  assert.equal((await call({ action: 'reveal', id })).body.password, password)
  const select = (sessionId, id, enabled = true) => call({ action: 'select', sessionId, id, enabled })
  await Promise.all([select('conversation-a', id), select('conversation-a', other), select('conversation-b', other)])
  const text = id => context({ scope: { id } })
  assert.match(text('conversation-a'), /Deploy.*QA/)
  assert.match(text('conversation-b'), /QA/)
  assert.doesNotMatch(text('conversation-b'), /Deploy/)
  assert.doesNotMatch(text('conversation-a'), /test-only-secret/)
  assert.doesNotMatch(text('conversation-a'), /\/srv\/my-service|Working directory/)
  assert.equal(text('conversation-c'), '')
  assert.equal(context({}), '')
  const { body: list } = await call({ action: 'list', sessionId: 'conversation-a' })
  assert.deepEqual(new Set(list.selected), new Set([id, other]))
  assert.equal(list.profiles[0].hasPassword, true)
  assert.doesNotMatch(JSON.stringify(list), /test-only-secret/)
  const filename = join(home, 'coding-suite', 'ssh-profiles.json')
  const saved = await readFile(filename, 'utf8')
  assert.doesNotMatch(saved, /test-only-secret/)
  assert.doesNotMatch(saved, /"path"|"service"/)

  await call({ action: 'save', id, fields: { ...fields, name: 'Renamed' } })
  assert.match(text('conversation-a'), /Renamed/)
  assert.equal((await call({ action: 'reveal', id })).body.password, password)
  const legacy = JSON.parse(await readFile(filename, 'utf8'))
  Object.assign(legacy.profiles[0], { path: '/legacy', service: 'legacy-service' })
  await writeFile(filename, JSON.stringify(legacy))
  mountSshProfiles(host)
  const reloaded = await call({ action: 'list' })
  assert.equal(reloaded.status, 200)
  assert.equal('path' in reloaded.body.profiles[0], false)
  assert.equal('service' in reloaded.body.profiles[0], false)
  assert.match(text('conversation-a'), /Renamed/)
  await select('conversation-a', other, false)
  assert.doesNotMatch(text('conversation-a'), /QA/)

  const beforeFailedSave = await readFile(filename)
  await rm(filename)
  await mkdir(filename)
  assert.equal((await call({ action: 'save', id, fields, password: 'failed-password' })).status, 500)
  assert.equal((await call({ action: 'reveal', id })).body.password, password)
  assert.match(text('conversation-a'), /Renamed/)
  await rm(filename, { recursive: true })
  await writeFile(filename, beforeFailedSave)

  assert.equal((await call({ action: 'save', id, fields, password: 'new-password' })).status, 200)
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
