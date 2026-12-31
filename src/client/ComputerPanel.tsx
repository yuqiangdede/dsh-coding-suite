import { nocaRepairPrompt } from './noca-repair-prompt.ts'
import { Component, createElement, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { DesktopTasks } from '../computer-use/tasks.ts'

function NocaRepairHelp({ english }: { english:boolean }) {
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState('')
  useEffect(() => {
    if (result !== 'copied') return
    const timer = setTimeout(() => setResult(''), 2500)
    return () => clearTimeout(timer)
  }, [result])

  async function copyPrompt() {
    setResult('pending')
    try {
      await navigator.clipboard.writeText(nocaRepairPrompt)
      setResult('copied')
    } catch {
      setOpen(true)
      setResult('manual')
    }
  }

  return createElement('div', { style: { marginTop: 6 } },
    createElement('small', null, english
      ? 'Slow startup or connection failure? Give this prompt to an AI assistant with terminal access.'
      : '启动慢或连接失败？可将提示词交给能操作终端的 AI 助手排查。'),
    createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 } },
      createElement('button', { type: 'button', disabled: result === 'pending', onClick: copyPrompt },
        result === 'copied' ? (english ? '✓ Copied' : '✓ 已复制')
          : (english ? 'Copy setup and repair prompt' : '复制安装与修复提示词')),
      createElement('button', { type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open) },
        open ? (english ? 'Hide prompt' : '收起提示词') : (english ? 'View prompt' : '查看提示词'))),
    open && result === 'manual' && createElement('small', { role: 'alert' },
      english ? 'Clipboard unavailable. Select and copy the text below.' : '无法访问剪贴板，请全选下方文字并复制。'),
    open && createElement('textarea', {
      readOnly: true, value: nocaRepairPrompt, rows: 7, spellCheck: false,
      'aria-label': english ? 'NOCA setup and repair prompt' : 'NOCA 安装与修复提示词',
      style: { display: 'block', width: '100%', boxSizing: 'border-box', marginTop: 6, resize: 'vertical' },
    }))
}

type DesktopView = ReturnType<DesktopTasks['view']> & {
  locked?:boolean
  mode?:{vm:boolean,busy:boolean,disabled:boolean,status:string,targets:string[],dockerUser?:string}
}

// Keep the conversation informed without retrieving window contents when collapsed.
export function ComputerProgress({session,english}:{session:string,english:boolean}) {
  const [caption,setCaption] = useState('')
  useEffect(()=>{
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async()=>{
      try {
        const response = await fetch('/api/coding-suite/desktop',{
          method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',
          signal:abort.signal,body:JSON.stringify({session,command:'progress'}),
        })
        if (!response.ok) throw Error()
        const {state,step} = await response.json()
        if (abort.signal.aborted) return
        const labels:Record<string,string> = {
          requested:'等待任务授权', approval:'等待操作确认', running:'执行中', stopping:'正在核对停止状态',
          pause:'已暂停', takeover:'人工接管', observe:'已读取', replace:'已替换文本', invoke:'已调用控件',
          'ended:stopped':'已停止', 'ended:emergency-stop':'已紧急停止',
          'ended:remote-stop-unknown':'远端停止状态未知，请核查',
        }
        const code = state === 'ready' ? step : state
        setCaption(['idle','busy'].includes(state) ? '' : english ? code : labels[code] ?? '请查看任务结果')
      } catch {
        if (!abort.signal.aborted) setCaption(english ? 'Status unavailable' : '状态不可用')
      }
      if (!abort.signal.aborted) timer=setTimeout(poll,2500)
    }
    void poll()
    return ()=>{abort.abort();clearTimeout(timer)}
  },[session,english])
  return caption ? <span data-suite-progress role="status">{caption}</span> : null
}

export function ComputerBoundary({ children, english }: { children: ReactNode, english: boolean }) {
  const Boundary = useMemo(() => class extends Component<{children: ReactNode, fallback: ReactNode}> {
    state = { failed: false }
    static getDerivedStateFromError() { return { failed: true } }
    render() { return this.state.failed ? this.props.fallback : this.props.children }
  }, [])
  return <Boundary fallback={<div role="alert">{english
    ? 'Computer control failed to display. Close and reopen the panel to retry. Task status is unknown.'
    : '电脑操控面板显示异常，请收起后重新打开。当前任务状态未知。'}</div>}>{children}</Boundary>
}

