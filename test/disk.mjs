/**
 * Offline test for local disk cleanup: rule tiers, the one-step clamp, the
 * reply parser, and the walk (limits, skips, protected roots).
 *
 *   node test/disk.mjs
 */

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, sep } from 'node:path'

const {
  classify, clampTier, parseDiskReply, applyNotes, buildPrompt, scanRoots, tierCounts, defaultRoots, splitRoots,
  askBatch, reviewRows, ageDays, reviewableRows, unreviewedRows, appendRows, mergeReviewed,
  beginScan, endScan, dropRowsByPath, dropRowsByKeys, forgetGoneRows, MAX_ENTRIES,
} = await import('../lib/disk.js')
const { MAX_BATCH: MAX_MOVE_BATCH } = await import('../lib/trash.js')

const ROOT = sep === '\\' ? 'C:\\' : '/'
const fails = []
const check = (name, ok, detail) => {
  if (ok) console.log('  ✓ ' + name)
  else { console.log('  ✗ ' + name + (detail ? '  [' + detail + ']' : '')); fails.push(name) }
}

// ── rules ──────────────────────────────────────────────────────────────────
{
  const day = 24 * 60 * 60 * 1000
  const now = Date.now()
  const old = now - 3 * day
  const temp = join(tmpdir(), 'sweeper-disk-fixture.tmp')
  check('a .log file is safe', classify(join(ROOT, 'x', 'y', 'app.log'), { size: 9000, mtime: old }, now).tier === 'safe')
  check('a .tmp file is safe', classify(join(ROOT, 'x', 'y', 'a.tmp'), { size: 9000, mtime: now }, now).tier === 'safe')
  check('thumbnails are safe', classify(join(ROOT, 'x', 'Thumbs.db'), { size: 9000, mtime: old }, now).tier === 'safe')
  check('a zip is moderate', classify(join(ROOT, 'x', 'y', 'backup.zip'), { size: 9000, mtime: old }, now).tier === 'moderate')
  check('a document is danger', classify(join(ROOT, 'x', 'y', 'report.docx'), { size: 9000, mtime: old }, now).tier === 'danger')
  check('a photo is danger', classify(join(ROOT, 'x', 'y', 'IMG_0001.jpg'), { size: 9000, mtime: old }, now).tier === 'danger')
  check('a cache folder is safe', classify(join(ROOT, 'x', '__pycache__'), { dir: true }, now).tier === 'safe')
  check('node_modules is moderate', classify(join(ROOT, 'x', 'node_modules'), { dir: true }, now).tier === 'moderate')
  check('a fresh temp file is not safe yet', classify(join(temp, 'new.bin'), { size: 9000, mtime: now }, now).tier === 'moderate')
  check('an empty root list has defaults', defaultRoots().length >= 1)
}

// ── clamp: a model may move one step, never danger→safe directly ──────────
{
  check('safe→danger stops at moderate', clampTier('safe', 'danger') === 'moderate')
  check('danger→safe stops at moderate', clampTier('danger', 'safe') === 'moderate')
  check('danger stays danger', clampTier('danger', 'danger') === 'danger')
  check('moderate→safe is allowed', clampTier('moderate', 'safe') === 'safe')
  check('an unknown letter keeps the rule tier', clampTier('moderate', 'X') === 'moderate')
}

// ── reply parsing ──────────────────────────────────────────────────────────
{
  const text = [
    '#1 S 临时日志，可以删。',
    '#2:M 旧安装包，用过就可以删',
    '3 d 照片，可能是你要留的',
    '#4 Q 看不懂的字母',
    '#5 S ',
    '#2 S 重复编号应被忽略',
  ].join('\n')
  const parsed = parseDiskReply(text)
  check('four valid lines parsed (duplicates kept for the first-wins rule)', parsed.length === 4, JSON.stringify(parsed))
  check('an empty note is dropped', !parsed.some((p) => p.index === 5))
  const rows = [
    { tier: 'moderate' }, { tier: 'moderate' }, { tier: 'danger' },
  ]
  const applied = applyNotes(rows, parsed, 0)
  check('a same-letter answer keeps the tier', applied.rows[1].tier === 'moderate' && applied.rows[2].tier === 'danger')
  check('a safe answer on moderate makes it safe', applied.rows[0].tier === 'safe')
  check('notes are kept', applied.rows[0].note === '临时日志，可以删。')
  check('every answered row is marked reviewed', rows.length === applied.rows.length && applied.changed === 3)
  const bad = applyNotes(rows, [{ index: 99, letter: 'S', note: 'x' }], 0)
  check('an out-of-range number is ignored', bad.changed === 0)
}

