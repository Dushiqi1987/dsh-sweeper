/**
 * Offline test for the quarantine: it must move rather than delete, restore the
 * exact bytes, and refuse two operations on one batch at the same time.
 *
 *   node test/trash.mjs
 */

import { mkdtemp, mkdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keyOf } from './helpers.mjs'

const root = await mkdtemp(join(tmpdir(), 'dsh-sweeper-trash-'))
process.env.DSH_HOME = join(root, 'home')

const { quarantine, restore, purge, purgeAll, listBatches, trashRoot, rejectionReason, moveReason, countFiles, moveFile, MOVE_GROUP } = await import('../lib/trash.js')
const { normKey } = await import('../lib/paths.js')

const fails = []
const check = (name, ok, detail) => {
  if (ok) console.log('  ✓ ' + name)
  else { console.log('  ✗ ' + name + (detail ? '  [' + detail + ']' : '')); fails.push(name) }
}

const work = join(root, 'work')
await mkdir(join(work, 'nested'), { recursive: true })
const fileA = join(work, 'a.txt')
const fileB = join(work, 'nested', 'b.txt')
const payload = 'hello world\n'
await writeFile(fileA, payload)
await writeFile(fileB, payload)

const item = (p, size) => ({ key: keyOf(p), path: p, size, tier: 'safe', kind: 'scratch', mtime: Date.now() })
const batch = await quarantine([item(fileA, payload.length), item(fileB, payload.length)], { note: 'test' })

check('quarantine returns a batch', !!(batch && batch.batch && batch.batch.count === 2), JSON.stringify(batch && batch.batch))
check('the files really left their old place', await readFile(fileA, 'utf8').then(() => false).catch(() => true))
check('the batch shows up in the list', (await listBatches()).length === 1)
check('trash lives under DSH_HOME', normKey(trashRoot()).startsWith(normKey(process.env.DSH_HOME)))

const restored = await restore(batch.batch.id)
check('restore puts both back', restored.restored === 2, 'restored=' + restored.restored)
check('restore names the files it put back', Array.isArray(restored.restoredPaths) && restored.restoredPaths.length === 2,
  JSON.stringify(restored.restoredPaths))
check('the bytes survive the round trip', (await readFile(fileA, 'utf8')) === payload)
check('a fully restored batch disappears from the list', (await listBatches()).length === 0)

// A scan that went stale: the file changed between the scan and the cleanup.
// Nothing can move; the caller needs the per-file reason, not a 500 telling the
// user to retry something that will never succeed.
const staleFile = join(work, 'stale.txt')
await writeFile(staleFile, payload)
const batchesBefore = (await listBatches()).length
const staleOut = await quarantine([item(staleFile, payload.length + 5)], { note: 'stale' })
check('a pass where every file changed returns no batch', staleOut.batch === null, JSON.stringify(staleOut.batch))
check('the per-file reason survives the empty pass', !!(staleOut.failed && staleOut.failed[0] && /changed size/.test(staleOut.failed[0].reason)),
  JSON.stringify(staleOut.failed))
check('the file is still where it was', (await readFile(staleFile, 'utf8')) === payload)
check('no empty batch is left behind', (await listBatches()).length === batchesBefore)

// Half a batch can fail (one file changed while the batch was in flight). The
// result must name only the file it actually moved, because the server forgets
// by movedPaths: naming the failed one would erase a row whose file is still
// on disk.
const mixedGood = join(work, 'mixed-good.txt')
const mixedStale = join(work, 'mixed-stale.txt')
await writeFile(mixedGood, payload)
await writeFile(mixedStale, payload)
const mixed = await quarantine([item(mixedGood, payload.length), item(mixedStale, payload.length + 3)], { note: 'mixed' })
check('a partly failed batch names only the file it moved', mixed.moved.length === 1 && mixed.moved[0] === keyOf(mixedGood) &&
  mixed.movedPaths.length === 1 && mixed.movedPaths[0] === mixedGood && mixed.failed.length === 1 && mixed.failed[0].path === mixedStale,
  JSON.stringify({ moved: mixed.moved, movedPaths: mixed.movedPaths, failed: mixed.failed }))
