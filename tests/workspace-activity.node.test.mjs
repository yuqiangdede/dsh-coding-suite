import test from 'node:test'
import assert from 'node:assert/strict'
import { workspaceActivity, hiddenRows, updateVisibility } from '../lib/types/client/workspace-folders.js'

const tree = {
  folders: { root: { parent: null }, nested: { parent: 'root' }, sibling: { parent: 'root' } },
  workspaceParents: { a: 'nested', b: 'sibling' },
}
const items = [
  { workspaceId: 'a', sessionIds: ['one', 'two'] },
  { workspaceId: 'b', sessionIds: ['three'] },
]
const list = { byId: { one: { running: true }, two: {}, three: {} }, projectionsBySession: {} }

test('all ancestors combine distinct states without leaking to siblings', () => {
  const statuses = new Map([
    ['two', { completionUnread: true }],
    ['three', { completionUnread: true, completionFailed: true }],
  ])
  const result = workspaceActivity(tree, items, [], list, statuses)
  assert.deepEqual(result.workspaces.get('a'), new Set(['running', 'done']))
  assert.deepEqual(result.folders.get('nested'), result.workspaces.get('a'))
  assert.deepEqual(result.folders.get('root'), new Set(['running', 'done', 'failed']))
  assert.deepEqual(result.folders.get('sibling'), new Set(['failed']))
})

test('live completion overrides stale running state and clears after reading', () => {
  const statuses = new Map([['one', { running: false, completionUnread: true }]])
  const moved = { ...tree, workspaceParents: { a: 'sibling' } }
  const result = workspaceActivity(moved, items, [], list, statuses)
  assert.equal(result.folders.has('nested'), false)
  assert.deepEqual(result.folders.get('sibling'), new Set(['done']))
  statuses.set('one', { running: false })
  assert.equal(workspaceActivity(moved, items, [], list, statuses).folders.size, 0)
})

test('root workspaces show running subagents and skip archived and blank sessions', () => {
  const sessions = {
    byId: { ...list.byId, three: { blank: true, running: true } },
    projectionsBySession: { two: { values: { subagentCatalog: [{ id: 'child' }] } } },
  }
  const statuses = new Map([['child', { running: true }], ['one', { completionUnread: true }]])
  const result = workspaceActivity(undefined, items, ['one'], sessions, statuses)
  assert.deepEqual(result.workspaces, new Map([['a', new Set(['running'])]]))
  assert.equal(result.folders.size, 0)
})

const rows = [
  { key: 'root', parents: [] },
  { key: 'nested', parents: ['root'] },
  { key: 'workspace:a', parents: ['root', 'nested'] },
  { key: 'sibling', parents: ['root'] },
  { key: 'workspace:b', parents: ['root', 'sibling'] },
  { key: 'workspace:c', parents: [] },
]

test('restore after reload reveals only the chosen path, preserving unrelated folds', () => {
  const before = { collapsed: ['root', 'nested', 'sibling'] }
  const saved = updateVisibility(rows, before, new Set(['root']), 'hide')
  assert.equal(saved.hidden.length, 5)
  const result = updateVisibility(rows, JSON.parse(JSON.stringify(saved)), new Set(['workspace:a']), 'show')
  assert.deepEqual(result, { hidden: ['sibling', 'workspace:b'], collapsed: ['sibling'] })
  assert.deepEqual(updateVisibility(rows, result, new Set(), 'all'), { hidden: [], collapsed: ['sibling'] })
})

test('only selected supports multiple branches and root workspaces, even after hiding everything', () => {
  const all = updateVisibility(rows, { collapsed: [] }, new Set(['root', 'workspace:c']), 'hide')
  assert.equal(all.hidden.length, rows.length)
  const result = updateVisibility(rows, all, new Set(['nested', 'workspace:c']), 'only')
  assert.deepEqual(result.hidden, ['sibling', 'workspace:b'])
  assert.deepEqual(updateVisibility(rows, all, new Set(), 'all').hidden, [])
  assert.deepEqual(updateVisibility(rows.slice(-1), { collapsed: [] }, new Set(['workspace:c']), 'hide').hidden, ['workspace:c'])
})