// Models decorate their answer lines even when the prompt asks for a bare
// "#3 S ..." — a bullet, bold, or a "##" heading costs a paid explanation to
// throw away, so the same number has to survive the decoration.
{
  const text = [
    '- #7 D：崩溃转储，删了可能丢诊断信息。',
    '**#8** S 安装包残留，可以删。',
    '## 9 M 旧照片，看你要不要。',
    '#10、S 临时文件，可以删。',
    '# 11 S 空日志，可以删。',
    '#12 S',
    '这里有 13 个文件',
  ].join('\n')
  const parsed = parseDiskReply(text)
  const by = new Map(parsed.map((p) => [p.index, p]))
  check('a bulleted answer is kept', !!by.get(7) && by.get(7).letter === 'D')
  check('a bolded number is kept', !!by.get(8) && by.get(8).note === '安装包残留，可以删。')
  check('a heading-style answer is kept', !!by.get(9) && by.get(9).letter === 'M')
  check('a 、 separator is accepted', !!by.get(10))
  check('a space after the number sign is accepted', !!by.get(11))
  check('an answer with no sentence is still dropped', !by.get(12))
  check('prose numbers are not mistaken for answers', parsed.length === 5, JSON.stringify(parsed.map((p) => p.index)))
}

// ── prompt ─────────────────────────────────────────────────────────────────
{
  const prompt = buildPrompt([{ path: 'C:\\a\\b.log', size: 2048, mtime: Date.now() }], 30)
  check('prompt numbers from the batch offset', prompt.includes('#31 C:\\a\\b.log'))
  check('prompt explains the three letters', prompt.includes('S = safe') && prompt.includes('D = danger'))
}

