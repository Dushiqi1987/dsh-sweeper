// Tiny replay server: serves the real client bundle plus a fake API.
// Purpose: render the actual settings page in a real browser and watch
// "whoever returns first updates first" without touching the real DSH host.
//
//   node test/browser/server.mjs              # synthetic payload (deterministic staging)
//   REAL=1 node test/browser/server.mjs       # replay the last on-disk selftest capture
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
// The page's ?stale= is remembered: the delete POST carries no query of its own.
let STALE = process.env.STALE || ''
let START_STALE = process.env.START_STALE === '1'
let REVIEW_STALE = process.env.REVIEW_STALE === '1'
// REVIEW_PARTIAL=1: the model's auto-clean list has two safe files; the host
// moves one and leaves the other in place because it changed after the scan.
// The verdicts cannot be re-fetched, so the review view has to keep saying
// that the auto cleanup was only partly done — including after the toast.
const REVIEW_PARTIAL = process.env.REVIEW_PARTIAL === '1'
// REVIEW_FAIL=1: the provider billed the review but the stream failed.
const REVIEW_FAIL = process.env.REVIEW_FAIL === '1'
// A stopped review leaves notes on some files and nothing on the rest; the
// page should offer to finish the rest instead of re-reading everything.
let RESUME = process.env.RESUME === '1'
// A folder tree that yields five unreadable spots: the page can name three and
// must say how many it hid, not repeat the total.
let WARNINGS = 0
// A first visit: nothing has been scanned yet, so the page has to say so
// instead of showing three empty sections.
let FRESH = false
// ?keepJob=1: the host still holds a finished pass, and the page must adopt it
// on mount instead of showing an empty tab.
let KEEP_JOB = process.env.KEEP_JOB === '1'
let lostPolls = 0
// DEEP_STATUS_FLAKY=N: after the first good /deep/status answer for a started
// pass, the next N polls answer 500 and then the real status resumes. The paid
// job itself never stopped — only this page's connection to the host blinked.
const DEEP_STATUS_FLAKY = Math.max(0, Number(process.env.DEEP_STATUS_FLAKY) || 0)
let deepStatusSeen = 0
let deepStatusFails = 0
// DISK_STATUS_FLAKY=N (with DISK_REVIEWING=1): after the first good status for
// a running disk review, the next N polls answer 500 and then the real status
// resumes. The disk job never stopped — only the page's poll blinked.
const DISK_STATUS_FLAKY = Math.max(0, Number(process.env.DISK_STATUS_FLAKY) || 0)
let diskStatusSeen = 0
let diskStatusFails = 0
// ?progress=1 keeps a running move visible so the page's strip can be read.
let PROGRESS = process.env.PROGRESS === '1'
// Set while a `DISK_STATE=slowMove` delete is in flight, so /progress can
// report it like the real host does during a disk move.
let SLOW_MOVE = false
let SLOW_MOVE_SINCE = 0
let SLOW_MOVE_DONE = false
// A purge that could only remove some files: `single` answers a one-batch
// purge, `all` answers emptying the whole trash.
const PURGE_PARTIAL = process.env.PURGE_PARTIAL || ''
// PURGE_REPORT=1: like the host, a successful purge also drops the purged
// files from /report and takes the batch out of /trash. Without this the mock
// keeps serving the same report forever, so a page that never re-fetches after
// a purge looks right here.
const PURGE_REPORT = process.env.PURGE_REPORT || ''
const PURGED = new Set()
const PURGED_BATCHES = new Set()
// PURGE_GONE=1 (with PURGE_REPORT=single): another tab already purged this
// batch between the click and the request. Forget the same files, then answer
// 404 like the host does when the batch has disappeared.
const PURGE_GONE = process.env.PURGE_GONE === '1'
// ASK_KEEP=1: the review asks about two uncertain files and answering 清理 on
// one moves just that file out of the report. The rest of the verdicts (the
// other question, the moved stats) were never stored by the host: they exist
// only in the page, so the refresh after the move must not drop them.
const ASK_KEEP = process.env.ASK_KEEP === '1'
// ASK_GONE=1 (with ASK_KEEP=1): the uncertain file is already gone by the
// time 清理 is clicked. The host answers 200 with no batch, moved: [] and a
// per-file "gone" reason — the page must not remove the question or count it
// as moved just because the request returned 200.
const ASK_GONE = process.env.ASK_GONE === '1'
const LOST = process.env.LOST || ''
// An empty page: no folders yet, nothing scanned. "用默认目录" has to work here.
const EMPTY_ROOTS = process.env.DISK_EMPTY === '1'
const DEFAULT_ROOTS = [{ path: 'C:\\Users\\me\\AppData\\Local\\Temp' }, { path: 'C:\\Users\\me\\Downloads' }]
const root = path.resolve(here, '..')             // test/
const repo = path.resolve(here, '..', '..')       // package root

const SEEN = { report: 0, start: 0, review: 0, plan: 0 }
// FAIL_ONCE=start makes an endpoint fail exactly once and then recover, the
// way a flaky provider does — so a retry button can actually be exercised.
const FAIL_ONCE = new Set(String(process.env.FAIL_ONCE || '').split(',').filter(Boolean))
// SLOW_DELETE=1 holds a POST /delete open so the first paint of the progress
// strip (before any /progress answer) can be read.
const SLOW_DELETE = process.env.SLOW_DELETE === '1'
// DEEP_PAGED=1: /deep/plan honours ?offset= and keeps more candidates on the
// first page. The page has to move to page two when 看下一批 is clicked — a
// finished pass (KEEP_JOB=1) must not stay glued over the requested page.
const DEEP_PAGED = process.env.DEEP_PAGED === '1'
// DEEP_CLEAN=1: like the host, a deep clean moves the named sweep items and
// forgets them in both the published report and the kept deep pass.
const DEEP_CLEAN = process.env.DEEP_CLEAN === '1'
// DEEP_CLEAN_PARTIAL=1 (with DEEP_CLEAN=1): one of the picked sweep files is
// held open by another program, so the host moves the rest and answers with a
// per-file failure. The page has to report both outcomes and keep only the
// failed row ticked so it can be retried.
const DEEP_CLEAN_PARTIAL = process.env.DEEP_CLEAN_PARTIAL === '1'
// REPORT_DELETE_DEEP=1: a normal delete from the report tab also forgets the
// moved rows in the kept deep pass, like the host's forgetPaths. The page only
// sees the pruned keptJob() if it asks /deep/status again after the move.
const REPORT_DELETE_DEEP = process.env.REPORT_DELETE_DEEP === '1'
// Batches restored through POST /restore leave /trash, as they do on the host.
const RESTORED = new Set()
// DISK_BATCH=1 adds a batch from the disk tab, whose restore has to mention
// that the disk page needs a rescan before the files show up there again.
const DISK_BATCH = process.env.DISK_BATCH === '1'

const STATIC = {
  '/': path.join(here, 'page.html'),
  '/client.js': path.join(repo, 'lib', 'client.js'),
  '/react.js': path.join(root, 'node_modules', 'react', 'umd', 'react.development.js'),
  '/react-dom.js': path.join(root, 'node_modules', 'react-dom', 'umd', 'react-dom.development.js'),
}