check('the failed file is left out of movedPaths so it stays listed', !mixed.movedPaths.includes(mixedStale) && await readFile(mixedStale, 'utf8') === payload)
// Restore the one moved file so the batches added below are the only ones left.
const mixedBack = await restore(mixed.batch.id)
check('the moved half of a partly failed batch restores cleanly', mixedBack.restored === 1 && (await readFile(mixedGood, 'utf8')) === payload, JSON.stringify(mixedBack))

// A crash between moving a file and recording it leaves a batch whose manifest
// has no entries and no journal line. Restoring it would have to guess, and the
// code deletes a batch it considers fully restored: that would lose the file.
const orphanId = 'mw' + Date.now().toString(36).slice(-6) + '-' + Math.random().toString(36).slice(2, 8)
const orphanDir = join(trashRoot(), orphanId)
await mkdir(orphanDir, { recursive: true })
await writeFile(join(orphanDir, 'manifest.json'), JSON.stringify({
  id: orphanId, createdAt: Date.now(), kind: 'quarantine', note: '', plugin: 'dsh-sweeper', entries: [],
}))
await writeFile(join(orphanDir, '0001-lost.txt'), 'stranded bytes')
const orphanListed = (await listBatches()).find((b) => b.id === orphanId)
check('a batch with no entries still reports what it holds', !!orphanListed && orphanListed.count === 1 && orphanListed.bytes === 14,
  JSON.stringify(orphanListed))
check('and is marked stranded', !!orphanListed && orphanListed.stranded === true)
let refused = null
try { await restore(orphanId) } catch (err) { refused = err }
check('restore refuses instead of deleting unrecorded files', !!refused && refused.status === 409, refused && refused.message)
check('the stranded file is still there', (await readFile(join(orphanDir, '0001-lost.txt'), 'utf8')) === 'stranded bytes')
check('purge can still discard it', !!(await purge(orphanId)) && !(await listBatches()).some((b) => b.id === orphanId))

// A crash can land after a few files of one move group were journalled but
// before the rest were recorded. The manifest is still empty, entriesOf()
// returns only the journalled entries, and the remaining payload sits in the
// batch with no record. Only looking for strays when there are zero entries
// let restore() put the recorded file back and then rm the whole batch —
// silently deleting the unrecorded payload. A partial batch is still stranded.
const partialId = 'mw' + Date.now().toString(36).slice(-6) + '-' + Math.random().toString(36).slice(2, 8)
const partialDir = join(trashRoot(), partialId)
const recordedOrig = join(work, 'recorded-restore.txt')
const recordedRel = '0001-recorded.txt'
const lostRel = '0002-unrecorded.txt'
await mkdir(partialDir, { recursive: true })
await writeFile(join(partialDir, 'manifest.json'), JSON.stringify({
  id: partialId, createdAt: Date.now(), kind: 'quarantine', note: '', plugin: 'dsh-sweeper', entries: [],
}))
await writeFile(join(partialDir, 'journal.jsonl'), JSON.stringify({
  key: null, orig: recordedOrig, rel: recordedRel, size: 8, mtime: Date.now(), tier: null, reasons: [], at: Date.now(),
}) + '\n')
await writeFile(join(partialDir, recordedRel), 'recorded')
await writeFile(join(partialDir, lostRel), 'unrecorded bytes')
const partialListed = (await listBatches()).find((b) => b.id === partialId)
check('a batch with a partial journal still reports every payload it holds', !!partialListed && partialListed.count === 2,
  JSON.stringify(partialListed))
