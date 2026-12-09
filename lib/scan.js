/**
 * dsh-sweeper · static scan of tool-execution traces.
 *
 * Read-only: the only filesystem effects are `stat`, and (optionally) `git ls-files`.
 * Nothing here deletes, moves, writes into a session, or touches an attachment object.
 */

import { execFile } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, sep } from 'node:path'
import { WIN, isAbsPath, joinPath, normKey as pathKey, isInside } from './paths.js'

const WEEK = 7 * 24 * 60 * 60 * 1000
const DSH_HOME_KEY = normKey(String(process.env.DSH_HOME || join(homedir(), '.dsh')))
const AGENTS_HOME_KEY = normKey(join(homedir(), '.agents'))

const insideDsh = (key) => isInside(key, DSH_HOME_KEY) || isInside(key, AGENTS_HOME_KEY)
const PAGE = 2000

const PRODUCER_TOOLS = new Set(['write', 'ops_write_file', 'edit', 'ops_edit_file'])
const PATH_ARGS = ['file_path', 'path', 'source_path', 'target_path', 'output_path', 'dest', 'files']

const SCRATCH = /(?:[\\/]\.scratch(?:[\\/]|$)|[\\/]tmp[\\/]|[\\/]temp[\\/]|_tmp|(?:^|[\\/])repro-|(?:^|[\\/])shot-|\.tmp$|\.bak$|__pycache__)/i
/** Paths that are unambiguously machine scratch space (not just "written by the agent"). */
const DEEP_TEMP = /(?:[\\/]\.scratch[\\/]|[\\/]tmp[\\/]|[\\/]temp[\\/]|__pycache__[\\/]|\.bak$|\.tmp$)/i
const SPILL = /(?:^|[\\/])dsh-spill-[^\\/]+[\\/]/i
const SPILL_TEXT = /(?:stored at:\s*)?((?:[A-Za-z]:[\\/]|\/)[^\r\n"]*?dsh-spill-[^\r\n"]*?\.(?:txt|log|json|md|html|xml|csv))/i

function normKey(p) {
  return pathKey(p)
}

function idOf(entry) {
  if (!entry) return null
  if (typeof entry === 'string') return entry
  if (entry.id) return entry.id
  if (entry.sessionId) return entry.sessionId
  const h = entry.header
  if (h && (h.id || h.sessionId)) return h.id || h.sessionId
  return null
}

function spilledBy(sessionId, spillPath) {
  const uuid = String(sessionId || '').replace(/^session-/, '').replace(/-/g, '')
  if (uuid.length < 12) return false
  return String(spillPath).toLowerCase().includes('session-' + uuid.slice(0, 12).toLowerCase())
}

/**
 * Which conversations are running right now. If the session service cannot answer,
 * the scan must not guess: an empty set would let a file that a live conversation
 * is still using through as a delete candidate.
 */
export async function liveSessionIds(ctx) {
  const sessions = (ctx.get ? ctx.get('sessions') : ctx.sessions)
  if (!sessions || typeof sessions.list !== 'function') {
    throw Object.assign(new Error('the session service is not available, so whether a conversation is still running cannot be told'), { status: 503 })
  }
  let rows
  try { rows = sessions.list() } catch (err) {
    throw Object.assign(new Error('the session service failed while listing running conversations, so this scan would not know what is still in use'), { status: 503, cause: err })
  }
  if (rows && typeof rows.then === 'function') rows = await rows
  const out = new Set()
  const list = Array.isArray(rows) ? rows : (rows && typeof rows[Symbol.iterator] === 'function' ? [...rows] : [])
  for (const s of list) { const lid = idOf(s); if (lid) out.add(String(lid)) }
  return out
}

function last2(key) {
  const parts = key.split(WIN ? '\\' : '/').filter(Boolean)
  return parts.slice(-2).join(WIN ? '\\' : '/')
}

