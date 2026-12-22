import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEFAULT_ACTIONS, presentDefaultActions, missingDefaultActions } from '../src/client/actions.ts'
import { LAUNCHER_GROUPS } from '../src/client/launcher-layout.ts'

test('Visio is a bundled document skill and can be added to saved presets', () => {
  const action = DEFAULT_ACTIONS.find(a => a.id === 'visio')
  assert.equal(action.kind, 'skill')
  assert.equal(action.label, '转成Visio')
  assert.equal(action.skillId, 'diagram-to-visio')
  assert.equal(presentDefaultActions([action], true)[0].label, 'Convert to Visio')
  assert.deepEqual(missingDefaultActions(DEFAULT_ACTIONS.filter(a => a !== action)), [action])
  const ids = LAUNCHER_GROUPS.find(g => g.id === 'documents').actionIds
  assert.equal(ids[ids.indexOf('xlsx') + 1], action.id)
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
  assert.match(read('lib/client.js'), /diagram-to-visio/)
  assert.match(read('assets/skills/diagram-to-visio/SKILL.md'), /name: diagram-to-visio/)
})