check('and is marked stranded when one payload has no record', !!partialListed && partialListed.stranded === true)
let partialRefused = null
try { await restore(partialId) } catch (err) { partialRefused = err }
check('restore refuses a partly recorded batch instead of deleting its unrecorded file',
  !!partialRefused && partialRefused.status === 409, partialRefused && partialRefused.message)
check('both payloads are left in the batch after the refusal',
  (await readFile(join(partialDir, recordedRel), 'utf8')) === 'recorded' &&
  (await readFile(join(partialDir, lostRel), 'utf8')) === 'unrecorded bytes')
check('the recorded file was not moved back by the refused restore',
  await stat(recordedOrig).then(() => false).catch(() => true))
check('purge can still discard the partly recorded batch', !!(await purge(partialId)) && !(await listBatches()).some((b) => b.id === partialId))

// restore vs purge on the same batch: exactly one may win.
const again = await quarantine([item(fileA, payload.length)], { note: 'race' })
const id = again.batch.id
const results = await Promise.allSettled([restore(id), purge(id)])
const okCount = results.filter((r) => r.status === 'fulfilled').length
const rejected = results.find((r) => r.status === 'rejected')
check('one of restore/purge wins, the other is refused', okCount === 1, 'fulfilled=' + okCount)
check('the loser gets a 409, not a stack trace', !!(rejected && rejected.reason && rejected.reason.status === 409),
  rejected && rejected.reason && String(rejected.reason.message))

// A torn manifest must not hide the files: the page has to show the batch so
// the disk can still be reclaimed, and must refuse to promise a restore.
const damaged = await quarantine([item(fileA, payload.length)], { note: 'damaged' })
await writeFile(join(trashRoot(), damaged.batch.id, 'manifest.json'), '{"entries": [', 'utf8')
const listed = (await listBatches()).find((b) => b.id === damaged.batch.id)
check('a corrupt manifest is reported, not skipped', !!listed && listed.damaged === true, JSON.stringify(listed))
check('the damaged batch still counts its files', !!listed && listed.count === 1, listed && String(listed.count))
const noTmp = await readFile(join(trashRoot(), damaged.batch.id, 'manifest.json.tmp')).then(() => 'left behind').catch(() => '')
check('the atomic writer leaves no temporary file', noTmp === '', noTmp)

// Purging something that is already gone says so instead of claiming success.
const missing = await purge('mnever0-xxxxxx')
check('purging a vanished batch reports missing', missing.purged === false && missing.missing === true, JSON.stringify(missing))

// A damaged batch still has to be deletable: an unreadable manifest used to be
// read as "the batch is gone", so the one path a user has to reclaim that space
// answered 404 after the files were already deleted.
const gone = await purge(damaged.batch.id)
check('a damaged batch can still be purged', gone.purged === true && gone.missing === false, JSON.stringify(gone))
check('and the purge counts the files it removed', gone.count === 1, String(gone.count))
check('the damaged batch is off the list afterwards', (await listBatches()).length === 0)

// Clicking delete twice (two tabs, or an impatient double click) must not look
// like a crash the second time.
await writeFile(fileA, payload)
const twice = await quarantine([item(fileA, payload.length)], { note: 'twice' })
const firstPurge = await purge(twice.batch.id)
// A purge is unrecoverable: it has to name the paths it destroyed so the page
// can drop rows that would otherwise fail on click.
check('a purge names the paths it destroyed',
  Array.isArray(firstPurge.paths) && firstPurge.paths.includes(fileA), JSON.stringify(firstPurge.paths))
const second = await purge(twice.batch.id)
check('purging the same batch twice answers missing the second time',
  second.purged === false && second.missing === true, JSON.stringify(second))

