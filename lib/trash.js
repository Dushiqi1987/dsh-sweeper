/**
 * dsh-sweeper · reversible quarantine.
 *
 * Deleting means "move into the plugin's own trash directory", never unlink.
 * Every batch is a directory with a manifest.json; restoring moves files back
 * to their original absolute path and refuses to overwrite anything that
 * reappeared in the meantime. Permanent removal only happens on an explicit
 * purge of a batch.
 */

import { appendFile, copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'

export const MAX_BATCH = 5000

/** Files moved at once: renames are cheap, but a locked file must not block 600. */
export const MOVE_GROUP = 8

/** Files one purge removes before it reports again. Same idea as MOVE_GROUP. */
export const PURGE_GROUP = 32

/** A manifest name is a plain file name inside the batch; never a path. */
function purgeableName(entry) {
  return !!(entry && typeof entry.rel === 'string' && entry.rel && !entry.rel.includes('..') && !entry.rel.includes('/') && !entry.rel.includes('\\'))
}

/**
 * The errno values a move realistically fails with, spelled out. A bare code
 * used to reach the page as 恢复失败：EPERM; the client translates sentences.
 */
export const MOVE_ERRORS = {
  ENOENT: 'the folder for that file is gone',
  EACCES: 'permission denied while moving the file',
  EPERM: 'permission denied while moving the file',
  EBUSY: 'the file is still open by another program',
  ENOSPC: 'the disk is full',
  EISDIR: 'something else is now at that path',
  ENOTDIR: 'something else is now at that path',
  ENAMETOOLONG: 'the path is too long for this file system',
  ERR_FS_EISDIR: 'the file inside the batch was replaced by a folder',
}

export const moveReason = (err) => (err && MOVE_ERRORS[err.code]) || (err && err.code) || String(err)

export function dshHome() {
  const env = process.env.DSH_HOME
  if (env && env.trim()) return resolve(env.trim())
  return join(homedir(), '.dsh')
}

export function trashRoot() {
  return join(dshHome(), 'plugin-data', 'dsh-sweeper', 'trash')
}


import { WIN, isAbsPath, normKey, joinPath, isInside } from './paths.js'

/**
 * Everything that must never be quarantined, independent of what the scan says.
 * Returns null when the path is acceptable, otherwise a short reason.
 */
export async function rejectionReason(p) {
  if (typeof p !== 'string' || !p) return 'empty path'
  const raw = p.trim()
  if (!isAbsPath(raw)) return 'not an absolute path'
  if (raw.includes('..')) return 'path contains ..'
  if (raw.replace(/[.\\ ]+$/, '').length !== raw.replace(/[. ]+$/, '').length) return 'path ends with a dot or space'
  const depth = raw.split(WIN ? /[\\/]+/ : /\/+/).filter(Boolean).length
  if (depth < 3) return 'refuses to touch a drive root or top-level directory'

  const n = normKey(raw)
  for (const root of protectedRoots()) {
    if (isInside(n, root)) return 'inside DSH state'
  }

  if (await crossesLink(raw)) return 'path crosses a link or junction'
  try {
    const st = await lstat(raw)
    if (st.isSymbolicLink()) return 'path crosses a link or junction'
    if (!st.isFile()) return 'not a regular file'
  } catch { return 'gone' }
  return null
}

/**
 * Whether any directory above the file is a symbolic link or junction.
 *
 * Comparing the path with its realpath used to be the check. On Windows a
 * path that uses an 8.3 short name ("RUNNER~1" from %TEMP%) is expanded by
 * fs/promises realpath but not always by realpathSync, so every candidate
 * below such a directory was refused as "crosses a link" and could never be
 * cleaned. Walking the components and asking lstat is exact: a short name is
 * not a link, a junction is.
 */
async function crossesLink(p) {
  const raw = p.replace(/[\\/]+$/, '')
  const unc = WIN && raw.startsWith('\\\\')
  const parts = raw.split(WIN ? /[\\/]+/ : /\/+/).filter(Boolean)
  for (let i = 0; i < parts.length - 1; i++) {
    let cur
    if (WIN) {
      if (unc) { if (i < 2) continue; cur = '\\\\' + parts.slice(0, i + 1).join('\\') }
      else { if (/^[A-Za-z]:$/.test(parts[0]) && i === 0) continue; cur = parts.slice(0, i + 1).join('\\') }
    } else cur = '/' + parts.slice(0, i + 1).join('/')
    let st
    try { st = await lstat(cur) } catch { return false }
    if (st.isSymbolicLink()) return true
  }
  return false
}

function protectedRoots() {
  return [dshHome(), join(homedir(), '.agents'), trashRoot()].map((x) => normKey(x))
}

/** Path sanity for a restore target coming out of an on-disk manifest. */
export function restoreTargetProblem(p) {
  if (typeof p !== 'string' || !p) return 'empty path'
  const raw = p.trim()
  if (!isAbsPath(raw)) return 'not an absolute path'
  if (raw.includes('..')) return 'path contains ..'
  const n = normKey(raw)
  for (const root of protectedRoots()) {
    if (isInside(n, root)) return 'refuses to restore into DSH state'
  }
  return null
}

/**
 * Move a file across volumes: rename first, fall back to copy+unlink.
 *
 * A rename keeps the file's mtime, a copy does not: without the explicit
 * `utimes` a restored file would come back dated today. Disk cleanup often
 * works on a second drive, so the copy path is not an exotic fallback.
 */
export async function moveFile(src, dest, opts = {}) {
  const renameImpl = opts.renameImpl || rename
  let st = null
  try {
    await renameImpl(src, dest)
    return { mode: 'rename' }
  } catch (err) {
    const code = err && err.code
    if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EACCES') throw err
  }
  try { st = await stat(src) } catch { st = null }
  await copyFile(src, dest)
  // Best effort: a file system that refuses utimes still holds the bytes, and
  // failing the move over a timestamp would be worse than losing it.
  if (st) { try { await utimes(dest, st.atime, st.mtime) } catch { /* ignore */ } }
  try {
    await unlink(src)
  } catch (err) {
    try { await unlink(dest) } catch { /* ignore */ }
    throw err
  }
  return { mode: 'copy' }
}

function batchId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
}