test('new members inherit hidden parents and stay hidden when a sibling is restored', () => {
  const state = { hidden: ['root'], collapsed: [] }
  assert.ok(hiddenRows(rows, state.hidden).has('workspace:b'))
  const result = updateVisibility(rows, state, new Set(['workspace:a']), 'show')
  assert.ok(result.hidden.includes('workspace:b'))
})

test('hidden activity moves to manager and returns to ancestors after restore', () => {
  const statuses = new Map([['three', { completionUnread: true }], ['two', { completionUnread: true, completionFailed: true }]])
  const result = workspaceActivity(tree, items, [], list, statuses, hiddenRows(rows, ['nested']))
  assert.deepEqual(result.folders.get('root'), new Set(['done']))
  assert.deepEqual(result.reminders, new Set(['running', 'failed']))
  assert.deepEqual(result.concealed.get('workspace:a'), result.reminders)
  assert.equal(result.workspaces.has('a'), false)
  const restored = workspaceActivity(tree, items, [], list, statuses, new Set())
  assert.equal(restored.reminders.size, 0)
  assert.deepEqual(restored.folders.get('root'), new Set(['done', 'running', 'failed']))
  statuses.set('one', { running: false })
  statuses.delete('two')
  assert.equal(workspaceActivity(tree, items, [], list, statuses, hiddenRows(rows, ['nested'])).reminders.size, 0)
})

test('shipped sidebar hides from the workspace menu, searches, restores and persists', async () => {
  const { runInNewContext } = await import('node:vm')
  const { readFileSync } = await import('node:fs')
  let registration, component, menu, cursor, saved = null
  const listeners = {}
  const sandbox = {
    window: {
      __ModuleLoader__: { load: value => { registration = value } },
      addEventListener: (type, handler) => { listeners[type] = handler },
      dispatchEvent: e => listeners[e.type](e),
    },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail } },
    localStorage: { getItem: () => saved, setItem: (_, value) => { saved = value } },
  }
  const state = []
  const react = {
    useMemo: fn => fn(), useCallback: fn => fn, useRef: current => ({ current }),
    useLayoutEffect() {},
    useEffect(fn) { if (String(fn).includes('dsh-csf-hide')) fn() },
    useState(initial) {
      const i = cursor++
      if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial
      return [state[i], value => { state[i] = value }]
    },
  }
  const jsx = (type, props) => ({ type, props })
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), sandbox)
  registration.factory(name => ({ react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-dom': { createPortal: child => child } })[name] ?? {}).apply({
    effect: fn => fn(), locale: { register() {}, bind: () => key => key }, configForms: { get: () => ({}) },
    contextMenus: { register: value => { menu = value } },
    slots: { inject: (_, fn) => fn(), register(options, value) {
      if (options.id === 'coding-suite.workspace-folders') component = value
    } },
  })
  function render() {
    cursor = 0
    const result = component({
      wide: true, t: key => key, useSessions: fn => fn(list), useSessionStatus: fn => fn(new Map()),
      useWorkspaces: fn => fn({ items: items.map(item => ({ ...item, title: item.workspaceId })), archivedSessionIds: [] }),
    })
    const nodes = []
    function visit(value) {
      if (Array.isArray(value)) value.forEach(visit)
      else if (value?.props) { nodes.push(value.props); visit(value.props.children) }
    }
    visit(result)
    return nodes
  }
  render()
  state[0] = { toolbar: {}, controls: {}, rows: [], tree: null }
  menu.resolve({ workspaceId: 'a' })[0].run()
  assert.deepEqual(JSON.parse(saved).hidden, ['workspace:a'])
  render().find(p => p.title === 'folderManage').onClick()
  const manager = render().find(p => p.className === 'dsh-csf-manager')
  for (const deltaY of [-100, 100]) {
    const event = new Event('wheel', { cancelable: true })
    Object.assign(event, { deltaY })
    manager.onWheel(event)
    assert.equal(event.cancelBubble, true, 'sidebar must not redirect the wheel to conversations')
    assert.equal(event.defaultPrevented, false, 'native list scrolling stays enabled')
  }
  render().find(p => p.type === 'search').onChange({ target: { value: 'A' } })
  const boxes = render().filter(p => p.type === 'checkbox')
  assert.equal(boxes.length, 1)
  boxes[0].onChange()
  render().find(p => p.children === 'folderShow').onClick()
  assert.deepEqual(JSON.parse(saved).hidden, [])
})