// A relative path mentioned in a log (".scratch/probe.mjs") has to be matched
// against the suffix map built from normalised absolute keys. Build that key
// the same way `last2` does instead of assuming Windows separators and folding
// case everywhere: on POSIX both would make the lookup miss every time.
function relKey(raw) {
  const parts = String(raw || '').split(/[\\/]+/).filter(Boolean)
  if (parts.length < 2) return ''
  const tail = parts.slice(-2).join(WIN ? '\\' : '/')
  return WIN ? tail.toLowerCase() : tail
}

function toks(text) {
  const out = []
  if (!text) return out
  const t = text.length > 200_000 ? text.slice(0, 200_000) : text
  const abs = /(?:[A-Za-z]:[\\/]|\/)[^\s"'<>|*?\n]{2,400}/g
  const rel = /(?:^|[\s"'`(:=])((?:\.{0,2}[\\/])?(?:[\w.@$-]+[\\/]){1,12}[\w.@$-]+\.[A-Za-z0-9]{1,8})(?=$|[\s"'`),:;\]}])/g
  let m
  while ((m = abs.exec(t))) out.push({ raw: m[0], abs: true })
  while ((m = rel.exec(t))) out.push({ raw: m[1], abs: false })
  return out
}

function textOf(ev) {
  const d = ev && ev.data
  if (!d) return ''
  if (typeof d.arguments === 'string') return d.arguments
  const msg = d.message
  if (msg && Array.isArray(msg.content)) {
    let s = ''
    for (const c of msg.content) if (c && typeof c.text === 'string') s += c.text + '\n'
    return s
  }
  return ''
}

async function forEachEvent(handle, fn) {
  const limit = 200_000
  let off = 0
  for (;;) {
    let page
    try { page = await handle.read(off, PAGE) } catch { return }
    const evs = Array.isArray(page) ? page : (page && page.events) || []
    if (!evs.length) return
    for (const ev of evs) fn(ev)
    off += evs.length
    if (evs.length < PAGE) return
    if (off > limit) return
  }
}

function statOf(p) {
  try {
    const st = statSync(p)
    return { exists: true, size: st.size, mtime: st.mtimeMs, dir: st.isDirectory() }
  } catch {
    return { exists: false, size: 0, mtime: 0, dir: false }
  }
}

// 'norepo'  — not inside a git work tree, so there is nothing to track
// true      — inside a work tree and tracked
// false     — inside a work tree and untracked
// 'unknown' — inside a work tree but git could not answer (missing binary,
//             permissions, timeout); the caller must protect rather than guess
function gitTracked(p, cache) {
  const root = findRepo(p, cache)
  if (!root) return 'norepo'
  return new Promise((resolve) => {
    const rel = p.slice(root.length).replace(/^[\\/]+/, '')
    execFile('git', ['-C', root, 'ls-files', '--error-unmatch', '--', rel], { timeout: 3000, windowsHide: true },
      (err) => {
        if (!err) return resolve(true)
        // exit code 1 is git's "pathspec did not match" — a definite "untracked".
        // Anything else (ENOENT, EACCES, killed by timeout) means we do not know.
        resolve(err.code === 1 ? false : 'unknown')
      })
  })
}

function findRepo(p, cache) {
  let dir = dirname(p)
  const seen = []
  for (;;) {
    if (cache.has(dir)) { const hit = cache.get(dir); for (const s of seen) cache.set(s, hit); return hit }
    seen.push(dir)
    try {
      // A worktree or submodule keeps a `.git` *file* instead of a directory.
      // Testing isDirectory() made those look like plain folders, and every
      // tracked file in them became a delete candidate.
      statSync(dir + sep + '.git')
      for (const s of seen) cache.set(s, dir)
      return dir
    } catch { /* keep walking */ }
    const up = dirname(dir)
    if (up === dir) { for (const s of seen) cache.set(s, null); return null }
    dir = up
  }
}

/**
 * @param {object} ctx cordis context (with sessions / sessionPersistence mounted)
 * @param {{now?: number, week?: number}} opts
 */

/**
 * Directory part of a scratch path, e.g.
 *   D:\OpenFuture\.scratch\shot-1.mjs -> D:\OpenFuture\.scratch
 *   ...\Temp\dsh-spill-abc\session-1\x.txt -> ...\Temp\dsh-spill-abc\session-1
 * Used only to decide where to *look* for hints; nothing here writes.
 */
const TEMP_ROOTS = (() => {
  const out = new Set()
  for (const v of [tmpdir(), process.env.TEMP, process.env.TMP]) {
    if (v) out.add(normKey(v).replace(/[\\/]+$/, ''))
  }
  return out
})()

function scratchRootOf(raw) {
  const s = String(raw || '')
  if (!s || s.includes('\ufffd') || s.includes('[object')) return null
  // dsh's own spill directory is an exact, unmistakable root
  const spill = s.match(/^(.*?[\\/]dsh-spill-[^\\/]+)[\\/]/i)
  if (spill) return spill[1]
  const m = s.match(/^(.*?[\\/](?:\.scratch|tmp|temp|__pycache__))[\\/]/i)
  if (!m) return null
  const root = m[1]
  // never walk the whole OS temp directory: it holds other apps' files
  if (TEMP_ROOTS.has(normKey(root).replace(/[\\/]+$/, ''))) return null
  return root
}

const HINT_LIMIT = 160
const HINT_DEPTH = 3
const HINT_SKIP = new Set(['node_modules', '.git', '.venv', 'venv', 'dist', 'build', '.next', 'target'])

/** Files that live in a scratch directory but never appeared in any session log. */
function collectHints(roots, artifacts, cutoff, now) {
  const out = []
  const seen = new Set(artifacts.keys())
  // Stopping at a cap without saying so turns "the first 160 files" into
  // "there are 160 files". Callers read the flag and say what they know.
  let truncated = roots.length > 40
  const queue = roots.slice(0, 40).map((r) => ({ dir: r, depth: 0 }))
  while (queue.length && out.length < HINT_LIMIT) {
    const { dir, depth } = queue.shift()
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const ent of entries) {
      if (out.length >= HINT_LIMIT) break
      if (ent.isSymbolicLink()) continue
      const full = joinPath(dir, ent.name)
      if (ent.isDirectory()) {
        if (depth < HINT_DEPTH && !HINT_SKIP.has(ent.name.toLowerCase())) queue.push({ dir: full, depth: depth + 1 })
        continue
      }
      if (!ent.isFile()) continue
      const key = normKey(full)
      if (!key || seen.has(key)) continue
      const st = statOf(full)
      if (!st.exists || st.dir) continue
      if (st.mtime > cutoff) continue          // still fresh, or not provably idle
      seen.add(key)
      out.push({
        path: full,
        key,
        root: scratchRootOf(full) || dir,
        size: st.size,
        mtime: st.mtime,
        ageDays: Math.floor((now - st.mtime) / 86_400_000),
      })
    }
  }
  if (out.length >= HINT_LIMIT) truncated = true
  out.sort((a, b) => b.size - a.size)
  Object.defineProperty(out, 'truncated', { value: truncated, enumerable: false })
  return out
}

/**
 * Demote every one-click candidate when some conversation logs could not be
 * read: those logs may have used the files, and we cannot tell. The page says
 * "fail-closed" — this is what that has to mean for the split.
 */
export function useLedger(artifacts, now) {
  const out = {}
  for (const [key, rec] of artifacts) {
    if (!rec || !rec.uses || !key) continue
    const when = rec.lastUse || rec.firstTime || 0
    out[key] = { uses: rec.uses, lastUseAt: when, ageDays: Math.max(0, Math.floor((now - when) / 86_400_000)) }
  }
  return out
}

export function guardUnreadable(items, unreadableCount) {
  const holes = Number(unreadableCount) || 0
  if (!holes) return 0
  let moved = 0
  for (const it of items) {
    if (!it || it.tier !== 'safe') continue
    it.tier = 'unsure'
    moved += 1
    it.reasons = (it.reasons || []).concat('有 ' + holes + ' 段会话日志读不出来，无法确认它们有没有用过这个文件')
  }
  return moved
}

export async function scan(ctx, opts = {}) {
  const started = Date.now()
  const now = opts.now ?? Date.now()
  const week = opts.week ?? WEEK
  const cutoff = now - week

  const persistence = ctx.get ? ctx.get('sessionPersistence') : ctx.sessionPersistence
  if (!persistence) throw new Error('sessionPersistence service is not available')
  const liveIds = await liveSessionIds(ctx)

  const snapshots = await persistence.list()
  const list = Array.isArray(snapshots) ? snapshots : [...(snapshots || [])]

  const artifacts = new Map()   // key -> record
  const suffix = new Map()      // last2 -> Set<key>
  const callMeta = new Map()    // callId -> {name, ok, time, turn, step}
  const unreadable = []
  const stats = { sessions: 0, events: 0, toolCalls: 0, errors: 0, openJobs: 0 }

  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null
  const total = list.length
  // Reporting a pass is best effort: a throwing listener must never abort a
  // scan, and a slow one must never be awaited.
  const tick = (pass, done) => {
    if (!onProgress) return
    try { onProgress({ pass, done, total }) } catch { /* progress is cosmetic */ }
  }

  const titleOf = new Map()
  const addArtifact = (raw, producer) => {
    const key = normKey(raw)
    if (!key) return null
    let rec = artifacts.get(key)
    if (!rec) {
      rec = {
        key, raw, producers: [], firstTime: producer ? producer.time : 0,
        refCount: 0, lastRef: producer ? producer.time : 0, kind: 'other',
      }
      artifacts.set(key, rec)
      const s2 = last2(key)
      if (!suffix.has(s2)) suffix.set(s2, new Set())
      suffix.get(s2).add(key)
    }
    if (producer) {
      rec.producers.push(producer)
      if (!rec.firstTime || producer.time < rec.firstTime) rec.firstTime = producer.time
    }
    return rec
  }

  // ── pass 1: producers, spill paths, job bookkeeping ─────────────────────
  let passOne = 0
  for (const snap of list) {
    tick(1, passOne++)

    const id = idOf(snap)
    if (!id) continue
    let handle
    try { handle = await persistence.open(id, 'read') } catch { unreadable.push(String(id)); continue }
    stats.sessions++
    const jobs = new Set()
    const localCalls = []
    try {
      await forEachEvent(handle, (ev) => {
        stats.events++
        const type = ev && ev.type
        const d = (ev && ev.data) || {}
        const time = (ev && ev.time) || 0
        if (type === 'session/title') {
          const t = d.title || (d.message && d.message.title) || ''
          if (typeof t === 'string' && t) titleOf.set(String(id), t)
        } else if (type === 'tool/call') {
          stats.toolCalls++
          const callId = d.callId || (d.message && d.message.toolCallId) || ''
          const meta = { name: d.name || '?', ok: true, time, turn: d.turn, step: d.step }
          callMeta.set(String(callId), meta)
          localCalls.push(String(callId))
          if (PRODUCER_TOOLS.has(meta.name)) {
            let args = {}
            try { args = JSON.parse(d.arguments || '{}') } catch { args = {} }
            for (const k of PATH_ARGS) {
              const v = args[k]
              if (typeof v === 'string' && v) {
                addArtifact(v, { sessionId: String(id), tool: meta.name, callId: String(callId), time, turn: d.turn, step: d.step })
              } else if (Array.isArray(v)) {
                for (const x of v) if (typeof x === 'string') addArtifact(x, { sessionId: String(id), tool: meta.name, callId: String(callId), time, turn: d.turn, step: d.step })
              }
            }
          }
        } else if (type === 'tool/result') {
          const msg = d.message || {}
          const callId = String(msg.toolCallId || d.callId || '')
          const meta = callMeta.get(callId)
          if (meta && msg.isError) { meta.ok = false; stats.errors++ }
          const text = textOf(ev)
          if (text) {
            const m = SPILL_TEXT.exec(text)
            if (m) {
              const p = m[1].replace(/\s+$/, '')
              addArtifact(p, {
                sessionId: String(id), tool: (meta && meta.name) || '?', callId,
                time, turn: d.turn, step: d.step, spill: true,
              })
            }
          }
        } else if (type === 'job/registered') {
          const jid = d.jobId || d.id
          if (jid) jobs.add(String(jid))
        } else if (type === 'job/settled') {
          const jid = d.jobId || d.id
          if (jid) jobs.delete(String(jid))
        }
      })
    } catch (err) {
      unreadable.push(String(id))
    } finally {
      try { await handle.close() } catch { /* ignore */ }
    }
    stats.openJobs += jobs.size
    const title = titleOf.get(String(id))
    if (title) for (const c of localCalls) { const m = callMeta.get(c); if (m) m.title = title }
  }

  // ── pass 2: references (any later text that names a known path) ─────────
  let passTwo = 0
  for (const snap of list) {
    tick(2, passTwo++)

    const id = idOf(snap)
    if (!id || unreadable.includes(String(id))) continue
    let handle
    try { handle = await persistence.open(id, 'read') } catch { continue }
    const sid = String(id)
    try {
      await forEachEvent(handle, (ev) => {
        const type = ev && ev.type
        if (type !== 'tool/call' && type !== 'tool/result' && type !== 'assistant/message') return
        const time = (ev && ev.time) || 0
        const text = textOf(ev)
        if (!text) return
        const d = (ev && ev.data) || {}
        const callId = String(d.callId || (d.message && d.message.toolCallId) || '')
        // A real "use" is a later tool call that names the path as an argument
        // (running the script, reading the file). Plain mentions inside output
        // text still count for the 7-day protection, but not for the split.
        const strong = type === 'tool/call' && !!callId

        const bump = (k, t) => {
          const rec = artifacts.get(k)
          if (!rec || t <= rec.firstTime) return
          rec.refCount++
          if (t > rec.lastRef) { rec.lastRef = t; rec.lastRefSession = sid }
          if (!strong) return
          if (rec.producers.some((pr) => pr.callId === callId)) return
          if (!rec.useCalls) rec.useCalls = new Set()
          if (rec.useCalls.has(callId)) return
          rec.useCalls.add(callId)
          rec.uses = (rec.uses || 0) + 1
          if (t > (rec.lastUse || 0)) rec.lastUse = t
        }

        for (const t of toks(text)) {
          const key = t.abs ? normKey(t.raw) : null
          if (!key) {
            const s2 = relKey(t.raw)
            if (!s2) continue
            const set = suffix.get(s2)
            if (!set) continue
            for (const k of set) bump(k, time)
            continue
          }
          if (artifacts.has(key)) bump(key, time)
          else {
            const s2 = last2(key)
            const set = suffix.get(s2)
            if (set) for (const k of set) if (k.endsWith(key) || key.endsWith(k)) bump(k, time)
          }
        }
      })
    } catch { /* ignore */ } finally {
      try { await handle.close() } catch { /* ignore */ }
    }
  }

  // ── finalize ────────────────────────────────────────────────────────────
  const repoCache = new Map()
  const items = []
  const protectedCounts = { recent: 0, live: 0, tracked: 0, gone: 0, unsafe: 0 }

  for (const rec of artifacts.values()) {
    if (insideDsh(rec.key)) { protectedCounts.unsafe++; continue }
    const st = statOf(rec.raw)
    if (!st.exists || st.dir) { protectedCounts.gone++; continue }

    const producer = rec.producers[0] || null
    const meta = producer && producer.callId ? callMeta.get(producer.callId) : null
    const failed = !!(producer && producer.callId && callMeta.get(producer.callId) && callMeta.get(producer.callId).ok === false)
    const isSpill = SPILL.test(rec.key)
    const isScratch = !isSpill && SCRATCH.test(rec.key) && PRODUCER_TOOLS.has(producer ? producer.tool : '')
    const kind = isSpill ? 'spill' : isScratch ? 'scratch' : failed && st.size < 1024 ? 'failed' : 'other'
    if (kind === 'other') continue

    // Protection follows real use (a later tool call naming the path), not every
    // chat mention: otherwise the report's own output would protect its items.
    const lastUse = Math.max(rec.lastUse || 0, st.mtime || 0, rec.firstTime || 0)
    const age = now - lastUse
    const inLive = (producer && liveIds.has(producer.sessionId)) ||
      (isSpill && [...liveIds].some((lid) => spilledBy(lid, rec.key)))

    if (age < week) { protectedCounts.recent++; continue }
    if (inLive) { protectedCounts.live++; continue }

    const tracked = await gitTracked(rec.raw, repoCache)
    if (tracked === true || tracked === 'unknown') { protectedCounts.tracked++; continue }

    const uses = rec.uses || 0
    const reasons = []
    let tier = 'unsure'
    const clearlyTemp = DEEP_TEMP.test(rec.key)
    if (kind === 'spill') {
      reasons.push('遗留在系统临时目录的完整工具输出')
      if (uses === 0) { tier = 'safe'; reasons.push('之后再没被当文件打开或执行过') }
      else reasons.push('之后还被用过 ' + uses + ' 次')
    } else if (kind === 'scratch') {
      if (clearlyTemp && uses === 0 && !failed) {
        tier = 'safe'
        reasons.push('临时目录里的脚本/产物')
        reasons.push('产生后再没被用过')
      } else if (clearlyTemp) {
        if (uses > 0) reasons.push('临时目录，但之后还被用过 ' + uses + ' 次')
        else reasons.push('临时目录')
      } else {
        reasons.push('由 write/edit 写出，目录不像明确的临时目录')
      }
    }
    if (failed) { tier = 'unsure'; reasons.push('产生它的工具调用失败了，可能是半成品') }
    if (st.size > 1024 * 1024) { tier = 'unsure'; reasons.push('体积超过 1 MB') }

    items.push({
      path: rec.raw,
      key: rec.key,
      kind,
      tier,
      reasons,
      size: st.size,
      mtime: st.mtime,
      ageDays: Math.floor(age / 86_400_000),
      lastUseAt: lastUse,
      refs: rec.refCount,
      uses,
      failed,
      tracked: tracked === true,
      session: producer ? { id: producer.sessionId, title: (callMeta.get(producer.callId) || {}).title || titleOf.get(producer.sessionId) || null } : null,
      tool: producer ? producer.tool : null,
      turn: producer ? producer.turn : null,
      step: producer ? producer.step : null,
      at: rec.firstTime || null,
    })
  }

  // A log that could not be read is a hole in the evidence; nothing stays in the
  // one-click tier while such a hole exists.
  const demoted = guardUnreadable(items, unreadable.length)

  const rootSet = new Set()
  for (const rec of artifacts.values()) {
    if (!SCRATCH.test(rec.key)) continue
    const r = scratchRootOf(rec.raw)
    if (r && !insideDsh(normKey(r)) && r.length < 180) rootSet.add(r)
  }
  let hints = []
  try { hints = collectHints([...rootSet], artifacts, cutoff, now) } catch { hints = [] }

  items.sort((a, b) => b.size - a.size || String(a.path).localeCompare(String(b.path)))
  const capped = items.slice(0, 2000)

  // Every use the scan saw, kept server-side so a later deep pass can ask
  // whether a file this conversation never touched is still in use elsewhere.
  const globalUses = useLedger(artifacts, now)

  const tiers = { safe: { count: 0, bytes: 0 }, unsure: { count: 0, bytes: 0 } }
  for (const it of capped) { const t = tiers[it.tier] || tiers.unsure; t.count++; t.bytes += it.size }

  return {
    generatedAt: now,
    scannedAt: now,
    durationMs: Date.now() - started,
    weekDays: Math.round(week / 86_400_000),
    home: safeHome(),
    uses: globalUses,
    stats: {
      ...stats,
      artifacts: artifacts.size,
      candidates: items.length,
      listed: capped.length,
      liveSessions: liveIds.size,
      unreadableSessions: unreadable.length,
      demoted,
    },
    protected: protectedCounts,
    tiers,
    unreadable,
    items: capped,
    hints,
    hintsTruncated: hints.truncated === true,
    truncated: items.length > capped.length,
  }
}

function safeHome() {
  try { return homedir() } catch { return '' }
}

export const _internal = {
  liveSessionIds, normKey, toks, last2, relKey, SCRATCH, DEEP_TEMP, SPILL, scratchRootOf, collectHints, gitTracked,
  guardUnreadable, useLedger }