type PanelProps = { session:string, english:boolean, workflow?:string, draft:(text:string)=>void }
export function ComputerPanel({ session, english, workflow, draft }: PanelProps) {
  const [view, setView] = useState<DesktopView>({ state: 'idle' })
  const [input, setTitle] = useState('')
  const mode=view.mode
  const [web, setWeb] = useState('')
  const vm = mode?.vm && !mode.busy && !mode.disabled
    ? mode.targets.length === 1 ? mode.targets[0] : mode.targets.includes(input) ? input : ''
    : ''
  const title = mode?.vm ? vm + (vm && web.trim() ? '?web=' + web.trim() : '') : input
  const target = mode?.vm ? 'NOCA Lite' : /^https?:\/\//i.test(title) ? 'Playwright' : 'Windows UIA'
  const [text, setText] = useState('')
  const [failed, setFailed] = useState(false)
  const [switching,setSwitching] = useState(false)
  const [expected, setExpected] = useState('')
  const [rejected, setRejected] = useState('')
  const revision = useRef(0)
  const viewing = useRef(false)
  const label = (zh: string, en: string) => english ? en : zh
  const active = Boolean(view.key && !view.state.startsWith('ended:'))
  useEffect(() => { setText('') }, [view.key, view.title])
  useEffect(()=>{
    setTitle('')
    setWeb('')
    setText('')
    setExpected('')
    setRejected('')
  },[mode?.vm])
  useEffect(()=>{ setWeb('') },[vm])
  const vision = (globalThis as { __DSH_SUITE_VISION__?: string }).__DSH_SUITE_VISION__
  const status: Record<string, string> = {
    idle:'未授权', ready:'已连接', running:'执行中', busy:'其他对话正在使用', approval:'等待确认',
    requested:'对话请求授权', observe:'读取', replace:'替换文本', invoke:'调用控件',
    pause:'已暂停', takeover:'人工接管', 'ended:stopped':'已停止', 'ended:expired':'授权已过期',
    'ended:denied':'已拒绝并停止', 'ended:hotkey-conflict':'停止快捷键被占用，未执行',
    'ended:emergency-stop':'已紧急停止', 'ended:worker-unavailable':'请检查 PowerShell 7 和脚本执行权限',
    'ended:target-or-result-unknown':'窗口不唯一、状态已变化或结果未知，已停止',
    'ended:timeout-result-unknown':'操作超时，结果未知',
    'vision-unavailable':'视觉服务不可用，已暂停',
    stopping:'正在核对远端停止状态', 'ended:remote-stop-unknown':'无法确认远端停止，请核查 NOCA 会话',
    'ended:vm-unavailable':'无法确认 NOCA Lite 沙箱与独立虚拟机绑定',
    'ended:vm-result-unknown':'虚拟机结果未知，未重试',
    checking:'正在检查 NOCA…', 'cli-unavailable':'未检测到 NOCA CLI，请检查 WSL 和 CLI 路径',
    'gateway-unavailable':'OpenShell 网关未就绪，请检查 Docker 和网关状态',
    'docker-permission':label('当前 WSL 用户没有 Docker 访问权限。','The WSL user cannot access Docker.'),
    'docker-relogin':label('已加入 docker 组。请保存所有 WSL 工作，在 PowerShell 执行 wsl --shutdown 后重新检查。','Already in the docker group. Save all WSL work, run wsl --shutdown in PowerShell, then retry.'),
    'docker-unavailable':label('无法连接 Docker，请检查 WSL 中的 Docker 服务。','Check the Docker service in WSL.'),
    'docker-access-error':label('无法自动修复 Docker 权限，请联系管理员检查用户组和 docker.sock 权限。','Ask an administrator to check group membership and docker.sock permissions.'),
    'vm-missing':'没有已注册的独立虚拟机', 'lite-missing':'没有已绑定虚拟机的 Lite 沙箱',
    bound:'发现已绑定的 Lite 沙箱。连接时会再次核对目标。',
    'installing-runtime':'正在检查并安装 Docker、虚拟化组件和签名验证工具…',
    'installing-cli':'正在校验并安装 NOCA CLI…',
    'starting-gateway':'正在启动网关并检查虚拟机绑定…',
    'wsl-required':'未找到可用的 WSL2 发行版。请先启用 WSL2 并完成 Ubuntu 初始化。',
    'ubuntu-required':'自动安装需要启用 systemd 的 x64 Ubuntu。',
    'checksum-error':'安装包校验失败，已停止安装。',
    'install-error':'安装失败，请检查软件源、网络和磁盘空间后重试。',
    'config-error':'配置损坏，已禁止本机操作。请重新选择模式。',
    'ended:browser-unavailable':'浏览器不可用，请检查 Playwright、Edge 和目标地址',
    'ended:browser-result-unknown':'网页操作结果未知，未重试',
    'ended:browser-disconnected':'浏览器连接已断开', 'ended:navigation-blocked':'已拦截越界导航，任务停止',
    'ended:login-required':'需要登录，已停止', 'ended:dialog-blocked':'出现未授权对话框，已停止',
  }
  async function request(command: string, action?: unknown, target?: string, vm?:boolean) {
    const configuring=command==='mode'||command==='prepare'||command==='grant-docker'
    if (configuring) setSwitching(true)
    if (command === 'view' && viewing.current) return
    if (command === 'view') viewing.current = true
    const ticket = ++revision.current
    try {
      const response = await fetch('/api/coding-suite/desktop', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ session, command:command==='view'?'panel':command, vm, key: view.key, nonce: view.nonce,
          title: command === 'start' ? title : target, action }),
      })
      if (!response.ok) throw Error()
      const next = await response.json()
      if (ticket !== revision.current) return
      setView(previous=>({...next,mode:next.mode??previous.mode,locked:next.locked??previous.locked}))
      if (next.state.startsWith('ended:')) setText('')
      setFailed(false)
    } catch { if (ticket === revision.current) setFailed(true) }
    finally {
      if (command === 'view') viewing.current = false
      if (configuring) setSwitching(false)
    }
  }
  useEffect(() => {
    void request('view')
    const timer = setInterval(() => { void request('view') }, 1500)
    return () => { clearInterval(timer); revision.current++ }
  }, [session])
  const button = (command: string, caption: string) =>
    <button type="button" onClick={() => void request(command)}>{caption}</button>
  const pending = view.pending
  const control = pending && pending.op !== 'observe' && view.result?.rows.find(row => row.id === pending.id)
  const evidence = view.state === 'ready' ? view.result?.rows.flatMap(row => [row.name,row.value]) ?? [] : []
  const matched = expected.trim() && evidence.includes(expected.trim())
  const mismatch = rejected.trim() && evidence.includes(rejected.trim())
  const verdict = matched && !mismatch ? label('通过','Passed') : mismatch && !matched ? label('失败','Failed') : label('无法验证','Unverified')
  const report = [
    [workflow, view.provider, verdict].filter(Boolean).join(' · '),
    label('检查文本','Check text') + ' — ' + expected.trim(),
    label('匹配证据','Matched evidence') + ' — ' + [matched && expected.trim(),mismatch && rejected.trim()].filter(Boolean).join(' / '),
    view.events?.map(item=>english ? item.step : status[item.step] ?? item.step).join(' → '),
  ].join('\n')
  return <section data-suite-computer aria-label={label('电脑操控','Computer control')}>
    <style>{`
      [data-suite-computer]{display:grid;gap:9px;max-height:min(42vh,380px);overflow:auto;overflow-wrap:anywhere;
        padding:0 12px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,GrayText);font-size:13px}
      [data-suite-computer]>*{min-width:0}
      [data-suite-computer] [role=status]:first-of-type{position:sticky;top:0;z-index:1;
        padding:10px 0;background:var(--dsw-specific-input-major,Canvas);border-bottom:1px solid var(--dsw-alias-border-l2,GrayText)}
      [data-suite-computer] button,[data-suite-computer] input,[data-suite-computer] select,[data-suite-computer] textarea{
        max-width:100%;box-sizing:border-box;background:var(--dsw-specific-input-major,Canvas);color:inherit;
        font:inherit;border:1px solid var(--dsw-alias-border-l2,GrayText);border-radius:6px;padding:5px 9px;margin:2px}
      [data-suite-computer] button,[data-suite-computer] summary{cursor:pointer}
      [data-suite-computer] button:hover{background:var(--dsw-alias-interactive-bg-hover,ButtonFace)}
      [data-suite-computer] button:disabled{opacity:.5;cursor:default}
      [data-suite-computer] [data-stop]{color:var(--dsw-alias-state-error-primary,#c13c36);border-color:currentColor}
      [data-suite-computer] small{color:var(--dsw-alias-label-secondary);margin:4px 0}
      [data-suite-computer] [role=alert]{border-left:3px solid #ce891c;padding-left:10px}
    `}</style>
    <div role="status"><strong>{active ? view.provider : target} · {english ? view.state : status[view.state] ?? view.state}</strong> {view.title} {view.result?.pid}
      {active && <> · Ctrl + Alt + F12 <button type="button" data-stop onClick={()=>void request('stop')}>{label('停止','Stop')}</button></>}
    </div>
    {failed && <div role="alert">{label('服务不可用、任务冲突或状态已变化，请刷新。','Unavailable, busy or stale. Refresh the panel.')}</div>}
    {view.state === 'ended:remote-stop-unknown' && view.provider === 'NOCA Lite' &&
      button('reconcile',label('重新核对并结束本次远端会话','Check and terminate this remote session'))}
    {mode && <div style={{padding:'8px 10px',borderRadius:8,background:'var(--dsw-alias-interactive-bg-hover,ButtonFace)'}}>
      <label style={{display:'flex',alignItems:'center',gap:8,cursor:'pointer'}}>
        <input type="checkbox" role="switch" checked={mode.vm}
          disabled={active || view.locked || switching || mode.busy || (!mode.vm && mode.disabled)}
          onChange={event=>void request('mode',undefined,undefined,event.target.checked)} />
        <strong>{label('使用 NOCA 虚拟机','Use NOCA virtual machine')}</strong>
      </label>
      <small style={{display:'block'}}>{mode.disabled ? label('宿主已禁用 NOCA。','NOCA is disabled by the host.') :
        mode.vm ? label('所有对话仅使用虚拟机。连接失败时不会改用本机。','VM only for all chats. No local fallback.') :
        label('所有对话使用本机或本机浏览器。开启后会自动检查并安装缺失的 WSL 内依赖，必要时启动已配置的虚拟机。','Local apps and browser for all chats. Enabling installs missing dependencies in WSL and starts configured VMs if needed.')}</small>
      {mode.vm && !mode.disabled && <>
        <span aria-live="polite">{english && !mode.status.startsWith('docker-') ? mode.status : status[mode.status] ?? mode.status}</span>
        <NocaRepairHelp english={english} />
        {mode.status==='docker-permission' && mode.dockerUser && <div>
          {label('将 WSL 用户','Adding WSL user')} <bdi>{mode.dockerUser}</bdi>
          {label(' 加入 docker 组会长期授予相当于该发行版 root 的权限。仅限可信用户。',' to the docker group grants persistent root-equivalent access in this distribution. Trusted users only.')}
          {!view.locked && !mode.busy && <button type="button" disabled={switching}
            onClick={()=>void request('grant-docker',mode.dockerUser)}>{label('同意加入 docker 组并重试','Approve docker group access and retry')}</button>}
        </div>}
        {!view.locked && !mode.busy && <button type="button" disabled={switching} onClick={()=>void request('prepare')}>{label('重新检查并修复','Check and repair')}</button>}
      </>}
    </div>}
    {mode && !active && view.state !== 'busy' && view.state !== 'ended:remote-stop-unknown' && <>
      {view.requested && (!mode.vm || mode.targets.includes(view.requested)) && <div role="status">
        {label('对话建议的目标','Suggested target')} <bdi>{view.requested}</bdi>
        <button type="button" onClick={()=>setTitle(view.requested!)}>{label('填入目标','Use target')}</button>
        {button('dismiss',label('忽略','Dismiss'))}
      </div>}
      {vision && target !== 'NOCA Lite' && <strong>{label('没有可读控件时，授权窗口截图将自动发送至 ','When controls are unavailable, authorized window images will be sent to ')}{vision}</strong>}
      <span>{label('限非敏感测试窗口。授权 5 分钟，当前对话可读取控件名称与文本，工具结果可能进入对话记录。每次写入或点击均需确认。','Non-sensitive test windows only. Share control names and text with this chat for 5 minutes. Results may be logged. Confirm each change.')}</span>
      {mode.vm ? <>
        {vm && mode.targets.length === 1 && <div>{label('已自动选择','Auto-selected')} <bdi>{vm.slice(7)}</bdi></div>}
        {!mode.busy && !mode.disabled && mode.targets.length > 1 && <label>
          {label('虚拟机','Virtual machine')}
          <select value={vm} onChange={event=>setTitle(event.target.value)}>
            <option value="">{label('请选择虚拟机','Select a VM')}</option>
            {mode.targets.map(id=><option key={id} value={id}>{id.slice(7)}</option>)}
          </select>
        </label>}
        {vm && <details>
          <summary>{label('测试虚拟机内的网页（可选）','Test a VM-local page (optional)')}{web.trim() && ' · '+web.trim()}</summary>
          <label>{label('测试网址','Test URL')}
            <input type="url" placeholder="http://127.0.0.1:18480/" value={web} onChange={event=>setWeb(event.target.value)} />
          </label>
          <small>{label('仅使用可信的本地测试页，浏览器服务会返回页面截图，插件在内存中丢弃。','Use trusted local pages only. Browser screenshots are discarded in memory.')}</small>
        </details>}
      </> : <label>{label('本机目标','Local target')}
        <small style={{display:'block'}}>{label('窗口全名或同源测试网址，每行一个，最多 5 个。','Up to 5 exact window titles or same-origin URLs, one per line.')}</small>
        <textarea rows={3} style={{display:'block',width:'100%'}} value={title} onChange={e => setTitle(e.target.value)} />
      </label>}
      {target === 'Playwright' && <span>{label('使用独立浏览器会话，访问所填测试地址。','Open these test URLs in a fresh browser session.')}</span>}
      {target === 'NOCA Lite' && <span>{label('仅限专用 Lite 沙箱。NOCA 可能记录操作文本，请勿输入秘密。','Dedicated Lite sandbox only. NOCA may log action text. Do not enter secrets.')}</span>}
      <button type="button" disabled={switching || mode.busy || !title.trim() || (mode.vm
        ? mode.disabled || !mode.targets.some(vm=>title===vm || title.startsWith(vm+'?web='))
        : title.split(/\r?\n/).some(line=>/^noca:\/\//i.test(line.trim())))} onClick={() => void request('start')}>{label('授权并连接','Authorize and connect')}</button>
    </>}
    {active && <div>
      {view.result?.documentTitle} {view.result?.url}
      {view.state === 'ready' && button('refresh',label('重新读取','Refresh'))}
      {['ready','approval'].includes(view.state) && <>{button('pause',label('暂停','Pause'))} {button('takeover',label('人工接管','Take over'))}</>}
      {['pause','takeover'].includes(view.state) && button('resume',label('重新读取并继续','Read and resume'))}
    </div>}
    {view.events?.length ? <div aria-live="polite">{view.events.slice(-5).map(item=>english ? item.step : status[item.step] ?? item.step).join(' → ')}</div> : null}
    {view.key && <details>
      <summary>{workflow && workflow + ' · '}{label('运行时验收','Runtime verification')} · {verdict}</summary>
      <p>{label('精确匹配当前控件名称或值。两者同时命中或均未命中时无法验证。','Exact control name or value. Both or neither means unverified.')}</p>
      <input maxLength={240} placeholder={label('成功文本','Success text')} value={expected} onChange={e=>setExpected(e.target.value)} />
      <input maxLength={240} placeholder={label('失败文本','Failure text')} value={rejected} onChange={e=>setRejected(e.target.value)} />
      <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{report}</pre>
      <button type="button" disabled={!expected.trim()} onClick={()=>draft(report)}>{label('将结果插入对话草稿','Insert report in draft')}</button>
    </details>}
    {pending && control && <div role="alert">
      <strong>{label('请核对目标，操作可能修改数据或对外发送。','Check target. May change or send data.')}</strong>
      <pre style={{ whiteSpace:'pre-wrap', overflowWrap:'anywhere' }}>{JSON.stringify({control, pending},null,2)}</pre>
      {button('deny',label('拒绝并停止','Deny and stop'))} {button('approve',label('确认执行一次','Approve once'))}
    </div>}
    {view.state === 'ready' && <>
      {view.titles && view.titles.length > 1 && <label>{label('当前操作窗口','Current window')}
        <select value={view.title} onChange={e => { setText(''); void request('switch', undefined, e.target.value) }}>
          {view.titles.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>}
      {view.result?.description ? <div>{label('视觉识别（仅供参考）','Vision (read only)')} · {view.result.description}</div>
        : !view.result?.rows.length && <span>{label('未找到可读取的标准控件。','No supported controls found.')}</span>}
      <input maxLength={256} placeholder={label('替换文本（非敏感内容）','Replacement text (non-sensitive)')} value={text} onChange={e=>setText(e.target.value)} />
      {view.result?.rows.map(row => <div key={row.id} style={{ overflowWrap:'anywhere' }}>
        {row.kind} · {row.name} {row.value}
        {row.action && <button type="button" onClick={() => void request('propose',{ op:row.action,id:row.id,text })}>
          {row.action === 'invoke' ? label('申请点击','Request click') : label('申请替换','Request replacement')}
        </button>}
      </div>)}
    </>}
  </section>
}