// ── the walk ───────────────────────────────────────────────────────────────
{
  const root = await mkdtemp(join(tmpdir(), 'sweeper-disk-'))
  const deep = join(root, 'a', 'b', 'c', 'd', 'e')
  await mkdir(deep, { recursive: true })
  await mkdir(join(root, 'node_modules'), { recursive: true })
  await writeFile(join(root, 'big.log'), Buffer.alloc(5000))
  await writeFile(join(root, 'tiny.txt'), 'x')
  await writeFile(join(root, 'photo.jpg'), Buffer.alloc(6000))
  await writeFile(join(deep, 'buried.log'), Buffer.alloc(5000))
  try { await symlink(join(root, 'photo.jpg'), join(root, 'link.jpg')) } catch { /* windows may refuse */ }

  const out = await scanRoots([root], { maxEntries: 50 })
  const names = out.rows.map((r) => r.path.replace(/\\/g, '/'))
  check('finds the big temp file', names.some((n) => n.endsWith('/big.log')))
  check('skips files under the minimum size', !names.some((n) => n.endsWith('/tiny.txt')))
  check('says how many small files it skipped', (out.warnings.find((w) => /skipped small files/.test(w.reason)) || {}).count === 1, JSON.stringify(out.warnings))
  check('records the photo as danger', out.rows.find((r) => r.path.endsWith('photo.jpg'))?.tier === 'danger')
  check('does not follow the symlink', !names.some((n) => n.endsWith('/link.jpg')))
  check('stops before depth 5', !names.some((n) => n.endsWith('/buried.log')))
  check('counts the folders it never walked', out.deeper >= 1, String(out.deeper))
  check('records node_modules as a folder', out.rows.some((r) => r.dir && r.path.endsWith('node_modules')))
  const counted = tierCounts(out.rows)
  const files = out.rows.filter((r) => !r.dir).length
  check('counts add up over selectable files', counted.safe.count + counted.moderate.count + counted.danger.count === files, files + ' files')

  const capped = await scanRoots([root], { maxEntries: 1 })
  check('respects maxEntries', capped.rows.length === 1 && capped.truncated === true)

  // Hitting the number exactly is not the same as leaving files behind: the
  // page turns this flag into "只列出了前 N 项", which would be untrue.
  const exact = join(root, 'exact')
  await mkdir(exact, { recursive: true })
  await writeFile(join(exact, 'one.log'), Buffer.alloc(5000))
  await writeFile(join(exact, 'two.log'), Buffer.alloc(5000))
  const fits = await scanRoots([exact], { maxEntries: 2 })
  check('a folder that fits exactly is complete', fits.rows.length === 2 && fits.truncated === false)
  await writeFile(join(exact, 'three.log'), Buffer.alloc(5000))
  const justOver = await scanRoots([exact], { maxEntries: 2 })
  check('one file past the limit still counts as truncated', justOver.rows.length === 2 && justOver.truncated === true)

  // The cap can also land on the last entry of a folder while a subfolder is
  // still waiting to be walked. The walk then stops on its own condition
  // instead of the guard inside the loop; the page used to hear "complete"
  // and hid both the "还有更多" card and the "继续看后面的文件" button while
  // the subfolder's files were silently missing from the list.
  const edge = join(root, 'edge')
  await mkdir(join(edge, 'a_sub'), { recursive: true })
  await writeFile(join(edge, 'a_sub', 'inside.log'), Buffer.alloc(5000))
  for (const n of ['b0', 'b1', 'b2']) await writeFile(join(edge, n + '.log'), Buffer.alloc(5000))
  const edgeOut = await scanRoots([edge], { maxEntries: 3 })
  check('a cap reached on the folder last entry still says more is waiting in subfolders',
    edgeOut.rows.length === 3 && edgeOut.rows.every((r) => !r.path.includes('a_sub'))
    && edgeOut.truncated === true, JSON.stringify({ rows: edgeOut.rows.map((r) => r.path), truncated: edgeOut.truncated }))
  const edgeMore = await scanRoots([edge], { maxEntries: 3, ignore: edgeOut.rows.map((r) => r.path) })
  check('looking further reaches the subfolder that was still waiting',
    edgeMore.rows.length === 1 && edgeMore.rows[0].path.includes('a_sub') && edgeMore.truncated === false)

  // "Look further": a second pass skips what the page already showed and fills
  // the cap with new files instead of repeating the same ones for ever.
  const wide = join(root, 'wide')
  await mkdir(wide, { recursive: true })
  for (const n of ['a', 'b', 'c', 'd']) await writeFile(join(wide, n + '.log'), Buffer.alloc(5000))
  const firstBatch = await scanRoots([wide], { maxEntries: 2 })
  const seen = firstBatch.rows.map((r) => r.path)
  const secondBatch = await scanRoots([wide], { maxEntries: 2, ignore: seen })
  check('the next batch lists files the first batch did not', seen.length === 2 && secondBatch.rows.length === 2
    && secondBatch.rows.every((r) => !seen.includes(r.path)))
  check('the next batch says it is complete when nothing is left', secondBatch.truncated === false)

  const guarded = await scanRoots([join(root, 'nope'), join(ROOT, 'Windows'), join(homedir(), '.dsh')], {})
  check('missing folders are reported, not fatal', guarded.warnings.some((w) => w.reason === 'not found'))
  check('windows folder is refused', guarded.warnings.some((w) => /system folder/.test(w.reason)))
  check('dsh folder is refused', guarded.warnings.some((w) => /belongs to DSH/.test(w.reason)))
  check('refused roots produce no rows', guarded.rows.length === 0)
  // A drive root is still the whole drive when the user picked it through the
  // folder picker and it arrived as "C:\" or "C:/". The guard used to compare
  // the raw trailing-separator spelling against /^[a-z]:$/, so those two
  // slipped through and the walk went on into Program Files and Windows.
  if (sep === '\\') {
    for (const bad of ['C:\\', 'C:/', 'c:\\\\']) {
      const wholeDrive = await scanRoots([bad], { maxEntries: 4, maxDepth: 1 })
      check('the whole drive is refused even when written as ' + JSON.stringify(bad),
        wholeDrive.rows.length === 0 && wholeDrive.warnings.some((w) => /whole drive/.test(w.reason)),
        JSON.stringify({ rows: wholeDrive.rows.length, warnings: wholeDrive.warnings }))
    }
    const uncRoots = splitRoots(['\\\\filesrv\\share', '\\\\filesrv\\other', '\\\\FILESRV\\SHARE\\'])
    check('two UNC share roots are not collapsed into one by dedupe',
      uncRoots.take.length === 2 && uncRoots.take[1] === '\\\\filesrv\\other', JSON.stringify(uncRoots))
  }
  const split = splitRoots([join(ROOT, 'a'), join(ROOT, 'b'), join(ROOT, 'c'), join(ROOT, 'd'), join(ROOT, 'e')])
  check('a scan takes four folders and names the rest', split.take.length === 4 && split.extra.length === 1 && /e$/.test(split.extra[0]))
  await rm(root, { recursive: true, force: true })
}

