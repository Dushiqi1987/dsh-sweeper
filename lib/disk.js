/**
 * Disk cleanup: walk a few user-chosen directories, sort what is found into
 * three risk tiers, and let the local model write one line about each file.
 *
 * Nothing here deletes anything. A scan only stats paths; the model only reads
 * the list (never the file bodies, never the contents); the page decides, and
 * /disk/delete hands the chosen paths to the same quarantine the rest of the
 * plugin already uses, which moves them into a restorable batch.
 */

import { randomUUID } from 'node:crypto'
import { terminalFailure } from './stream.js'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, extname, join as joinNative } from 'node:path'
import { WIN, isInside, normKey, rootOf, tidyPath } from './paths.js'
import { resolveRoute } from './deep.js'
import { dshHome, trashRoot } from './trash.js'

export const MAX_ENTRIES = 600
export const MAX_DEPTH = 4
export const MAX_BATCH = 30
export const MIN_SIZE = 4096

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Age in whole days, or null when it would be invented. A folder carries its
 * own mtime (when a child last changed) and rows built without a stat carry 0,
 * which used to render as "20482 天"; the page shows "时间未统计" instead.
 */
export function ageDays(row, now = Date.now()) {
  if (!row || row.dir || !row.mtime) return null
  return Math.max(0, Math.round((now - row.mtime) / DAY_MS))
}

/**
 * The model only reads files. A folder is listed so the page can show where
 * things are, but it can never be selected, so asking the model about it spends
 * tokens on a row nobody can act on (and its answer could suggest deleting it).
 */
export function reviewableRows(rows) {
  return (rows || []).filter((r) => r && !r.dir)
}

/** Files the model has not written a note for yet, in display order. */
export function unreviewedRows(rows) {
  return (rows || []).filter((r) => r && !r.dir && !r.reviewed)
}

/** Add a later batch to the rows already shown, one row per file. */
export function appendRows(existing, fresh) {
  const seen = new Set()
  const out = []
  for (const row of [...(existing || []), ...(fresh || [])]) {
    const k = row.key || normKey(row.path)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(row)
  }
  return out.sort((a, b) => (b.size || 0) - (a.size || 0))
}

/** Put reviewed rows back where they came from, leaving folders untouched. */
export function mergeReviewed(base, updated) {
  const byKey = new Map((updated || []).map((r) => [r.key, r]))
  return (base || []).map((r) => byKey.get(r.key) || r)
}

/** Directories that must never be offered for deletion, whatever the model says. */
export const PROTECTED = [
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'system volume information',
  '$recycle.bin',
  'recovery',
  'perflogs',
  'boot',
  'efi',
]

/**
 * DSH's own data: sessions, attachments, storages, this plugin's trash. The
 * page promises never to touch conversation memory, so these folders are not
 * even listed as candidates — a user who picks one gets a reason, not rows
 * whose deletion the route would refuse anyway.
 */
const stateRoots = () => [dshHome(), joinNative(homedir(), '.agents'), trashRoot()].map((p) => normKey(p))
const insideState = (p) => {
  const n = normKey(p)
  return stateRoots().some((root) => n === root || isInside(n, root))
}

/** Never walked: too big to be a cleanup candidate and too easy to break. */
const SKIP_DIRS = new Set([
  'node_modules', '$recycle.bin', 'system volume information', 'windows', 'system32',
  '.git', '.svn', '.hg', 'dsh-sweeper',
])

/** Cache directories are safe to remove as a whole; we record the directory. */
const CACHE_DIRS = new Set(['__pycache__', '.pytest_cache', '.mypy_cache', '.next', '.nuxt', '.cache'])

