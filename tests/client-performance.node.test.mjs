import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { createHistoryReader, conversationHistory } from '../lib/types/client/contextual-actions.js'

const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
function fragment(start, end) {
  const a = bundle.indexOf(start), b = bundle.indexOf(end, a)
  assert.ok(a >= 0 && b > a)
  return bundle.slice(a, b)
}

test('streaming reuses history, edits and pagination only match changed messages', () => {
  const calls = []
  const read = createHistoryReader([], text => { calls.push(text); return { id: null, command: undefined } })
  const nodes = new Map()
  const set = (key, text) => nodes.set(key, { kind: 'user', data: { content: [{ kind: 'text', text }] } })
  set('a', 'first')
  set('b', 'second')
  const view = { nodes, order: ['a', 'b', 'response'] }
  const initial = read(view)
  nodes.set('response', { kind: 'assistant' })
  assert.equal(read({ ...view }), initial)
  set('b', 'edited')
  set('c', 'older')
  view.order.unshift('c')
  assert.deepEqual(read(view), conversationHistory(view, []))
  assert.deepEqual(calls, ['first', 'second', 'older', 'edited'])
  assert.deepEqual(read(null), [])
  const legacy = { messages: [{ role: 'user', text: 'first' }] }
  assert.equal(read(legacy), read({ ...legacy }))
  assert.equal(calls.length, 5)
  assert.equal(createHistoryReader([{ id: 'custom', kind: 'prompt', prompt: 'first' }])(legacy)[0].id, 'custom')
})

test('sidebar discovery narrows observation and recovers after removal', () => {
  const watched = new Map()
  let notify, frame, header
  const body = {}
  const sidebar = { parentElement: body, querySelector: () => area }
  const area = { querySelector: () => null, before(node) { node.nextElementSibling = area } }
  const env = {
    document: { body, querySelector: () => header, createElement: () => ({ contains: () => false }) },
    MutationObserver: class {
      constructor(fn) { notify = fn }
      observe(node, options) { watched.set(node, options) }
      disconnect() { watched.clear() }
    },
    requestAnimationFrame(fn) { frame = fn; return 1 },
  }
  runInNewContext(fragment('function attachFolderTargets(', 'const WORKSPACE_FOLDER_STYLE') + 'attachFolderTargets(() => {})', env)
  assert.equal(watched.get(body).subtree, true)
  header = { parentElement: sidebar, append(node) { node.parentElement = header } }
  notify([{ target: body }])
  frame()
  assert.equal(watched.get(sidebar).subtree, true)
  assert.equal(watched.get(body).subtree, undefined)
  header = null
  notify([{ target: body }])
  frame()
  assert.equal(watched.get(body).subtree, true)
})

test('placement touches only added rows and skips unchanged styles', () => {
  let notify, writes = 0, queries = 0
  const effects = []
  class Row {
    attrs = new Set()
    props = new Map()
    style = {
      getPropertyValue: k => this.props.get(k),
      setProperty: (k, v) => { writes++; this.props.set(k, v) },
      removeProperty: k => this.props.delete(k),
    }
    querySelector() { queries++; return null }
    hasAttribute(k) { return this.attrs.has(k) }
    setAttribute(k) { writes++; this.attrs.add(k) }
    removeAttribute(k) { this.attrs.delete(k) }
  }
  const tree = new Row()
  const first = new Row(), second = new Row()
  tree.children = [first]
  first.parentElement = second.parentElement = tree
  const env = { tree, wide: true, targets: {}, hidden: new Set(), folderOptions: [{}], workspacePlacement: new Map(), order: 3,
    HTMLElement: Row, react: { useRef: current => ({ current }), useLayoutEffect: fn => effects.push(fn) },
    MutationObserver: class { constructor(fn) { notify = fn } observe() {} disconnect() {} },
  }
  runInNewContext(fragment('function clearPlacement(', 'function attachFolderTargets(') +
    fragment('const layoutTree = wide', 'if (!wide || !targets)'), env)
  const cleanup = effects[0]()
  effects[1]()()
  const before = writes
  effects[1]()
  assert.equal(writes, before)
  queries = 0
  tree.children.push(second)
  notify([{ addedNodes: [second], removedNodes: [] }])
  assert.equal(queries, 1)
  assert.equal(second.props.size, 2)
  second.parentElement = null
  notify([{ addedNodes: [], removedNodes: [second] }])
  assert.equal(second.props.size, 0)
  cleanup()
  assert.equal(first.props.size, 0)
})


test('todo timer updates the isolated warning and is cleaned up', () => {
  let tick, updates = 0, stopped = false, cleanup
  const env = {
    react: {
      useMemo: fn => fn(),
      useState: () => [0, () => updates++],
      useEffect: fn => { cleanup = fn() },
    },
    react_jsx_runtime: { jsx: (_, props) => props },
    Launcher_module_css_default: {},
    setInterval(fn) { tick = fn; return 42 },
    clearInterval(id) { stopped = id === 42 },
  }
  const warning = runInNewContext(fragment('function TodoWarning(', 'function Launcher(') + 'TodoWarning', env)
  const props = { useProjection: () => [{ status: 'pending' }], sessionRunning: true, todoStaleMs: 90000 }
  assert.equal(warning(props).role, 'status')
  tick()
  assert.equal(updates, 1)
  cleanup()
  assert.ok(stopped)
  assert.equal(warning({ ...props, sessionRunning: false }), null)
})