// Node 14 in CI has no global AbortController; the review path only needs
// abort + one listener.
if (typeof AbortController !== 'function') {
  globalThis.AbortController = class {
    constructor() {
      const listeners = []
      this.signal = {
        aborted: false,
        addEventListener(_, fn) { listeners.push(fn) },
        removeEventListener(_, fn) { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1) },
      }
      this.abort = () => {
        if (this.signal.aborted) return
        this.signal.aborted = true
        for (const fn of listeners.slice()) fn()
      }
    }
  }
}

// Stopping a review on purpose must not look like a batch that failed.
{
  const hangCtx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'fake' }) }
      if (name !== 'llm') return null
      return {
        async prepareCall() {
          return {
            config: {},
            async *stream(opts) {
              yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5, reasoningTokens: 0 } }
              await new Promise((resolve) => {
                if (opts.signal.aborted) resolve()
                else opts.signal.addEventListener('abort', resolve, { once: true })
              })
              throw new Error('aborted')
            },
          }
        },
      }
    },
  }
  const tomorrow = Date.now() - 86400000
  const rows = [1, 2, 3].map((i) => ({ path: 'C:/x/f' + i + '.tmp', size: 9000, mtime: tomorrow, tier: 'safe', ruleTier: 'safe' }))
  const stop = new AbortController()
  const review = await (async () => {
    setTimeout(() => stop.abort(), 30)
    return reviewRows(hangCtx, rows, { concurrency: 1, signal: stop.signal })
  })()
  check('stopping a review is not counted as a failed batch', review.failed === 0 && review.errors.length === 0, JSON.stringify(review.errors))
  check('stopping a review still reports the tokens the stopped call spent',
    review.usage.totalTokens === 5 && review.usage.inputTokens === 3 && review.usage.outputTokens === 2, JSON.stringify(review.usage))
  let cancelMsg = ''
  let cancelUsage = null
  const stop2 = new AbortController()
  setTimeout(() => stop2.abort(), 30)
  try { await askBatch(hangCtx, rows.slice(0, 1), 0, { signal: stop2.signal }) } catch (err) { cancelMsg = String(err && err.message); cancelUsage = err && err.usage }
  check('a stopped call says cancelled, not timed out', /cancel/i.test(cancelMsg) && !/timed out/i.test(cancelMsg), cancelMsg)
  check('a cancelled call error keeps the tokens it spent', !!cancelUsage && cancelUsage.totalTokens === 5, cancelUsage)
  const quietCtx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'fake' }) }
      if (name !== 'llm') return null
      return {
        async prepareCall() {
          return {
            config: {},
            async *stream(opts) {
              yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5, reasoningTokens: 0 } }
              await new Promise((resolve) => {
                if (opts.signal.aborted) resolve()
                else opts.signal.addEventListener('abort', resolve, { once: true })
              })
            },
          }
        },
      }
    },
  }
  const stop3 = new AbortController()
  let batchesSeen = 0
  const quiet = await (async () => {
    setTimeout(() => stop3.abort(), 30)
    return reviewRows(quietCtx, rows, { concurrency: 1, signal: stop3.signal, onBatch: () => { batchesSeen += 1 } })
  })()
  check('a stream that ends on stop reports no batch and leaves rows unreviewed',
    quiet.failed === 0 && batchesSeen === 0 && quiet.rows.every((r) => !r.reviewed),
    'batches=' + batchesSeen + ' reviewed=' + JSON.stringify(quiet.rows.map((r) => r.reviewed)))
  check('a stream that ends quietly on stop still reports the tokens it spent',
    quiet.usage.totalTokens === 5 && quiet.usage.inputTokens === 3 && quiet.usage.outputTokens === 2, JSON.stringify(quiet.usage))
}

