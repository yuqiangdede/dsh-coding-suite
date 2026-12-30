import { test } from 'node:test'
import { visionConfig } from '../lib/computer-use/vision.js'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { DesktopTasks } from '../lib/computer-use/tasks.js'
import { browserEngine } from '../lib/computer-use/browser.js'

const real = {skip:!process.env.DSH_SUITE_TEST_BROWSER,timeout:60000}
async function fixture(t) {
  const code=String(Math.floor(100000+Math.random()*900000))
  let submissions = 0, external = 0, fixed = false
  const server = createServer(async (req,res) => {
    res.setHeader('Content-Type','text/html; charset=utf-8')
    if (req.url === '/canvas') return res.end('<canvas width=720 height=160></canvas><script>const c=document.querySelector("canvas").getContext("2d"); c.font="bold 72px Arial"; c.fillText("'+code+'",60,110)</script>')
    if (req.url === '/login') { res.writeHead(401);return res.end('login') }
    if (req.url === '/other') return res.end('<h1>Other tab</h1>')
    if (req.url === '/redirect') {
      res.writeHead(302,{Location:'http://localhost:'+server.address().port+'/escaped'})
      return res.end()
    }
    if (req.url === '/escaped') external++
    if (req.url === '/save' || req.url === '/hang') {
      submissions++
      let body = ''
      for await (const chunk of req) body += chunk
      if (req.url === '/hang') return
      return res.end('<h1>'+(fixed && body === 'name=DSH' ? 'Saved' : 'Error')+'</h1>')
    }
    res.end('<form action="'+(req.url === '/slow' ? '/hang':'/save')+'" method=post><input name=name><button>Save</button></form>'+
      '<button onclick="alert(1)">Dialog</button><a href=/redirect>External</a>')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const tasks = new DesktopTasks([{name:'Playwright',target:'browser',available:()=>true,create:exit=>browserEngine(exit)}])
  t.after(()=>{tasks.dispose();server.closeAllConnections();server.close()})
  return {code,tasks, url:'http://127.0.0.1:'+server.address().port, submissions:()=>submissions, external:()=>external, fix:()=>{fixed=true}}
}
async function approve(tasks,view,name,text) {
  const row=view.result.rows.find(r=>r.name===name)
  assert.ok(row,JSON.stringify(view))
  const p=tasks.propose('s',view.key,view.nonce,{op:row.action,id:row.id,text})
  const completed=tasks.control('s',view.key,p.nonce,'approve')
  await assert.rejects(tasks.control('s',view.key,p.nonce,'approve'),/stale|inactive/)
  return completed
}
test('browser regression: isolated tabs, reproduce, repair, retest and single submission',real,async t=>{
  const f=await fixture(t)
  for (const expected of ['Error','Saved']) {
    const first=await f.tasks.start('s',f.url+'/\n'+f.url+'/other')
    assert.equal(first.state,'ready')
    const filled=await approve(f.tasks,first,'name','DSH')
    const other=await f.tasks.control('s',filled.key,filled.nonce,'switch',f.url+'/other')
    assert.equal(other.result.rows[0].name,'Other tab')
    const back=await f.tasks.control('s',other.key,other.nonce,'switch',f.url+'/')
    assert.equal(back.result.rows[0].value,'DSH')
    const result=await approve(f.tasks,back,'Save')
    assert.equal(result.result?.rows[0].name,expected,JSON.stringify(result))
    await f.tasks.control('s',result.key,'','stop')
    f.fix()
  }
  assert.equal(f.submissions(),2)
})
test('browser blocks expired accounts, dialog and cross-origin redirect; never retries timeout',real,async t=>{
  const f=await fixture(t)
  const expired=await f.tasks.start('s',f.url+'/login')
  assert.equal(expired.state,'ended:login-required')
  for (const [label,reason] of [['Dialog','dialog-blocked'],['External','navigation-blocked'],['Save','browser-result-unknown']]) {
    const first=await f.tasks.start('s',f.url+'/slow')
    const result=await approve(f.tasks,first,label)
    assert.equal(result.state,'ended:'+reason)
  }
  assert.equal(f.external(),0)
  assert.equal(f.submissions(),1)
})
test('Windows local OCR reads random digits rendered only in a canvas', {
  skip:process.platform!=='win32'||!process.env.DSH_SUITE_TEST_BROWSER,timeout:30000
},async t=>{
  const f=await fixture(t)
  const vision=visionConfig({DSH_SUITE_VISION_MODEL:'windows-ocr'})
  const tasks=new DesktopTasks([{name:'Playwright',target:'browser',available:()=>true,
    create:exit=>browserEngine(exit,vision)}])
  t.after(()=>tasks.dispose())
  const first=await tasks.start('s',f.url+'/canvas\n'+f.url+'/')
  const digits=first.result.description.replace(/\s/g,'')
  assert.equal(digits,f.code)
  assert.equal(first.result.rows.length,0)
  const form=await tasks.control('s',first.key,first.nonce,'switch',f.url+'/')
  assert.equal(form.result.description,undefined)
  const result=await approve(tasks,form,'name',digits)
  assert.equal(result.result.rows.find(row=>row.name==='name').value,f.code)
  assert.equal(f.submissions(),0)
})
