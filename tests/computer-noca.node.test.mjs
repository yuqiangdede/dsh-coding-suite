import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { networkInterfaces } from 'node:os'
import { nocaEngine, runNoca, nocaReadiness } from '../lib/computer-use/noca.js'
import { DesktopTasks } from '../lib/computer-use/tasks.js'

function target(web) {
  const trace = []
  let session, writes = 0, value = 'old', link = 'vm-id', failAfterSend = false, disconnected = false
  const run = async args => {
    trace.push(args)
    if (disconnected) throw Error('disconnected')
    const cmd = args.slice(0,2).join(' ')
    if (cmd === 'sandbox status') return {sandbox:{id:'sandbox-id',interface:'lite',state:'ready',linked_vm:link}}
    if (cmd === 'vm list') return {vms:[{id:'vm-id',kind:'byovm',address:'192.0.2.10'}]}
    if (cmd === 'task session') {
      if (args[2]==='start') session=args.at(-1)
      return {session_id:session,status:args[2]==='terminate'?'interrupted':'running'}
    }
    assert.equal(cmd,'task send')
    const path = args[args.indexOf('--path')+1]
    const body = JSON.parse(args.at(-1))
    if(web){
      assert.equal(args[args.indexOf('--service')+1],'browser')
      return {session_id:session,status_code:200,body:web(path,body)}
    }
    const wrap = data=>({session_id:session,status_code:200,body:{ok:true,data}})
    if (path === '/actions') {
      assert.equal(body.state_id,'observed')
      assert.equal(body.actions.length,1)
      assert.equal(body.actions[0].target.ref,'@e1')
      assert.ok(body.idempotency_key)
      value=body.actions[0].text
      writes++
      if (failAfterSend) throw Error('timeout')
      return wrap({results:[{execution:{status:'dispatched'},cleanup:{status:'completed'}}]})
    }
    assert.equal(path,'/accessibility/snapshot')
    return wrap({state:{retained:true,header:{state_id:'observed',root_id:'root1'},outline:[
      {ref:'@e1',protected:false,role:'text',name:{status:'present',value:'Name'},value:{status:'not_supported'},text:{status:'present',value},actions:['set_text']},
      {ref:'@e2',protected:true,role:'text',name:{status:'present',value:'SECRET'},actions:['set_text']},
    ]}})
  }
  const tasks=new DesktopTasks([
    {name:'NOCA Lite',target:'vm',available:()=>true,create:exit=>nocaEngine(exit,run)},
    {name:'Windows',target:'windows',available:()=>true,create:()=>assert.fail('unexpected local fallback')},
  ])
  return {tasks,trace,writes:()=>writes,disconnect:()=>{disconnected=true},reconnect:()=>{disconnected=false},relink:()=>{link='another'},timeout:()=>{failAfterSend=true},steal:()=>{session='other'}}
}
test('VM browser rejects changed content, keeps images private and releases both sessions',async()=>{
  const url='http://127.0.0.1:18480/'
  const paths=[]
  let markup='[5]<input aria-label=Field autocomplete=off />'
  const f=target((path,body)=>{
    paths.push(path)
    if(path==='/session/initiate') return {session_id:'owned'}
    assert.equal(body.session_id,'owned')
    if(path==='/state/get_current_state') return {screenshot:'PRIVATE',result:{
      url,tabs:[{target_id:'tab',url}],interactive_elements:markup}}
    return {result:'ok'}
  })
  const state=await f.tasks.start('chat','noca://sandbox-id/vm-id?web='+url)
  assert.equal(state.state,'ready')
  assert.ok(!JSON.stringify(state).includes('PRIVATE'))
  const pending=f.tasks.propose('chat',state.key,state.nonce,{op:'replace',id:state.result.rows[0].id,text:'Test'})
  markup='[5]<input aria-label=Other />'
  const final=await f.tasks.control('chat',state.key,pending.nonce,'approve')
  assert.equal(final.state,'ended:vm-result-unknown')
  assert.deepEqual(paths,['/session/initiate','/navigation/go_to_url','/state/get_current_state','/state/get_current_state','/session/cleanup'])
  assert.equal(f.trace.at(-1)[2],'terminate')
})
async function prepare(f) {
  const v=await f.tasks.start('chat','noca://sandbox-id/vm-id')
  assert.equal(v.provider,'NOCA Lite')
  assert.equal(v.state,'ready')
  assert.equal(v.result.rows.length,1)
  assert.ok(!JSON.stringify(v).includes('SECRET'))
  const p=f.tasks.propose('chat',v.key,v.nonce,{op:'replace',id:v.result.rows[0].id,text:'verified'})
  assert.equal(f.writes(),0)
  return command=>f.tasks.control('chat',v.key,p.nonce,command)
}
test('Lite uses retained state and checks identity, then closes its own session',async()=>{
  const f=target()
  const confirm=await prepare(f)
  const v=await confirm('approve')
  assert.equal(v.result.rows[0].value,'verified')
  await assert.rejects(confirm('approve'))
  assert.equal(f.writes(),1)
  assert.equal((await confirm('stop')).state,'ended:stopped')
  assert.equal(f.trace.at(-1)[2],'terminate')
  assert.ok(!JSON.stringify(f.trace).includes('screenshot'))
})
for (const failure of ['disconnect','relink','steal','timeout']) {
  test('Lite fails closed without replay on '+failure,async()=>{
    const f=target()
    const confirm=await prepare(f)
    f[failure]()
    const final=await confirm('approve')
    assert.equal(final.state,failure==='timeout'?'ended:vm-result-unknown':'ended:remote-stop-unknown')
    assert.equal(f.writes(),failure==='timeout'?1:0)
    await assert.rejects(confirm('approve'))
    if(failure!=='timeout') assert.ok(!f.trace.some(args=>args[2]==='terminate'))
    if (failure==='disconnect') {
      await assert.rejects(f.tasks.start('another','noca://sandbox-id/vm-id'),/remote-stop-unknown/)
      assert.throws(()=>f.tasks.request('chat','window'),/remote-stop-unknown/)
      assert.equal(f.tasks.view('chat').key,final.key)
      f.reconnect()
      await assert.rejects(f.tasks.control('wrong-session',final.key,'','reconcile'))
      assert.equal((await confirm('reconcile')).state,'ended:stopped')
      assert.equal(f.trace.filter(args=>args[2]==='terminate').length,1)
      assert.equal(f.writes(),0)
    }
  })
}
test('NOCA CLI reads actual VM inventory',{skip:!process.env.DSH_SUITE_TEST_NOCA},async()=>{
  const inventory=await runNoca(['vm','list'])
  assert.ok(Array.isArray(inventory.vms))
  const result=await nocaReadiness()
  assert.notEqual(result.status,'cli-unavailable')
  if (!inventory.vms.length) assert.deepEqual(result.targets,[])
  console.log('NOCA readiness',result.status)
})
test('live NOCA Lite snapshot and confirmed cleanup',{skip:!process.env.DSH_SUITE_TEST_VM},async t=>{
  const tasks=new DesktopTasks([{name:'NOCA Lite',target:'vm',available:()=>true,create:exit=>nocaEngine(exit)}])
  t.after(()=>tasks.dispose())
  const start=await tasks.start('vmtest',process.env.DSH_SUITE_TEST_VM)
  assert.equal(start.state,'ready')
  assert.ok(start.result.rows.length)
  const stopped=await tasks.control('vmtest',start.key,'','stop')
  assert.equal(stopped.state,'ended:stopped')
})

