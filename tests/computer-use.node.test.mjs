import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { visionConfig } from '../src/computer-use/vision.ts'
import { fileURLToPath } from 'node:url'
import { DesktopTasks } from '../src/computer-use/tasks.ts'
import { windowsEngine } from '../src/computer-use/windows.ts'
import { desktopTool, mountDesktop } from '../lib/computer-use/host.js'

const sample = { pid: 1, rows: [{ id:'b', name:'OK', kind:'Button', action:'invoke' }] }
const click = { op:'invoke', id:'b' }
test('vision errors pause and require a fresh observation on manual resume',async()=>{
  let calls=0
  const tasks=fake(async()=>{ if (++calls===1) throw Error('vision-unavailable'); return sample })
  const p=await tasks.start('s','test')
  assert.equal(p.state,'pause')
  assert.equal(p.result,undefined)
  assert.throws(()=>tasks.propose('s',p.key,p.nonce,click))
  const ready=await tasks.control('s',p.key,p.nonce,'resume')
  assert.equal(ready.state,'ready')
  assert.notEqual(ready.nonce,p.nonce)
  assert.equal(calls,2)
  tasks.dispose()
})
test('conversation requests only suggest a target and never open a desktop', async () => {
  let count=0
  const tasks=fake(async()=>{count++;return sample})
  const tool=desktopTool(tasks)
  const ctx={agent:{id:'abc'},signal:new AbortController().signal}
  assert.match(await tool.execute({op:'request',target:'Test window'},ctx),/Awaiting/)
  assert.equal(tasks.view('abc').requested,'Test window')
  assert.equal(tasks.view('other').state,'idle')
  assert.equal(count,0)
  tasks.dismiss('abc')
  assert.equal(tasks.view('abc').state,'idle')
  await tasks.start('abc','Test window')
  assert.equal(count,1)
  assert.match(await tool.execute({op:'request',target:'Other window'},ctx),/Rejected/)
  assert.deepEqual(tasks.view('abc').events.map(e=>e.step),['observe'])
  tasks.dispose()
})
test('packaged tool cannot approve, cross sessions, or act remotely', async () => {
  const tasks = fake(async () => sample)
  await tasks.start('s','test')
  const tool = desktopTool(tasks)
  const ctx = {agent:{id:'s'},signal:new AbortController().signal}
  const read = {op:'observe'}
  assert.equal(await tool.execute(read,{...ctx,host:{}}),'unavailable')
  assert.equal(await tool.execute(read,{...ctx,agent:{id:'other'}}),'{"state":"busy"}')
  const {key,nonce} = JSON.parse(await tool.execute(read,ctx))
  assert.match(await tool.execute({...click,key,nonce},ctx),/Pending/)
  assert.match(await tool.execute({op:'approve',key,nonce:tasks.view('s').nonce},ctx),/Rejected/)
  assert.equal(tasks.view('s').state,'approval')
  tasks.dispose()
})

test('packaged Windows endpoint rejects remote access and non-JSON requests', {skip:process.platform !== 'win32'}, async () => {
  let endpoint, tool
  const scope = {
    inject: (_,f)=>f(scope),effect:f=>f(),on:()=>{},webServer:{host:'127.0.0.1'},
    connection:{allowsRemoteAuthorities:false,fetch:{register:e=>{endpoint=e}}},
    tools:{register:t=>{tool=t}},
  }
  mountDesktop(scope)
  assert.equal(tool.name,'suite_desktop')
  const request = (type='application/json') => endpoint.fetch(new Request('http://localhost'+endpoint.path,{
    method:'POST',headers:{'Content-Type':type},body:JSON.stringify({command:'view',session:'s'}),
  }))
  assert.equal((await request('text/plain')).status,415)
  assert.deepEqual(await (await request()).json(),{state:'idle'})
  scope.connection.allowsRemoteAuthorities=true
  assert.equal((await request()).status,403)
})
function fake(run) {
  return new DesktopTasks([{name:'test',target:'windows',available:()=>true,create:()=>({run,stop(){}})}])
}
test('session, target and single-use approval are enforced', async () => {
  const log = []
  const tasks = fake(async (_, a) => { log.push(a.op); return sample })
  await assert.rejects(tasks.start('s','test','vm'), /unavailable/)
  const t = await tasks.start('s','test')
  assert.deepEqual(tasks.view('other'), {state:'busy'})
  assert.throws(()=>tasks.propose('other',t.key,t.nonce,click))
  const p = tasks.propose('s',t.key,t.nonce,click)
  assert.deepEqual(log,['observe'])
  await assert.rejects(tasks.control('s',t.key,t.nonce,'approve'))
  const done = await tasks.control('s',t.key,p.nonce,'approve')
  await assert.rejects(tasks.control('s',t.key,p.nonce,'approve'))
  const again = tasks.propose('s',t.key,done.nonce,click)
  await tasks.control('s',t.key,again.nonce,'deny')
  assert.throws(()=>tasks.propose('s',t.key,done.nonce,click))
  assert.deepEqual(log,['observe','invoke'])
})
test('takeover drops requests, stop discards late observations', async () => {
  let release
  let runs = 0
  const tasks = fake(async () => ++runs === 1 ? sample : new Promise(r=>{release=r}))
  const t = await tasks.start('s','test')
  const p = tasks.propose('s',t.key,t.nonce,click)
  const paused = await tasks.control('s',t.key,p.nonce,'takeover')
  await assert.rejects(tasks.control('s',t.key,p.nonce,'approve'))
  const resuming = tasks.control('s',t.key,paused.nonce,'resume')
  await tasks.control('s',t.key,'','stop')
  release(sample)
  assert.equal((await resuming).state,'ended:stopped')
  assert.equal(tasks.view('s').result,undefined)
})

