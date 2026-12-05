// Tests for the tool loop's two riskiest halves: what it may look at, and what
// it is allowed to propose. Everything here is offline — no model, no host.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeFsTools, rootsFor } from '../lib/fs-tools.js'
import { parseVerdict, insideWorkspace, looksLikePath } from '../lib/deep-agent.js'
import { vetDeepResult } from '../lib/deep.js'
import { runAgentLoop } from '../lib/agent.js'

// node 14 (the oldest host runtime) has no AbortController; the loop only needs
// the shape, and this file never actually aborts.
if (typeof globalThis.AbortController !== 'function') {
  globalThis.AbortController = class {
    constructor() { this.signal = { aborted: false, addEventListener() {}, removeEventListener() {} } }
    abort() { this.signal.aborted = true }
  }
}

let failures = 0
function check(name, ok, detail) {
  if (ok) { console.log('  ✓ ' + name); return }
  failures += 1
  console.log('  ✗ ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'))
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sweeper-agent-test-'))
const nested = path.join(tmp, 'nested')
fs.mkdirSync(nested, { recursive: true })
fs.writeFileSync(path.join(tmp, 'small.md'), 'hello\n')
fs.writeFileSync(path.join(tmp, 'big.bin'), Buffer.alloc(2 * 1024 * 1024, 1))
fs.writeFileSync(path.join(nested, 'deep.txt'), 'x\n')
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sweeper-agent-outside-'))
const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'sweeper-agent-elsewhere-'))
fs.writeFileSync(path.join(outside, 'secret.txt'), 'nope\n')

// --- what the model may read ------------------------------------------------
const tools = makeFsTools({ roots: rootsFor(tmp), deny: [outside] })
const byName = new Map(tools.map((t) => [t.name, t]))

{
  const out = await byName.get('list_dir').run({ path: tmp })
  check('list_dir shows sizes largest first', out.indexOf('big.bin') > 0 && out.indexOf('2.0 MB') > 0, out.split('\n').slice(0, 3))
  check('list_dir skips the nested directory contents', !out.includes('deep.txt'))
}
{
  const out = await byName.get('find_files').run({ path: tmp, minBytes: 1024 * 1024, depth: 3 })
  check('find_files honours minBytes', out.includes('big.bin') && !out.includes('small.md'), out)
}
{
  const out = await byName.get('find_files').run({ path: tmp, pattern: '*.txt', depth: 3 })
  check('find_files honours a wildcard', out.includes('deep.txt') && !out.includes('small.md'), out)
}