// The protected-root check compared with a Windows-shaped normaliser, so on a
// POSIX host `DSH_HOME` never matched and its files were not refused at all.
{
  const inside = join(process.env.DSH_HOME, 'session-state.json')
  await writeFile(inside, 'state')
  const reason = await rejectionReason(inside)
  check('a file inside DSH_HOME is refused', reason === 'inside DSH state', 'reason=' + reason)
  const agents = join(process.env.HOME || process.env.USERPROFILE || tmpdir(), '.agents', 'note.md')
  const reason2 = await rejectionReason(agents)
  check('a path in ~/.agents is refused too', /inside DSH state|gone/.test(String(reason2)), 'reason=' + reason2)
}

// A malformed batch id used to surface as a 500, which reads like a server
// fault and invites a retry that can never work.
{
  const statusOf = async (fn) => { try { await fn(); return 0 } catch (e) { return (e && e.status) || 0 } }
  check('restoring a malformed batch id is a client error',
    (await statusOf(() => restore('nope'))) === 400)
  check('purging a malformed batch id is a client error',
    (await statusOf(() => purge('nope'))) === 400)
  check('quarantining nothing is a client error',
    (await statusOf(() => quarantine([]))) === 400)
}

// Rewriting the manifest after every file is O(n²): a 5,000-file batch wrote
// gigabytes. Entries go to an append-only journal, folded once at the end.
{
  const dir = join(root, 'journal-work')
  await mkdir(dir, { recursive: true })
  const paths = []
  for (let i = 0; i < 4; i++) {
    const p = join(dir, 'j-' + i + '.log')
    await writeFile(p, 'p' + i)
    paths.push(p)
  }
  const res = await quarantine(paths.map((p) => ({ path: p, key: keyOf(p), size: 2 })), { note: 'journal' })
  const batchDir = join(trashRoot(), res.batch.id)
  let journalThere = true
  try { await readFile(join(batchDir, 'journal.jsonl')) } catch { journalThere = false }
  const manifest = JSON.parse(await readFile(join(batchDir, 'manifest.json'), 'utf8'))
  check('a finished batch has no journal left behind', !journalThere)
  check('a finished batch still lists every entry in the manifest', manifest.entries.length === 4, 'entries=' + manifest.entries.length)

  // A batch that died before folding: manifest says zero, the journal knows.
  const half = 'mtest00-halfaa'
  const halfDir = join(trashRoot(), half)
  await mkdir(halfDir, { recursive: true })
  await writeFile(join(halfDir, 'manifest.json'), JSON.stringify({ id: half, createdAt: 1, kind: 'quarantine', note: '', entries: [] }))
  const original = join(root, 'half-original.txt')
  await writeFile(join(halfDir, '0001-half-original.txt'), 'bytes')
  const entry = { key: original, orig: original, rel: '0001-half-original.txt', size: 5, mtime: 1, tier: 'safe', reasons: [], at: 1 }
  await writeFile(join(halfDir, 'journal.jsonl'), JSON.stringify(entry) + '\n')
  const batches = await listBatches()
  const seen = batches.find((b) => b.id === half)
  check('a batch that never folded is still visible', !!seen && seen.count === 1, JSON.stringify(seen))
  const back = await restore(half)
  check('a batch that never folded still restores', back.restored === 1, JSON.stringify(back))
  check('the restored bytes are the original bytes', (await readFile(original, 'utf8')) === 'bytes')
}

