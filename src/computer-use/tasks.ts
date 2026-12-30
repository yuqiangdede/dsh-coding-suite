import { randomUUID } from 'node:crypto'

export type Action = { op: 'observe' } | { op: 'invoke' | 'replace', id: string, text?: string }
export type Observation = {
  pid?: number, url?: string, documentTitle?: string, description?: string,
  rows: { id: string, name: string, kind: string, action?: string, value?: string, destination?: string }[]
}
export function targetOf(title: string): Provider['target'] {
  if (/^noca:\/\//i.test(title)) return 'vm'
  if (/^https?:\/\//i.test(title)) return 'browser'
  return 'windows'
}
export type Engine = {
  run(title: string, action: Action, titles?: readonly string[]): Promise<Observation>
  stop(): void | Promise<void>
  reconcile?(): Promise<void>
}
export type Provider = {
  name: string
  target: 'windows' | 'browser' | 'vm'
  available(): boolean
  create(exit: (reason: string) => void): Engine
}

type Task = {
  session: string, key: string, title: string, titles: readonly string[], provider: string, engine: Engine,
  state: string, result?: Observation, pending?: Action, nonce?: string, expiry?: NodeJS.Timeout
  closing?: Promise<void>
  events: { step: string, at: string }[]
}

// The panel authorizes tasks and individual mutations. Tools can only propose them.
export class DesktopTasks {
  private current?: Task
  private unresolved?: Task
  private requests = new Map<string,{title:string, until:number}>()
  private providers: Provider[]
  constructor(providers: Provider[]) { this.providers = providers }

  view(session: string) {
    const t = this.unresolved?.session === session ? this.unresolved : this.current
    const request = this.requests.get(session)
    if (request && request.until <= Date.now()) this.requests.delete(session)
    if (this.requests.has(session)) return { state:'requested', requested:this.requests.get(session)?.title }
    if (!t || t.session !== session) return { state: t && !t.state.startsWith('ended:') ? 'busy' : 'idle' }
    const { state, key, title, titles, provider, result, pending, nonce, events } = t
    return { state, key, title, titles, provider, result, pending, nonce, events:events.slice() }
  }

  request(session:string, title:string) {
    if (this.unresolved?.session === session) throw Error('remote-stop-unknown')
    if (!session || typeof title !== 'string' || !title.trim() || title.length > 300 ||
        /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(title) ||
        (this.current && !this.current.state.startsWith('ended:'))) throw Error('unavailable')
    if (this.requests.size >= 32) this.requests.delete(this.requests.keys().next().value!)
    this.requests.set(session,{title,until:Date.now()+300000})
  }

  dismiss(session:string) { this.requests.delete(session) }

  get canConfigure() {
    return !this.unresolved && (!this.current || this.current.state.startsWith('ended:'))
  }

  clearRequests() { this.requests.clear() }

  private record(t:Task, step:string) {
    t.events.push({step,at:new Date().toISOString()})
    if (t.events.length > 30) t.events.shift()
  }

  private end(t: Task, reason: string) {
    if (t.state.startsWith('ended:') || t.state === 'stopping') return t.closing
    t.state = 'ended:' + reason
    t.result = t.pending = t.nonce = undefined
    clearTimeout(t.expiry)
    const stopped = t.engine.stop()
    if (stopped) {
      t.state = 'stopping'
      t.closing = stopped.then(() => {
        t.state = 'ended:' + reason
        this.record(t,reason)
      }, () => {
        if (t.engine.reconcile) this.unresolved = t
        const failure = t.engine.reconcile ? 'remote-stop-unknown' : 'result-unknown'
        t.state = 'ended:' + failure
        this.record(t,failure)
      })
      return t.closing
    }
    this.record(t,reason)
  }

  dispose() { this.requests.clear(); if (this.current) return this.end(this.current, 'stopped') }

  async start(session: string, title: string, target: Provider['target'] = targetOf(title)) {
    if (this.unresolved && (this.unresolved.session === session || target === 'vm')) throw Error('remote-stop-unknown')
    const titles = Object.freeze(title.split(/\r?\n/))
    if (!session || titles.length > 5 || new Set(titles).size !== titles.length ||
      titles.some(name => !name.trim() || name.length > 300 || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name))) throw Error('invalid-target')
    if (this.current && !this.current.state.startsWith('ended:')) throw Error('busy')
    if (titles.some(name => targetOf(name) !== target)) throw Error('unavailable')
    const provider = this.providers.find(p => p.target === target && p.available())
    if (!provider) throw Error('unavailable')
    this.requests.clear()
    const t: Task = { session, key: randomUUID(), title: titles[0], titles, provider: provider.name, state: 'starting', events:[],
      engine: provider.create(reason => this.end(t, reason)) }
    this.current = t
    t.expiry = setTimeout(() => this.end(t, 'expired'), 5 * 60_000)
    t.expiry.unref()
    await this.dispatch(t, { op: 'observe' })
    return this.view(session)
  }

  private async dispatch(t: Task, action: Action) {
    t.state = 'running'
    t.pending = t.nonce = undefined
    try {
      const result = await t.engine.run(t.title, action, t.titles)
      if (this.current !== t || t.state !== 'running') return t.closing
      t.result = result
      this.record(t, action.op)
      t.nonce = randomUUID()
      t.state = 'ready'
    } catch (error) {
      if (error instanceof Error && error.message === 'vision-unavailable' &&
          action.op === 'observe' && this.current === t && t.state === 'running') {
        t.state = 'pause'
        t.result = undefined
        t.nonce = randomUUID()
        this.record(t,'vision-unavailable')
        return
      }
      await this.end(t, 'result-unknown')
    }
  }

  private owned(session: string, key: string) {
    const t = this.current
    if (!t || !session || session !== t.session || t.key !== key || t.state.startsWith('ended:')) throw Error('inactive')
    return t
  }

  propose(session: string, key: string, nonce: string, action: Action) {
    const t = this.owned(session, key)
    if (t.state !== 'ready' || !nonce || nonce !== t.nonce || action.op === 'observe') throw Error('stale')
    const row = t.result?.rows.find(r => r.id === action.id)
    if (!row || row.action !== action.op || !['invoke','replace'].includes(action.op)) throw Error('invalid-control')
    if (action.op === 'replace') {
      if (typeof action.text !== 'string' || action.text.length > 256 || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(action.text)) throw Error('invalid-text')
      t.pending = { op: 'replace', id: row.id, text: action.text }
    } else t.pending = { op: 'invoke', id: row.id }
    t.state = 'approval'
    this.record(t,'approval')
    t.nonce = randomUUID()
    return this.view(session)
  }

  async control(session: string, key: string, nonce: string, command: string, target?: string) {
    if (command === 'reconcile') {
      const task = this.unresolved
      if (!task || task.session !== session || task.key !== key ||
        task.state !== 'ended:remote-stop-unknown' || !task.engine.reconcile) throw Error('inactive')
      task.state = 'stopping'
      task.closing = task.engine.reconcile().then(() => {
        this.unresolved = undefined
        task.state = 'ended:stopped'
        this.record(task,'stopped')
      }, () => { task.state = 'ended:remote-stop-unknown' })
      await task.closing
      return this.view(session)
    }
    const t = this.owned(session, key)
    if (command === 'stop') await this.end(t, 'stopped')
    else if (!nonce || nonce !== t.nonce) throw Error('stale')
    else if (command === 'switch' && t.state === 'ready' && target && t.titles.includes(target)) {
      t.title = target
      t.result = undefined
      await this.dispatch(t, { op: 'observe' })
    }
    else if (command === 'deny' && t.state === 'approval') await this.end(t, 'denied')
    else if (command === 'approve' && t.state === 'approval' && t.pending) await this.dispatch(t, t.pending)
    else if (['pause','takeover'].includes(command) && ['ready','approval'].includes(t.state)) {
      t.pending = undefined
      t.result = undefined
      t.state = command
      this.record(t,command)
      t.nonce = randomUUID()
    } else if ((command === 'resume' && ['pause','takeover'].includes(t.state)) ||
      (command === 'refresh' && t.state === 'ready')) await this.dispatch(t, { op: 'observe' })
    else throw Error('stale')
    return this.view(session)
  }
}