import { ITEM, REPORT, SESSIONS, SWEEP } from './fixtures.mjs'
// A second uncertain candidate, only present in the ASK_KEEP walkthrough: one
// question is answered, the other one has to stay on screen afterwards.
const ASK_EXTRA = ITEM('D:\\OpenFuture\\.scratch\\late-cache.json', 640, 8, { tier: 'unsure', reason: '临时文件，但之后被工具读取过一次' })
const askItems = () => (ASK_KEEP ? REPORT.items.concat([ASK_EXTRA]) : REPORT.items)
const askTiers = (items) => {
  const tiers = { safe: { count: 0, bytes: 0 }, unsure: { count: 0, bytes: 0 } }
  for (const it of items) {
    const bucket = it.tier === 'unsure' ? 'unsure' : 'safe'
    tiers[bucket].count += 1
    tiers[bucket].bytes += it.size || 0
  }
  return tiers
}

// ── optional: replay the last capture written by the in-host selftest ──────
let REAL = null
let REAL_REVIEW = null
if (process.env.REAL) {
  try {
    const raw = await readFile(path.join(os.homedir(), '.dsh', 'plugin-data', 'dsh-sweeper', 'selftest-out.json'), 'utf8')
    const cap = JSON.parse(raw)
    REAL = cap.deep || null
    REAL_REVIEW = cap.review || null
  } catch (e) {
    console.error('REAL=1 but no capture:', e.message)
  }
}

const realSessions = REAL ? REAL.sessions.map(s => ({
  id: s.id, title: s.title, cwd: s.cwd, ageDays: s.ageDays,
  toolCalls: s.toolCalls, candidates: s.candidates, estTokens: s.estTokens,
})) : []

let start = 0
let polls = 0

// A finished pass the host never forgot: the page reloads, and the deep tab
// has to show these rows instead of planning from scratch.
function keptJob() {
  const rows = SESSIONS.slice(0, 2).map((s, i) => ({
    id: s.id, title: s.title, cwd: s.cwd, ageDays: s.ageDays, toolCalls: s.toolCalls,
    candidates: s.candidates, hidden: s.hidden || 0, truncated: !!s.truncated,
    estTokens: s.estTokens, status: 'done', agent: true, turns: 3, calls: 3,
    cutShort: false, usage: { inputTokens: 4200 + i * 100, outputTokens: 900, totalTokens: 5100 },
    ms: 1200 + i * 300, error: null, found: i === 0 ? SWEEP.length : 0,
  }))
  return {
    id: 'mkeep001', state: 'done', startedAt: Date.now() - 60000, ms: 21000,
    week: 7, concurrency: 4, model: 'opencode-go/deepseek-v4.1-flash',
    totals: { sessions: rows.length, done: rows.length, failed: 0,
      candidates: rows.reduce((n, r) => n + r.candidates, 0), hidden: 0,
      estTokens: 2174, calls: 6, tokens: { input: 8500, output: 1800 }, ms: 21000 },
    sessions: rows,
    sweep: SWEEP.slice(0, 3).filter((it) => !PURGED.has(it.key) && !PURGED.has(it.path)),
    optional: [], rejected: [],
  }
}

function status() {
  polls += 1
  const el = polls * 900

  if (REAL) {
    // one real conversation: keep the row queued for two polls so the
    // "whoever returns first" progression is still visible, then reveal the
    // model's own verdicts one item per poll.
    const sessions = REAL.sessions.map(s => polls < 2
      ? { ...s, status: 'queued', ms: 0, found: 0 }
      : { ...s, status: 'done', ms: s.ms || 7778, found: s.candidates })
    // verdicts land one per poll, so the page shows the model's own list grow
    const revealed = Math.max(0, Math.min(REAL.sweep.length, polls - 1))
    const finished = polls >= REAL.sweep.length + 2
    return {
      id: REAL.id, state: finished ? 'done' : 'running', startedAt: start || Date.now(),
      ms: REAL.ms, week: REAL.week, concurrency: REAL.concurrency, model: REAL.model,
      totals: { ...REAL.totals, done: finished ? 1 : 0, ms: el },
      sessions,
      sweep: REAL.sweep.slice(0, revealed),
      optional: REAL.optional || [],
      rejected: (REAL.rejected || []).slice(0, revealed ? undefined : 0),
    }
  }

  // synthetic mode: the pool returns out of order on purpose (2 → 3 → 1)
  const doneAt = [4, 2, 3]
  const sessions = SESSIONS.map((s, i) => {
    const done = polls >= doneAt[i]
    return { ...s, status: done ? 'done' : 'queued', ms: done ? 1500 + i * 400 : 0, error: null, found: done ? (i === 0 ? 5 : i === 1 ? 2 : 0) : 0 }
  })
  const finished = sessions.filter(s => s.status === 'done').length
  const state = finished === sessions.length ? 'done' : 'running'
  return {
    id: 'job-harness', state, startedAt: start || Date.now(), ms: el, week: 7,
    concurrency: 4, model: 'opencode-go/deepseek-v4.1-flash',
    totals: { sessions: sessions.length, done: finished, failed: 0, candidates: 10, estTokens: 2814, tokens: { input: 9000, output: 1200 }, ms: el },
    sessions,
    sweep: finished ? SWEEP : [],
    optional: [],
    rejected: finished
      ? (process.env.REJ === '1'
        ? Array.from({ length: 60 }, (_, i) => ({ path: 'C:\\Users\\demo\\Desktop\\iccv\\weights\\w-' + i + '.pth', reason: '超过 50 MB，不在建议范围内' }))
        : [{ path: 'C:\\Users\\demo\\Desktop\\iccv\\weights\\model.pth', reason: '超过 50 MB，不在建议范围内' }])
      : [],
  }
}

let PASS = 2
let SCAN_STICKY = false

function json(res, code, body) {
  const text = JSON.stringify(body)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(text)
}


