import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

test('stable layout measurements do not schedule repeated synchronous updates', () => {
  let registration, launcher, cursor = 0, updates = 0, effect, effectDependencies, resize, cleanup, reads = 0
  const frames = new Map()
  let nextFrame = 0
  const state = [], refs = []
  const react = {
    useEffect() {}, useMemo: fn => fn(),
    useLayoutEffect: (fn, dependencies) => { effect = fn; effectDependencies = dependencies },
    useState(initial) {
      const i = cursor++
      if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial
      return [state[i], value => { updates++; state[i] = typeof value === 'function' ? value(state[i]) : value }]
    },
    useRef(initial) { const i = cursor++; return refs[i] ??= { current: initial } },
  }
  const jsx = (type, props) => ({ type, props })
  const sandbox = {
    window: { __ModuleLoader__: { load: value => { registration = value } }, getComputedStyle: () => ({ gap: '5px' }) },
    ResizeObserver: class { constructor(callback) { resize = callback } observe() {} disconnect() {} },
    requestAnimationFrame(callback) { frames.set(++nextFrame, callback); return nextFrame },
    cancelAnimationFrame(id) { frames.delete(id) },
  }
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox)
  registration.factory(name => ({ react, 'react/jsx-runtime': { jsx, jsxs: jsx } })[name] ?? {}).apply({
    effect: fn => fn(), locale: { register() {}, bind: () => key => key }, configForms: { get: () => ({}) },
    slots: { inject: (_, fn) => fn(), register: (options, component) => {
      if (options.name === 'conversation.input.dock' && options.id === 'matt-skill-launcher') launcher = component
    } },
  })
  sandbox.document = { querySelector: () => null }
  let width = 200
  const row = { getBoundingClientRect: () => { reads++; return { width } } }
  let unrelatedReads = 0
  const probes = new Map()
  const unrelatedRows = new Map()
  const unrelatedRowFor = id => {
    if (!unrelatedRows.has(id)) unrelatedRows.set(id, { getBoundingClientRect: () => { unrelatedReads++; return { width } } })
    return unrelatedRows.get(id)
  }
  const notify = () => resize([{ target: row, contentRect: { width } }])
  const visit = node => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node || typeof node !== 'object') return
    if (typeof node.props?.ref === 'function') {
      if ('data-launcher-row' in node.props) node.props.ref(node.props['data-launcher-row'] === 'common' ? row : unrelatedRowFor(node.props['data-launcher-row']))
      if ('data-launcher-measure' in node.props) {
        const count = Array.isArray(node.props.children) ? node.props.children.flat(Infinity).filter(x => x?.props?.['data-launcher-measure-action']).length : 0
        const probe = { querySelectorAll: () => Array.from({ length: count }, () => ({ getBoundingClientRect: () => ({ width: 50 }) })), querySelector: () => ({ getBoundingClientRect: () => ({ width: 40 }) }) }
        probes.set(node.props['data-launcher-measure'], probe)
        node.props.ref(probe)
      }
    }
    visit(node.props?.children)
  }
  const render = () => {
    cursor = 0
    visit(launcher({
      useActionForm: fn => fn({ status: 'ready', value: {} }), useInput: fn => fn({ phase: 'plain', draft: '', attachmentIds: [] }),
      useConversation: fn => fn({ views: new Map() }), useSession: fn => fn({ running: false }), useProjection: () => [],
      inputActions: {}, todoStaleMs: 90000, t: key => key,
    }))
    cleanup?.()
    cleanup = effect()
  }
  render()
  // The 2026-11-02 dock crash (#185) came from this effect running after every
  // commit: with no dependency array it re-measured and re-dispatched until
  // React's nested-update limit. The dependencies are the structural fix.
  assert.ok(effectDependencies?.length > 0, 'the measurement effect must declare dependencies')
  assert.ok(updates > 0, 'initial measurement schedules an update')
  const initial = updates
  for (let i = 0; i < 60; i++) render()
  assert.equal(updates, initial, 'unchanged measurements do not dispatch state updates')
  width = 350
  render()
  assert.ok(updates > initial, 'a changed width still updates the layout')
  const beforeResize = reads
  const beforeUnrelated = unrelatedReads
  for (let i = 0; i < 60; i++) notify()
  assert.equal(reads, beforeResize, 'resize notifications defer DOM reads')
  assert.equal(frames.size, 1, 'resize bursts share one animation frame')
  const pending = [...frames.values()]
  frames.clear()
  pending.forEach(callback => callback())
  assert.equal(reads - beforeResize, 1, 'the queued frame measures the changed row once')
  assert.equal(unrelatedReads, beforeUnrelated, 'the queued frame skips other rows')
  notify()
  assert.equal(frames.size, 0, 'a height-only change does not queue measurement')
  resize([{ target: probes.get('common'), contentRect: { width: 560 } }])
  const probeFrame = [...frames.values()]
  assert.equal(probeFrame.length, 1, 'probe changes queue a measurement even when the row is unchanged')
  frames.clear()
  probeFrame[0]()
  assert.equal(reads - beforeResize, 2, 'the changed probe measures only its own row')
  assert.equal(unrelatedReads, beforeUnrelated)
  width = 500
  notify()
  cleanup()
  assert.equal(frames.size, 0, 'unmount cancels pending measurement')
})

