// Integration with the installed DSH web profile. No pairing with a personal profile.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, cp, writeFile, readFile, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createInterface } from 'node:readline'

test('installed DSH web profile exposes gated browser tasks and draft evidence', {
  skip:process.platform !== 'win32' || !process.env.DSH_SUITE_TEST_WEB, timeout:150000,
},async t=>{
  const {chromium}=await import('playwright-core')
  const runtime=join(process.env.LOCALAPPDATA,'Programs','DeepSeek Harness')
  const exe=join(runtime,'DeepSeek Harness.exe')
  const cli=join(runtime,'resources','app.asar','dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js')
  const workspace=resolve('docs/_work/noca-computer-use/tmp')
  await mkdir(workspace,{recursive:true})
  const home=await mkdtemp(join(workspace,'web-test-'))
  await writeFile(join(home,'.gitignore'), '*\n')
  const env={...process.env,DSH_HOME:home,ELECTRON_RUN_AS_NODE:'1',DSH_SUITE_VISION_MODEL:'windows-ocr'}
  delete env.DSH_SUITE_VISION_KEY
  delete env.DSH_SUITE_VISION_URL
  const start=args=>spawn(exe,['--expose-internals',cli,'--profile','web',...args],{env,windowsHide:true})
  const init=start(['--dump-default-config'])
  init.stdout.resume()
  init.stderr.resume()
  assert.equal((await once(init,'exit'))[0],0)
  const profile=join(home,'profiles','web')
  const pkg=join(profile,'node_modules','dsh-coding-suite')
  await mkdir(pkg,{recursive:true})
  for (const path of ['package.json','cordis.patch.yml','assets','lib']) await cp(path,join(pkg,path),{recursive:true})
  const manifest=JSON.parse(await readFile(join(profile,'package.json'),'utf8'))
  manifest.dependencies={'dsh-coding-suite':JSON.parse(await readFile('package.json','utf8')).version}
  await writeFile(join(profile,'package.json'),JSON.stringify(manifest))
  const host=start(['--patch',resolve('cordis.patch.yml'),'--host','127.0.0.1','--port','0','--no-open'])
  t.after(()=>host.kill())
  const ready=Promise.withResolvers()
  for (const input of [host.stdout,host.stderr]) {
    createInterface({input}).on('line',line=>{
      if (line.includes('disabling profile plugin row "coding-suite"')) ready.reject(Error('incompatible plugin'))
      if (line.startsWith('dsh web: http://127.0.0.1:')) ready.resolve(line.slice(9).trim())
    })
  }
  host.once('exit',()=>ready.reject(Error('DSH exited before startup')))
  const link=await ready.promise
  const browser=await chromium.launch(process.env.DSH_SUITE_BROWSER_PATH?
    {executablePath:process.env.DSH_SUITE_BROWSER_PATH}:{channel:'msedge'})
  t.after(()=>browser.close())
  let submissions=0
  const server=createServer((req,res)=>{
    res.setHeader('Content-Type','text/html')
    if(req.url==='/verify?name=DSH') { submissions++; res.end('<h1>Accepted</h1>') }
    else res.end('<form action=/verify><input name=name><button>Submit</button></form>')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const page=await browser.newPage()
  page.setDefaultTimeout(15000)
  await page.goto(link).catch(()=>{throw Error('Could not load isolated host')})
  const panel=page.locator('[data-suite-computer]')
  const button=name=>page.getByRole('button',{name,exact:true}).first()
  const open=button('电脑操控')
  await open.waitFor()
  await delay(500)
  const preview=page.locator('[role=presentation]').getByText('继续',{exact:true}).last()
  if (await preview.isVisible()) await preview.click()
  const close=page.locator('[role=presentation] button[aria-label="关闭"]').last()
  await page.addLocatorHandler(close, async()=>close.click())
  await open.click()
  const mode=panel.getByRole('switch',{name:'使用 NOCA 虚拟机'})
  await mode.waitFor()
  assert.equal(await mode.isChecked(),false)
  if (process.env.DSH_SUITE_TEST_NOCA) {
    await mode.click()
    await panel.getByText(/发现已绑定的 Lite 沙箱/).waitFor({timeout:45000})
    assert.match(await panel.locator('textarea').inputValue(),/^noca:\/\//)
    await open.click()
    await open.click()
    await mode.waitFor()
    assert.equal(await mode.isChecked(),true)
    if (process.env.DSH_SUITE_TEST_VM) {
      assert.equal(await panel.locator('textarea').inputValue(),process.env.DSH_SUITE_TEST_VM)
      await button('授权并连接').click()
      await panel.getByText(/NOCA Lite · 已连接/).waitFor({timeout:60000})
      assert.ok(await mode.isDisabled())
      await button('停止').click()
      await panel.getByText(/已停止/).first().waitFor({timeout:45000})
    }
    await panel.locator('textarea').fill('http://127.0.0.1:'+server.address().port)
    assert.ok(await button('授权并连接').isDisabled())
    await mode.click()
    await panel.getByText(/所有对话使用本机/).waitFor()
    assert.equal(await panel.locator('textarea').inputValue(),'')
  }
  await panel.locator('textarea').fill('http://127.0.0.1:'+server.address().port)
  await button('授权并连接').click()
  await panel.locator('input[maxlength="256"]').fill('DSH')
  assert.equal(await mode.isDisabled(),true)
  await button('申请替换').click()
  await open.click()
  await page.locator('[data-suite-progress]').filter({hasText:'等待操作确认'}).waitFor()
  await open.click()
  await button('确认执行一次').click()
  await button('申请点击').click()
  assert.equal(submissions,0)
  await button('确认执行一次').click()
  await panel.getByText(/H1 · Accepted/).waitFor()
  assert.equal(submissions,1)
  await panel.locator('summary').click()
  assert.match(await panel.locator('summary').innerText(),/无法验证/)
  await panel.getByPlaceholder('失败文本').fill('Accepted')
  assert.match(await panel.locator('summary').innerText(),/失败/)
  await panel.getByPlaceholder('失败文本').fill('Error')
  await panel.getByPlaceholder('成功文本').fill('Accepted')
  assert.match(await panel.locator('summary').innerText(),/通过/)
  await button('将结果插入对话草稿').click()
  await button('停止').click()
  await panel.getByText(/已停止/).first().waitFor()
  await open.click()
  await page.locator('[data-suite-progress]').filter({hasText:'已停止'}).waitFor()
  const draft=await page.locator('textarea,[contenteditable=true]').evaluateAll(nodes=>nodes.map(n=>n.value||n.innerText).join(' '))
  assert.match(draft,/Accepted/)
})