// Disk tab fixture. Every row carries the model's own sentence, the tier it
// moved to and the rule that put it there initially, because those are the
// three things the page has to explain per row.
const T = (n) => Date.now() - n * 86400000
const DISK_DEL = (674) * 1024
const DISK_ROWS = [
  { key: 'disk:c:\\users\\me\\appdata\\local\\temp\\msi9f2.tmp', path: 'C:\\Users\\me\\AppData\\Local\\Temp\\msi9f2.tmp', size: 73400320, mtime: T(12), ageDays: 12, tier: 'safe', ruleTier: 'safe', note: '上一次安装留下的临时包，删了要装时还能重新下载', reason: '', reviewed: true, dir: false, deletable: true },
  { key: 'disk:c:\\users\\me\\appdata\\local\\temp\\thumbs.db', path: 'C:\\Users\\me\\AppData\\Local\\Temp\\Thumbs.db', size: 512000, mtime: T(30), ageDays: 30, tier: 'safe', ruleTier: 'safe', note: '缩略图缓存，系统会自己重建', reason: '', reviewed: true, dir: false, deletable: true },
  { key: 'disk:c:\\users\\me\\downloads\\old-installer.exe', path: 'C:\\Users\\me\\Downloads\\old-installer.exe', size: 214748364, mtime: T(45), ageDays: 45, tier: 'moderate', ruleTier: 'moderate', note: '装过一次的安装包，确认那套软件不需要重装再删', reason: '', reviewed: true, dir: false, deletable: true },
  { key: 'disk:c:\\users\\me\\downloads\\report.zip', path: 'C:\\Users\\me\\Downloads\\report.zip', size: 5242880, mtime: T(9), ageDays: 9, tier: 'moderate', ruleTier: 'danger', note: '压缩包里看不出是什么，建议先解开看一眼', reason: '', reviewed: true, dir: false, deletable: true },
  { key: 'disk:c:\\users\\me\\downloads\\blob.bin', path: 'C:\\Users\\me\\Downloads\\blob.bin', size: 39845888, mtime: T(60), ageDays: 60, tier: 'moderate', ruleTier: 'moderate', note: '', reason: 'unknown type, ask before removing', reviewed: false, dir: false, deletable: true },
  { key: 'disk:c:\\users\\me\\projects\\web\\node_modules', path: 'C:\\Users\\me\\Projects\\web\\node_modules', size: null, mtime: T(180), ageDays: 180, tier: 'moderate', ruleTier: 'moderate', note: '项目依赖，只有能重装时才动它', reason: '', reviewed: true, dir: true, deletable: false },
  { key: 'disk:c:\\users\\me\\downloads\\合同扫描件.pdf', path: 'C:\\Users\\me\\Downloads\\合同扫描件.pdf', size: 2097152, mtime: T(400), ageDays: 400, tier: 'danger', ruleTier: 'danger', note: '看起来是签过的合同，删了找不回来', reason: '', reviewed: true, dir: false, deletable: true },
]
const DISK_TIERS = { safe: { count: 2, bytes: 73400320 + 512000 }, moderate: { count: 2, bytes: 214748364 + 5242880 }, danger: { count: 1, bytes: 2097152 } }
// A real Temp folder holds hundreds of files. `DISK_CROWD=200` appends that
// many safe rows so the layout can be checked the way a user meets it, not
// with the seven-row demo above.
const DISK_CROWD = Math.max(0, Number(process.env.DISK_CROWD) || 0)
const CROWD_ROWS = Array.from({ length: DISK_CROWD }, (_, i) => ({
  key: 'disk:c:\\\\users\\\\me\\\\appdata\\\\local\\\\temp\\\\crowd-' + i + '.tmp',
  path: 'C:\\\\Users\\\\me\\\\AppData\\\\Local\\\\Temp\\\\crowd-' + i + '.tmp',
  size: 4096 + i * 512, mtime: T(20), ageDays: 20, tier: 'safe', ruleTier: 'safe',
  note: '', reason: '', reviewed: false, dir: false, deletable: true,
}))
let DISK_REVIEWING = process.env.DISK_REVIEWING === '1' || process.env.DISK_STATE === 'upgradedDanger'
// `DISK_STATE=deleteStale` / `reviewStale`: another tab rescanned first and
// rotated the token, so the first action answers 409 stale. The next
// /disk/status already holds the new list (the first row is gone), which lets
// the replay tell whether the page actually re-read it.
let DISK_STALE_SHOWN = false
// `DISK_STATE=upgradedDanger`: a review that is still running marks one of the
// chosen files dangerous after the confirm dialog has already been opened.
let DISK_UPGRADED = false
// `DISK_STATE=pruneSel`: a review is still running and another tab deletes a
// file the user has ticked on the disk page. After ?prune=1 the status poll no
// longer lists that file, while the running job keeps the page polling.
let DISK_PRUNED = false
// `DISK_MORE=1`: the first pass stops at the cap, and "look further" brings a
// second page of files — the state a full Temp folder really produces.
const MORE_ROWS = [
  { key: 'disk:c:\\users\\me\\appdata\\local\\temp\\next-1.tmp', path: 'C:\\Users\\me\\AppData\\Local\\Temp\\next-1.tmp', size: 9216, mtime: T(15), ageDays: 15, tier: 'safe', ruleTier: 'safe', note: '第二页里的临时文件', reason: '', reviewed: true, dir: false, deletable: true },
  { key: 'disk:c:\\users\\me\\appdata\\local\\temp\\next-2.log', path: 'C:\\Users\\me\\AppData\\Local\\Temp\\next-2.log', size: 64000, mtime: T(22), ageDays: 22, tier: 'moderate', ruleTier: 'moderate', note: '第二页里的旧日志', reason: '', reviewed: true, dir: false, deletable: true },
]
const diskView = () => ({
  token: 'disk-replay-token',
  scannedAt: Date.now() - 120000,
  roots: EMPTY_ROOTS ? [] : [{ path: 'C:\\Users\\me\\AppData\\Local\\Temp' }, { path: 'C:\\Users\\me\\Downloads' }, { path: 'C:\\Users\\me\\Desktop\\old-project' }, { path: 'D:\\archive' }],
  rows: DISK_ROWS.concat(CROWD_ROWS),
  warnings: WARNINGS
    ? Array.from({ length: WARNINGS }, (_, i) => ({ path: 'C:\\Users\\me\\skip' + (i + 1), reason: 'not found' }))
    : [{ path: 'D:\\gone', reason: 'not found' }, { path: 'E:\\extra', reason: 'only the first four folders are scanned' }],
  tiers: { safe: { count: 2 + CROWD_ROWS.length, bytes: 73400320 + 512000 }, moderate: DISK_TIERS.moderate, danger: DISK_TIERS.danger },
  truncated: process.env.DISK_MORE === '1',
  deeper: 2,
  seen: process.env.DISK_MORE === '1' ? 4 : 0,
  review: RESUME
    ? { state: 'cancelled', ms: 6100, total: 6, reviewed: 5, changed: 3, failed: 0, usage: { inputTokens: 1800, outputTokens: 400, totalTokens: 2200 } }
    : { state: 'done', ms: 8200, total: 5, reviewed: 5, changed: 3, failed: 0, usage: { inputTokens: 2100, outputTokens: 480, totalTokens: 2580 } },
  job: null,
})

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local')
  const p = url.pathname
  if (process.env.LOG_REQ === '1') console.log('REQ', req.method, p, url.searchParams.toString())

  // Sticky: the page's own polling requests carry no query string, so a pass
  // asked for on the page URL has to keep going for them too. Set here, before
  // the static branch can return early.
  const scanParam = url.searchParams.get('scanning')
  if (scanParam === '1') SCAN_STICKY = true
  // A later scenario must be able to switch the sticky scan off again, or one
  // assertion poisons every dump that follows it.
  if (scanParam === '0') { SCAN_STICKY = false; PASS = 2 }
  // Same reason as the sticky scan: the pass rides in on the document URL, and
  // the page's own /status call cannot carry it.
  const passParam = url.searchParams.get('pass')
  if (passParam) PASS = Number(passParam) || PASS

  // Error walkthrough: FAIL=report,deep,trash,start makes the chosen endpoints
  // misbehave so the error cards and retry affordances can be inspected.
  const FAIL = new Set(String(process.env.FAIL || '').split(',').filter(Boolean))
  const boom = (name, status, message) => {
    if (!FAIL.has(name) && !FAIL_ONCE.has(name)) return false
    FAIL_ONCE.delete(name)
    if (name === 'report') json(res, status, { error: message, token: null })
    else json(res, status, { error: message })
    return true
  }

  if (req.method === 'GET' && STATIC[p]) {
    // The page's own /report call has no query string, so the flag has to be
    // read from the document request that carries the test parameters.
    if (url.searchParams.get('startStale') === '1') START_STALE = true
    if (url.searchParams.get('reviewStale') === '1') REVIEW_STALE = true
    if (url.searchParams.get('resume') === '1') RESUME = true
    if (url.searchParams.get('warn') === '1') WARNINGS = 5
    if (url.searchParams.get('fresh') === '1') FRESH = true
    if (url.searchParams.get('progress') === '1') PROGRESS = true
    if (url.searchParams.get('keepJob') === '1') KEEP_JOB = true
    if (url.searchParams.get('keepJob') === '0') KEEP_JOB = false
    try {
      const body = await readFile(STATIC[p])
      const type = p.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8'
      res.writeHead(200, { 'content-type': type })
      return res.end(body)
    } catch (e) {
      res.writeHead(404); return res.end('missing ' + p)
    }
  }

  // Empty walkthrough: EMPTY=1 (or ?empty=1) answers every endpoint with an
  // empty result, so the four tabs' empty states can be read side by side.
  const EMPTY = process.env.EMPTY === '1' || url.searchParams.get('empty') === '1'
  const emptyReport = () => ({ ...REPORT, items: [],
    stats: { ...REPORT.stats, candidates: 0, sessions: 0, toolCalls: 0 },
    tiers: { safe: { count: 0, bytes: 0 }, unsure: { count: 0, bytes: 0 } } })

  // A pass that never ends: ?scanning=1 keeps /status reporting progress, so
  // the banner above the tabs can be read from a single DOM dump (a real pass
  // would be over long before the virtual clock stops).
  const SCANNING = process.env.SCANNING === '1' || SCAN_STICKY
  if (p === '/plugins/dsh-sweeper/status') {
    if (!SCANNING) return json(res, 200, { scanning: false, job: null, hasReport: true, ageMs: 4000, lastError: null })
    return json(res, 200, {
      scanning: true,
      job: { pass: PASS, done: 31, total: 46, startedAt: Date.now() - 9000, finishedAt: 0, ms: 9000 },
      hasReport: true, ageMs: 9000, lastError: null,
    })
  }
  if (p === '/__log') return json(res, 200, SEEN)

  if (p === '/plugins/dsh-sweeper/report') {
    SEEN.report += 1
    if (url.searchParams.get('stale')) STALE = url.searchParams.get('stale')
    if (url.searchParams.get('startStale') === '1') START_STALE = true
    if (boom('report', 500, 'scan failed while reading the session logs')) return
    if (EMPTY) return json(res, 200, emptyReport())
    if (!PURGED.size && !ASK_KEEP) return json(res, 200, REPORT)
    const items = askItems().filter((it) => !PURGED.has(it.key) && !PURGED.has(it.path))
    const tiers = askTiers(items)
    return json(res, 200, { ...REPORT, items, tiers, stats: { ...REPORT.stats, candidates: items.length } })
  }
  if (p === '/plugins/dsh-sweeper/trash') {
    if (boom('trash', 500, 'the quarantine index could not be read')) return
    if (EMPTY) return json(res, 200, { root: REPORT.trashRoot, batches: [] })
    const all = DISK_BATCH ? [{ id: 'mreplay5-eeeeee', count: 3, bytes: 196608, createdAt: 1795300003226, note: 'disk cleanup' }] : []
    all.push(
      { id: 'mreplay1-aaaaaa', count: 5, bytes: 11068, createdAt: 1795278403226, note: 'deep review' },
      { id: 'mreplay2-bbbbbb', count: 1, bytes: 76317, createdAt: 1795192003226, note: 'scan' },
      { id: 'mreplay3-cccccc', count: 2, bytes: 4120, createdAt: 1795105003226, note: 'model proposal' },
      { id: 'mreplay4-dddddd', count: 2000, countCapped: true, bytes: 512000, createdAt: 0, note: '', damaged: true },
    )
    return json(res, 200, { root: REPORT.trashRoot, batches: all.filter((b) => !RESTORED.has(b.id) && !PURGED_BATCHES.has(b.id)) })
  }
  if (p === '/plugins/dsh-sweeper/restore' && req.method === 'POST') {
    const body = JSON.parse(String(await new Promise((r) => { let d = ''; req.on('data', (c) => { d += c }); req.on('end', () => r(d)) })) || '{}')
    const counts = { 'mreplay5-eeeeee': 3, 'mreplay1-aaaaaa': 5, 'mreplay2-bbbbbb': 1, 'mreplay3-cccccc': 2 }
    if (!body || typeof body.batchId !== 'string' || !Object.prototype.hasOwnProperty.call(counts, body.batchId)) return json(res, 404, { error: 'no such batch' })
    if (RESTORED.has(body.batchId)) return json(res, 404, { error: 'no such batch' })
    RESTORED.add(body.batchId)
    return json(res, 200, { restored: counts[body.batchId], failed: [], restoredPaths: [], batchId: body.batchId })
  }
  if (p === '/plugins/dsh-sweeper/deep/plan') {
    if (boom('deep', 503, 'the model provider is not reachable right now')) return
    if (DEEP_PAGED) {
      SEEN.plan += 1
      const at = Math.max(0, Math.floor(Number(url.searchParams.get('offset')) || 0))
      if (at > 0) {
        return json(res, 200, {
          sessions: [{
            id: 'session-paged-2', title: 'Second page artwork', cwd: 'D:\\OpenFuture\\art', ageDays: 17,
            toolCalls: 44, candidates: 4, hidden: 2, estTokens: 820,
          }],
          before: at, skipped: 2, week: 7, concurrency: 4, totalEstTokens: 820, more: 0,
        })
      }
      return json(res, 200, { sessions: SESSIONS, skipped: 2, more: 6, week: 7, concurrency: 4, totalEstTokens: 2814 })
    }
    if (EMPTY) return json(res, 200, { sessions: [], skipped: 0, week: 7, concurrency: 4, totalEstTokens: 0 })
    const sessions = REAL ? realSessions : SESSIONS
    const totalEstTokens = sessions.reduce((n, s) => n + (s.estTokens || 0), 0)
    return json(res, 200, { sessions, skipped: 9, more: 6, deniedFiles: 3, week: 7, concurrency: REAL ? REAL.concurrency : 4, totalEstTokens })
  }
  if (p === '/plugins/dsh-sweeper/deep/start' && req.method === 'POST') {
    if (boom('start', 502, 'model call failed: provider returned 502')) return
    // A page whose report was refreshed elsewhere holds a stale token. The
    // first start answers 409 once; the second one (after the page rescans)
    // goes through, which is what the client is supposed to arrange.
    SEEN.start += 1
    if (START_STALE) { START_STALE = false; return json(res, 409, { error: 'this list is out of date because the report was refreshed elsewhere; scanning again', stale: true }) }
    start = Date.now(); polls = 0
    deepStatusSeen = 0
    deepStatusFails = 0
    const n = REAL ? realSessions.length : SESSIONS.length
    const est = (REAL ? realSessions : SESSIONS).reduce((a, s) => a + (s.estTokens || 0), 0)
    return json(res, 202, { jobId: 'job-harness', sessions: n, estTokens: est, concurrency: 4 })
  }
  // LOST=1 simulates the host forgetting a running job — exactly what happens
  // after a DSH restart, which is also what a plugin reload is.
  if (p === '/plugins/dsh-sweeper/deep/status') {
    if (DEEP_STATUS_FLAKY > 0 && start && deepStatusSeen > 0 && deepStatusFails < DEEP_STATUS_FLAKY) {
      deepStatusFails += 1
      return json(res, 500, { error: 'temporary deep status outage' })
    }
    // The page gets one status carrying the running rows, then the host forgets
    // them: that is the sequence a plugin reload produces.
    if (LOST === '1' && start) {
      lostPolls += 1
      if (lostPolls === 1) return json(res, 200, { job: status() })
      return json(res, 200, { job: null })
    }
    if (!start && KEEP_JOB) return json(res, 200, { job: keptJob() })
    if (start) deepStatusSeen += 1
    return json(res, 200, { job: start ? status() : null })
  }
  if (p === '/plugins/dsh-sweeper/deep/cancel') return json(res, 200, { ok: true })
  // Stale-tab walkthrough: `?stale=gone` answers a delete with every row
  // refused (another tab cleaned them first), `?stale=409` answers with the
  // out-of-date token error. Both are states a second tab really hits.
  if (p === '/plugins/dsh-sweeper/progress') {
    // A disk move that is still running: the host reports a 'move' report with
    // the picked count; here one selected file is still on its way.
    if (SLOW_MOVE) return json(res, 200, { progress: { kind: 'move', total: 1, done: 0, failed: 0, startedAt: SLOW_MOVE_SINCE, finished: false } })
    // Once it landed, one finished report (like the host keeps until the
    // page has seen it) tells the page to clear the strip.
    if (SLOW_MOVE_DONE) return json(res, 200, { progress: { kind: 'move', total: 1, done: 1, failed: 0, startedAt: SLOW_MOVE_SINCE, finished: true } })
    if (!PROGRESS) return json(res, 200, { progress: null })
    return json(res, 200, { progress: { kind: 'purge', total: 10, done: 4, failed: 1, startedAt: Date.now(), finished: false } })
  }
  if (p === '/plugins/dsh-sweeper/purge' && req.method === 'POST') {
    if (PURGE_REPORT && !PURGE_PARTIAL) {
      const body = JSON.parse(String(await new Promise((r) => { let d = ''; req.on('data', (c) => { d += c }); req.on('end', () => r(d)) })) || '{}')
      if (body.all) {
        for (const it of REPORT.items) PURGED.add(it.path)
        for (const id of ['mreplay1-aaaaaa', 'mreplay2-bbbbbb', 'mreplay3-cccccc']) PURGED_BATCHES.add(id)
      } else if (body.batchId === 'mreplay1-aaaaaa') {
        for (const it of REPORT.items) if (it.tier !== 'unsure') PURGED.add(it.path)
        PURGED_BATCHES.add('mreplay1-aaaaaa')
      }
    }
    if (PURGE_GONE) return json(res, 404, { error: 'that batch is already gone' })
    if (PURGE_PARTIAL === 'single') {
      return json(res, 200, {
        id: 'mreplay1-aaaaaa', purged: false, partial: true, missing: false,
        count: 7, bytes: 9000, paths: [], remaining: 2, remainingBytes: 4200,
        failed: [{ path: 'C:\\Users\\me\\AppData\\Local\\Temp\\held.tmp', reason: 'the file is still open by another program' }],
      })
    }
    if (PURGE_PARTIAL === 'all') {
      return json(res, 200, {
        all: true, batches: 1, count: 7, bytes: 9000, paths: [], missing: 0,
        failed: [{ batchId: 'mreplay2-bbbbbb', reason: 'the file is still open by another program' }],
        partial: [{ batchId: 'mreplay1-aaaaaa', removed: 5, remaining: 2, reason: 'the file is still open by another program' }],
      })
    }
    return json(res, 200, { all: true, batches: 2, count: 5, bytes: 11068, paths: [], failed: [], missing: 0, id: 'mreplay1-aaaaaa', purged: true })
  }
  if (p === '/plugins/dsh-sweeper/delete' && req.method === 'POST') {
    if (SLOW_DELETE) await new Promise((r) => setTimeout(r, 1200))
    if (boom('delete', 500, 'the quarantine rejected every path')) return
    // A stale report token is a property of the token, not of which reply
    // shape the scenario would otherwise return. Check it before the
    // deep/extra/ask success branches so those paths can replay 409 too.
    if (STALE === '409') {
      return json(res, 409, { error: 'this list is out of date because the report was refreshed elsewhere; scanning again', stale: true })
    }
    if (REPORT_DELETE_DEEP) {
      const body = JSON.parse(String(await new Promise((r) => { let d = ''; req.on('data', (c) => { d += c }); req.on('end', () => r(d)) })) || '{}')
      const keys = Array.isArray(body.keys) ? body.keys : []
      const byKey = new Map(REPORT.items.map((it) => [it.key, it]))
      const moved = keys.filter((k) => byKey.has(k))
      for (const k of moved) PURGED.add(k)
      const bytes = moved.reduce((n, k) => n + (byKey.get(k).size || 0), 0)
      const rest = REPORT.items.filter((it) => !PURGED.has(it.key))
      return json(res, 200, {
        batch: moved.length ? { id: 'mreplay8-888888', count: moved.length, bytes } : null,
        moved, movedBytes: bytes, failed: [], refused: [], tiers: askTiers(rest), items: rest.length,
      })
    }
    if (DEEP_CLEAN) {
      const body = JSON.parse(String(await new Promise((r) => { let d = ''; req.on('data', (c) => { d += c }); req.on('end', () => r(d)) })) || '{}')
      if (body.deep === true) {
        const keys = Array.isArray(body.keys) ? body.keys : []
        const job = keptJob()
        const live = job.sweep.concat(job.optional || [])
        const byKey = new Map(live.map((it) => [it.key, it]))
        const heldKey = DEEP_CLEAN_PARTIAL
          ? ((job.sweep.find((it) => keys.includes(it.key)) || {}).key || null)
          : null
        const moved = keys.filter((k) => byKey.has(k) && k !== heldKey)
        for (const k of moved) PURGED.add(k)
        const bytes = moved.reduce((n, k) => n + (byKey.get(k).size || 0), 0)
        const rest = REPORT.items.filter((it) => !PURGED.has(it.key) && !PURGED.has(it.path))
        return json(res, 200, {
          batch: moved.length ? { id: 'mreplay7-777777', count: moved.length, bytes } : null,
          moved, movedBytes: bytes,
          failed: heldKey ? [{ path: byKey.get(heldKey).path, reason: 'the file is still open by another program' }] : [],
          refused: [],
          tiers: askTiers(rest), items: rest.length, deep: keptJob(),
        })
      }
    }
    if (ASK_KEEP) {
      const body = JSON.parse(String(await new Promise((r) => { let d = ''; req.on('data', (c) => { d += c }); req.on('end', () => r(d)) })) || '{}')
      const keys = Array.isArray(body.keys) ? body.keys : []
      const live = askItems()
      const byKey = new Map(live.map((it) => [it.key, it]))
      if (ASK_GONE) {
        return json(res, 200, {
          batch: null, moved: [], movedBytes: 0,
          failed: keys.map((key) => ({ path: (byKey.get(key) || {}).path || key, reason: 'gone' })), refused: [],
          tiers: askTiers(live), items: live.length,
        })
      }
      const moved = keys.filter((k) => byKey.has(k))
      for (const k of moved) PURGED.add(k)
      const bytes = moved.reduce((n, k) => n + (byKey.get(k).size || 0), 0)
      const rest = live.filter((it) => !PURGED.has(it.key))
      if (!moved.length) {
        return json(res, 200, {
          batch: null, moved: [], movedBytes: 0, failed: [],
          refused: keys.map((key) => ({ key, reason: 'gone' })),
          tiers: askTiers(rest), items: rest.length,
        })
      }
      return json(res, 200, {
        batch: { id: 'mreplay6-ffffff', count: moved.length, bytes },
        moved, movedBytes: bytes, failed: [], refused: [],
        tiers: askTiers(rest), items: rest.length,
      })
    }
    if (STALE === 'gone') {
      return json(res, 200, {
        batch: null, moved: [], failed: [], items: REPORT.items,
        refused: REPORT.items.map((i) => ({ path: i.path, key: i.key, reason: 'gone' })),
      })
    }
    return json(res, 200, {
      batch: { id: 'mreplay3-cccccc', count: REPORT.items.length, bytes: 6003 },
      moved: REPORT.items.map((i) => i.key), failed: [], refused: [], items: [],
    })
  }
  if (p === '/plugins/dsh-sweeper/review' && req.method === 'POST') {
    SEEN.review += 1
    if (REVIEW_STALE) { REVIEW_STALE = false; return json(res, 409, { error: 'the report changed while the model was reading it; nothing was moved', stale: true }) }
    if (REVIEW_FAIL) {
      return json(res, 502, {
        error: 'model review failed: model call failed: connection dropped',
        usage: { inputTokens: 900, outputTokens: 200, totalTokens: 1100, reasoningTokens: 30 },
        trace: { types: { usage: 1, finish: 1 }, finish: { kind: 'error' }, error: 'connection dropped' },
      })
    }
    console.log('review hit', new Date().toISOString(), JSON.stringify(req.headers).slice(0,120))
    if (process.env.REAL && REAL_REVIEW) return json(res, 200, REAL_REVIEW)
    if (REVIEW_PARTIAL) {
      const auto = REPORT.items.filter((i) => i.tier === 'safe').slice(0, 2)
      const moved = auto.slice(0, 1)
      for (const it of moved) { PURGED.add(it.key); PURGED.add(it.path) }
      return json(res, 200, {
        model: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }, ms: 9600,
        reviewed: REPORT.items.length, skipped: 0, attempts: 1, tiers: REPORT.tiers,
        usage: { inputTokens: 8000, outputTokens: 2700, totalTokens: 10700 },
        auto,
        asks: [], kept: [], unknown: [], moved: moved.map((i) => i.key), movedBytes: moved.reduce((n, i) => n + i.size, 0),
        failed: [{ path: auto[1].path, reason: 'changed size since the scan' }],
        extra: { sweep: [], optional: [], rejected: [], hints: 0, moved: [], movedBytes: 0 },
        scannedAt: REPORT.scannedAt,
      })
    }
    if (ASK_KEEP) {
      const items = askItems()
      return json(res, 200, {
        model: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }, ms: 9600,
        reviewed: items.length, skipped: 0, attempts: 1, tiers: askTiers(items),
        usage: { inputTokens: 8000, outputTokens: 2700, totalTokens: 10700 },
        auto: [],
        asks: items.filter((i) => i.tier === 'unsure').map((i) => ({ key: i.key, path: i.path, tier: i.tier, size: i.size, question: 'harness: still needed?' })),
        kept: [], unknown: [], failed: [], moved: [], movedBytes: 0,
        extra: { sweep: [], optional: [], rejected: [], hints: 0, moved: [], movedBytes: 0 },
        scannedAt: REPORT.scannedAt,
      })
    }
    return json(res, 200, {
      model: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }, ms: 9600,
      reviewed: REPORT.items.length, skipped: 12, attempts: 2, hintsTotal: 96, hintsSkipped: 16, hintsCapped: true, note: 'harness', tiers: REPORT.tiers,
      usage: { inputTokens: 8000, outputTokens: 2700, totalTokens: 10700 },
      auto: REPORT.items.filter(i => i.tier === 'safe').slice(0, 2),
      asks: REPORT.items.filter(i => i.tier === 'unsure').slice(0, 1)
        .map(i => ({ key: i.key, path: i.path, tier: i.tier, size: i.size, question: 'harness: still needed?' })),
      kept: [], unknown: [], failed: [], moved: 0, movedBytes: 0,
      extra: {
        sweep: [], hints: 80, moved: 0, movedBytes: 0,
        rejected: process.env.EXTRA === '1' ? Array.from({ length: 12 }, (_, i) => ({
          path: 'C:\\Users\\demo\\Desktop\\iccv\\weights\\model-' + i + '.pth',
          reason: '超过 50 MB，不在建议范围内',
        })) : [],
        optional: process.env.EXTRA === '1' ? [
          { key: 'hint:a', path: '/tmp/replay/.scratch/a.mjs', size: 1200, ageDays: 9, bucket: 'optional' },
          { key: 'hint:b', path: '/tmp/replay/.scratch/b.mjs', size: 900, ageDays: 11, bucket: 'optional' },
        ] : [],
      },
    })
  }

  if (p === '/plugins/dsh-sweeper/disk/pick' && req.method === 'POST') {
    return json(res, 200, { ok: true, path: 'C:\\Users\\me\\Desktop\\picked-folder' })
  }
  if (p === '/plugins/dsh-sweeper/disk/roots') {
    return json(res, 200, { roots: EMPTY_ROOTS ? DEFAULT_ROOTS : diskView().roots, limits: { maxEntries: 600, maxBatch: 30 }, scannedAt: diskView().scannedAt })
  }
  if (p === '/plugins/dsh-sweeper/disk/scan' && req.method === 'POST') {
    DISK_REVIEWING = false
    if (process.env.DISK_MORE === '1') {
      const body = JSON.parse(String(await new Promise((r) => { let d = ''; req.on('data', (c) => { d += c }); req.on('end', () => r(d)) })) || '{}')
      // "Look further" only means the same folders. Edited chips make the
      // host start a fresh scan, so a more request for another roots list
      // must come back as a fresh list rather than the second page.
      const shownRoots = diskView().roots.map((r) => r.path).join('|')
      const sentRoots = (Array.isArray(body.roots) ? body.roots : []).map(String).join('|')
      if (body && body.more === true && sentRoots === shownRoots) {
        return json(res, 200, {
          ...diskView(), rows: MORE_ROWS,
          // The host forgets the review summary when it rebuilds the list; the
          // page must not let the token bill disappear with it.
          review: null,
          tiers: { safe: { count: 1, bytes: 9216 }, moderate: { count: 1, bytes: 64000 }, danger: { count: 0, bytes: 0 } },
          truncated: false, seen: 6, ms: 420,
        })
      }
      return json(res, 200, { ...diskView(), ms: 900 })
    }
    return json(res, 200, { ...diskView(), roots: EMPTY_ROOTS ? DEFAULT_ROOTS : diskView().roots, ms: 900 })
  }
  if (p === '/plugins/dsh-sweeper/disk/status') {
    if (DISK_STATUS_FLAKY > 0 && diskStatusSeen > 0 && diskStatusFails < DISK_STATUS_FLAKY) {
      diskStatusFails += 1
      return json(res, 500, { error: 'temporary disk status outage' })
    }
    if (EMPTY_ROOTS) {
      return json(res, 200, { ...diskView(), rows: [], scannedAt: null, deeper: 0, warnings: [], tiers: { safe: { count: 0, bytes: 0 }, moderate: { count: 0, bytes: 0 }, danger: { count: 0, bytes: 0 } } })
    }
    if (FRESH) {
      return json(res, 200, { ...diskView(), rows: [], scannedAt: null, tiers: { safe: { count: 0, bytes: 0 }, moderate: { count: 0, bytes: 0 }, danger: { count: 0, bytes: 0 } }, warnings: [] })
    }
    if (DISK_STALE_SHOWN && (process.env.DISK_STATE === 'deleteStale' || process.env.DISK_STATE === 'reviewStale')) {
      const view = diskView()
      return json(res, 200, {
        ...view,
        token: 'disk-replay-token-after-stale',
        rows: view.rows.filter((r) => r.key !== 'disk:c:\\users\\me\\appdata\\local\\temp\\msi9f2.tmp'),
        tiers: { ...view.tiers, safe: { count: DISK_TIERS.safe.count - 1, bytes: DISK_TIERS.safe.bytes - 73400320 } },
        review: null,
      })
    }
    // A scan whose only row is a folder (node_modules is listed for context,
    // never offered for deletion). There is no file for the model to describe.
    if (process.env.DISK_STATE === 'dirsOnly') {
      return json(res, 200, {
        ...diskView(), rows: [DISK_ROWS[5]],
        tiers: { safe: { count: 0, bytes: 0 }, moderate: { count: 0, bytes: 0 }, danger: { count: 0, bytes: 0 } },
        truncated: false, deeper: 0, seen: 0, review: null, job: null,
      })
    }
    // A review that failed on the host is a user-facing state: the page has to
    // name the reason, the same way a failed scan does.
    if (process.env.DISK_STATE === 'reviewFailed' || process.env.DISK_STATE === 'reviewCancelled') {
      const cancelled = process.env.DISK_STATE === 'reviewCancelled'
      return json(res, 200, {
        ...diskView(),
        review: { state: cancelled ? 'cancelled' : 'failed', ms: 3000, total: 5, reviewed: 2, changed: 2, failed: cancelled ? 0 : 3, usage: { inputTokens: 900, outputTokens: 200, totalTokens: 1100 } },
        job: { id: 'job-disk', state: cancelled ? 'cancelled' : 'failed', total: 5, done: 2, changed: 2, failed: cancelled ? 0 : 3, ms: 3000, usage: { inputTokens: 900, outputTokens: 200, totalTokens: 1100 }, errors: cancelled ? [] : ['the host llm service is not available'] },
      })
    }
    if (process.env.DISK_STATE === 'upgradedDanger') {
      // A review can still be running while the confirm dialog is open. After
      // ?upgrade=1 it marks one of the chosen rows dangerous: the dialog has
      // to notice before it asks the host to move anything.
      if (url.searchParams.get('upgrade') === '1') DISK_UPGRADED = true
      const view = diskView()
      if (DISK_UPGRADED) {
        view.rows = view.rows.map((r) => r.key === 'disk:c:\\users\\me\\downloads\\old-installer.exe'
          ? { ...r, tier: 'danger', note: '复核发现这个安装包还有用，改判为危险' } : r)
        view.tiers = {
          safe: DISK_TIERS.safe,
          moderate: { count: DISK_TIERS.moderate.count - 1, bytes: DISK_TIERS.moderate.bytes - 214748364 },
          danger: { count: 2, bytes: 2097152 + 214748364 },
        }
      }
      return json(res, 200, {
        ...view,
        review: { state: 'running', ms: 4200, total: 5, reviewed: DISK_UPGRADED ? 4 : 3, changed: 2, failed: 0, usage: { inputTokens: 900, outputTokens: 200, totalTokens: 1100 } },
        job: { id: 'job-disk', state: 'running', total: 5, done: DISK_UPGRADED ? 4 : 3, changed: 2, failed: 0, ms: 4200, usage: { inputTokens: 900, outputTokens: 200, totalTokens: 1100 }, errors: [] },
      })
    }
    if (process.env.DISK_STATE === 'pruneSel') {
      if (url.searchParams.get('prune') === '1') DISK_PRUNED = true
      const view = diskView()
      if (DISK_PRUNED) {
        view.rows = view.rows.filter((r) => r.key !== 'disk:c:\\users\\me\\appdata\\local\\temp\\msi9f2.tmp')
        view.tiers = { ...view.tiers, safe: { count: DISK_TIERS.safe.count - 1, bytes: DISK_TIERS.safe.bytes - 73400320 } }
      }
      return json(res, 200, {
        ...view,
        review: { state: 'running', ms: 4200, total: 5, reviewed: 2, changed: 2, failed: 0, usage: { inputTokens: 900, outputTokens: 200, totalTokens: 1100 } },
        job: { id: 'job-disk', state: 'running', total: 5, done: 2, changed: 2, failed: 0, ms: 4200, usage: { inputTokens: 900, outputTokens: 200, totalTokens: 1100 }, errors: [] },
      })
    }
    if (!DISK_REVIEWING) return json(res, 200, diskView())
    diskStatusSeen += 1
    return json(res, 200, {
      ...diskView(),
      review: { state: 'running', ms: 4200, total: 5, reviewed: 2, changed: 2, failed: 0, usage: { inputTokens: 900, outputTokens: 200, totalTokens: 1100 } },
      job: { id: 'job-disk', state: 'running', total: 5, done: 2, changed: 2, failed: 0, ms: 4200, usage: { inputTokens: 900, outputTokens: 200, totalTokens: 1100 }, errors: [] },
    })
  }
  if (p === '/plugins/dsh-sweeper/disk/review' && req.method === 'POST') {
    SEEN.review += 1
    if (process.env.DISK_STATE === 'reviewStale') {
      DISK_STALE_SHOWN = true
      return json(res, 409, { error: 'this disk list is out of date; scan again', stale: true })
    }
    if (process.env.DISK_STATE === 'dirsOnly') return json(res, 409, { error: 'nothing scanned yet' })
    if (DISK_REVIEWING) return json(res, 409, { error: 'a disk review is already running' })
    const mode = url.searchParams.get('reviewState') || (process.env.DISK_STATE || '')
    if (mode === 'failed') return json(res, 502, { error: 'model call failed: provider returned 502' })
    DISK_REVIEWING = true
    return json(res, 202, { jobId: 'job-disk', total: 5, concurrency: 2, estTokens: 350, job: { id: 'job-disk', state: 'running', total: 5, done: 0, changed: 0, failed: 0, ms: 0, usage: null, errors: [] } })
  }
  if (p === '/plugins/dsh-sweeper/disk/cancel') return json(res, 200, { cancelled: true })
  if (p === '/plugins/dsh-sweeper/disk/delete' && req.method === 'POST') {
    const body = JSON.parse(String(await new Promise((r) => { let d = ''; req.on('data', (c) => { d += c }); req.on('end', () => r(d)) })) || '{}')
    if (process.env.DISK_STATE === 'deleteStale') {
      DISK_STALE_SHOWN = true
      return json(res, 409, { error: 'this disk list is out of date; scan and review again', stale: true })
    }
    // A move the host refuses: the page has to show it as an error (red, with
    // "moved to trash failed" in front), not as a green notice.
    if (process.env.DISK_STATE === 'deleteFails') return json(res, 500, { error: 'simulated host failure' })
    // A move that takes its time: /progress answers with a running 'move'
    // report while the POST is still in flight.
    if (process.env.DISK_STATE === 'slowMove') {
      SLOW_MOVE = true
      SLOW_MOVE_SINCE = Date.now()
      await new Promise((r) => setTimeout(r, 2500))
      SLOW_MOVE = false
      SLOW_MOVE_DONE = true
    }
    if (body.token !== 'disk-replay-token') return json(res, 409, { error: 'this disk list is out of date; scan and review again', stale: true })
    if (body.confirmed !== true) return json(res, 400, { error: 'confirmation required' })
    if (process.env.DISK_STATE === 'refuse') {
      // One file moved, one skipped because it changed after the scan: the
      // partial-failure path a user meets when Temp is being written to.
      return json(res, 200, {
        moved: ['disk:c:\\users\\me\\appdata\\local\\temp\\msi9f2.tmp'],
        failed: [],
        refused: [{ key: 'disk:c:\\users\\me\\appdata\\local\\temp\\thumbcache_1234.db', path: 'C:\\Users\\me\\AppData\\Local\\Temp\\thumbcache_1234.db', reason: 'the file changed after the scan' }],
        batch: { id: 'mreplay9-fffffff', count: 1, bytes: 73400320 },
        tiers: { safe: { count: 1, bytes: 512000 }, moderate: DISK_TIERS.moderate, danger: DISK_TIERS.danger },
      })
    }
    if (process.env.DISK_STATE === 'vanished') {
      // Every selected file is already gone (another window, a Temp cleaner).
      // The host refuses them, drops the rows and says which keys left.
      const keys = Array.isArray(body.keys) ? body.keys : []
      return json(res, 200, {
        moved: [], gone: keys, failed: [],
        refused: keys.map((key) => ({ key, reason: 'the file is gone' })),
        batch: null,
        tiers: { safe: { count: 1, bytes: 512000 }, moderate: DISK_TIERS.moderate, danger: DISK_TIERS.danger },
      })
    }
    if (process.env.DISK_STATE === 'staleList') {
      // A second window moved the same file first: the host has no row left,
      // so it answers "not in the current disk list" instead of `gone`.
      const keys = Array.isArray(body.keys) ? body.keys : []
      return json(res, 200, {
        moved: [], gone: [], failed: [],
        refused: keys.map((key) => ({ key, reason: 'not in the current disk list' })),
        batch: null,
        tiers: { safe: { count: 1, bytes: 512000 }, moderate: DISK_TIERS.moderate, danger: DISK_TIERS.danger },
      })
    }
    if (process.env.DISK_STATE === 'upgradedDanger' && Array.isArray(body.keys) && body.keys.includes('disk:c:\\users\\me\\downloads\\old-installer.exe') && body.acknowledge !== true) {
      return json(res, 400, { error: 'the selection includes files marked dangerous; confirm that explicitly' })
    }
    if (process.env.DISK_STATE === 'danger' || process.env.DISK_STATE === 'upgradedDanger') {
      // A dangerous row: the page must refuse to confirm until the box is
      // ticked, then move it like any other file.
      const keys = Array.isArray(body.keys) ? body.keys : []
      return json(res, 200, {
        moved: keys, failed: [], refused: [],
        batch: { id: 'mreplay9-dddd01', count: keys.length, bytes: 2097152 },
        tiers: { safe: { count: 2, bytes: 73400320 + 512000 }, moderate: DISK_TIERS.moderate, danger: { count: 0, bytes: 0 } },
      })
    }
    if (process.env.DISK_STATE === 'partialMove') {
      // The file passed every check and the move still failed (a lock, a
      // permission): the count alone would read as "everything else moved".
      return json(res, 200, {
        moved: ['disk:c:\\users\\me\\appdata\\local\\temp\\msi9f2.tmp'],
        failed: [{ path: 'C:\\Users\\me\\AppData\\Local\\Temp\\thumbcache_1234.db', reason: 'the file is still open by another program' }],
        refused: [],
        batch: { id: 'mreplay9-dddddd', count: 1, bytes: 73400320 },
        review: { state: 'done', reviewed: 1, total: 2, failed: 0, usage: { totalTokens: 2100 } },
        tiers: { safe: { count: 0, bytes: 0 }, moderate: DISK_TIERS.moderate, danger: DISK_TIERS.danger },
      })
    }
    if (process.env.DISK_STATE === 'mixedMove') {
      // One file gone, one moved, one locked. The notice has to keep naming
      // the locked file and its own reason next to the one already gone.
      const goneKey = 'disk:c:\\users\\me\\appdata\\local\\temp\\thumbs.db'
      return json(res, 200, {
        moved: ['disk:c:\\users\\me\\appdata\\local\\temp\\msi9f2.tmp'],
        gone: [goneKey],
        failed: [{ path: 'C:\\Users\\me\\Downloads\\old-installer.exe', reason: 'the file is still open by another program' }],
        refused: [{ key: goneKey, path: 'C:\\Users\\me\\AppData\\Local\\Temp\\Thumbs.db', reason: 'the file is gone' }],
        batch: { id: 'mreplay9-abcabc', count: 1, bytes: 73400320 },
        tiers: { safe: { count: 0, bytes: 0 }, moderate: DISK_TIERS.moderate, danger: DISK_TIERS.danger },
      })
    }
    return json(res, 200, { moved: ['disk:c:\\users\\me\\appdata\\local\\temp\\msi9f2.tmp'], failed: [], refused: [], batch: { id: 'mreplay9-eeeeee', count: 1, bytes: 73400320 }, tiers: { safe: { count: 1, bytes: 512000 }, moderate: DISK_TIERS.moderate, danger: DISK_TIERS.danger } })
  }

  res.writeHead(404); res.end(JSON.stringify({ error: 'no route ' + p }))
})

const port = Number(process.env.PORT || 8731)
server.listen(port, '127.0.0.1', () => console.log('ready http://127.0.0.1:' + port + '/' + (REAL ? ' (real capture)' : '')))