const safeId = (id) => /^[a-z0-9]+-[a-z0-9]+$/i.test(String(id || ''))

// A bad request must not reach the client as a 500: retrying would never help,
// and the page would say "the service returned 500, try again".
const badRequest = (message) => Object.assign(new Error(message), { status: 400 })

const readManifest = async (dir) => JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))

const JOURNAL = 'journal.jsonl'

/**
 * One line per moved file, appended as it lands. Appending is O(1), while
 * rewriting the whole manifest after every file is O(n²): a 5,000-file batch
 * would write gigabytes and take minutes. The journal is folded into
 * manifest.json when the batch finishes; if the process dies first, the
 * journal is still a complete record of what moved where.
 */
async function appendJournal(dir, entry) {
  await appendFile(join(dir, JOURNAL), JSON.stringify(entry) + '\n', 'utf8')
}

async function readJournal(dir) {
  let text = ''
  try { text = await readFile(join(dir, JOURNAL), 'utf8') } catch { return [] }
  const out = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line)
      if (entry && typeof entry.rel === 'string' && entry.rel) out.push(entry)
    } catch { /* a torn last line is expected after a crash; skip it */ }
  }
  return out
}

/** Manifest entries, falling back to the journal of a batch that never folded. */
async function entriesOf(dir, manifest) {
  const entries = Array.isArray(manifest.entries) ? manifest.entries : []
  return entries.length ? entries : readJournal(dir)
}

/**
 * Files inside a batch that no manifest entry and no journal line points at.
 * A crash between moving a file and recording it leaves exactly this: the file
 * is in the batch, but nothing says where it came from.
 */
async function strayNames(dir, entries = []) {
  let names = []
  try { names = await readdir(dir) } catch { return [] }
  const recorded = new Set((entries || []).map((e) => e && e.rel).filter(Boolean))
  return names.filter((n) => n !== 'manifest.json' && n !== 'manifest.json.tmp' && n !== JOURNAL && !recorded.has(n))
}