// A batch that died before folding keeps its entries only in the journal.
// Purging it read manifest.entries (empty), removed the files and answered
// "0 files / 0 B / no paths" - so the disk page and the report kept offering
// files that could no longer be restored.
{
  const box = join(work, 'journal-purge')
  await mkdir(box, { recursive: true })
  const half = 'mtest00-halfpurge'
  const dir = join(trashRoot(), half)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ id: half, createdAt: 3, kind: 'quarantine', note: '', entries: [] }))
  const originals = []
  let lines = ''
  for (let i = 0; i < 3; i++) {
    const orig = join(box, 'jp-' + i + '.log')
    await writeFile(orig, 'x'.repeat(10 + i))
    originals.push(orig)
    const rel = '000' + (i + 1) + '-jp-' + i + '.log'
    await writeFile(join(dir, rel), 'x'.repeat(10 + i))
    lines += JSON.stringify({ key: orig, orig, rel, size: 10 + i, mtime: 1, tier: 'safe', reasons: [], at: 1 }) + '\n'
  }
  await writeFile(join(dir, 'journal.jsonl'), lines)
  const listed = (await listBatches()).find((b) => b.id === half)
  check('a journal-only batch lists the files only its journal names', !!listed && listed.count === 3 && listed.bytes === 33, JSON.stringify(listed))
  const seen = []
  const done = await purge(half, { onProgress: (p) => seen.push(p) })
  check('purging a batch that never folded counts the files its journal names',
    done.purged === true && done.count === 3 && done.bytes === 33, JSON.stringify(done))
  check('a journal-only purge names every path it made unrecoverable',
    Array.isArray(done.paths) && done.paths.length === 3 && originals.every((p) => done.paths.includes(p)), JSON.stringify(done.paths))
  check('a journal-only purge reports progress while it deletes', seen.length >= 1 && seen[seen.length - 1].done === 3, JSON.stringify(seen))
  check('the journal-only batch is really gone after its purge', !(await listBatches()).some((b) => b.id === half))
}

// A damaged batch is recounted on every /trash poll; without a cap a batch
// holding tens of thousands of files turns the trash tab into a disk walk.
{
  const dir = join(root, 'count-cap')
  await mkdir(dir, { recursive: true })
  for (let i = 0; i < 6; i++) await writeFile(join(dir, 'c-' + i + '.bin'), 'x')
  const capped = await countFiles(dir, 4)
  check('counting stops at the cap', capped.count === 4 && capped.capped === true, JSON.stringify(capped))
  const whole = await countFiles(dir, 10)
  check('counting below the cap is exact', whole.count === 6 && whole.capped === false, JSON.stringify(whole))
}

// Bytes in a damaged batch were added up from the top level only, so a batch
// whose payload lived in a subdirectory showed "2 files · 0 B" right before the
// permanent-delete dialog. Count and size now come from the same walk.
{
  await mkdir(trashRoot(), { recursive: true })
  const dir = join(trashRoot(), 'mtestdmg-aaaaaa')
  await mkdir(join(dir, 'sub'), { recursive: true })
  await writeFile(join(dir, 'manifest.json'), '{"entries": [', 'utf8')
  await writeFile(join(dir, 'top.bin'), Buffer.alloc(500))
  await writeFile(join(dir, 'sub', 'nested.bin'), Buffer.alloc(1000))
  const row = (await listBatches()).find((b) => b.id === 'mtestdmg-aaaaaa')
  check('a damaged batch sums bytes across subdirectories', !!row && row.bytes === 1500, row && String(row.bytes))
  check('and the size is only a floor when counting stopped early', !!row && row.bytesCapped === row.countCapped, JSON.stringify(row && { c: row.countCapped, b: row.bytesCapped }))
}

check('a bare errno becomes a sentence', moveReason({ code: 'EPERM' }) === 'permission denied while moving the file')
check('an unknown errno still names itself', moveReason({ code: 'EWHATEVER' }) === 'EWHATEVER')
check('a plain error keeps its message', moveReason(new Error('boom')) === 'Error: boom')

// ── moving across volumes keeps the file's timestamp ──────────────────────
{
  const src = join(work, 'cross-volume.bin')
  await writeFile(src, payload)
  const old = new Date('2020-01-02T03:04:05Z')
  await utimes(src, old, old)
  const dest = join(root, 'home', 'moved.bin')
  const cross = async () => { const e = new Error('cross-device link'); e.code = 'EXDEV'; throw e }
  await moveFile(src, dest, { renameImpl: cross })
  const st = await stat(dest)
  check('a copy move keeps the modification time', Math.abs(st.mtimeMs - old.getTime()) < 1000, String(st.mtimeMs))
  check('a copy move keeps the bytes', (await readFile(dest, 'utf8')) === payload)
  check('a copy move removes the source', await stat(src).then(() => false).catch(() => true))
}