{
  // A listing that drops links or unreadable entries without saying so reads as
  // "that is everything in here" — the same failure the deep pass keeps making.
  const hide = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-hide-'))
  fs.writeFileSync(path.join(hide, 'plain.txt'), 'x')
  const linkTarget = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-hide-target-'))
  let linked = true
  try { fs.symlinkSync(linkTarget, path.join(hide, 'linked'), 'junction') }
  catch { try { fs.symlinkSync(linkTarget, path.join(hide, 'linked')) } catch { linked = false } }
  const hideTools = makeFsTools({ roots: [hide], deny: [] })
  const listHide = hideTools.find((t) => t.name === 'list_dir')
  const walkHide = hideTools.find((t) => t.name === 'find_files')
  if (linked) {
    const out = await listHide.run({ path: hide })
    check('list_dir says how many links it did not follow', /1 symbolic link not followed/.test(out), out)
    const walked = await walkHide.run({ path: hide })
    check('find_files says how many links it did not follow', /1 symbolic link not followed/.test(walked), walked)
  } else {
    console.log('  - link checks skipped: this machine cannot create a symlink')
  }
  const blind = makeFsTools({
    roots: [hide],
    deny: [],
    lstat: (target) => {
      if (String(target).endsWith('plain.txt')) { const err = new Error('denied'); err.code = 'EACCES'; throw err }
      return fs.lstatSync(target)
    },
  })
  const out = await blind.find((t) => t.name === 'list_dir').run({ path: hide })
  check('list_dir says how many entries it could not read', /1 entry could not be read/.test(out), out)
  const walked = await blind.find((t) => t.name === 'find_files').run({ path: hide })
  check('find_files says how many entries it could not read', /1 entry could not be read/.test(walked), walked)

  // A directory that cannot be listed is not an "entry": saying "1 entry could
  // not be read" sends the model to re-check a file path that does not exist.
  {
    const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-dirs-'))
    fs.mkdirSync(path.join(tree, 'locked'))
    fs.writeFileSync(path.join(tree, 'locked', 'inner.bin'), Buffer.alloc(2048))
    fs.writeFileSync(path.join(tree, 'top.txt'), 'x')
    const blindDirs = makeFsTools({
      roots: [tree],
      deny: [],
      readdir: (target) => {
        if (String(target).endsWith('locked')) { const err = new Error('denied'); err.code = 'EACCES'; throw err }
        return fs.readdirSync(target)
      },
    })
    const walked = await blindDirs.find((t) => t.name === 'find_files').run({ path: tree })
    check('find_files calls an unreadable directory a directory', /1 directory could not be read/.test(walked), walked)
    check('find_files does not call an unreadable directory an entry', !/entry could not be read/.test(walked), walked)
  }

  // Package-manager caches swallow the walk budget without saying so: a model
  // that walked 400 entries inside node_modules believes it saw the tree.
  {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cache-'))
    fs.mkdirSync(path.join(proj, 'node_modules'))
    fs.writeFileSync(path.join(proj, 'node_modules', 'dep.bin'), Buffer.alloc(4096))
    fs.mkdirSync(path.join(proj, '.gradle'))
    fs.writeFileSync(path.join(proj, '.gradle', 'cache.bin'), Buffer.alloc(4096))
    fs.writeFileSync(path.join(proj, 'app.js'), 'x')
    const cacheTools = makeFsTools({ roots: [proj], deny: [] })
    const out = await cacheTools.find((t) => t.name === 'find_files').run({ path: proj, depth: 4 })
    check('find_files stays out of package caches', !out.includes('dep.bin') && !out.includes('cache.bin'), out)
    check('find_files says how many cache directories it skipped', /2 cache or build directories were not searched/.test(out), out)
  }
}
{
  // A walk that hits its cap must say so: "no file matched" plus a silent stop
  // makes the model believe the tree is empty.
  const wide = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-wide-'))
  for (let i = 0; i < 500; i++) fs.writeFileSync(path.join(wide, 'f' + String(i).padStart(4, '0') + '.dat'), 'x')
  const tools2 = makeFsTools({ roots: [wide], deny: [] })
  const walk = await tools2.find(x => x.name === 'find_files')
  const out = walk.run({ path: wide, minBytes: 1024 * 1024, depth: 1 })
  check('a walk that stops at the entry cap says so', /walked only the first 400 entries/.test(out), out.slice(-160))
  fs.rmSync(wide, { recursive: true, force: true })
}
{
  let refused = false
  try { await byName.get('list_dir').run({ path: elsewhere }) } catch (err) { refused = /outside the directories/i.test(err.message) }
  check('a path outside the roots is refused', refused)
}
{
  let refused = false
  try { await byName.get('list_dir').run({ path: path.join(tmp, 'nope') }) } catch (err) { refused = /no such file/i.test(err.message) }
  check('a missing path is reported, not invented', refused)
}
{
  const denied = makeFsTools({ roots: [tmp], deny: [tmp] })
  let refused = false
  try { await denied[0].run({ path: tmp }) } catch (err) { refused = /belongs to DSH itself/i.test(err.message) }
  check('a denied root is refused even when it is also an allowed one', refused)
}

// --- what the answer may contain -------------------------------------------
{
  const verdict = parseVerdict([
    'S D:\\work\\.scratch\\a.mjs | one-off script',
    '- O i3 | probably dead',
    '**K** C:\\work\\keep.md | needed',
  ].join('\n'))
  check('S lines with a path are parsed', verdict.sweep.length === 1 && verdict.sweep[0].id.startsWith('D:\\'), verdict.sweep)
  check('an id is kept as an id', verdict.optional[0] && verdict.optional[0].id === 'i3', verdict.optional)
  check('the reason is separated from the target', verdict.sweep[0].reason === 'one-off script', verdict.sweep[0])
}
{
  const verdict = parseVerdict('I think the big file is dead.\nSome prose.')
  check('prose without a verdict line is not turned into a verdict', verdict.sweep.length === 0 && verdict.garbage.length === 2, verdict.garbage)
}
{
  check('a Windows path is recognised as a path', looksLikePath('D:\\x\\y.txt') && !looksLikePath('i7'))
  check('a path inside the workspace is accepted', insideWorkspace(path.join(tmp, 'small.md'), tmp))
  check('a path outside the workspace is refused', !insideWorkspace(path.join(outside, 'secret.txt'), tmp))
  check('an id is not mistaken for a path', !insideWorkspace('i2', tmp))
}

