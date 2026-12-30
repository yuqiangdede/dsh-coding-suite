import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { DesktopMode } from '../lib/computer-use/setup.js'
import { desktopTool } from '../lib/computer-use/host.js'
import { DesktopTasks } from '../lib/computer-use/tasks.js'

const vm='noca://box/vm'
const bound={status:'bound',targets:[vm]}
function location(t) {
  const dir=mkdtempSync(join(tmpdir(),'dsh-mode-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return join(dir,'mode.json')
}
test('NOCA switch persists, serializes setup, and restricts both panel and chat targets',async t=>{
  const file=location(t)
  let calls=0
  const ready=Promise.withResolvers()
  const mode=new DesktopMode(file,step=>{calls++;step('installing-cli');return ready.promise})
  assert.ok(mode.accepts('test'))
  assert.ok(mode.accepts('https://example.com'))
  assert.ok(!mode.accepts(vm))
  assert.ok(!mode.accepts('test\n'+vm))
  assert.equal(calls,0)
  mode.set(true)
  mode.check(true)
  assert.equal(mode.snapshot().status,'installing-cli')
  assert.throws(()=>mode.set(false))
  assert.equal(calls,1)
  assert.ok(!mode.accepts('test') && !mode.accepts(vm))
  ready.resolve(bound)
  await tick()
  assert.ok(mode.accepts(vm))
  assert.ok(mode.accepts(vm+'?web=http://127.0.0.1:18480/'))
  assert.ok(!mode.accepts(vm+'-other'))
  assert.ok(!mode.accepts('test')&&!mode.accepts('https://example.com'))
  const tasks=new DesktopTasks([])
  const tool=desktopTool(tasks,()=>true,mode)
  const ctx={agent:{id:'test'},signal:new AbortController().signal}
  assert.match(await tool.execute({op:'request',target:'test'},ctx),/Rejected/)
  assert.match(await tool.execute({op:'request',target:vm},ctx),/Awaiting/)
  assert.equal(tasks.view('test').state,'requested')
  const restored=new DesktopMode(file,async()=>bound)
  assert.equal(restored.snapshot().vm,true)
  assert.ok(!restored.accepts('test'))
  restored.set(false)
  assert.equal(new DesktopMode(file).snapshot().vm,false)
})
test('setup failure never re-enables local actions, and explicit repair can recover',async t=>{
  let count=0
  const file=location(t)
  const mode=new DesktopMode(file,async()=>{
    if (!count++) throw Error('private error details')
    return bound
  })
  mode.set(true)
  await tick()
  assert.equal(mode.snapshot().status,'install-error')
  assert.ok(!mode.accepts('test')&&!mode.accepts(vm))
  assert.ok(!JSON.stringify(mode.snapshot()).includes('private'))
  mode.check(true)
  await tick()
  assert.ok(mode.accepts(vm))
  writeFileSync(file,'broken')
  const broken=new DesktopMode(file)
  assert.ok(!broken.accepts('test')&&!broken.accepts(vm))
  broken.set(false)
  assert.ok(broken.accepts('test'))
})