// Issue #111: a candidate under %TEMP% written with an 8.3 short name was
// refused as "crosses a link" on Windows/Node 24 (realpath expanded the short
// name while the raw value kept it), so the whole scan result was
// undeletable. A short name is a name, not a link.
{
  const box = join(root, 'linktest')
  const real = join(box, 'real')
  await mkdir(real, { recursive: true })
  const target = join(real, 'note.txt')
  await writeFile(target, 'note')
  check('a plain file passes the safety check', (await rejectionReason(target)) === null)
  const link = join(box, 'alias')
  let linked = false
  try { await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir'); linked = true } catch {}
  check('a file through a link is still refused',
    linked ? (await rejectionReason(join(link, 'note.txt'))) === 'path crosses a link or junction' : true, 'linked=' + linked)
  if (process.platform === 'win32') {
    const { spawnSync } = await import('node:child_process')
    let short = ''
    try {
      const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const r = spawnSync(ps, ['-NoProfile', '-Command', `(New-Object -ComObject Scripting.FileSystemObject).GetFile('${target}').ShortPath`], { encoding: 'utf8' })
      short = (r.stdout || '').trim()
    } catch {}
    if (short && normKey(short) !== normKey(target)) {
      const r = await rejectionReason(short)
      check('an 8.3 short path is not mistaken for a link', r === null, 'reason=' + r + ' short=' + short)
    } else console.log('  - 8.3 short names are off on this volume, skipped')
  }
}


// ── moving in groups reports progress, and emptying the trash is one call ────
{
  await purgeAll() // earlier cases leave their own batches behind
  const box = join(work, 'progress')
  await mkdir(box, { recursive: true })
  const files = []
  for (let i = 0; i < 10; i++) {
    const f = join(box, 'p' + i + '.log')
    await writeFile(f, 'x'.repeat(32))
    files.push(item(f, 32))
  }
  const seen = []
  const res = await quarantine(files, { note: 'progress', onProgress: (p) => seen.push(p) })
  check('ten files are moved in groups', (MOVE_GROUP >= 2 ? seen.length >= 2 : seen.length === 1), 'groups=' + seen.length)
  const last = seen[seen.length - 1] || {}
  check('the last progress report reaches the total', last.done === 10 && last.total === 10 && last.failed === 0, JSON.stringify(last))
  check('and the batch really holds ten files', !!res.batch && res.batch.count === 10, JSON.stringify(res.batch))

  const extra = join(box, 'gone.log')
  await writeFile(extra, 'x')
  const gone = item(extra, 1)
  await rm(extra)
  const more = []
  for (let i = 10; i < 14; i++) {
    const f = join(box, 'q' + i + '.log')
    await writeFile(f, 'x'.repeat(32))
    more.push(item(f, 32))
  }
  more.push(gone)
  const partial = await quarantine(more, { note: 'partial', onProgress: (p) => seen.push(p) })
  check('a vanished file is reported and does not block its group', (partial.failed || []).some((f) => f.path === extra) && partial.batch && partial.batch.count === 4, JSON.stringify(partial.failed))

  const all = await purgeAll()
  check('purgeAll empties every batch', all.batches === 2 && all.count === 14 && (await listBatches()).length === 0, JSON.stringify(all))
  check('purgeAll reports the files it made unrecoverable', all.paths.length === 14, String(all.paths.length))
  check('purgeAll sums the bytes', all.bytes === 14 * 32, String(all.bytes))
  const again = await purgeAll()
  check('purging an empty trash answers cleanly', again.batches === 0 && again.count === 0 && again.failed.length === 0, JSON.stringify(again))
}

// ── purging one batch reports where it is, not just where it ended ───────────
{
  const box = join(work, 'purge-progress')
  await mkdir(box, { recursive: true })
  // Forty files is more than one delete group, so there must be a report before the last.
  const total = 40
  const files = []
  for (let i = 0; i < total; i++) {
    const f = join(box, 'u' + i + '.log')
    await writeFile(f, 'x'.repeat(16))
    files.push(item(f, 16))
  }
  const moved = await quarantine(files, { note: 'purge progress' })
  const seen = []
  const gone = await purge(moved.batch.id, { onProgress: (p) => seen.push(p) })
  check('purging one batch reports progress while it runs',
    seen.length >= 2 && seen[0].done > 0 && seen[0].done < seen[0].total && seen[0].total === total, JSON.stringify(seen))
  const last = seen[seen.length - 1] || {}
  check('the last purge report reaches the total', last.done === total && last.total === total && (seen[0] || {}).done < total, JSON.stringify(last))
  check('the batch is gone after a reported purge',
    gone.purged === true && gone.count === total && !(await listBatches()).some((b) => b.id === moved.batch.id), JSON.stringify(gone))
}

// ── a purge that cannot remove every file says what went and what stayed ────
{
  // A folder where a quarantined file used to be cannot be removed by rm()
  // without recursive, so it stands in for a file another program holds open.
  const block = async (p) => {
    await rm(p)
    await mkdir(p)
    await writeFile(join(p, 'child.txt'), 'in the way')
  }
  const unblock = async (p) => {
    await rm(p, { recursive: true, force: true })
    await writeFile(p, 'x'.repeat(16))
  }
  // Forty files span two delete groups. One file per group is blocked.
  const box = join(work, 'purge-blocked')
  await mkdir(box, { recursive: true })
  const files = []
  for (let i = 0; i < 40; i++) {
    const f = join(box, 'b' + i + '.log')
    await writeFile(f, 'x'.repeat(16))
    files.push(item(f, 16))
  }
  const held = await quarantine(files, { note: 'blocked purge' })
  const id = held.batch.id
  const dir = join(trashRoot(), id)
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  const first = manifest.entries[0]
  const second = manifest.entries[35]
  await block(join(dir, first.rel))
  await block(join(dir, second.rel))

  const seen = []
  const part = await purge(id, { onProgress: (p) => seen.push(p) })
  check('a purge that cannot remove every file reports a partial purge',
    part.partial === true && part.purged === false && part.remaining === 2 && part.failed.length === 2, JSON.stringify(part))
  check('it counts and names only the files it really removed',
    part.count === 38 && part.bytes === 38 * 16 && part.paths.length === 38 && !part.paths.includes(first.orig) && !part.paths.includes(second.orig), 'count=' + part.count + ' paths=' + part.paths.length)
  check('the remaining files keep their size and a readable reason',
    part.remainingBytes === 32 && part.failed.every((f) => f.reason === 'the file inside the batch was replaced by a folder'), JSON.stringify(part.failed))
  const lastPart = seen[seen.length - 1] || {}
  check('the progress strip is told how many files did not go',
    lastPart.done === 40 && lastPart.total === 40 && lastPart.failed === 2 && (seen[0] || {}).failed >= 1, JSON.stringify(seen))
  const still = (await listBatches()).find((b) => b.id === id)
  check('the batch stays in the trash and counts only what is left',
    !!still && still.count === 2 && still.bytes === 32, JSON.stringify(still))
  const kept = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  check('the manifest keeps exactly the files that stayed',
    kept.entries.length === 2 && kept.entries.every((e) => e.orig === first.orig || e.orig === second.orig), JSON.stringify(kept.entries))

  // Once nothing blocks it any more, the same batch finishes cleanly.
  await unblock(join(dir, first.rel))
  await unblock(join(dir, second.rel))
  const done = await purge(id)
  check('a blocked batch finishes cleanly once the blocker is gone',
    done.purged === true && done.partial === undefined && done.count === 2 && done.bytes === 32 && done.paths.length === 2 && !(await listBatches()).some((b) => b.id === id), JSON.stringify(done))
}

// ── a batch where nothing could be removed stays refused and uncounted ───────
{
  const box = join(work, 'purge-all-blocked')
  await mkdir(box, { recursive: true })
  const f = join(box, 'one.log')
  await writeFile(f, 'x'.repeat(16))
  const res = await quarantine([item(f, 16)], { note: 'all blocked' })
  const id = res.batch.id
  const dir = join(trashRoot(), id)
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  const p = join(dir, manifest.entries[0].rel)
  await rm(p)
  await mkdir(p)
  await writeFile(join(p, 'child.txt'), 'in the way')
  let err = null
  try { await purge(id) } catch (e) { err = e }
  check('a batch where nothing could be removed is still refused as busy',
    !!err && err.status === 409 && err.code === 'BATCH_IN_USE', err && (err.code + ': ' + err.message))
  const still = (await listBatches()).find((b) => b.id === id)
  check('and nothing was counted as deleted', !!still && still.count === 1, JSON.stringify(still))
  await rm(p, { recursive: true, force: true })
  await writeFile(p, 'x'.repeat(16))
  const retry = await purge(id)
  check('the refused batch can be purged once the file is removable', retry.purged === true && retry.count === 1, JSON.stringify(retry))
}

// ── emptying the trash with one blocked file among several batches ───────────
{
  await purgeAll()
  const mk = async (name, n) => {
    const box = join(work, name)
    await mkdir(box, { recursive: true })
    const files = []
    for (let i = 0; i < n; i++) {
      const f = join(box, 'c' + i + '.txt')
      await writeFile(f, 'y'.repeat(24))
      files.push(item(f, 24))
    }
    const res = await quarantine(files, { note: name })
    return res.batch.id
  }
  const plainA = await mk('all-plain-a', 2)
  const mixed = await mk('all-mixed', 3)
  const plainB = await mk('all-plain-b', 1)
  const dir = join(trashRoot(), mixed)
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  const blocked = manifest.entries[1]
  const bp = join(dir, blocked.rel)
  await rm(bp)
  await mkdir(bp)
  await writeFile(join(bp, 'child.txt'), 'in the way')

  const all = await purgeAll()
  check('purgeAll names the batches that were only partly removed',
    all.partial.length === 1 && all.partial[0].batchId === mixed && all.partial[0].removed === 2 && all.partial[0].remaining === 1
      && all.partial[0].reason === 'the file inside the batch was replaced by a folder', JSON.stringify(all.partial))
  check('purgeAll counts only whole batches as deleted', all.batches === 2 && all.failed.length === 0 && all.missing === 0, JSON.stringify(all))
  check('purgeAll counts and names only the files that really went',
    all.count === 5 && all.bytes === 5 * 24 && all.paths.length === 5 && !all.paths.includes(blocked.orig), 'count=' + all.count + ' paths=' + all.paths.length)
  const remaining = await listBatches()
  check('only the blocked file stays in the trash', remaining.length === 1 && remaining[0].id === mixed && remaining[0].count === 1, JSON.stringify(remaining))

  await rm(bp, { recursive: true, force: true })
  await writeFile(bp, 'y'.repeat(24))
  const again = await purgeAll()
  check('a later purgeAll finishes the batch that was left over', again.partial.length === 0 && again.batches === 1 && again.count === 1 && (await listBatches()).length === 0, JSON.stringify(again))
  check('the plain batches were removed', !(await listBatches()).some((b) => b.id === plainA || b.id === plainB))
}

await rm(root, { recursive: true, force: true })
console.log(fails.length ? '\nFAIL\n- ' + fails.join('\n- ') : '\ntrash OK')
process.exitCode = fails.length ? 1 : 0