// A delete can land while the model is still reading the list. The batch that
// lands afterwards must not put the moved files back on the page.
{
  const notes = Array.from({ length: 31 }, (_, i) => '#' + (i + 1) + ' S 临时文件，可以删').join('\n')
  const answeringCtx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'fake' }) }
      if (name !== 'llm') return null
      return {
        async prepareCall() {
          return {
            config: {},
            async *stream() { yield { type: 'text-delta', text: notes } },
          }
        },
      }
    },
  }
  const rows = Array.from({ length: 31 }, (_, i) => ({
    key: 'k' + i, path: 'C:/x/file' + i + '.tmp', size: 9000, mtime: Date.now() - 86400000,
    tier: 'safe', ruleTier: 'safe', note: '', reviewed: false,
  }))
  const live = new Set(rows.map((r) => r.key))
  let last = []
  const cut = await reviewRows(answeringCtx, rows, {
    concurrency: 1,
    alive: () => [...live],
    onBatch: (list) => {
      last = list.map((r) => r.key)
      if (list.length && !live.has('gone')) { live.delete('k5'); live.add('gone') }
    },
  })
  check('a file deleted mid-review does not come back in later batches', !last.includes('k5'), last.join(','))
  check('the finished review also leaves the deleted file out', cut.rows.length === 30 && !cut.rows.some((r) => r.key === 'k5'))
}

// ── overlapping folders do not list a file twice ──────────────────────────
{
  const parent = join(tmpdir(), 'sweeper-disk-overlap-' + Date.now())
  const child = join(parent, 'inner')
  await mkdir(child, { recursive: true })
  const shared = join(child, 'big.bin')
  await writeFile(shared, Buffer.alloc(9000, 1))

  const twice = splitRoots([parent, parent + sep])
  check('the same folder added twice is one folder', twice.take.length === 1, JSON.stringify(twice.take))

  const out = await scanRoots([parent, child], { maxEntries: 100 })
  const hits = out.rows.filter((r) => r.path === shared || r.path.endsWith(sep + 'big.bin'))
  check('a file under two overlapping folders is listed once', hits.length === 1, 'listed ' + hits.length + 'x')

  const counted = out.rows.filter((r) => r.path.endsWith('big.bin')).reduce((n, r) => n + (r.size || 0), 0)
  check('and its bytes are counted once', counted === 9000, String(counted))
  await rm(parent, { recursive: true, force: true })
}

// ── a folder row does not pretend to be an empty file ─────────────────────
{
  const proj = join(tmpdir(), 'sweeper-disk-folder-' + Date.now())
  await mkdir(join(proj, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(proj, 'node_modules', 'pkg', 'index.js'), 'x'.repeat(9000))
  const out = await scanRoots([proj], { maxEntries: 100 })
  const dirRow = out.rows.find((r) => r.dir)
  check('a folder appears in the list', !!dirRow, out.rows.map((r) => r.path).join(','))
  check('a folder says its size is unknown, not 0 B', dirRow && dirRow.size === null, dirRow && String(dirRow.size))
  check('a folder keeps a real modification time', dirRow && dirRow.mtime > 0, dirRow && String(dirRow.mtime))
  await rm(proj, { recursive: true, force: true })
}

// ── DSH state is never offered ────────────────────────────────────────────
{
  const base = await mkdtemp(join(tmpdir(), 'sweeper-disk-state-'))
  const home = join(base, 'home')
  await mkdir(join(home, 'sessions'), { recursive: true })
  await writeFile(join(home, 'sessions', 'session.jsonl'), 'x'.repeat(9000))
  await writeFile(join(base, 'loose.tmp'), 'y'.repeat(9000))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const picked = await scanRoots([home], { maxEntries: 100 })
    check('picking DSH state itself yields no candidates', picked.rows.length === 0, picked.rows.map((r) => r.path).join(','))
    check('and says why it was skipped', picked.warnings.some((w) => /DSH state/i.test(String(w && w.reason))))
    const parent = await scanRoots([base], { maxEntries: 100 })
    check('a parent folder does not walk into DSH state', !parent.rows.some((r) => r.path.startsWith(home)), parent.rows.map((r) => r.path).join(','))
    check('the unrelated file next to it is still offered', parent.rows.some((r) => r.path.endsWith('loose.tmp')))
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    await rm(base, { recursive: true, force: true })
  }
}