/**
 * A manifest is the only record of where each file came from; a half-written
 * one strands an entire batch. Write beside it and rename over it, so readers
 * see either the previous manifest or the next one, never a torn file.
 */
async function writeManifest(dir, manifest) {
  const final = join(dir, 'manifest.json')
  const tmp = join(dir, 'manifest.json.tmp')
  await writeFile(tmp, JSON.stringify(manifest, null, 2), 'utf8')
  await rename(tmp, final)
}

export async function listBatches() {
  const root = trashRoot()
  let names = []
  try { names = await readdir(root) } catch { return [] }
  const out = []
  for (const name of names) {
    if (!safeId(name)) continue
    const dir = join(root, name)
    let manifest
    try { manifest = await readManifest(dir) } catch {
      // The files are still on disk and still recoverable by hand; hiding the
      // batch would make the quarantine look empty. Report what is there.
      const counted = await countFiles(dir)
      out.push({ id: name, createdAt: 0, kind: 'quarantine', note: '', count: counted.count, countCapped: counted.capped, bytes: counted.bytes, bytesCapped: counted.capped, damaged: true })
      continue
    }
    const entries = await entriesOf(dir, manifest)
    let count = entries.length
    let bytes = entries.reduce((s, e) => s + (e.size || 0), 0)
    let stranded = false
    // A crash can leave some payloads recorded and others with no entry at
    // all (the journal is appended after a group of moves). Check for stray
    // files even when count is non-zero: previously only an entirely empty
    // batch counted as stranded, so restore() put the recorded half back and
    // then rm -rf'd the batch including the unrecorded half.
    const strays = await strayNames(dir, entries)
    if (strays.length) {
      for (const n of strays) {
        const p = join(dir, n)
        const st = await lstat(p).catch(() => null)
        if (!st) continue
        if (st.isDirectory()) { const c = await countFiles(p); count += c.count; bytes += c.bytes }
        else { count += 1; bytes += st.size }
      }
      stranded = true
    }
    out.push({
      id: name,
      createdAt: manifest.createdAt || 0,
      kind: manifest.kind || 'quarantine',
      note: manifest.note || '',
      count,
      bytes,
      stranded,
    })
  }
  out.sort((a, b) => b.createdAt - a.createdAt)
  return out
}

/**
 * Move `paths` into a new trash batch.
 * @param {{path:string,key:string,size:number,mtime:number,tier?:string,reasons?:string[]}[]} items
 */
