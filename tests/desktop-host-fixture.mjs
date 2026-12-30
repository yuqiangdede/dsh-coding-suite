// Opt-in Windows integration fixture. Read the installed runtime without starting
// Electron, copying dependencies, or loading the user's DSH profile.
import assert from 'node:assert/strict'
import { openSync, readSync, closeSync } from 'node:fs'
import { registerHooks } from 'node:module'

function installedRuntime() {
  const fd = openSync(process.env.LOCALAPPDATA + '/Programs/DeepSeek Harness/resources/app.asar', 'r')
  function read(offset, size) {
    const bytes = Buffer.alloc(size)
    assert.equal(readSync(fd, bytes, 0, size, offset), size)
    return bytes
  }
  const start = 8 + read(4, 4).readUInt32LE()
  const root = JSON.parse(read(16, read(12, 4).readUInt32LE()))
  function file(path) {
    const entry = path.split('/').reduce((dir, name) => dir.files[name], root)
    return read(start + Number(entry.offset), entry.size).toString()
  }
  const prefix = new URL('./virtual-dsh/', import.meta.url).href
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('@deepseek-ai/')) {
        const [name, ...sub] = specifier.split('/').slice(1)
        const base = 'dsh/node_modules/@deepseek-ai/' + name + '/'
        const pkg = JSON.parse(file(base + 'package.json'))
        const entry = pkg.exports?.[sub.length ? './' + sub.join('/') : '.']
        const path = entry?.import ?? entry?.default ?? entry ?? pkg.main
        assert.equal(typeof path, 'string', specifier)
        return { shortCircuit: true, url: new URL(path, prefix + base).href }
      }
      if (context.parentURL?.startsWith(prefix) && specifier.startsWith('.')) {
        return { shortCircuit: true, url: new URL(specifier, context.parentURL).href }
      }
      return next(specifier, context)
    },
    load(url, context, next) {
      if (!url.startsWith(prefix)) return next(url, context)
      return { shortCircuit: true, format: 'module', source: file(url.slice(prefix.length)) }
    },
  })
  return () => { hooks.deregister(); closeSync(fd) }
}

export async function mountInstalledHost(t) {
  const close = installedRuntime()
  t.after(close)
  const { Context } = await import('@deepseek-ai/cordis')
  const { ToolsService } = await import('@deepseek-ai/dsh-tools')
  const plugin = await import('../lib/index.js')
  const ctx = new Context()
  let endpoint
  ctx.provide('systemPrompt', { tools() {}, context() {}, getSectionOrder() { return 1 } })
  ctx.provide('connection', {
    allowsRemoteAuthorities: false,
    fetch: { register(route) { if (route.path === '/api/coding-suite/desktop') endpoint = route } },
  })
  ctx.provide('webServer', { host: '127.0.0.1' })
  await ctx.plugin(ToolsService)
  const suite = await ctx.plugin(plugin.default, { todoStaleMs: 90000 })
  t.after(async () => {
    try {
      await suite.dispose()
      assert.equal(ctx.tools.getRegistration('suite_desktop'), undefined)
    } finally { await ctx.fiber.dispose() }
  })
  const table = []
  ctx.emit('webserver/index-inject', table)
  assert.ok(table.some(x => x.name === '__DSH_SUITE_WINDOWS_UIA__' && x.value === true))
  const tool = ctx.tools.getRegistration('suite_desktop')
  assert.ok(endpoint && tool)
  return { endpoint, tool }
}