// A folder row used to show an invented age, and the folder itself was handed
// to the model: tokens spent on a row the page will never let anyone select.
{
  const now = Date.UTC(2026, 11, 1)
  const old = now - 5 * 864e5
  check('a file five days old is five days old', ageDays({ path: 'a', mtime: old }, now) === 5)
  check('a folder has no age to show', ageDays({ path: 'd', dir: true, mtime: old }, now) === null)
  check('a row without a date shows none', ageDays({ path: 'b', mtime: 0 }, now) === null)
  const input = [{ key: 'f1', path: 'f1' }, { key: 'd1', path: 'd1', dir: true }, { key: 'f2', path: 'f2' }]
  const sendable = reviewableRows(input)
  check('the model is only asked about files', sendable.length === 2 && sendable.every((r) => !r.dir))
  const answers = [{ key: 'f1', note: 'x', reviewed: true }, { key: 'f2', note: 'y', reviewed: true }]
  const merged = mergeReviewed(input, answers)
  check('answers land back on their rows, folders untouched', merged.map((r) => r.note || '').join(',') === 'x,,y' && merged[1].dir === true)
}

// A root that names a file is not a folder: it used to be dropped without a
// word, so the page looked empty instead of saying the path was wrong.
{
  const base = await mkdtemp(join(tmpdir(), 'dsh-sweeper-rootfile-'))
  try {
    const file = join(base, 'not-a-folder.txt')
    await writeFile(file, 'x'.repeat(9000))
    const out = await scanRoots([file], { maxEntries: 10 })
    check('a file given as a folder is not scanned', out.rows.length === 0, out.rows.map((r) => r.path).join(','))
    check('and the page is told why', out.warnings.some((w) => /not a folder/i.test(String(w && w.reason))), JSON.stringify(out.warnings))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

// The section headers promise what can be selected, and the list exists to
// find the space: folders must not be counted, and the biggest file leads.
{
  const counts = tierCounts([
    { tier: 'safe', size: 100 },
    { tier: 'safe', size: 900, dir: true },
    { tier: 'moderate', size: 0 },
  ])
  check('folders are not counted as selectable files', counts.safe.count === 1 && counts.safe.bytes === 100, JSON.stringify(counts.safe))
  const open = [{ key: 'a', path: 'a', reviewed: true }, { key: 'b', path: 'b' }, { key: 'd', path: 'd', dir: true }]
  const first = [{ key: 'a', path: 'a', size: 10, reviewed: true, note: 'x' }, { key: 'b', path: 'b', size: 30 }]
  const second = [{ key: 'b', path: 'b', size: 30 }, { key: 'c', path: 'c', size: 20 }]
  const joined = appendRows(first, second)
  check('a later batch is added, not swapped in', joined.length === 3 && joined[0].key === 'b', joined.map((r) => r.key).join(','))
  check('adding the same file twice keeps one row and its note', joined.filter((r) => r.key === 'b').length === 1 && first[0].note === 'x')
  const todo = unreviewedRows(open)
  check('only files without a note are asked again', todo.length === 1 && todo[0].key === 'b')

  const base = await mkdtemp(join(tmpdir(), 'dsh-sweeper-order-'))
  try {
    const files = [['small.log', 5000], ['big.log', 40000], ['mid.log', 12000]]
    for (const [name, size] of files) await writeFile(join(base, name), 'x'.repeat(size))
    const out = await scanRoots([base], { maxEntries: 10 })
    check('the list is biggest-first', out.rows.length === 3 && out.rows[0].size === 40000 && out.rows[2].size === 5000, out.rows.map((r) => r.size).join(','))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

// ── limits ─────────────────────────────────────────────────────────────────
{
  // "Look further" merges two batches on one page, so a selection can hold
  // more rows than one scan lists. The mover's limit must stay above the
  // scanner's, or "select all" is refused on the list the page just built.
  check('one move may span several scan batches', MAX_MOVE_BATCH > MAX_ENTRIES, MAX_MOVE_BATCH + ' vs ' + MAX_ENTRIES)
}

// ── hidden folders ─────────────────────────────────────────────────────────
{
  // Dot folders are skipped without walking into them (a .venv can hold a
  // whole toolchain). Silently skipping is the same lie as a short list: the
  // page has to say that something was passed over.
  const base = await mkdtemp(join(tmpdir(), 'dsh-sweeper-hidden-'))
  try {
    await mkdir(join(base, '.venv'), { recursive: true })
    await writeFile(join(base, '.venv', 'huge.bin'), 'x'.repeat(20000))
    await writeFile(join(base, 'keep.log'), 'x'.repeat(5000))
    const out = await scanRoots([base], { maxEntries: 10 })
    check('hidden folders are not walked', !out.rows.some((r) => String(r.path).includes('.venv')))
    check('and the page is told they were skipped', out.warnings.some((w) => w && w.reason === 'skipped hidden folders' && w.count === 1), JSON.stringify(out.warnings))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

if (fails.length) {
  console.error('\n' + fails.length + ' disk assertion(s) failed: ' + fails.join(', '))
  process.exitCode = 1
} else {
  // Two clicks on a slow scan (or a second window) must not start two walks:
  // the slower one would overwrite the newer list together with its token.
  const st = { disk: {} }
  check('a scan starts when nothing else is scanning', beginScan(st) === true, JSON.stringify(st.disk))
  check('a second scan is refused while the first is running', beginScan(st) === false, JSON.stringify(st.disk))
  endScan(st)
  check('the guard clears when the scan finishes', beginScan(st) === true, JSON.stringify(st.disk))
  endScan(st)

  // Deleting the same file from the report or the deep tab leaves the disk
  // tab holding a row for a file that is already in the trash: it can only be
  // refused on the next click. Every delete path goes through forgetPaths, so
  // the drop lives next to the other list helpers and is tested here.
  const rowsNow = [
    { key: 'c:\\temp\\a.tmp', path: 'C:\\Temp\\a.tmp' },
    { key: 'c:\\temp\\b.tmp', path: 'C:\\Temp\\b.tmp' },
  ]
  const dropped = dropRowsByPath(rowsNow, ['C:\\Temp\\a.tmp', 'C:\\Nope\\c.tmp'])
  check('a moved file leaves the disk list', dropped.length === 1 && dropped[0].key === 'c:\\temp\\b.tmp', JSON.stringify(dropped))
  check('an unrelated path does not empty the list', dropRowsByPath(rowsNow, []).length === 2)

  // The host learns one more thing than "moved": a selected file that is no
  // longer on disk was refused with "the file is gone". Keeping that row means
  // the page offers a file that does not exist until the next scan.
  const keyed = [
    { key: 'disk:c:\\temp\\a.tmp', path: 'C:\\Temp\\a.tmp' },
    { key: 'disk:c:\\temp\\b.tmp', path: 'C:\\Temp\\b.tmp' },
  ]
  const byKey = dropRowsByKeys(keyed, ['disk:c:\\temp\\a.tmp'])
  check('keys the host proved gone leave the list', byKey.length === 1 && byKey[0].key === 'disk:c:\\temp\\b.tmp', JSON.stringify(byKey))
  check('no gone keys keeps every row', dropRowsByKeys(keyed, []).length === 2)
  const goneState = {
    disk: {
      rows: [
        { key: 'disk:c:\\temp\\a.tmp', reviewed: true },
        { key: 'disk:c:\\temp\\b.tmp', reviewed: false },
      ],
      review: { reviewed: 1, total: 2 },
    },
  }
  check('a vanished key is dropped from the state', forgetGoneRows(goneState, ['disk:c:\\temp\\a.tmp']) === true && goneState.disk.rows.length === 1, JSON.stringify(goneState.disk))
  check('and the notes count follows the remaining rows', goneState.disk.review.reviewed === 0, JSON.stringify(goneState.disk.review))
  check('a key that is not in the list changes nothing', forgetGoneRows(goneState, ['disk:c:\\temp\\zzz.tmp']) === false && goneState.disk.rows.length === 1)

  console.log('\ndisk OK')
}
