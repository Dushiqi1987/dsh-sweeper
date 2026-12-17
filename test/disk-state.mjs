import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeDiskState, encodeDiskState, loadDiskState, saveDiskState } from '../lib/disk-state.js'

const dir = mkdtempSync(join(tmpdir(), 'dsh-sweeper-disk-state-'))
let passed = 0
const ok = (cond, label) => {
  assert.ok(cond, label)
  passed += 1
}

const row = (i, extra) => ({
  path: 'C:\\\\Users\\\\me\\\\AppData\\\\Local\\\\Temp\\\\file-' + i + '.tmp',
  key: 'disk:c:\\\\users\\\\me\\\\appdata\\\\local\\\\temp\\\\file-' + i + '.tmp',
  name: 'file-' + i + '.tmp',
  dir: false,
  size: 1000 + i,
  mtime: 1700000000000,
  tier: 'safe',
  ruleTier: 'safe',
  note: '两个月的安装包，已经装完了',
  reviewed: true,
  ageDays: 40,
  reasons: ['older than 30 days'],
  ...extra,
})

try {
  // Round trip keeps everything the page needs to show a reviewed list instead
  // of paying the model to explain the same files again.
  const state = {
    rows: [row(1), row(2, { tier: 'danger', note: '可能是正在用的安装包', reviewed: false })],
    roots: ['C:\\\\Users\\\\me\\\\AppData\\\\Local\\\\Temp'],
    seen: ['disk:a', 'disk:b'],
    warnings: [{ path: 'D:\\\\gone', reason: 'not found' }],
    truncated: true,
    deeper: 7,
    scannedAt: 1700000000000,
    token: 'tok-1',
    review: { state: 'done', ms: 1234, total: 2, reviewed: 1, changed: 1, failed: 0, usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30, reasoningTokens: 5 } },
    job: { state: 'running' },
  }
  const back = decodeDiskState(encodeDiskState(state))
  ok(back && back.rows.length === 2, 'roundtrip keeps both rows')
  ok(back.rows[0].note === '两个月的安装包，已经装完了', 'roundtrip keeps the model note')
  ok(back.rows[1].tier === 'danger' && back.rows[1].reviewed === false, 'roundtrip keeps tier and reviewed flag')
  ok(back.seen.length === 2 && back.roots.length === 1 && back.roots[0] && back.roots[0].path === state.roots[0], 'roundtrip keeps seen keys and roots in the {path} shape the routes keep live')
  // "Look further" recognises the same folders by comparing the strings the
  // page sends with `kept.map(r => r.path)`. Roots coming back from the file as
  // plain strings made that join "", so after a reload the button started the
  // scan over instead of continuing where the list left off.
  ok(back.roots.map((r) => r.path).join('|') === state.roots.join('|'), 'after a reload the folders the page sends still match the kept roots')
  ok(back.token === 'tok-1' && back.truncated === true, 'roundtrip keeps token and truncation')
  // The page warns "还有 N 个文件夹在第五层或更深，这一版没有往下看" while
  // deeper > 0. Dropping the count on save made that warning disappear after
  // a reload, so the restored list looked complete when it was not.
  ok(back.deeper === 7, 'roundtrip keeps the number of folders that were too deep to look into')
  ok(back.review.usage.totalTokens === 30, 'roundtrip keeps token usage')
  ok(back.job === null, 'a running job does not survive the process')

  // Junk must fall back to "no list" rather than a half-loaded page.
  ok(decodeDiskState('not json') === null, 'junk text is rejected')
  ok(decodeDiskState('{"rows":"x","roots":[]}') === null, 'rows must be an array')
  ok(decodeDiskState('{"rows":[]}') === null, 'roots must be an array')
  ok(decodeDiskState('null') === null, 'null is rejected')

  // Rows without a path or key are dropped, not rendered as blanks.
  const mixed = decodeDiskState(JSON.stringify({ rows: [{ path: 'C:\\\\x' }, { key: 'k' }, row(3)], roots: ['C:\\\\a'] }))
  ok(mixed && mixed.rows.length === 1, 'rows missing a path or key are dropped')
  ok(mixed.rows[0].path.endsWith('file-3.tmp'), 'the valid row survives')
  ok(mixed.deeper === 0, 'a file without a deeper count reads as zero instead of undefined')
  ok(decodeDiskState(JSON.stringify({ rows: [], roots: [], deeper: 'lots' })).deeper === 0, 'a non-numeric deeper count becomes zero')

  // Until the model has written a note, the page explains a row with the rule
  // reason the scanner attached ("temporary or backup file by extension").
  // Dropping it on save turned every unreviewed row into "暂无说明" after a reload.
  const reasoned = decodeDiskState(encodeDiskState({ rows: [row(5, { reviewed: false, note: '', reason: 'temporary or backup file by extension' })], roots: [] }))
  ok(reasoned.rows[0].reason === 'temporary or backup file by extension', 'roundtrip keeps the rule reason shown before a model note exists')

  // Unknown tiers fall back to the middle bucket, and a note stays a string.
  const odd = decodeDiskState(JSON.stringify({ rows: [row(4, { tier: 'catastrophic', note: 42, reasons: 'x' })], roots: [] }))
  ok(odd.rows[0].tier === 'moderate', 'an unknown tier falls back to moderate')
  ok(odd.rows[0].note === '' && Array.isArray(odd.rows[0].reasons), 'a non-string note becomes empty')

  // A file listing thousands of rows is capped so the state file cannot grow
  // without bound.
  const many = { rows: Array.from({ length: 2100 }, (_, i) => row(i)), roots: ['C:\\\\a'] }
  const capped = decodeDiskState(encodeDiskState(many))
  ok(capped.rows.length === 2000, 'rows are capped at 2000')

  // Save and load use the real filesystem and survive a missing file.
  const file = join(dir, 'disk-state.json')
  ok(loadDiskState(file) === null, 'missing file loads as null')
  ok(saveDiskState(file, state) === true, 'save writes the file')
  const loaded = loadDiskState(file)
  ok(loaded && loaded.rows.length === 2, 'load reads the saved list back')

  // Saving over a broken file still works (write temp + rename).
  rmSync(file)
  ok(saveDiskState(file, state) === true && loadDiskState(file).rows.length === 2, 'save re-creates the file')

  // A warning without a path (how many folders were passed over) still has to
  // come back after a restart, or the page forgets that part of the tree was
  // never looked at.
  ok(saveDiskState(file, { ...state, warnings: [{ reason: 'skipped hidden folders', count: 7 }] }) === true, 'save keeps a pathless warning')
  const cnt = loadDiskState(file)
  ok(cnt && cnt.warnings.length === 1 && cnt.warnings[0].count === 7 && !cnt.warnings[0].path, 'load keeps the hidden-folder count without inventing a path')

  console.log('disk-state OK (' + passed + ' checks)')
} finally {
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* scratch */ }
}