test('live Lite reconciles cancellation after simulated transport loss without sending input',{
  skip:!process.env.DSH_SUITE_TEST_VM,
},async t=>{
  let offline=false
  const run=async(args,signal)=>{
    if(offline) throw Error('test transport disconnected')
    if(args[1]==='send') assert.equal(args[args.indexOf('--path')+1],'/accessibility/snapshot')
    return runNoca(args,signal)
  }
  const tasks=new DesktopTasks([{name:'NOCA Lite',target:'vm',available:()=>true,create:exit=>nocaEngine(exit,run)}])
  t.after(()=>tasks.dispose())
  const v=await tasks.start('link',process.env.DSH_SUITE_TEST_VM)
  assert.equal(v.state,'ready')
  offline=true
  assert.equal((await tasks.control('link',v.key,'','stop')).state,'ended:remote-stop-unknown')
  offline=false
  assert.equal((await tasks.control('link',v.key,'','reconcile')).state,'ended:stopped')
  const sandbox=process.env.DSH_SUITE_TEST_VM.split('/')[2]
  const status=await runNoca(['task','session','status',sandbox,'--limit','1'])
  assert.equal(status.status,'interrupted')
})

test('readiness exposes only independent Lite bindings and fails closed',async()=>{
  const vm={id:'remote',kind:'byovm',address:'192.0.2.10',username:'private'}
  const box={id:'test',interface:'lite',state:'ready',linked_vm:'remote'}
  const data={
    vm:{vms:[vm,{...vm,id:'local',address:'127.0.0.1'}]},
    sandbox:{sandboxes:[box,{...box,id:'other',interface:'agent'},{...box,linked_vm:'local'}]},
    gateway:{status:'connected'}
  }
  const check=()=>nocaReadiness(async ([key])=>data[key])
  assert.deepEqual(await check(),{status:'bound',targets:['noca://test/remote']})
  for(const status of ['not_configured','disconnected','error']){
    data.gateway.status=status
    assert.deepEqual(await check(),{status:'gateway-unavailable',targets:[]})
  }
  data.vm=null
  assert.deepEqual(await check(),{status:'cli-unavailable',targets:[]})
})

