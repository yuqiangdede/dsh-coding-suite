/** Smoke-test the shipped DSH browser factory and the interactive group controls. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const jsx = (type, props, key) => ({ type, props: props ?? {}, key })
const reactJsx = { jsx, jsxs: jsx, Fragment: Symbol.for('react.fragment') }
let cursor = 0
const state = []
const react = {
  Component: class { constructor(props) { this.props = props } },
  createElement: (type, props, ...children) => jsx(type, { ...props, children }),
  useState: initial => {
    const index = cursor++
    if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial
    return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value }]
  },
  useRef: initial => ({ current: initial }),
  useMemo: fn => fn(),
  useEffect: () => {},
  useLayoutEffect: () => {},
  useCallback: fn => fn,
}
const registered = []
globalThis.window = { __ModuleLoader__: { load: entry => registered.push(entry) } }
globalThis.__DSH_SUITE_WINDOWS_UIA__ = true
await import(new URL('../lib/client.js', import.meta.url).href)
assert.equal(registered.length, 1)
const mod = registered[0].factory(name => {
  if (name === 'react') return react
  if (name === 'react/jsx-runtime') return reactJsx
  return {}
})
const mounts = []
const mutations = []
let inserted = ''
const form = {
  status: 'ready', writable: true, revision: 7,
  value: {},
  mutate: async (...args) => {
    mutations.push(args)
    for (const operation of args[0]) form.value[operation.path[0]] = operation.value
    return true
  },
}
const ctx = {
  effect: create => { create() },
  on: () => () => {},
  locale: { register: () => {}, bind: () => key => key },
  configForms: { get: () => form },
  sessions: { list: { getSnapshot: () => ({ byId: { 'test-session': { cwd: 'C:/project' } } }) }, binding: () => ({ session: { getSnapshot: () => ({ openState: 'open' }), projections: { faceOf: () => ({ getSnapshot: () => null }) } } }) },
  remote: { $on: () => () => {}, skills: {} },
  slots: { inject: (_slot, register) => { register() }, register: (options, component) => { mounts.push({ options, component }); return { dispose() {} } } },
}
mod.apply(ctx)
const mount = mounts.find(x => x.options.name === 'conversation.input.dock')
assert(mount)
const injected = mount.options.inject('test-session')
let messages = []
const render = () => { cursor = 0; return mount.component({
  ...injected,
  t: key => key,
  useActionForm: selector => selector(form),
  useInput: selector => selector({ phase: 'plain', draft: '', attachmentIds: [] }),
  useSession: selector => selector({ running: false }),
  useConversation: selector => selector({ views: new Map([['chat', { messages }]]) }),
  useProjection: () => [],
  useWorkflow: selector => selector({ item: null }),
  inputActions: {
    captureInsertion: () => ({ start: 0, end: 0 }),
    insertText: (text) => { inserted = text; return true },
    persistDraft: () => {},
  },
}) }
const tree = render()
const nodes = []
function visit(value) {
  if (Array.isArray(value)) return value.forEach(visit)
  if (!value || typeof value !== 'object') return
  if ('type' in value && 'props' in value) {
    nodes.push(value)
    visit(value.props.children)
  }
}
visit(tree)
const buttons = nodes.filter(x => x.type === 'button')
const initialize = buttons.find(x => x.props['data-setup-action'] === 'initialize')
assert(initialize, 'initialization must stay in the group toggle row')
assert.equal(initialize.props.children, 'setupLabel')
const toggles = buttons.filter(x => typeof x.props['aria-pressed'] === 'boolean'
  && ['groupCommon', 'groupRequirementsAnalysis', 'groupDevelopment', 'groupDocuments', 'groupOthers'].includes([x.props.children].flat().filter(value => typeof value === 'string').join('')))
assert.equal(buttons.some(x => x.props.children === 'manualMode'
  || x.props.children === 'autoMode' || x.props.children === 'autoPrepare'), false, 'the withdrawn mode controls must not render')
assert.deepEqual(toggles.map(x => [x.props.children].flat().filter(value => typeof value === 'string').join('')), ['groupCommon', 'groupRequirementsAnalysis', 'groupDevelopment', 'groupDocuments', 'groupOthers'])
assert.deepEqual(toggles.map(x => x.props['aria-pressed']), [true, true, true, false, false])
assert.equal(buttons.filter(x => x.props.children === '编码').length, 2)
assert.equal(buttons.filter(x => x.props.children === '开发').length, 0)
assert.equal(buttons.filter(x => x.props.children === 'Bug排查').length, 2, 'diagnosis appears in common and development')
assert.equal(buttons.filter(x => x.props.children === '需求讨论').length, 2)
assert.equal(buttons.filter(x => x.props.children === '修复').length, 2, 'repair appears in common and development')
assert.equal(buttons.filter(x => x.props.children === '继续').length, 0, 'ninth Common action starts collapsed')
const desktop = buttons.find(x => x.props.children === '电脑操控')
assert.equal(desktop.props['aria-expanded'], false)
desktop.props.onClick()
nodes.length = 0
visit(render())
const panel = nodes.find(x => x.type?.name === 'ComputerPanel' && x.props.session)
assert.ok(panel)
const boundary = nodes.find(x => x.type?.name === 'ComputerBoundary')
const wrapper = boundary.type(boundary.props)
const instance = new wrapper.type(wrapper.props)
assert.equal(instance.render(), panel)
instance.state = wrapper.type.getDerivedStateFromError(new Error('panel render failed'))
assert.equal(instance.render().props.role, 'alert')
assert.match(instance.render().props.children, /重新打开/)
// Render nested components with independent hook slots, as in the desktop VM profile.
const savedCursor = cursor
const panelSlot = state.length
cursor = panelSlot
state.push({ state: 'idle', mode: { vm: true, status: 'checking', busy: true, targets: [] } })
visit(panel.type(panel.props))
const help = nodes.find(x => x.type?.name === 'NocaRepairHelp')
assert.ok(help)
const helpSlot = cursor
visit(help.type(help.props))
nodes.find(x => x.type === 'button' && String(x.props.children).includes('查看提示词')).props.onClick()
cursor = helpSlot
visit(help.type(help.props))
const preview = nodes.find(x => x.type === 'textarea' && x.props.readOnly)
const promptSource = readFileSync(new URL('../src/client/noca-repair-prompt.ts', import.meta.url), 'utf8')
assert.equal(preview.props.value, promptSource.split('`')[1].replace(/\r\n/g, '\n'))
state.length = panelSlot
cursor = savedCursor
desktop.props.onClick()
const overflow = buttons.filter(x => x !== desktop && x.props['aria-expanded'] === false)
assert.equal(overflow.length, 3, 'Common, Requirements Analysis and Development offer independent More controls')
for (const button of overflow) button.props.onClick()
nodes.length = 0
visit(render())
assert.equal(nodes.filter(x => x.type === 'button' && x.props.children === '继续').length, 1)
toggles[3].props.onClick()
await Promise.resolve()
nodes.length = 0
visit(render())
let supplement = nodes.find(x => x.type === 'button' && x.props.children === '补充文档')
assert(supplement, 'Supplement Docs button missing')
injected.checkProjectSetup = async () => ({ ready: false, missing: ['缺少知识索引'] })
nodes.length = 0
visit(render())
supplement = nodes.find(x => x.type === 'button' && x.props.children === '补充文档')
supplement.props.onClick()
await new Promise(resolve => setImmediate(resolve))
assert(inserted.includes('来源：本会话'), 'supplement draft remains available for uninitialized workspaces')
assert(!inserted.includes('执行上述任务前，先检查并补全'), 'supplement action must not inject setup instructions')
inserted = ''
injected.checkProjectSetup = async () => ({ ready: true, missing: [] })
nodes.length = 0
visit(render())
supplement = nodes.find(x => x.type === 'button' && x.props.children === '补充文档')
assert(supplement)
supplement.props.onClick()
await Promise.resolve()
await Promise.resolve()
assert(inserted.includes('来源：本会话'), 'supplement draft must default to this session')
assert(inserted.includes('时间段'), 'supplement draft must offer a time range')
assert(inserted.includes('版本'), 'supplement draft must offer a version baseline')
assert(inserted.includes('接收补充来源'), 'supplement draft must include receiving instructions')
assert.equal(mutations.length, 1)
const [operations, revision] = mutations[0]
assert.equal(revision, 7)
assert.deepEqual(operations[0].path, ['layoutJson'])
assert.equal(JSON.parse(operations[0].value).visibleGroups.documents, true)
inserted=''
const repair=nodes.find(x=>x.type==='button' && x.props.children==='修复')
assert.ok(repair)
repair.props.onClick()
await new Promise(resolve=>setImmediate(resolve))
assert.ok(inserted.includes('只修复'))
for (const command of ['/implement','/diagnosing-bugs','/project-runtime-acceptance',inserted]) {
  messages = [{role:'user',text:command}]
  nodes.length=0
  visit(render())
  const runtime=nodes.find(x=>x.type==='button' && String(x.props.children).includes('运行时验收'))
  assert.ok(runtime,command)
  assert.ok(!nodes.some(x=>x.type?.name==='ComputerPanel'))
  runtime.props.onClick()
  nodes.length=0
  visit(render())
  assert.ok(nodes.some(x=>x.type?.name==='ComputerPanel' && x.props.session==='test-session' && x.props.workflow))
  desktop.props.onClick()
}
console.log('OK grouped launcher: fixed common row, business groups, persisted visibility toggle, and supplement draft sources')