const shell = process.env.DSH_SUITE_PWSH || process.env.ProgramFiles + '/PowerShell/7/pwsh.exe'

test('Windows hotkey message terminates the packaged worker while awaiting input', {
  skip: process.platform !== 'win32' || !process.env.DSH_SUITE_TEST_UI, timeout:15000,
}, async t => {
  const worker = spawn(shell, ['-NoProfile','-NonInteractive','-File',
    fileURLToPath(new URL('../lib/computer-use/windows.ps1',import.meta.url))], {windowsHide:true})
  t.after(()=>worker.kill())
  const [data] = await once(worker.stdout, 'data', {signal:AbortSignal.timeout(6000)})
  const {thread} = JSON.parse(data)
  assert.ok(Number.isSafeInteger(thread) && thread > 0)
  const exit = once(worker,'exit',{signal:AbortSignal.timeout(6000)})
  const sender = spawn(shell,['-NoProfile','-NonInteractive','-Command',`
    Add-Type -Namespace Fixture -Name HotKey -MemberDefinition '
      [System.Runtime.InteropServices.DllImport("user32.dll")]
      public static extern bool PostThreadMessage(uint thread, uint msg, System.UIntPtr id, System.IntPtr key);'
    if (${thread} -notin (Get-Process -Id ${worker.pid}).Threads.Id) { exit 2 }
    if (![Fixture.HotKey]::PostThreadMessage(${thread},0x0312,1,0x7B0003)) { exit 3 }
  `],{windowsHide:true})
  t.after(()=>sender.kill())
  const [[code],[sent]] = await Promise.all([exit,once(sender,'exit')])
  assert.equal(sent,0)
  assert.equal(code,24)
})

test('registered emergency chord stops the task from a different foreground process', {
  skip:process.platform !== 'win32' || !process.env.DSH_SUITE_TEST_CHORD,timeout:20000,
},async t=>{
  const title='DSH-stop-'+randomUUID()
  const form=spawn(shell,['-NoProfile','-NonInteractive','-STA','-Command',`
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -Namespace Test -Name Focus -MemberDefinition '
      [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
      [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);'
    $f=[Windows.Forms.Form]::new()
    $f.Text='${title}'
    $field=[Windows.Forms.TextBox]::new()
    $f.Controls.Add($field)
    $f.Add_Shown({
      $f.Activate()
      [Console]::WriteLine('ready')
    })
    $timer=[Windows.Forms.Timer]::new()
    $timer.Interval=100
    $read=[IO.StreamReader]::new([Console]::OpenStandardInput()).ReadLineAsync()
    $timer.Add_Tick({
      if (!$read.IsCompleted) {return}
      $timer.Stop()
      if ($read.Result -ne 'stop' -or [Test.Focus]::GetForegroundWindow() -ne $f.Handle) {exit 3}
      foreach ($key in 16,17,18,91,92,123) {if ([Test.Focus]::GetAsyncKeyState($key) -lt 0) {exit 4}}
      [Windows.Forms.SendKeys]::SendWait('^%{F12}')
      [Console]::WriteLine('sent')
    })
    $timer.Start()
    [Windows.Forms.Application]::Run($f)
  `],{windowsHide:false})
  const tasks=new DesktopTasks([{name:'Windows UIA',target:'windows',available:()=>true,create:exit=>windowsEngine(exit)}])
  t.after(()=>{form.kill();tasks.dispose()})
  await once(form.stdout,'data',{signal:AbortSignal.timeout(7000)})
  const state=await tasks.start('chord',title)
  assert.equal(state.state,'ready')
  const edit=state.result.rows.find(r=>r.action==='replace')
  const pending=tasks.propose('chord',state.key,state.nonce,{op:'replace',id:edit.id,text:'must not run'})
  const sent=once(form.stdout,'data',{signal:AbortSignal.timeout(4000)})
  form.stdin.end('stop\n')
  await sent
  for(let i=0;i<40 && tasks.view('chord').state==='approval';i++) await new Promise(r=>setTimeout(r,50))
  assert.equal(tasks.view('chord').state,'ended:emergency-stop')
  await assert.rejects(tasks.control('chord',state.key,pending.nonce,'approve'))
})

