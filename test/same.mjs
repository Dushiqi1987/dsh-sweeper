// A rescan that finds the same list must keep the token other tabs hold.
// This guards the comparison that decides "same" — the bug was that any new
// report object rotated the token, so a second tab's click always said
// "this list is out of date" even when nothing on disk had changed.

import assert from 'node:assert'
import { sameReport } from '../lib/same.js'

const item = (key, extra = {}) => ({ key, path: key, size: 10, tier: 'safe', kind: 'scratch', failed: false, ...extra })
const rep = (items, extra = {}) => ({ items, unreadable: [], truncated: false, ...extra })

let n = 0
const ok = (name, fn) => { fn(); n += 1; console.log('  ✓ ' + name) }

ok('an identical list matches, whatever the order', () => {
  assert.equal(sameReport(rep([item('a'), item('b')]), rep([item('b'), item('a')])), true)
})

ok('a grown file is a different list', () => {
  assert.equal(sameReport(rep([item('a', { size: 10 })]), rep([item('a', { size: 11 })])), false)
})

ok('a demoted tier is a different list', () => {
  assert.equal(sameReport(rep([item('a')]), rep([item('a', { tier: 'unsure' })])), false)
})

ok('a new candidate is a different list', () => {
  assert.equal(sameReport(rep([item('a')]), rep([item('a'), item('b')])), false)
})

ok('a disappeared candidate is a different list', () => {
  assert.equal(sameReport(rep([item('a'), item('b')]), rep([item('a')])), false)
})

ok('another unreadable log is a different list', () => {
  assert.equal(sameReport(rep([item('a')], { unreadable: [] }), rep([item('a')], { unreadable: [{ id: 'x' }] })), false)
})

ok('truncation counts as a difference', () => {
  assert.equal(sameReport(rep([], { truncated: false }), rep([], { truncated: true })), false)
})

ok('missing reports never match', () => {
  assert.equal(sameReport(null, rep([])), false)
  assert.equal(sameReport({ items: 'x' }, rep([])), false)
})

console.log('same-report: ' + n + ' assertions OK')