const SAFE_EXT = new Set([
  '.tmp', '.temp', '.log', '.bak', '.old', '.dmp', '.crdownload', '.part', '.partial',
  '.swp', '.swo', '.pyc', '.pyo', '.class', '.orig', '.rej', '.download',
])
const ARCHIVE_EXT = new Set(['.zip', '.7z', '.rar', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.iso', '.dmg'])
const DOC_EXT = new Set(['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.pdf', '.txt', '.md', '.rtf', '.csv'])
const MEDIA_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.heic', '.raw', '.mp4', '.mov', '.mkv', '.avi', '.wav', '.mp3', '.flac'])
const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.rb', '.go', '.rs', '.java', '.c', '.h', '.cpp', '.cs', '.php', '.json', '.yml', '.yaml', '.toml'])

const JUNK_NAMES = new Set(['thumbs.db', 'desktop.ini', '.ds_store', '.localized', 'ehthumbs.db'])

const DAY = 24 * 60 * 60 * 1000
const MB = 1024 * 1024

function lower(s) {
  return String(s || '').toLowerCase()
}

function extOf(p) {
  return lower(extname(p))
}

/** Rules first: cheap, explainable, and they keep working without a model. */
export function classify(p, info, now = Date.now()) {
  const name = lower(basename(p))
  const ext = extOf(p)
  const age = (now - (info.mtime || 0)) / DAY
  const inTemp = isInside(p, tmpdir())
  const inDownloads = isInside(p, joinNative(homedir(), 'Downloads'))

  if (info.dir) {
    if (CACHE_DIRS.has(name)) return { tier: 'safe', reason: 'cache directory, rebuilt on demand' }
    if (name === 'node_modules') return { tier: 'moderate', reason: 'dependencies, removed only if this project can reinstall them' }
  }
  if (JUNK_NAMES.has(name)) return { tier: 'safe', reason: 'thumbnail/desktop metadata, recreated automatically' }
  if (SAFE_EXT.has(ext)) return { tier: 'safe', reason: 'temporary or backup file by extension' }
  if (inTemp && age >= 1) return { tier: 'safe', reason: 'left in the system temp folder for over a day' }
  if (ARCHIVE_EXT.has(ext)) return { tier: 'moderate', reason: 'archive: needed only if you still extract it' }
  if (inDownloads && age >= 30 && ['.exe', '.msi', '.zip', '.7z'].includes(ext)) {
    return { tier: 'moderate', reason: 'old installer/download, likely already used' }
  }
  if (MEDIA_EXT.has(ext) || DOC_EXT.has(ext) || CODE_EXT.has(ext)) {
    return { tier: 'danger', reason: 'looks like user content or source code' }
  }
  if (info.size >= 500 * MB) return { tier: 'moderate', reason: 'large file, size does not say what it is' }
  return { tier: 'moderate', reason: 'unknown type, ask before removing' }
}

/** The model may move a file by one tier, never straight from danger to safe. */
const ORDER = ['safe', 'moderate', 'danger']
export function clampTier(from, to) {
  const a = ORDER.indexOf(from)
  const b = ORDER.indexOf(to)
  if (a < 0 || b < 0) return from
  if (b < a) return ORDER[Math.max(b, a - 1)]
  return ORDER[Math.min(b, a + 1)]
}

export const MAX_ROOTS = 4

/**
 * A scan reads at most four folders. Callers used to slice silently, so the
 * fifth folder a user added was never looked at and the page never said so.
 * @param {string[]} roots
 */
// The report and the deep tab delete through the same quarantine as the disk
// tab. Without this, their files stayed on the disk page (which then could
// only refuse the next click with "the file is gone") until a rescan.
// The delete route can prove a row dead: the file it describes is no longer on
// disk. Filtering by path would be wrong here (the row carries the last known
// path, which may have been renamed), so this works on the keys the route
// already holds.
export function dropRowsByKeys(rows, keys) {
  const dead = new Set((keys || []).map((k) => (k === null || k === undefined ? '' : String(k))).filter(Boolean))
  if (!dead.size) return Array.isArray(rows) ? rows : []
  return (rows || []).filter((r) => r && !dead.has(r.key))
}

export function dropRowsByPath(rows, paths) {
  const dead = new Set((paths || []).map((p) => normKey(p)).filter(Boolean))
  if (!dead.size) return Array.isArray(rows) ? rows : []
  return (rows || []).filter((r) => r && !dead.has(r.key))
}

// Called when the delete route proved a selected file is gone. Kept next to the
// scan helpers (which also mutate state.disk) so the review count and the row
// list can never be updated independently of each other.
export function forgetGoneRows(state, keys) {
  const d = state && state.disk
  if (!d) return false
  const before = Array.isArray(d.rows) ? d.rows.length : 0
  d.rows = dropRowsByKeys(d.rows, keys)
  if (d.rows.length === before) return false
  if (d.review) d.review = { ...d.review, reviewed: d.rows.filter((r) => r.reviewed).length }
  return true
}

// A scan can take a second on a cold cache and several on a big folder. The
// button is disabled while the page is waiting, but a second window (or a
// double request from a stale tab) is not: the two walks race, and whichever
// finishes last overwrites the other's rows, "seen" set and token. The page
// holding the losing token then cannot delete anything it shows.
export function beginScan(state) {
  const d = state && state.disk
  if (!d) return false
  if (d.scanning) return false
  d.scanning = Date.now()
  return true
}

export function endScan(state) {
  if (state && state.disk) state.disk.scanning = 0
}

export function splitRoots(roots) {
  // The same folder can arrive twice ("E:\Downloads" and "e:\downloads\"),
  // and a duplicate would walk it twice and double every byte it holds.
  const seen = new Set()
  const list = []
  for (const raw of roots || []) {
    const p = tidyPath(raw)
    if (!p) continue
    const k = normKey(p)
    if (seen.has(k)) continue
    seen.add(k)
    list.push(p)
  }
  return { take: list.slice(0, MAX_ROOTS), extra: list.slice(MAX_ROOTS) }
}

export function defaultRoots() {
  const out = []
  const t = tidyPath(tmpdir())
  if (t) out.push({ path: t, label: '系统临时目录' })
  const d = tidyPath(joinNative(homedir(), 'Downloads'))
  if (d) out.push({ path: d, label: '下载' })
  return out
}

/** Without filesystem access (tests, plan page) the rules still give an answer. */
export function tierCounts(rows) {
  const totals = { safe: { count: 0, bytes: 0 }, moderate: { count: 0, bytes: 0 }, danger: { count: 0, bytes: 0 } }
  for (const row of rows) {
    // Folders are listed for context and can never be selected, so counting
    // them made the section header promise more items than the checkboxes
    // below it could ever offer.
    if (row.dir) continue
    const t = totals[row.tier] || (totals[row.tier] = { count: 0, bytes: 0 })
    t.count += 1
    t.bytes += row.size || 0
  }
  return totals
}

function refusedRoot(p) {
  const t = tidyPath(p)
  if (!t) return 'empty path'
  const lowerPath = lower(t)
  // tidyPath keeps the separator on "C:\" (the form the folder picker and
  // people actually type). Compare the normalised key as well, or that spelling
  // slips past the bare "C:" guard and the walk lists the whole system drive.
  if (lowerPath === '/' || /^[a-z]:$/i.test(t) || /^[a-z]:\\$/i.test(normKey(t) || '')) {
    return 'a whole drive is not a cleanup target'
  }
  if (!t.includes('/') && !t.includes('\\')) return 'not a directory path'
  if (isInside(t, joinNative(homedir(), '.dsh')) || isInside(t, joinNative(homedir(), '.agents'))) return 'that folder belongs to DSH itself'
  // Compare against the folder at the root of this path, not always C:\:
  // CI runs the suite on Linux too, and a system folder is a system folder
  // there (/Windows) as much as it is on Windows.
  const key = lower(normKey(t) || '')
  const root = rootOf(t)
  for (const name of PROTECTED) {
    if (root && key && isInside(key, lower(joinNative(root, name)))) {
      return WIN ? 'a Windows system folder' : 'a system folder'
    }
  }
  return null
}

/**
 * Walk the roots and return candidate files with their rule tier.
 * @param {string[]} roots
 * @param {{now?:number, maxEntries?:number, maxDepth?:number}} opts
 */
export async function scanRoots(roots, opts = {}) {
  const now = opts.now || Date.now()
  const maxEntries = opts.maxEntries || MAX_ENTRIES
  const maxDepth = opts.maxDepth || MAX_DEPTH
  // "Look further" passes: everything already shown is skipped, so the cap
  // keeps filling with new files instead of the same 600 forever.
  const ignore = new Set((opts.ignore || []).map(normKey))
  const ignored = (p) => ignore.size > 0 && ignore.has(normKey(p))
  const warnings = []
  const rows = []
  const pending = []
  const seen = new Set()

  for (const raw of roots || []) {
    const root = tidyPath(raw)
    const bad = refusedRoot(root)
    if (bad) { warnings.push({ path: root, reason: bad }); continue }
    if (insideState(root)) { warnings.push({ path: root, reason: 'DSH state, never cleaned' }); continue }
    let real
    try { real = await realpath(root) } catch { warnings.push({ path: root, reason: 'not found' }); continue }
    // A path that names a file, or a folder Windows lets nobody read, used to
    // be dropped without a word: the page then said "nothing here" instead of
    // saying that the folder was never looked at.
    let rootStat = null
    try { rootStat = await lstat(real) } catch { rootStat = null }
    if (!rootStat || !rootStat.isDirectory()) { warnings.push({ path: root, reason: 'not a folder' }); continue }
    const key = normKey(real)
    if (seen.has(key)) continue
    seen.add(key)
    pending.push({ dir: real, depth: 0 })
  }

  let truncated = false
  // Folders at the depth limit are never walked. They used to vanish without
  // a word, so a tree five levels deep looked like it had nothing below four.
  let deeper = 0
  // Dot folders are not walked (.venv holds a whole toolchain). Count them so
  // the page can say something was passed over instead of showing a list that
  // looks complete.
  let hidden = 0
  let small = 0

  outer: while (pending.length && rows.length < maxEntries) {
    const { dir, depth } = pending.shift()
    let names
    try { names = await readdir(dir, { withFileTypes: true }) } catch {
      if (depth === 0) warnings.push({ path: dir, reason: 'cannot read this folder' })
      continue
    }
    for (let i = 0; i < names.length; i++) {
      // Only a file that is actually left behind makes the list incomplete.
      // Filling the last slot exactly is not truncation, and claiming it is
      // would tell the page to hide a warning that has nothing behind it.
      if (rows.length >= maxEntries) { truncated = i < names.length || pending.length > 0; break outer }
      const d = names[i]
      const p = joinNative(dir, d.name)
      if (d.isSymbolicLink()) continue
      if (ignored(p)) continue
      if (d.isDirectory()) {
        if (insideState(p)) { warnings.push({ path: p, reason: 'DSH state, never cleaned' }); continue }
        const lname = lower(d.name)
        if (SKIP_DIRS.has(lname) || lname.startsWith('.')) {
          if (lname === 'node_modules' || CACHE_DIRS.has(lname)) {
            // A folder is listed for information only, and its size is not
            // measured (walking node_modules to add up bytes is exactly the
            // work this scan avoids). Say "unknown" instead of "0 B": a folder
            // shown as zero bytes looks empty and invites a careless delete.
            let ds = null
            try { ds = await lstat(p) } catch { ds = null }
            const rule = classify(p, { dir: true }, now)
            rows.push({ path: p, size: null, mtime: ds ? ds.mtimeMs : 0, dir: true, tier: rule.tier, reason: rule.reason })
          } else if (lname.startsWith('.')) hidden += 1
          continue
        }
        if (depth + 1 <= maxDepth) pending.push({ dir: p, depth: depth + 1 })
        else deeper += 1
        continue
      }
      if (!d.isFile()) continue
      let st
      try { st = await lstat(p) } catch { continue }
      if (st.size < MIN_SIZE) { small += 1; continue }
      const rule = classify(p, { size: st.size, mtime: st.mtimeMs, dir: false }, now)
      rows.push({ path: p, size: st.size, mtime: st.mtimeMs, dir: false, tier: rule.tier, reason: rule.reason })
    }
  }
  // The cap can also be reached on the last entry of a folder: the loop then
  // ends on its own condition instead of the guard above, while subfolders
  // (or whole roots) are still queued in `pending`. Say the list is
  // incomplete in that case too; otherwise the page never shows the "还有
  // 更多" card or the "继续看后面的文件" button and the rest of the tree is
  // silently missing from a list that claims to be complete.
  if (!truncated && rows.length >= maxEntries && pending.length > 0) truncated = true

  if (hidden) warnings.push({ reason: 'skipped hidden folders', count: hidden })
  if (small) warnings.push({ reason: 'skipped small files', count: small })

  // Overlapping roots (a folder and a folder inside it) reach the same file
  // twice. One row per file: a duplicate would be reviewed twice, listed
  // twice, and counted twice in the "you can free" total.
  const seenRows = new Set()
  const unique = []
  for (const row of rows) {
    const k = normKey(row.path)
    if (seenRows.has(k)) continue
    seenRows.add(k)
    unique.push(row)
  }
  // Biggest first: the whole point is finding the space, and a 600-row list
  // in walk order buries the 70 MB leftover under a hundred 4 KB logs.
  unique.sort((a, b) => (b.size || 0) - (a.size || 0))
  const seenWarn = new Set()
  const uniqueWarnings = warnings.filter((w) => {
    const k = normKey(w.path) + '|' + w.reason
    if (seenWarn.has(k)) return false
    seenWarn.add(k)
    return true
  })
  return { rows: unique, warnings: uniqueWarnings, truncated, deeper }
}

export function buildPrompt(rows, start = 0) {
  const lines = rows.map((r, i) => {
    const idx = start + i + 1
    const age = Math.max(0, Math.round((Date.now() - (r.mtime || Date.now())) / DAY))
    const size = r.size >= MB ? (r.size / MB).toFixed(1) + ' MB' : Math.max(1, Math.round(r.size / 1024)) + ' KB'
    return '#' + idx + ' ' + (r.path) + ' | ' + (r.dir ? 'folder' : size) + ' | ' + age + ' days old'
  })
  return [
    'Here is a list of files on a Windows PC. Nobody has told you what is important; do not assume.',
    'For each item, reply with exactly one line:',
    '  #<number> <S|M|D> <one short sentence in Chinese explaining what this file is and why it can or cannot be deleted>',
    'S = safe to delete without thinking, M = delete only if the user does not need it, D = dangerous, warn the user.',
    'Keep the sentence under 40 Chinese characters. Do not invent content you cannot see; base yourself on name, extension, size and age.',
    '',
    ...lines,
  ].join('\n')
}

/** Parse `#12 S 说明` lines; unknown numbers and words are dropped, not guessed. */
export function parseDiskReply(text) {
  const out = []
  for (const raw of String(text || '').split(/\r?\n/)) {
    // Models decorate the line even when the prompt asks for a bare "#3 S ...":
    // bullets, bold, "##" headings. Each decoration used to cost a paid
    // explanation that silently never reached the row.
    const line = raw
      .replace(/\*\*|__|`/g, '')
      .replace(/^[#>*•\-\s]+/, '')
      .trim()
    const m = line.match(/^(\d{1,4})\s*[.:：、)）]?\s*[（(]?([SMDsmd])\b[)）]?[\s:：、\-—]*(.*)$/)
    if (!m) continue
    const note = m[3].trim().replace(/\s+/g, ' ').slice(0, 80)
    if (!note) continue
    out.push({ index: Number(m[1]), letter: m[2].toUpperCase(), note })
  }
  return out
}

const LETTER_TIER = { S: 'safe', M: 'moderate', D: 'danger' }

/**
 * Apply model notes to rows. A note can move a row by one tier; the rule tier
 * survives when the model says nothing about an item.
 */
export function applyNotes(rows, notes, start = 0) {
  const byIndex = new Map()
  for (const n of notes || []) {
    if (!Number.isFinite(n.index)) continue
    const i = n.index - 1 - start
    if (i < 0 || i >= rows.length) continue
    if (byIndex.has(i)) continue
    const want = LETTER_TIER[n.letter]
    if (!want || !n.note) continue
    byIndex.set(i, { tier: clampTier(rows[i].tier, want), note: n.note })
  }
  let changed = 0
  const out = rows.map((r, i) => {
    const hit = byIndex.get(i)
    if (!hit) return r
    changed += 1
    return { ...r, tier: hit.tier, note: hit.note, reviewed: true }
  })
  return { rows: out, changed, missing: rows.length - changed }
}

const DISK_SESSION_ID = randomUUID()
const TIMEOUT_MS = 120_000

function collectText(chunk, acc) {
  if (!chunk || typeof chunk !== 'object') return
  acc.types[chunk.type] = (acc.types[chunk.type] || 0) + 1
  if (chunk.type === 'text-delta' && typeof chunk.text === 'string') { acc.deltas += chunk.text; return }
  if (chunk.type === 'block-end' && chunk.block && chunk.block.type === 'text' && typeof chunk.block.text === 'string') acc.blocks += chunk.block.text
  if (chunk.type === 'usage' && chunk.usage) {
    acc.usage.inputTokens += Number(chunk.usage.inputTokens) || 0
    acc.usage.outputTokens += Number(chunk.usage.outputTokens) || 0
    acc.usage.totalTokens += Number(chunk.usage.totalTokens) || 0
    acc.usage.reasoningTokens += Number(chunk.usage.reasoningTokens) || 0
    return
  }
  if (chunk.type === 'finish' && acc.finish === null) acc.finish = JSON.stringify(chunk).slice(0, 300)
  if (chunk.type === 'error' && acc.error === null) acc.error = JSON.stringify(chunk).slice(0, 300)
}

/** One model call for one batch of files. Returns notes keyed to the batch. */
export async function askBatch(ctx, rows, start, opts = {}) {
  const llm = typeof ctx.get === 'function' ? ctx.get('llm') : null
  if (!llm || typeof llm.prepareCall !== 'function') throw new Error('the host llm service is not available')
  const route = resolveRoute(ctx, opts.model)
  const prompt = buildPrompt(rows, start)
  const controller = new AbortController()
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : TIMEOUT_MS
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const external = opts.signal
  const onAbort = () => controller.abort()
  if (external) {
    if (external.aborted) controller.abort()
    else external.addEventListener('abort', onAbort, { once: true })
  }
  const acc = { deltas: '', blocks: '', types: {}, finish: null, error: null, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0 } }
  try {
    const call = await llm.prepareCall({ ...route, maxTokens: 2400 }, controller.signal, (controls) => controls)
    const messages = [{ id: randomUUID(), role: 'user', content: [{ type: 'text', text: prompt }], source: { kind: 'dsh-sweeper' } }]
    for await (const chunk of call.stream({
      ...call.config,
      messages,
      system: 'You classify files on a personal Windows computer. Never delete anything yourself; you only describe and rate.',
      sessionId: DISK_SESSION_ID,
      purpose: 'sweeper-disk',
      signal: controller.signal,
    })) {
      const failed = terminalFailure(chunk)
      if (failed) throw failed
      collectText(chunk, acc)
    }
  } catch (err) {
    const failure = controller.signal.aborted
      // A user pressing stop is not a timeout, and it is not a failure.
      ? new Error(external && external.aborted
          ? 'model call cancelled'
          : 'model call timed out after ' + Math.round(timeoutMs / 1000) + 's')
      : (err instanceof Error ? err : new Error(String(err)))
    // The host can bill a call before it reports a timeout or a failed stream.
    // Carry the usage collected so far on the error itself so a failed batch
    // does not erase what the user was already charged.
    failure.usage = { ...acc.usage }
    throw failure
  } finally {
    clearTimeout(timer)
    if (external && typeof external.removeEventListener === 'function') external.removeEventListener('abort', onAbort)
  }
  const text = acc.deltas || acc.blocks
  return { notes: parseDiskReply(text), usage: acc.usage, chars: text.length, finish: acc.finish }
}

/**
 * Review rows in batches, two at a time, reporting each batch as it lands.
 * @param {object} ctx
 * @param {object[]} rows
 * @param {{concurrency?:number, signal?:AbortSignal, alive?:()=>string[], onBatch?:(rows:object[], info:object)=>void, log?:(msg:string)=>void}} opts
 */
export async function reviewRows(ctx, rows, opts = {}) {
  const concurrency = Math.max(1, Math.min(4, Number(opts.concurrency) || 2))
  const total = rows.length
  const alive = typeof opts.alive === 'function' ? () => opts.alive() : null
  const batches = []
  for (let i = 0; i < total; i += MAX_BATCH) batches.push({ start: i, rows: rows.slice(i, i + MAX_BATCH) })
  const out = rows.map((r) => ({ ...r }))
  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0 }
  let done = 0
  let changed = 0
  let failed = 0
  const errors = []
  let cursor = 0
  const addUsage = (used) => {
    usage.inputTokens += used.inputTokens
    usage.outputTokens += used.outputTokens
    usage.totalTokens += used.totalTokens
    usage.reasoningTokens += used.reasoningTokens
  }

  const worker = async () => {
    while (cursor < batches.length) {
      if (opts.signal && opts.signal.aborted) return
      const batch = batches[cursor]
      cursor += 1
      let info
      try {
        const answer = await askBatch(ctx, batch.rows, batch.start, { signal: opts.signal })
        // Record what this batch cost before any check that can return early.
        addUsage(answer.usage)
        // The host can also end a stream quietly when it is aborted; either way
        // a stopped batch has no notes and must not look reviewed.
        if (opts.signal && opts.signal.aborted) return
        info = applyNotes(batch.rows, answer.notes, batch.start)
        for (let k = 0; k < info.rows.length; k += 1) out[batch.start + k] = info.rows[k]
        changed += info.changed
      } catch (err) {
        // A timed-out or failed stream may still have used tokens before it
        // threw. Add them before the early return for a user's stop.
        if (err && err.usage) addUsage(err.usage)
        // Stopped on purpose: report nothing lost, count nothing failed.
        if (opts.signal && opts.signal.aborted) return
        failed += 1
        errors.push((err && err.message) || String(err))
      }
      done += batch.rows.length
      if (typeof opts.onBatch === 'function') {
        // A delete can land between batches. Hand the page only what is still
        // in its list, or the files just moved to the trash reappear as rows.
        let emit = out
        if (alive) { const set = new Set(alive()); emit = out.filter((r) => set.has(r.key)) }
        opts.onBatch(emit, { done, total, changed, failed, usage })
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, () => worker()))
  let finalRows = out
  if (alive) { const set = new Set(alive()); finalRows = out.filter((r) => set.has(r.key)) }
  return { rows: finalRows, total, changed, failed, errors, usage, batches: batches.length }
}