// --- what the server will accept -------------------------------------------
{
  const target = path.join(tmp, 'small.md')
  const session = { id: 's1', title: 't', cwd: tmp, ageDays: 9, _candidates: [] }
  const veto = await vetDeepResult(session, { sweep: [{ id: target, reason: 'leftover' }], optional: [] })
  check('a discovered path inside the workspace becomes a candidate', veto.sweep.length === 1, veto)
  check('a discovered file is never in the one-click tier', veto.sweep[0] && veto.sweep[0].tier === 'unsure', veto.sweep[0])
  check('the model reason survives vetting', veto.sweep[0] && veto.sweep[0].reasons[0] === 'leftover', veto.sweep[0])
}
{
  const session = { id: 's1', title: 't', cwd: tmp, ageDays: 9, _candidates: [] }
  const veto = await vetDeepResult(session, { sweep: [{ id: path.join(outside, 'secret.txt'), reason: 'x' }], optional: [] })
  check('a path outside the workspace is rejected', veto.rejected.length === 1 && veto.sweep.length === 0, veto)
}
{
  const session = { id: 's1', title: 't', cwd: tmp, ageDays: 9, _candidates: [] }
  const veto = await vetDeepResult(session, { sweep: [{ id: 'i9', reason: 'x' }], optional: [] })
  check('an id nobody sent is rejected', veto.rejected.length === 1 && /not one of the files/i.test(veto.rejected[0].reason), veto.rejected)
}
{
  const session = { id: 's1', title: 't', cwd: tmp, ageDays: 9, _candidates: [] }
  const veto = await vetDeepResult(session, { sweep: [{ id: path.join(tmp, 'missing.txt'), reason: 'x' }], optional: [] })
  check('a path that no longer exists is rejected', veto.rejected.length === 1, veto.rejected)
}

// --- the loop's budget ------------------------------------------------------
// A model that keeps calling tools until the turns run out never answers. The
// caller has to be able to tell that apart from "it looked and found nothing".
const fakeCtx = (turns) => ({
  get: (name) => name === 'llm' ? {
    prepareCall: async () => ({
      config: {},
      stream: async function* () {
        const turn = turns.shift()
        // The host reports usage per model call; the loop must add them up.
        yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } }
        if (!turn) { yield { type: 'block-end', block: { type: 'text', text: 'S i1 | done' } }; return }
        yield { type: 'block-end', block: { type: 'tool-call', id: 'c' + Math.random(), name: 'list_dir', arguments: JSON.stringify({ path: tmp }) } }
      },
    }),
  } : null,
})
const loopOpts = (turns, extra) => ({
  system: 'test', goal: 'go', route: { provider: 'p', model: 'm' },
  tools: makeFsTools({ roots: [tmp] }), ...extra,
})

{
  const r = await runAgentLoop(fakeCtx([1, 1, 1]), loopOpts([1, 1, 1], { maxTurns: 2, maxCalls: 9 }))
  check('a loop that runs out of turns is marked unfinished', r.finished === false && r.exhausted === 'turns', r)
  check('the turn count is reported, not hidden', r.turns === 2, r.turns)
}
{
  const r = await runAgentLoop(fakeCtx([1, 1]), loopOpts([1, 1], { maxTurns: 4, maxCalls: 1 }))
  check('a refused tool call is marked as a call-budget cut', r.exhausted === 'calls' && r.calls === 1, { calls: r.calls, exhausted: r.exhausted })
}
{
  const r = await runAgentLoop(fakeCtx([]), loopOpts([], { maxTurns: 4, maxCalls: 4 }))
  check('a plain answer is finished and not cut', r.finished === true && r.exhausted === null && /S i1/.test(r.text), r)
  check('usage from the single call is reported', r.usage && r.usage.inputTokens === 100 && r.usage.outputTokens === 20, r.usage)
}
{
  const r = await runAgentLoop(fakeCtx([1, 1, 1]), loopOpts([1, 1, 1], { maxTurns: 2, maxCalls: 9 }))
  check('usage is summed across turns, not overwritten', r.usage.inputTokens === 200 && r.usage.outputTokens === 40, r.usage)
}

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* temp only */ }
try { fs.rmSync(outside, { recursive: true, force: true }) } catch { /* temp only */ }
try { fs.rmSync(elsewhere, { recursive: true, force: true }) } catch { /* temp only */ }

console.log(failures === 0 ? 'agent pass OK' : 'FAIL')
process.exit(failures === 0 ? 0 : 1)