test('Windows UIA reads and writes only the disposable test windows', {
  skip: process.platform !== 'win32' || !process.env.DSH_SUITE_TEST_UI, timeout:30000,
}, async t => {
  const title = 'DSH-' + randomUUID()
  const openForm = title => spawn(shell,['-NoProfile','-NonInteractive','-STA','-Command',String.raw`
    Add-Type -AssemblyName System.Windows.Forms
    $form = [Windows.Forms.Form]::new()
    $form.Text = '${title}'
    $field = [Windows.Forms.TextBox]::new()
    $form.Controls.Add($field)
    $button = [Windows.Forms.Button]::new()
    $button.Text = 'Verify'
    $button.Top = 60
    $button.Add_Click({ $field.Text = 'clicked' })
    $form.Controls.Add($button)
    $timer = [Windows.Forms.Timer]::new()
    $field.Add_TextChanged({ if ($field.Text -eq 'simulate stale state') { $timer.Start() } })
    $timer.Interval = 1000
    $timer.Add_Tick({
      if ($field.Text -eq 'simulate stale state') {
        $timer.Stop()
        $field.Text = 'changed'
        [Console]::WriteLine('changed')
      }
    })
    $form.Add_Shown({ [Console]::WriteLine('shown') })
    [Windows.Forms.Application]::Run($form)
  `],{ windowsHide:false })
  const form = openForm(title)
  const second = openForm(title+'-second')
  const engine = windowsEngine(()=>{})
  t.after(()=>{engine.stop();form.kill();second.kill()})
  await Promise.all([form, second].map(p=>once(p.stdout,'data',{signal:AbortSignal.timeout(6000)})))
  const before = await engine.run(title,{op:'observe'})
  assert.equal(before.pid,form.pid)
  const conflict = windowsEngine(()=>{})
  t.after(()=>conflict.stop())
  await assert.rejects(conflict.run(title,{op:'observe'}), /hotkey-conflict/)
  const edit = before.rows.find(r=>r.action==='replace')
  assert.ok(edit,JSON.stringify(before))
  const result = await engine.run(title,{op:'replace',id:edit.id,text:'Hello DSH 测试'})
  assert.equal(result.rows.find(r=>r.id===edit.id).value,'Hello DSH 测试')
  const button = result.rows.find(r=>r.name==='Verify')
  await engine.run(title,{op:'invoke',id:button.id})
  const after = await engine.run(title,{op:'observe'})
  assert.equal(after.rows.find(r=>r.id===edit.id).value,'clicked')
  const changed = once(form.stdout,'data',{signal:AbortSignal.timeout(6000)})
  await engine.run(title,{op:'replace',id:edit.id,text:'simulate stale state'})

  await changed
  await assert.rejects(engine.run(title,{op:'invoke',id:button.id}), /target-or-result-unknown/)

  if (process.env.DSH_SUITE_TEST_HOST) {
    const fixture = await import('./desktop-host-fixture.mjs')
    const { endpoint, tool } = await fixture.mountInstalledHost(t)
    return verifyPanel(endpoint, tool, title)
  }
  // Exercise the actual shipped route, with only the Cordis registration surface stubbed.
  let endpoint, tool
  const cleanup = []
  const scope = {
    inject: (_,f)=>f(scope),effect:f=>cleanup.push(f()),on:()=>{},webServer:{host:'::1'},
    connection:{allowsRemoteAuthorities:false,fetch:{register:e=>{endpoint=e}}},
    tools:{register:t=>{tool=t}},
  }
  mountDesktop(scope)
  t.after(()=>cleanup.forEach(f=>f?.()))
  await verifyPanel(endpoint, tool, title)
})

