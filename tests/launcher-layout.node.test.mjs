import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_ACTIONS, encodeActions, parseActions, missingDefaultActions, presentDefaultActions } from '../src/client/actions.ts'
import { DEFAULT_COMMON_IDS, LAUNCHER_GROUPS, actionsForGroup, defaultLauncherLayout,
  fittedActionCount, parseLauncherLayout, exportLauncherConfiguration, importedLauncherLayout } from '../src/client/launcher-layout.ts'

test('six group IDs, defaults, and ordered button references', () => {
  const layout = defaultLauncherLayout(DEFAULT_ACTIONS)
  assert.deepEqual(layout.commonActionIds, [...DEFAULT_COMMON_IDS])
  assert.deepEqual(Object.entries(layout.visibleGroups), [
    ['common', true], ['requirements-analysis', true], ['requirements-management', true], ['development', true], ['documents', false], ['others', false],
  ])
  assert.deepEqual(LAUNCHER_GROUPS.map(g => g.actionIds.length), [11, 3, 12, 11, 20])
  assert.deepEqual(actionsForGroup('common', DEFAULT_ACTIONS, layout).map(a => a.id), [...DEFAULT_COMMON_IDS])
  assert.equal(actionsForGroup('documents', DEFAULT_ACTIONS, layout).length, 11)
  const others = actionsForGroup('others', DEFAULT_ACTIONS, layout).map(a => a.id)
  assert.equal(others.length, 20)
  assert(!others.includes('initialize'))
  assert.deepEqual(others.slice(0, 3), ['research', 'domain', 'prototype'])
  const drawing = DEFAULT_ACTIONS.find(a => a.id === 'mermaid-draw')
  assert.equal(drawing.kind, 'prompt')
  assert.match(drawing.prompt, /只有占位文字/ )
  assert.match(drawing.prompt, /先询问/)
  assert.match(drawing.prompt, /Mermaid 代码块/)
  assert.match(drawing.prompt, /```mermaid/)
  assert.equal(actionsForGroup('common', DEFAULT_ACTIONS, layout)[0], DEFAULT_ACTIONS.find(a => a.id === 'bug'))
})

test('requirements management presets are added once without changing saved actions', () => {
  const group = LAUNCHER_GROUPS.find(item => item.id === 'requirements-management')
  const saved = DEFAULT_ACTIONS.filter(action => !group.actionIds.includes(action.id))
  const oldActions = parseActions(encodeActions(saved))
  assert.deepEqual(oldActions, saved)
  const additions = presentDefaultActions(missingDefaultActions(oldActions), true)
  assert.deepEqual(additions.map(action => action.id), [...group.actionIds])
  assert.deepEqual(additions.map(action => action.label), ['Consolidate & Refine', 'Organize Requirements', 'Requirements Report'])
  const filled = [...oldActions, ...additions]
  assert.deepEqual(missingDefaultActions(filled), [])
  assert.deepEqual(actionsForGroup(group.id, filled, defaultLauncherLayout(filled)), additions)
  const invalid = defaultLauncherLayout(filled)
  invalid.visibleGroups[group.id] = 'true'
  assert.throws(() => parseLauncherLayout(JSON.stringify(invalid), filled))
})

test('saved consolidation presets update their baseline guidance and preserve custom fields', () => {
  const preset = DEFAULT_ACTIONS.find(action => action.id === 'requirements-consolidate')
  const previousPrompt = '根据我指定的资料汇总并优化需求，按独立证据去重计频，补充应用场景，给出推荐优先级及基线评估，保留人工确认结果，输出可追溯的原始需求清单。' + preset.prompt.slice(preset.prompt.indexOf('\n\n输入：'))
  const previous = { ...preset, prompt: previousPrompt, description: '从指定资料归并需求、统计频次、补充场景并评估基线。', enabled: false }
  assert.deepEqual(parseActions(encodeActions([previous])), [{ ...preset, enabled: false }])
  const custom = { ...previous, prompt: '按项目规范整理', description: '自定义说明' }
  assert.deepEqual(parseActions(encodeActions([custom])), [custom])
  assert.match(preset.prompt, /业务共性、跨项目复用价值和客户差异/)
})

test('fitted rows reserve the More button only when the remaining buttons do not fit', () => {
  assert.equal(fittedActionCount([], 300, 5, 70), 0)
  assert.equal(fittedActionCount([50, 50], 105, 5, 70), 2, 'exact fit needs no More')
  assert.equal(fittedActionCount([50, 50, 50, 50], 215, 5, 70), 4, 'whole row fits')
  assert.equal(fittedActionCount([50, 50, 50, 50], 200, 5, 70), 2, 'reserves gap and More width')
  assert.equal(fittedActionCount([50, 50, 50, 50], 180, 5, 70), 2, 'exact room for two buttons plus More')
  assert.equal(fittedActionCount([50, 50, 50, 50], 179, 5, 70), 1, 'one pixel short still reserves More')
  assert.equal(fittedActionCount([50, 50], 40, 5, 70), 0, 'nothing fits beside More')
  assert.equal(fittedActionCount([50, 50, 50], 100, 5, 0), 1, 'unknown More width still degrades')
})

test('legacy pinned values migrate without discarding customized common lists', () => {
  assert.deepEqual(defaultLauncherLayout(DEFAULT_ACTIONS, true).commonActionIds, [...DEFAULT_COMMON_IDS])
  const customized = DEFAULT_ACTIONS.map(a => ({ ...a, pinned: ['commit', 'prototype'].includes(a.id) }))
  assert.deepEqual(defaultLauncherLayout(customized, true).commonActionIds, ['prototype', 'commit'])
})

test('visibility persists separately from action prompts; old JSON remains importable', () => {
  const layout = parseLauncherLayout(undefined, DEFAULT_ACTIONS)
  const modified = { ...layout, visibleGroups: { ...layout.visibleGroups, documents: true } }
  assert.deepEqual(parseLauncherLayout(JSON.stringify(modified), DEFAULT_ACTIONS), modified)
  const legacy = { ...modified, visibleGroups: { ...modified.visibleGroups, bugfix: true } }
  assert.deepEqual(parseLauncherLayout(JSON.stringify(legacy), DEFAULT_ACTIONS), modified)
  const exported = exportLauncherConfiguration(encodeActions(DEFAULT_ACTIONS), modified)
  assert.deepEqual(parseActions(exported), DEFAULT_ACTIONS)
  assert.deepEqual(importedLauncherLayout(exported, DEFAULT_ACTIONS, layout), modified)
  assert.deepEqual(importedLauncherLayout(encodeActions(DEFAULT_ACTIONS), DEFAULT_ACTIONS, layout), layout)
})

test('disabled buttons remain hidden and custom buttons remain reachable', () => {
  const layout = defaultLauncherLayout(DEFAULT_ACTIONS)
  const disabled = DEFAULT_ACTIONS.map(a => a.id === 'commit' ? { ...a, enabled: false } : a)
  assert(!actionsForGroup('common', disabled, layout).some(a => a.id === 'commit'))
  const custom = { ...DEFAULT_ACTIONS[0], id: 'user-button', label: '自定义', enabled: true }
  assert.equal(actionsForGroup('others', [...DEFAULT_ACTIONS, custom], layout).at(-1), custom)
})

test('invalid saved layouts fail closed', () => {
  for (const broken of ['{broken', '{}',
    '{"schemaVersion":2,"visibleGroups":{},"commonActionIds":[]}',
    '{"schemaVersion":1,"visibleGroups":{"development":true,"documents":false,"others":false},"commonActionIds":["bug","bug"]}',
  ]) assert.throws(() => parseLauncherLayout(broken, DEFAULT_ACTIONS))
})

test('common visibility defaults on for old layouts and round trips explicit choices', () => {
  const old = { schemaVersion: 1, commonActionIds: ['bug'], visibleGroups: { development: false, documents: true, others: false } }
  const migrated = parseLauncherLayout(JSON.stringify(old), DEFAULT_ACTIONS)
  assert.deepEqual(migrated.visibleGroups, { common: true, 'requirements-analysis': false, 'requirements-management': true, ...old.visibleGroups })
  const hidden = { ...migrated, visibleGroups: { ...migrated.visibleGroups, common: false, 'requirements-management': false } }
  assert.deepEqual(parseLauncherLayout(JSON.stringify(hidden), DEFAULT_ACTIONS), hidden)
  assert.deepEqual(importedLauncherLayout(exportLauncherConfiguration(encodeActions(DEFAULT_ACTIONS), hidden), DEFAULT_ACTIONS, migrated), hidden)
  assert.throws(() => parseLauncherLayout(JSON.stringify({ ...old, visibleGroups: { ...old.visibleGroups, common: null } }), DEFAULT_ACTIONS))
})
