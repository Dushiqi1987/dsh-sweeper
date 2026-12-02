// Every place that moves a file out of the workspace has to tell the rest of
// the plugin that the disk changed: bump the scan epoch, drop the published
// report and forget the deep-clean plan. Forgetting it leaves the page showing
// rows for files that are already in the bin (this happened twice: the review
// pass, then the proposal pass).
//
// This is a structural check: for each `quarantine(` call in lib/index.js, the
// next few lines must call `noteDiskChanged()`. Same for `restore(` and
// `forgetRestored(`.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, '..', 'lib', 'index.js'), 'utf8').split('\n')

let failures = 0
function ok(cond, name, extra) {
  if (cond) {
    console.log('  ✓ ' + name)
  } else {
    failures += 1
    console.log('  ✗ ' + name + (extra === undefined ? '' : ' [' + JSON.stringify(extra) + ']'))
  }
}

const WINDOW = 16

function sites(call) {
  const out = []
  source.forEach((line, i) => {
    if (new RegExp('\\b' + call.replace('(', '\\(')).test(line) && !line.trim().startsWith('//')) {
      out.push(i)
    }
  })
  return out
}

// Only look as far as the next move: a later block's bookkeeping must not
// make an earlier, bare move look fine (that is exactly how the review pass
// hid behind the proposal pass in the first version of this check).
function followedBefore(nextMove, index, needle) {
  const stop = nextMove === undefined ? index + WINDOW : Math.min(index + WINDOW, nextMove)
  return source.slice(index, stop).some((line) => line.includes(needle))
}

const moves = sites('quarantine(')
ok(moves.length >= 3, 'the file mover is called from every route that moves files', moves.length)
moves.forEach((at, n) => {
  const next = moves[n + 1]
  ok(followedBefore(next, at, 'noteDiskChanged()'), 'a move at line ' + (at + 1) + ' resets the report and the plan cache')
})

const restores = sites('restore(')
ok(restores.length >= 1, 'the restore route exists', restores.length)
for (const at of restores) {
  ok(followedBefore(undefined, at, 'forgetRestored('), 'a restore at line ' + (at + 1) + ' forgets the restored keys')
}

if (failures) {
  console.log('\n' + failures + ' check(s) failed')
  process.exit(1)
}
console.log('\nbookkeeping OK')