test('draft renders reuse configuration, history and probes until their inputs change', () => {
  let registration, launcher, cursor = 0, parses = 0, historyReads = 0, probeButtons = 0
  const hooks = []
  const react = {
    useEffect() {}, useLayoutEffect() {},
    useMemo(create, dependencies) {
      const i = cursor++
      const previous = hooks[i]
      if (!previous || dependencies.some((value, index) => !Object.is(value, previous.dependencies[index]))) {
        hooks[i] = { dependencies, value: create() }
      }
      return hooks[i].value
    },
    useState(initial) {
      const i = cursor++
      hooks[i] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [hooks[i].value, value => { hooks[i].value = value }]
    },
    useRef(initial) { return hooks[cursor++] ??= { current: initial } },
  }
  const jsx = (type, props) => {
    if ('data-launcher-measure-action' in props) probeButtons++
    return { type, props }
  }
  const sandbox = {
    window: { __ModuleLoader__: { load: value => { registration = value } } },
    document: { querySelector: () => ({}) },
    JSON: { stringify: JSON.stringify, parse(text) { parses++; return JSON.parse(text) } },
  }
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox)
  registration.factory(name => ({ react, 'react/jsx-runtime': { jsx, jsxs: jsx } })[name] ?? {}).apply({
    effect: fn => fn(), locale: { register() {}, bind: () => key => key }, configForms: { get: () => ({}) },
    slots: { inject: (_, fn) => fn(), register: (options, component) => {
      if (options.name === 'conversation.input.dock' && options.id === 'matt-skill-launcher') launcher = component
    } },
  })
  const action = { id: 'custom', label: 'Custom', kind: 'prompt', prompt: 'Do something', enabled: true, order: 1, description: '', example: '' }
  const actions = Array.from({ length: 100 }, (_, index) => ({
    ...action, id: 'custom-' + index, label: 'Custom ' + index, order: index + 1,
  }))
  const layoutJson = JSON.stringify({
    schemaVersion: 1, visibleGroups: { development: true, documents: false, others: false }, commonActionIds: actions.map(item => item.id),
  })
  let actionsJson = JSON.stringify({ schemaVersion: 3, actions })
  const messages = [{ role: 'user', text: action.prompt }, { role: 'assistant', text: 'Done' }]
  const makeChat = () => ({ get messages() { historyReads++; return messages } })
  let chat = makeChat(), locale = 'en'
  const t = key => key === 'defaultLocale' ? locale : key
  const inputSelections = []
  const render = (draft = '') => {
    cursor = 0
    inputSelections.length = 0
    return launcher({
      useActionForm: fn => fn({ status: 'ready', value: { actionsJson, layoutJson } }),
      useInput: fn => {
        const selected = fn({ phase: 'plain', draft, attachmentIds: [] })
        inputSelections.push(selected)
        return selected
      },
      useConversation: fn => fn({ views: new Map([['chat', chat]]) }),
      useSession: fn => fn({ running: false }), useProjection: () => [],
      inputActions: {}, todoStaleMs: 90000, t,
    })
  }
  render()
  assert.ok(parses > 0)
  assert.ok(historyReads > 0)
  assert.equal(probeButtons, actions.length)
  const initialParses = parses, initialReads = historyReads
  const initialProbeButtons = probeButtons
  render('draft')
  const draftSelections = [...inputSelections]
  for (let i = 0; i < 60; i++) render('draft ' + i)
  assert.deepEqual(inputSelections, draftSelections, 'ordinary typing leaves input selections stable')
  assert.equal(parses, initialParses, 'draft changes do not reparse action configuration')
  assert.equal(historyReads, initialReads, 'draft changes do not rescan conversation history')
  assert.equal(probeButtons, initialProbeButtons, 'draft changes do not rebuild measurement buttons')
  chat = makeChat()
  render()
  assert.ok(historyReads > initialReads, 'a new chat snapshot refreshes history')
  assert.equal(parses, initialParses)
  actionsJson = JSON.stringify({ schemaVersion: 3, actions: [{ ...actions[0], label: 'Renamed' }, ...actions.slice(1)] })
  render()
  assert.ok(parses > initialParses, 'configuration changes invalidate cached actions')
  assert.ok(probeButtons > initialProbeButtons, 'configuration changes refresh measurement buttons')
  const beforeLocale = parses
  locale = 'zh'
  render()
  assert.ok(parses > beforeLocale, 'locale changes invalidate localized configuration')
})