test('local aliases and host interfaces cannot start a Lite session',async()=>{
  const local=Object.values(networkInterfaces()).flat().map(entry=>entry.address)
  for (const address of [...local,'::ffff:127.0.0.1','0:0:0:0:0:0:0:1','127.1','localhost','host.docker.internal','0.0.0.0']) {
    const calls=[]
    const run=async args=>{
      calls.push(args[0])
      if(args[0]==='sandbox') return {sandbox:{id:'box',interface:'lite',state:'ready',linked_vm:'vm'}}
      return {vms:[{id:'vm',kind:'byovm',address}]}
    }
    const engine=nocaEngine(()=>{},run)
    await assert.rejects(engine.run('noca://box/vm',{op:'observe'}))
    assert.deepEqual(calls,['sandbox','vm'])
  }
})

async function watchFocus(t) {
  const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',`
    $ErrorActionPreference='Stop'
    Add-Type -Namespace Fixture -Name Focus -MemberDefinition '
      [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();'
    $first=[Fixture.Focus]::GetForegroundWindow()
    if ($first -eq [IntPtr]::Zero) {exit 2}
    [Console]::WriteLine('ready')
    $reader=[IO.StreamReader]::new([Console]::OpenStandardInput())
    $done=$reader.ReadLineAsync()
    while (!$done.Wait(20)) {
      if ([Fixture.Focus]::GetForegroundWindow() -ne $first) {exit 3}
    }
    if ([Fixture.Focus]::GetForegroundWindow() -ne $first) {exit 3}
  `],{windowsHide:true,stdio:['pipe','pipe','ignore']})
  t.after(()=>{if(child.exitCode===null) child.kill()})
  const exit=once(child,'exit')
  await Promise.race([once(child.stdout,'data'),exit.then(()=>{throw Error('No foreground window')})])
  return async()=>{
    if(child.exitCode===null) child.stdin.end('done\n')
    assert.equal((await exit)[0],0,'Foreground window changed during test')
  }
}

test('foreground monitor starts and stops without focusing its own console',{
  skip:process.platform!=='win32'||!process.env.DSH_SUITE_TEST_UI,
},async t=>{
  const finish=await watchFocus(t)
  await finish()
})

// Opt in separately for a disposable fixture. Never select a control by position.
test('live dedicated VM fixture reads back input and verifies a single submission',{
  skip:!process.env.DSH_SUITE_TEST_VM || !['desktop','web'].includes(process.env.DSH_SUITE_TEST_VM_FIXTURE),
},async t=>{
  const mode=process.env.DSH_SUITE_TEST_VM_FIXTURE
  const finish=await watchFocus(t)
  const tasks=new DesktopTasks([{name:'NOCA Lite',target:'vm',available:()=>true,create:exit=>nocaEngine(exit)}])
  t.after(()=>tasks.dispose())
  const suffix=mode==='web'?'?web=http://127.0.0.1:18480/':''
  let view=await tasks.start('fixture',process.env.DSH_SUITE_TEST_VM+suffix)
  function unique(name,action) {
    assert.equal(view.state,'ready')
    const matches=view.result.rows.filter(row=>row.name===name && row.action===action)
    assert.equal(matches.length,1)
    return matches[0]
  }
  async function approve(action) {
    const pending=tasks.propose('fixture',view.key,view.nonce,action)
    assert.equal(pending.state,'approval')
    const confirm=()=>tasks.control('fixture',pending.key,pending.nonce,'approve')
    view=await confirm()
    await assert.rejects(confirm())
    assert.equal(view.state,'ready')
  }
  const name='DSH fixture '+mode
  const field=unique(name,'replace')
  if(mode==='desktop') assert.equal(field.value,'')
  const text='DSH-'+Date.now()
  await approve({op:'replace',id:field.id,text})
  if(mode==='desktop') assert.equal(unique(name,'replace').value,text)
  if(mode==='web'){
    unique('Entered '+text,undefined)
    await approve({op:'invoke',id:unique('DSH fixture submit','invoke').id})
    unique('Accepted once '+text,undefined)
  }
  assert.equal((await tasks.control('fixture',view.key,'','stop')).state,'ended:stopped')
  await finish()
})