async function verifyPanel(endpoint, tool, title) {
  const panel = async (command, state={}) => {
    const response = await endpoint.fetch(new Request('http://localhost'+endpoint.path,{
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({command, title:title+'\n'+title+'-second', session:'test-session',key:state.key,nonce:state.nonce}),
    }))
    assert.equal(response.status,200)
    return response.json()
  }
  const ctx = {agent:{id:'test-session'},signal:new AbortController().signal}
  assert.match(await tool.execute({op:'request',target:title},ctx),/Awaiting authorization/)
  assert.equal((await panel('view')).state,'requested')
  assert.deepEqual(await panel('progress'),{state:'requested'})
  const started = await panel('start')
  assert.equal(started.state,'ready')
  const {key,nonce,result:observed} = JSON.parse(await tool.execute({op:'observe'},ctx))
  const target = observed.rows.find(r=>r.action==='replace')
  assert.equal(target.value,'changed')
  assert.match(await tool.execute({op:'replace',id:target.id,text:'approved',key,nonce},ctx),/Pending/)
  const pending = await panel('view')
  assert.equal(pending.state,'approval')
  const approved = await panel('approve',pending)
  assert.equal(approved.result.rows.find(r=>r.id===target.id).value,'approved')
  const select = (target, state) => tool.execute({op:'switch',key,nonce:state.nonce,target},ctx)
  assert.match(await select('unapproved',approved),/Rejected/)
  const other = JSON.parse(await select(title+'-second',approved))
  assert.notEqual(other.result.pid,approved.result.pid)
  assert.equal(other.result.rows.find(r=>r.action==='replace').value,'')
  assert.match(await tool.execute({op:'replace',id:target.id,text:'stale',key,nonce:approved.nonce},ctx),/Rejected/)
  const first = JSON.parse(await select(title,other))
  assert.equal(first.result.rows.find(r=>r.id===target.id).value,'approved')
  assert.equal((await panel('stop',first)).state,'ended:stopped')
}
test('vision config restricts plaintext and credential-bearing endpoints', () => {
  const configure = url => visionConfig({DSH_SUITE_VISION_URL:url, DSH_SUITE_VISION_MODEL:'test'})
  for (const url of ['http://example.com','https://key@example.com','https://example.com/?secret=key','file:///test']) {
    assert.equal(configure(url),undefined)
  }
  assert.equal(configure('https://example.com/vision').origin,'https://example.com')
  assert.equal(configure('http://127.0.0.1:1234/chat').model,'test')
})

test('only control-free authorized windows use vision, without returning image data', {
  skip: process.platform !== 'win32' || !process.env.DSH_SUITE_TEST_UI, timeout:30000,
}, async t => {
  const title = 'DSH-' + randomUUID()
  const form = spawn(shell,['-NoProfile','-NonInteractive','-STA','-Command',`
    Add-Type -AssemblyName System.Windows.Forms
    $windows = @()
    foreach ($mode in 'edit','password','drawing') {
      $w = [Windows.Forms.Form]::new()
      $w.FormBorderStyle = 'None'
      $w.Text = '${title}' + $mode
      if ($mode -ne 'drawing') {
        $box = [Windows.Forms.TextBox]::new()
        $box.UseSystemPasswordChar = $mode -eq 'password'
        $w.Controls.Add($box)
      } else { $w.BackColor = [Drawing.Color]::Blue }
      $windows += $w
      $w.Show()
    }
    [Console]::WriteLine('ready')
    [Windows.Forms.Application]::Run()
  `],{windowsHide:false})
  t.after(()=>form.kill())
  await once(form.stdout,'data',{signal:AbortSignal.timeout(6000)})
  const calls = []
  const started = Promise.withResolvers()
  t.mock.method(globalThis,'fetch',async (url, options)=>{
    const body = JSON.parse(options.body)
    calls.push([url,body.model,options.redirect])
    const image = body.messages[0].content[0].image_url.url
    assert.match(image,/^data:image\/png;base64,iVBORw0KGgo/)
    if (calls.length === 2) {
      started.resolve(options.signal)
      return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(Error('aborted'))))
    }
    return Response.json({choices:[{message:{content:'blue'}}]})
  })
  const config = visionConfig({DSH_SUITE_VISION_URL:'http://127.0.0.1:1234/chat',DSH_SUITE_VISION_MODEL:'test'})
  const engine = windowsEngine(()=>{},config)
  t.after(()=>engine.stop())
  const titles = ['edit','password','drawing'].map(mode=>title+mode)
  const inspect = index => engine.run(titles[index],{op:'observe'},titles)
  assert.ok((await inspect(0)).rows.length)
  assert.equal((await inspect(1)).description,undefined)
  assert.deepEqual(calls,[])
  const result = await inspect(2)
  assert.equal(result.description,'blue',JSON.stringify(result))
  assert.deepEqual(calls,[[config.endpoint,'test','error']])
  assert.deepEqual(Object.keys(result).sort(),['description','pid','rows'])
  const pending = inspect(2)
  const signal = await started.promise
  engine.stop()
  assert.ok(signal.aborted)
  await assert.rejects(pending,/stopped/)
})