export async function quarantine(items, meta = {}) {
  if (!Array.isArray(items) || !items.length) throw badRequest('nothing selected')
  if (items.length > MAX_BATCH) throw badRequest('too many items in one batch (max ' + MAX_BATCH + ')')

  const id = batchId()
  const dir = join(trashRoot(), id)
  await mkdir(dir, { recursive: true })

  const manifest = {
    id,
    createdAt: Date.now(),
    kind: 'quarantine',
    note: String(meta.note || '').slice(0, 200),
    plugin: 'dsh-sweeper',
    entries: [],
  }
  const failed = []
  let index = 0
  // Written once so readers know the batch exists; entries arrive via the journal.
  try { await writeManifest(dir, manifest) } catch { /* ignore */ }

  // Moving 600 files one at a time waited on every rename; a group of eight keeps
  // the order of the manifest while overlapping the disk work. The journal is
  // still written one line at a time, after each group, so a crash loses at most
  // the tail of the group.
  let finished = 0
  const total = items.length
  const reportProgress = () => {
    if (typeof meta.onProgress !== 'function') return
    try { meta.onProgress({ done: finished, total, failed: failed.length }) } catch { /* a listener must not break a move */ }
  }
  const moveOne = async (item) => {
    const reason = await rejectionReason(item.path)
    if (reason) return { problem: reason }
    let st
    try { st = await stat(item.path) } catch { return { problem: 'gone' } }
    if (item.size != null && st.size !== item.size) return { problem: 'changed size since the scan' }
    if (item.mtime != null && Math.abs(st.mtimeMs - item.mtime) > 1000) return { problem: 'modified since the scan' }

    index += 1
    const rel = String(index).padStart(4, '0') + '-' + basename(item.path).replace(/[^\w.@-]+/g, '_').slice(0, 80)
    const dest = join(dir, rel)
    let mode = 'rename'
    try { mode = (await moveFile(item.path, dest)).mode } catch (err) { return { problem: moveReason(err) } }

    // Only the copy fallback can truncate silently on a full disk; a rename is
    // atomic, so the extra stat is not paid for the common case.
    if (mode === 'copy') {
      let moved = 0
      try { moved = (await stat(dest)).size } catch { moved = -1 }
      if (moved !== st.size) {
        try { await moveFile(dest, item.path) } catch { /* ignore */ }
        return { problem: 'copy was incomplete; put back' }
      }
    }
    return { entry: { key: item.key || null, orig: item.path, rel, size: st.size, mtime: st.mtimeMs, tier: item.tier || null, reasons: item.reasons || [], at: Date.now() } }
  }

  for (let at = 0; at < items.length; at += MOVE_GROUP) {
    const slice = items.slice(at, at + MOVE_GROUP)
    const results = await Promise.all(slice.map((item) => moveOne(item).catch((err) => ({ problem: moveReason(err) }))))
    for (let i = 0; i < results.length; i++) {
      finished += 1
      const r = results[i]
      if (r.problem) { failed.push({ path: slice[i].path, reason: r.problem }); continue }
      manifest.entries.push(r.entry)
      // Append, don't rewrite: a crash must not lose the mapping, and the mapping
      // must not cost O(n²) writes to keep.
      try { await appendJournal(dir, r.entry) } catch { /* best effort */ }
    }
    reportProgress()
  }
  if (!manifest.entries.length) {
    // Every item failed its re-check (moved, changed size, locked). That is a
    // normal outcome of a scan that went stale, not a server error: throwing
    // here turned it into a red "please retry" banner and threw away the
    // per-file reasons. Leave no empty batch behind and hand the list back.
    try { await rm(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    return { batch: null, moved: [], movedPaths: [], failed }
  }
  // Fold the journal into the manifest so the batch is one readable file again.
  try {
    await writeManifest(dir, manifest)
    await unlink(join(dir, JOURNAL))
  } catch { /* the journal is still a valid record */ }

  return {
    batch: {
      id,
      createdAt: manifest.createdAt,
      count: manifest.entries.length,
      bytes: manifest.entries.reduce((s, e) => s + (e.size || 0), 0),
    },
    moved: manifest.entries.map((e) => e.key).filter(Boolean),
    movedPaths: manifest.entries.map((e) => e.orig),
    failed,
  }
}

/**
 * Two operations on the same batch (restore vs purge) would race: purge removes
 * the directory while restore is still moving files out of it, or restore writes
 * the manifest after purge deleted it. One lock per batch id, in process.
 */
const busy = new Set()
function lockBatch(id) {
  if (busy.has(id)) {
    const err = new Error('batch is busy: ' + id + ' is being restored or purged right now')
    err.status = 409
    throw err
  }
  busy.add(id)
  return () => busy.delete(id)
}

export async function restore(id) {
  if (!safeId(id)) throw badRequest('bad batch id')
  const unlock = lockBatch(id)
  const dir = join(trashRoot(), id)
  const restored = []
  const failed = []
  const keep = []
  try {
    const manifest = await readManifest(dir)
    manifest.entries = await entriesOf(dir, manifest)
    if ((await strayNames(dir, manifest.entries)).length) {
      // Restoring would have to guess, and the existing code deletes a batch it
      // considers fully restored: that would throw away files it cannot place.
      throw Object.assign(new Error('this batch has no record of where its files came from; purge it to discard them'), { status: 409 })
    }
    for (const entry of manifest.entries) {
      const src = join(dir, String(entry.rel || ''))
      if (!entry.rel || entry.rel.includes('..') || entry.rel.includes('/') || entry.rel.includes('\\')) {
        failed.push({ path: entry.orig, reason: 'bad manifest entry' })
        keep.push(entry)
        continue
      }
      try { await stat(src) } catch {
        failed.push({ path: entry.orig, reason: 'missing from trash' })
        continue
      }
      const problem = restoreTargetProblem(entry.orig)
      if (problem) {
        failed.push({ path: entry.orig, reason: problem })
        keep.push(entry)
        continue
      }
      try {
        const st = await stat(entry.orig).catch(() => null)
        if (st) { failed.push({ path: entry.orig, reason: 'a file already exists there' }); keep.push(entry); continue }
        await mkdir(dirname(entry.orig), { recursive: true })
        await moveFile(src, entry.orig)
        restored.push(entry.orig)
      } catch (err) {
        failed.push({ path: entry.orig, reason: moveReason(err) })
        keep.push(entry)
      }
    }
    if (!keep.length) {
      try { await rm(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    } else {
      manifest.entries = keep
      try { await writeManifest(dir, manifest) } catch { /* ignore */ }
    }
    return { id, restored: restored.length, restoredPaths: restored, failed, remaining: keep.length }
  } finally {
    unlock()
  }
}

/**
 * Count the files a damaged batch still holds, so the page can state a number.
 * Stops at `cap`: a badly damaged batch with tens of thousands of files must
 * not make every /trash poll walk the whole tree. Callers report "at least".
 */
export async function countFiles(dir, cap = 2000) {
  // Bytes are summed in the same pass, recursively. The damaged-batch branch
  // used to add up only the top-level files, so a batch whose payload sat in a
  // subdirectory reported "2 files · 0 B".
  let n = 0
  let bytes = 0
  const queue = [dir]
  while (queue.length) {
    const cur = queue.shift()
    let names = []
    try { names = await readdir(cur) } catch { continue }
    for (const name of names) {
      if (name === 'manifest.json' || name === 'manifest.json.tmp' || name === JOURNAL) continue
      const full = join(cur, name)
      // lstat, not stat: a symlink inside a batch must not be followed and must
      // not be counted as if it were one of the quarantined files.
      const st = await lstat(full).catch(() => null)
      if (!st || st.isSymbolicLink()) continue
      if (st.isDirectory()) { queue.push(full); continue }
      if (!st.isFile()) continue
      n += 1
      bytes += st.size || 0
      if (n >= cap) return { count: n, bytes, capped: true }
    }
  }
  return { count: n, bytes, capped: false }
}

export async function purge(id, meta = {}) {
  if (!safeId(id)) throw badRequest('bad batch id')
  const unlock = lockBatch(id)
  const busy = () => {
    const err = new Error('a file in that batch is still open by another program')
    err.status = 409
    err.code = 'BATCH_IN_USE'
    return err
  }
  const report = (done, total, failed = 0) => {
    if (typeof meta.onProgress !== 'function') return
    try { meta.onProgress({ done, total, failed }) } catch { /* the watcher must not break a delete */ }
  }
  try {
    const dir = join(trashRoot(), id)
    let count = 0
    let bytes = 0
    let manifest = null
    let paths = []
    try { manifest = await readManifest(dir) } catch { manifest = null }
    let existed = true
    try { await stat(dir) } catch { existed = false }
    // A batch that died before folding has manifest.entries = [] and all its
    // entries in the journal. Reading the manifest alone deleted its files but
    // returned count 0 / bytes 0 / no paths - the page and the report kept
    // offering files that could no longer be restored. The journal is the list.
    const entries = manifest ? await entriesOf(dir, manifest) : []
    // An unreadable manifest used to mark the batch as gone, so purging a
    // damaged batch answered 404 "already gone" right after deleting its files.
    if (manifest) {
      count = entries.length
      bytes = entries.reduce((sum, e) => sum + ((e && e.size) || 0), 0)
      // Whoever purged needs to know which paths just became unrecoverable, so
      // the page can drop them instead of offering a clean that only refuses.
      paths = entries.map((e) => e && e.orig).filter((x) => typeof x === 'string' && x)
    }
    else if (existed) {
      const counted = await countFiles(dir)
      count = counted.count
      bytes = counted.bytes
    }
    if (existed) {
      // One recursive rm() gave no signal while it ran: purging a batch of
      // hundreds showed "0 / 0" and then was over. The quarantined files sit
      // flat in the batch, so they are removed in small groups and each group
      // is reported, exactly like a move into the bin.
      const listed = entries.filter(purgeableName)
      // Promise.all rejected the whole group on the first file it could not
      // remove, and the batch then failed as a whole on every later attempt.
      // Files removed before the refusal were already gone while the manifest
      // still counted them as sitting in the trash. Settle each file on its
      // own: what went is recorded, what stayed keeps its entry so it can still
      // be restored or retried.
      const removed = new Set()
      let removedCount = 0
      let removedBytes = 0
      const removedPaths = []
      const failed = []
      for (let i = 0; i < listed.length; i += PURGE_GROUP) {
        const group = listed.slice(i, i + PURGE_GROUP)
        const settled = await Promise.allSettled(group.map((e) => rm(join(dir, e.rel), { force: true })))
        for (let k = 0; k < group.length; k++) {
          const e = group[k]
          if (settled[k].status === 'fulfilled') {
            removed.add(e)
            removedCount += 1
            removedBytes += (e && e.size) || 0
            if (e && typeof e.orig === 'string' && e.orig) removedPaths.push(e.orig)
          } else {
            failed.push({ path: (e && e.orig) || '', reason: moveReason(settled[k].reason) })
          }
        }
        report(Math.min(i + group.length, listed.length), listed.length, failed.length)
      }
      if (failed.length) {
        if (!removedCount) {
          // Nothing went: the batch is exactly as it was, so claim nothing.
          throw busy()
        }
        // entries, not manifest.entries: a journal-only batch has an empty
        // manifest.entries, so filtering that would hide what is left.
        manifest.entries = entries.filter((e) => !removed.has(e))
        try {
          await writeManifest(dir, manifest)
        } catch {
          throw busy()
        }
        return {
          id,
          purged: false,
          partial: true,
          missing: false,
          count: removedCount,
          bytes: removedBytes,
          paths: removedPaths,
          remaining: manifest.entries.length,
          remainingBytes: manifest.entries.reduce((sum, e) => sum + ((e && e.size) || 0), 0),
          failed,
        }
      }
      // What is left is the manifest, the journal, temp names and anything a
      // damaged batch held. A damaged batch has no list to walk, so its one
      // report arrives when the folder is gone.
      try {
        await rm(dir, { recursive: true, force: true })
      } catch {
        throw busy()
      }
      if (!listed.length && count > 0) report(count, count)
    }
    return { id, purged: existed, missing: !existed, count, bytes, paths }
  } finally {
    unlock()
  }
}

/**
 * Empty the whole trash. One bad batch (still open by another program) must not
 * stop the rest: the answer names what failed and what is left.
 */
export async function purgeAll(meta = {}) {
  const batches = await listBatches()
  const total = batches.length
  const out = { batches: 0, count: 0, bytes: 0, paths: [], failed: [], partial: [], missing: 0 }
  let done = 0
  for (const b of batches) {
    try {
      const r = await purge(b.id)
      if (r.partial) {
        // Not gone, not failed either: some of its files were removed. Count
        // what really went, and say what is still in the trash and why.
        out.partial.push({ batchId: b.id, removed: r.count, remaining: r.remaining, reason: ((r.failed[0] || {}).reason) || '' })
      } else if (r.missing) out.missing += 1
      else out.batches += 1
      out.count += r.count || 0
      out.bytes += r.bytes || 0
      if (Array.isArray(r.paths)) out.paths.push(...r.paths)
    } catch (err) {
      out.failed.push({ batchId: b.id, reason: (err && err.message) || String(err) })
    }
    done += 1
    if (typeof meta.onProgress === 'function') {
      try { meta.onProgress({ done, total, failed: out.failed.length }) } catch { /* ignore */ }
    }
  }
  return out
}

export function describeBatch(id) {
  return join(trashRoot(), String(id))
}
