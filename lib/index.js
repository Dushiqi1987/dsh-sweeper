/**
 * dsh-sweeper · host half.
 *
 * Read-only scan + user-initiated, reversible cleanup:
 *   GET  /plugins/dsh-sweeper/report        report (cached, ?refresh=1 re-scans)
 *   POST /plugins/dsh-sweeper/delete        move selected items into a trash batch
 *   GET  /plugins/dsh-sweeper/trash         list trash batches
 *   POST /plugins/dsh-sweeper/restore       move a batch back
 *   POST /plugins/dsh-sweeper/purge         permanently remove a batch
 *   POST /plugins/dsh-sweeper/review        one model opinion over the candidates
 *   GET  /plugins/dsh-sweeper/health        scan state
 *
 * Deleting is only ever a rename into `DSH_HOME/plugin-data/dsh-sweeper/trash`
 * (see trash.js); nothing in this plugin unlinks a user file.
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { scan, _internal } from './scan.js'
import { dshHome, quarantine, restore, purge, purgeAll, listBatches, trashRoot, rejectionReason, MAX_BATCH as MAX_MOVE_BATCH } from './trash.js'
import { review, applyVerdict } from './review.js'
import { planDeep, runDeep, vetDeepResult, forgetRestored, uniqueRejected } from './deep.js'
import { scanRoots as scanDiskRoots, reviewRows as reviewDiskRows, tierCounts as diskTierCounts, defaultRoots as defaultDiskRoots, splitRoots as splitDiskRoots, ageDays as rowAgeDays, reviewableRows, unreviewedRows, mergeReviewed, appendRows, beginScan, endScan, dropRowsByPath, dropRowsByKeys, forgetGoneRows, MAX_ENTRIES, MAX_BATCH } from './disk.js'
import { normKey, joinPath, isInside } from './paths.js'
import { loadDiskState, saveDiskState } from './disk-state.js'
import { sameReport } from './same.js'
import { runAgentLoop } from './agent.js'
import { makeFsTools, rootsFor } from './fs-tools.js'
import { tmpdir } from 'node:os'
import { join as joinTmpPath } from 'node:path'
import { pickFolderNative, pickRequestIsRemote } from './pick.js'

const BASE = '/plugins/dsh-sweeper'
const CACHE_MS = 60_000
const MAX_BODY = 1024 * 1024
const DAY = 24 * 60 * 60 * 1000

export const name = 'dsh-sweeper'

const fail = (status, message, extra) => Object.assign(new Error(message), { status }, extra || {})

/**
 * Reject a browser-shaped request that is not same-origin ours.
 *
 * Only used when the Connection service (which owns DSH's authoritative
 * `requestRejection`) is absent — an older composition with a `webServer` but
 * no browser-authentication owner. Fail-closed on the three browser vectors a
 * plain route would otherwise accept:
 *   • `sec-fetch-site: cross-site` — a page on any origin driving this API;
 *   • an `Origin` that is not our own authority — the same, with CORS markers;
 *   • a non-loopback `Host` — DNS rebinding, where a name the attacker owns
 *     resolves to 127.0.0.1 so even `Origin === Host` looks "same-origin".
 * Non-browser callers (curl, scripts) carry no `Sec-Fetch-*`/`Origin` and a
 * loopback `Host`, so they keep working — the same shape DSH uses for `/api`.
 */
function fallbackRejection(req) {
  const headers = req && req.headers
  if (!headers || typeof headers !== 'object') return undefined
  const header = (name) => {
    const value = headers[name]
    return typeof value === 'string' ? value : Array.isArray(value) ? value[0] : undefined
  }
  if (header('sec-fetch-site') === 'cross-site') return 403
  const host = header('host')
  const origin = header('origin')
  if (origin !== undefined && host !== undefined) {
    try {
      if (new URL(origin).host !== host) return 403
    } catch { return 403 }
  }
  if (host !== undefined) {
    const hostname = host.replace(/:\d+$/, '').toLowerCase()
    const loopback = hostname === 'localhost' || hostname === '[::1]'
      || /^127(?:\.\d{1,3}){3}$/.test(hostname)
    if (!loopback) return 403
  }
  return undefined
}

function recount(items) {
  const tiers = { safe: { count: 0, bytes: 0 }, unsure: { count: 0, bytes: 0 } }
  const kinds = {}
  for (const it of items) {
    const t = tiers[it.tier] === undefined ? tiers.unsure : tiers[it.tier]
    t.count += 1
    t.bytes += it.size || 0
    kinds[it.kind] = (kinds[it.kind] || 0) + 1
  }
  return { tiers, kinds }
}

/**
 * Register a route effect only while the context can still hold one.
 *
 * `ctx.inject` callbacks run when their service appears, which can be after the
 * plugin was unloaded (a host restart, a settings toggle). Cordis then answers
 * with INACTIVE_EFFECT, and in the desktop host that throw is fatal: it exits
 * the host process and every plugin disappears with it. A callback that arrives
 * too late must therefore go quiet instead of raising.
 *
 * Exported so the unit test can drive both branches without a real host.
 */
export function safeEffect(inner, fn, label) {
  const fiber = inner && inner.fiber
  if (fiber && fiber.uid === null) return null
  try {
    return inner.effect(fn, label)
  } catch (err) {
    const code = err && err.code
    const message = String((err && err.message) || '')
    if (code === 'INACTIVE_EFFECT' || /inactive context/.test(message)) return null
    throw err
  }
}

export function apply(ctx, config = {}) {
  const progress = {
    begin(kind, total) {
      state.progress = { kind, total, done: 0, failed: 0, startedAt: Date.now(), finished: false }
    },
    tick(p) {
      if (!state.progress) return
      state.progress = { ...state.progress, total: p.total != null ? p.total : state.progress.total, done: p.done, failed: p.failed || 0, finished: p.done >= (p.total != null ? p.total : state.progress.total) }
    },
    end() {
      if (state.progress) state.progress = { ...state.progress, finished: true }
    },
  }
  const state = {
    report: null,
    publishedAt: 0,
    token: null,
    byKey: new Map(),
    running: null,
    // The last scan pass, kept after it settles so a page opened mid-scan (or
    // right after one) can show how far it got instead of a blank skeleton.
    scanJob: null,
    reviewing: false,
    lastError: null,
    // Bumped whenever something moved on disk (delete/restore). A scan that was
    // already running describes the disk as it was before that move, so the
    // pass checks this counter afterwards and runs once more if it changed.
    epoch: 0,
    passes: 0,
    routes: new Map(),
    extra: { sweep: [], optional: [], rejected: [], byKey: new Map() },
    // Local disk cleanup: rows from the last scan, a token, and at most one review.
    disk: { rows: [], roots: [], warnings: [], truncated: false, deeper: 0, token: null, scannedAt: 0, review: null, job: null, seen: [] },
    // What the page polls while a move or a purge runs: a spinner with no
    // number reads as a hang. Kept after finishing until the next operation.
    progress: null,
  }
  // The scan and the notes it took the model a call to write outlive a reload if
  // they are on disk. Only the list is restored: a running job cannot be alive
  // in a new process, so decodeDiskState() reports it as finished.
  const diskStatePath = dshHome() + '/plugin-data/dsh-sweeper/disk-state.json'
  let diskSaveTimer = null
  const queueDiskSave = () => {
    if (diskSaveTimer) return
    diskSaveTimer = setTimeout(() => {
      diskSaveTimer = null
      try { saveDiskState(diskStatePath, state.disk) } catch { /* state file is a convenience, never fatal */ }
    }, 400)
    if (diskSaveTimer && typeof diskSaveTimer.unref === 'function') diskSaveTimer.unref()
  }
  {
    const saved = loadDiskState(diskStatePath)
    if (saved) state.disk = { ...state.disk, ...saved }
  }
  // The in-process self test lives outside apply(); it reaches the report through here.
  ctx.__sweeperState = state
  ctx.__sweeperNoteChanged = () => noteDiskChanged()

  const svc = (c, key) => (typeof c.get === 'function' ? c.get(key) : c[key])
  const diskLimits = { maxEntries: MAX_ENTRIES, maxBatch: MAX_BATCH }
  const weekDays = Number(config.weekDays) > 0 ? Number(config.weekDays) : 7
  const cacheMs = Number(config.cacheSeconds) >= 0 ? Number(config.cacheSeconds) * 1000 : CACHE_MS

  /**
   * Model proposals are untrusted. Accept one only if it is literally one of the
   * files the scan itself observed, still exists unchanged, is not a link, is not
   * inside DSH/git, and is small enough to be a leftover. Anything else is dropped
   * with a reason (fail-closed, never "best effort").
   */
  const vetProposals = async (proposals, report) => {
    const known = new Map((report.hints || []).map((h) => [h.key, h]))
    const out = { sweep: [], optional: [], rejected: [] }
    const seen = new Set()
    for (const bucket of ['sweep', 'optional']) {
      for (const p of proposals[bucket] || []) {
        const h = known.get(p.key)
        if (!h) { out.rejected.push({ path: p.path, reason: 'not one of the files the scan observed' }); continue }
        if (seen.has(h.key)) continue
        const why = await checkProposal(h)
        if (why) { out.rejected.push({ path: h.path, reason: why }); continue }
        seen.add(h.key)
        out[bucket].push({ key: h.key, path: h.path, size: h.size, mtime: h.mtime, ageDays: h.ageDays, bucket })
      }
    }
    return out
  }

  const checkProposal = async (h) => {
    let st
    try { st = lstatSync(h.path) } catch { return 'the file is gone' }
    if (!st.isFile()) return st.isSymbolicLink() ? 'it is a link' : 'it is not a regular file'
    if (st.isSymbolicLink()) return 'it is a link'
    if (st.size !== h.size) return 'the file changed after the scan'
    if (st.size > 50 * 1024 * 1024) return 'larger than 50 MB'
    if (Math.abs(st.mtimeMs - h.mtime) > 2000) return 'the file changed after the scan'
    let tracked = 'unknown'
    try { tracked = await _internal.gitTracked(h.path, new Map()) } catch { tracked = 'unknown' }
    if (tracked === true) return 'tracked by git'
    if (tracked === 'unknown') return 'git could not confirm whether it is tracked'
    return ''
  }

  // ── deep pass: one model call per idle conversation ───────────────────────
  // Each conversation knows what it was doing; the scan cannot. The model is
  // asked, per conversation, which of *that conversation's* leftovers are dead
  // weight. Its answer is untrusted like any other model output: an item only
  // becomes selectable when it is still the same file, is not tracked by git,
  // and (for the "safe" bucket) sits in a place the scan already treats as
  // throwaway space. Anything else lands in "optional" or is rejected.
  let deepJob = null
  let deepPlan = null
  let deep = null
  let deepPlanAt = 0
  // Bumped whenever the plan cache is invalidated. Planning awaits log reads
  // and stat(), so a cleanup can land while it is in flight; a plan built
  // against the old disk must not be published as fresh afterwards.
  let deepPlanGen = 0
  // Planning is asynchronous (it reads conversation logs), so a job cannot be
  // published before that await. Reserve the single flight first: two requests
  // that both pass the running-job check would otherwise start two model passes.
  let deepStarting = false

  const deepVet = (session, parsed) => vetDeepResult(session, parsed, {
    globalUses: (state.report && state.report.uses) || {},
    unreadable: (state.report && state.report.unreadable ? state.report.unreadable.length : 0),
  })

  const mergeDeep = (job) => {
    // A cancelled pass can still have a model call in flight when the next pass
    // starts. Its late callback must not repaint the page with the old rows.
    if (deepJob && job !== deepJob) return deep
    const byKey = new Map()
    const sweep = []
    const optional = []
    for (const id of job.order) {
      const s = job.sessions.get(id)
      if (!s) continue
      for (const it of s.items) {
        if (byKey.has(it.key)) continue
        byKey.set(it.key, it)
        ;(it.tier === 'safe' ? sweep : optional).push(it)
      }
    }
    const rejected = []
    for (const id of job.order) {
      const s = job.sessions.get(id)
      if (!s) continue
      for (const r of s.rejected || []) rejected.push(r)
    }
    deep = { job, byKey, sweep, optional, rejected }
    return deep
  }

  const planView = (plan) => ({
    generatedAt: Date.now(),
    week: plan.week,
    concurrency: plan.concurrency,
    totalEstTokens: plan.totalEstTokens,
    skipped: plan.skipped || 0,
    more: plan.more || 0,
    before: plan.before || 0,
    total: plan.total == null ? (plan.sessions || []).length : plan.total,
    deniedFiles: plan.deniedFiles || 0,
    deniedList: plan.deniedList || [],
    unreadable: plan.unreadable || 0,
    sessions: plan.sessions.map((s) => ({
      id: s.id, title: s.title, cwd: s.cwd, ageDays: s.ageDays, toolCalls: s.toolCalls,
      candidates: s.candidates, hidden: s.hidden || 0, dropped: s.dropped || 0, denied: s.denied || 0, estTokens: s.estTokens,
      truncated: !!s.truncated, tools: !!s.cwd,
    })),
  })

  const deepView = (job) => ({
    id: job.id,
    state: job.state,
    startedAt: job.startedAt,
    // The pass is over: keep the moment it ended. Without it `ms` kept growing
    // on every poll and the page could not say when these results were made.
    finishedAt: job.finishedAt || 0,
    ms: (job.finishedAt || Date.now()) - job.startedAt,
    // Which scan this pass was planned against. A later rescan can change the
    // list under it, and the page has to say so instead of presenting old
    // conclusions as current.
    baseline: job.baseline || 0,
    scannedAt: (state.report && state.report.scannedAt) || 0,
    week: job.week,
    concurrency: job.concurrency,
    model: job.model || null,
    totals: {
      sessions: job.order.length,
      truncated: job.order.reduce((n, id) => n + ((job.sessions.get(id) || {}).truncated ? 1 : 0), 0),
      done: job.done,
      failed: job.fail,
      candidates: job.order.reduce((n, id) => n + ((job.sessions.get(id) || {}).candidates || 0), 0),
      hidden: job.order.reduce((n, id) => n + ((job.sessions.get(id) || {}).hidden || 0), 0),
      dropped: job.order.reduce((n, id) => n + ((job.sessions.get(id) || {}).dropped || 0), 0),
      estTokens: job.estTokens,
      calls: job.order.reduce((n, id) => n + ((job.sessions.get(id) || {}).calls || 0), 0),
      // Real usage reported by the host per model call, summed over the rows.
      // The pre-run estimate cannot see tool turns, so this is the number to
      // trust once the pass is over.
      tokens: job.order.reduce((n, id) => {
        const u = (job.sessions.get(id) || {}).usage || null
        if (!u) return n
        return { input: n.input + (Number(u.inputTokens) || 0), output: n.output + (Number(u.outputTokens) || 0) }
      }, { input: 0, output: 0 }),
      ms: job.ms,
    },
    sessions: job.order.map((id) => {
      const s = job.sessions.get(id)
      return {
        id, title: s.title, cwd: s.cwd, ageDays: s.ageDays, toolCalls: s.toolCalls,
        candidates: s.candidates, hidden: s.hidden || 0, dropped: s.dropped || 0, truncated: !!s.truncated,
        estTokens: s.estTokens, status: s.status,
        agent: s.agent === true, turns: s.turns || 0, calls: s.calls || 0, cutShort: s.cutShort === true,
        usage: s.usage || null,
        ms: s.ms, error: s.error, found: s.items.length,
        debug: job.debug ? s.debug : undefined,
      }
    }),
    sweep: deep ? deep.sweep : [],
    optional: deep ? deep.optional : [],
    rejected: uniqueRejected(((deep && deep.rejected) || []).concat(job.rejectedAll || [])),
  })

  /** Publish a finished report: the token belongs to the report, not to one GET. */
  const publish = (report) => {
    if (report !== state.report) {
      // A second scan of an unchanged disk must not invalidate the token other
      // tabs are holding: same list, same token, same model proposals.
      const same = sameReport(state.report, report)
      state.report = report
      state.publishedAt = Date.now()
      state.byKey = new Map(report.items.map((it) => [it.key, it]))
      if (!same) {
        state.token = randomBytes(9).toString('hex')
        // The model's findings (deep results and the vetted proposals in
        // `state.extra`) belong to the disk, not to one report: a rescan that
        // changed the list (another tab cleaned, a file appeared) must not
        // quietly throw them away while the page still shows them. They are
        // re-checked against the disk when acted on, so keeping them is safe.
        // The *plan* is different — its counts came from stat() at plan time.
        deepPlan = null
        deepPlanAt = 0
        deepPlanGen += 1
      }
    }
    // The use ledger is server-side evidence for a later deep pass; it is not
    // part of the page's contract and must not ride along on every poll.
    const { uses, ...view } = report
    return {
      ...view,
      token: state.token,
      trashRoot: trashRoot(),
      ageMs: Date.now() - state.publishedAt,
      lastError: state.lastError,
    }
  }

  const run = async (force) => {
    if (!force && state.report && Date.now() - state.publishedAt < cacheMs) return publish(state.report)
    // Coalesce: everyone who asks while a pass is in flight waits for the same
    // pass, and that promise only settles after the report is published. The
    // old shape cleared `state.running` in `finally` and published afterwards,
    // which left a window where a second caller saw no running pass and started
    // its own full scan on top of the one that had just finished.
    if (state.running) return state.running
    const job = { startedAt: Date.now(), pass: 1, done: 0, total: 0, finishedAt: 0 }
    state.scanJob = job
    state.running = (async () => {
      try {
        let epoch = state.epoch
        let report = null
        for (let i = 0; i < 3; i++) {
          state.passes += 1
          report = await scan(ctx, {
            week: weekDays * DAY,
            // A pass restarts from the first conversation; the page says which
            // pass it is looking at rather than pretending the count reset.
            onProgress: (p) => { job.pass = p.pass; job.done = p.done; job.total = p.total },
          })
          if (state.epoch === epoch) break
          epoch = state.epoch
        }
        state.lastError = null
        job.done = job.total
        return publish(report)
      } catch (err) {
        state.lastError = (err && err.message) || String(err)
        try { ctx.logger && ctx.logger.warn && ctx.logger.warn('[dsh-sweeper] scan failed: %s', state.lastError) } catch { /* ignore */ }
        throw err
      } finally {
        job.finishedAt = Date.now()
        state.running = null
      }
    })()
    return state.running
  }

  const sendJSON = (res, status, body) => {
    if (res.writableEnded || res.headersSent) return
    const text = JSON.stringify(body)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-length': Buffer.byteLength(text),
    })
    res.end(text)
  }

  const readBody = (req) => new Promise((resolve, reject) => {
    if (req.method !== 'POST') return reject(fail(405, 'POST required'))
    if (String(req.headers['x-dsh-sweeper'] || '') !== '1') return reject(fail(403, 'missing x-dsh-sweeper header'))
    let settled = false
    const done = (fn, value) => { if (settled) return; settled = true; fn(value) }
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      if (settled) return
      size += c.length
      if (size > MAX_BODY) {
        done(reject, fail(413, 'body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try { done(resolve, JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch { done(reject, fail(400, 'bad JSON')) }
    })
    req.on('error', (err) => done(reject, err))
    req.on('aborted', () => done(reject, fail(400, 'request aborted')))
    // A client that goes away mid-body would otherwise leave this promise (and
    // whatever the route holds next to it) pending forever.
    req.on('close', () => done(reject, fail(400, 'request closed before the body arrived')))
  })

  // The Connection service is read per request, not captured at registration:
  // webServer and connection arrive independently, and a late-arriving
  // authenticator must still fence the routes registered before it.
  const rejectionFor = (req) => {
    let connection
    try { connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined } catch { connection = undefined }
    return typeof connection?.requestRejection === 'function'
      ? connection.requestRejection(req)
      : fallbackRejection(req)
  }

  const handle = (fn) => async (req, res) => {
    const rejection = rejectionFor(req)
    if (rejection !== undefined) {
      if (!res.writableEnded && !res.headersSent) {
        res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
      }
      return
    }
    try { await fn(req, res) } catch (err) {
      // `fail(status, message, extra)` carries structured fields (notably
      // `stale: true`) that the page uses to refresh itself and retry. Keep
      // them on the wire instead of reducing every error to its message.
      const body = { error: (err && err.message) || String(err) }
      for (const k of Object.keys(err || {})) {
        if (k === 'status' || k === 'error') continue
        body[k] = err[k]
      }
      sendJSON(res, (err && err.status) || 500, body)
    }
  }

  const requireReport = () => {
    if (!state.report) throw fail(409, 'no report yet; scan first')
    return state.report
  }

  const requireToken = (body) => {
    requireReport()
    if (body.token !== state.token) {
      // A second tab (or a rescan) rotated the token. The selection on that page
      // points at a list that no longer exists, so say so plainly and tell the
      // page it may refresh by itself.
      throw fail(409, 'this list is out of date because the report was refreshed elsewhere; scanning again', { stale: true })
    }
  }

  /**
   * Note that the disk changed: a scan in flight will run again after it, and
   * the deep plan must be recomputed because its candidate counts came from
   * stat() at plan time. Invalidating the plan here (instead of at each call
   * site) is the fix for a miss: `/review` cleaned files and left the plan
   * cache alone, so the next minute still served rows for files in the bin.
   */
  const noteDiskChanged = () => {
    state.epoch += 1
    state.publishedAt = 0
    deepPlanAt = 0
    deepPlanGen += 1
  }

  /**
   * A cleanup from one tab leaves the model's rows (deep pass, proposals)
   * pointing at paths that are now in the bin: the next click there can only be
   * refused. Forget them by path, the same way /restore does.
   */
  const forgetPaths = (paths) => {
    const list = (paths || []).filter((x) => typeof x === 'string' && x)
    if (!list.length) return
    forgetRestored(deep, deepJob, list)
    if (deepJob) mergeDeep(deepJob)
    if (state.extra) forgetRestored(state.extra, null, list)
    if (state.report) {
      const dead = new Set(list.map((x) => _internal.normKey(x)).filter(Boolean))
      const keys = state.report.items.filter((it) => dead.has(it.key)).map((it) => it.key)
      if (keys.length) dropKeys(keys)
    }
    if (state.disk && Array.isArray(state.disk.rows) && state.disk.rows.length) {
      const kept = dropRowsByPath(state.disk.rows, list)
      if (kept.length !== state.disk.rows.length) {
        state.disk.rows = kept
        state.disk.review = state.disk.review
          ? { ...state.disk.review, reviewed: kept.filter((r) => r.reviewed).length }
          : null
        queueDiskSave()
      }
    }
  }

  const dropKeys = (keys) => {
    const gone = new Set(keys)
    state.report.items = state.report.items.filter((it) => !gone.has(it.key))
    state.byKey = new Map(state.report.items.map((it) => [it.key, it]))
    const { tiers, kinds } = recount(state.report.items)
    state.report.tiers = tiers
    state.report.stats.candidates = state.report.items.length
    state.report.stats.kinds = kinds
    return tiers
  }

  ctx.inject(['webServer'], (inner) => {
    const web = svc(inner, 'webServer')
    if (!web || typeof web.register !== 'function') return
    const route = (path, fn) => {
      const effect = safeEffect(inner, () => web.register({ kind: 'exact', path, handler: handle(fn) }), 'dsh-sweeper: ' + path)
      if (effect === null) return null
      state.routes.set(path, fn)
      ctx.__sweeperRoutes = state.routes
      return effect
    }

    route(BASE + '/report', async (req, res) => {
      // `run` already coalesces concurrent callers onto one pass and resolves
      // with the published view, so a second `publish` here would hand the
      // report a fresh token while the page is still holding the old one.
      const force = /[?&]refresh=1/.test(String((req && req.url) || ''))
      sendJSON(res, 200, await run(force))
    })

    route(BASE + '/delete', async (req, res) => {
      const body = await readBody(req)
      requireToken(body)
      const keys = Array.isArray(body.keys) ? [...new Set(body.keys.map(String))].slice(0, 5000) : []
      if (!keys.length) throw fail(400, 'no keys selected')
      if (body.confirmed !== true) throw fail(400, 'confirmation required')

      const deepPick = body.deep === true
      const extraPick = body.extra === true
      const source = deepPick ? (deep ? deep.byKey : new Map()) : extraPick ? state.extra.byKey : state.byKey
      const picked = []
      const refused = []
      // Selected files that are already gone (moved by another window, a Temp
      // cleaner, the user): refusing keeps the honesty, but leaving the row in
      // the list means the page offers a file that does not exist any more.
      const vanished = []
      for (const key of keys) {
        if (deepPick && !deep) {
          refused.push({ key, reason: 'the deep pass has no results yet' })
          continue
        }
        const item = source.get(key)
        if (!item) {
          refused.push({
            key,
            reason: deepPick ? 'not in the current deep results' : extraPick ? 'not in the current model proposals' : 'not in the current report',
          })
          continue
        }
        picked.push(item)
      }
      if (!picked.length) {
        sendJSON(res, 200, { batch: null, moved: [], failed: [], refused, tiers: state.report ? state.report.tiers : null, items: state.report ? state.report.items.length : 0 })
        return
      }
      if (picked.some((it) => it.tier === 'unsure') && body.acknowledge !== true) {
        throw fail(400, 'selection contains uncertain items; acknowledge them explicitly')
      }
      const note = body.note || (deepPick ? 'deep review' : extraPick ? 'model proposal' : 'manual selection')
      progress.begin('move', picked.length)
      let result
      try {
        result = await quarantine(picked, { note, onProgress: (p) => progress.tick(p) })
      } finally {
        progress.end()
      }
      noteDiskChanged()
      // Only the paths the batch really moved leave the other lists. A file
      // that failed its re-check (changed while we were moving) is still on
      // disk: forgetting it would remove the row the user needs to retry.
      forgetPaths(result.movedPaths || [])
      let tiers
      if (deepPick) {
        const gone = new Set(result.moved || [])
        for (const id of deepJob ? deepJob.order : []) {
          const row = deepJob.sessions.get(id)
          if (row) row.items = row.items.filter((it) => !gone.has(it.key))
        }
        if (deepJob) mergeDeep(deepJob)
        tiers = state.report ? state.report.tiers : null
      } else if (extraPick) {
        const gone = new Set(result.moved || [])
        state.extra.sweep = state.extra.sweep.filter((it) => !gone.has(it.key))
        state.extra.optional = state.extra.optional.filter((it) => !gone.has(it.key))
        for (const k of gone) state.extra.byKey.delete(k)
        tiers = state.report.tiers
      } else {
        tiers = dropKeys(result.moved || [])
      }
      const sizeOf = new Map(picked.map((it) => [it.key, it.size || 0]))
      const movedBytes = (result.moved || []).reduce((n, k) => n + (sizeOf.get(k) || 0), 0)
      sendJSON(res, 200, { ...result, movedBytes, refused, tiers, deep: deepPick ? deepView(deepJob) : undefined, items: state.report ? state.report.items.length : 0 })
    })

    // Dynamic pass: one model opinion over the current candidate list. Items the
    // model marks delete AND that are tier 'safe' are moved to the trash right
    // away; everything else becomes a question for the user.
    route(BASE + '/review', async (req, res) => {
      const body = await readBody(req)
      requireToken(body)
      if (state.reviewing) throw fail(409, 'a model review is already running')
      const report = state.report
      const tokenAt = state.token
      state.reviewing = true
      try {
        let out
        try {
          out = await review(ctx, report, { model: body.model, timeoutMs: body.timeoutMs })
        } catch (err) {
          sendJSON(res, 502, {
            error: 'model review failed: ' + ((err && err.message) || String(err)),
            trace: (err && err.trace) || null,
            usage: (err && err.usage) || null,
          })
          return
        }
        // A rescan during the model call replaces the token. Acting on the old
        // list would move files the user is no longer looking at.
        if (state.token !== tokenAt) {
          sendJSON(res, 409, { error: 'the report changed while the model was reading it; nothing was moved — rescan and try again', stale: true })
          return
        }
        const plan = applyVerdict(report, out.verdict)
        const veto = await vetProposals(out.proposals || {}, report)
        // Vetting a proposal awaits a git check. A rescan can land during that
        // await too, so the token has to be checked again before installing the
        // proposals (or moving anything they name).
        if (state.token !== tokenAt) {
          sendJSON(res, 409, { error: 'the report changed while the model was checking its proposals; nothing was moved — rescan and try again', stale: true })
          return
        }
        state.extra = {
          sweep: veto.sweep,
          optional: veto.optional,
          rejected: veto.rejected,
          byKey: new Map(veto.sweep.concat(veto.optional).map((it) => [it.key, it])),
        }
        let moved = []
        let movedBytes = 0
        let failed = []
        let batch = null
        const sizeOf = new Map(report.items.map((it) => [it.key, it.size || 0]))
        if (plan.auto.length && body.autoDelete !== false) {
          const result = await quarantine(plan.auto, { note: 'model review' })
          noteDiskChanged()
          forgetPaths(result.movedPaths || [])
          moved = result.moved || []
          failed = result.failed || []
          batch = result.batch
          movedBytes = moved.reduce((n, k) => n + (sizeOf.get(k) || 0), 0)
          if (moved.length) dropKeys(moved)
        }
        // Proposals are never acted on unless the caller opts in explicitly.
        let extraMoved = []
        let extraMovedBytes = 0
        if (body.extraAuto === true && state.extra.sweep.length) {
          const queued = state.extra.sweep
          const result = await quarantine(queued, { note: 'model proposal' })
          noteDiskChanged()
          extraMoved = result.moved || []
          forgetPaths(result.movedPaths || [])
          failed = failed.concat(result.failed || [])
          const gone = new Set(extraMoved)
          const extraSize = new Map(queued.map((it) => [it.key, it.size || 0]))
          extraMovedBytes = extraMoved.reduce((n, k) => n + (extraSize.get(k) || 0), 0)
          state.extra.sweep = state.extra.sweep.filter((it) => !gone.has(it.key))
          for (const k of gone) state.extra.byKey.delete(k)
        }
        sendJSON(res, 200, {
          model: out.model,
          ms: out.ms,
          reviewed: out.reviewed,
          skipped: out.skipped,
          hintsTotal: out.hintsTotal || 0,
          hintsSkipped: out.hintsSkipped || 0,
          hintsCapped: out.hintsCapped === true,
          attempts: Number(out.attempts) || 1,
          usage: out.usage || null,
          note: out.verdict && out.verdict.note ? out.verdict.note : '',
          auto: plan.auto.map((it) => ({ key: it.key, path: it.path, size: it.size })),
          autoBytes: plan.auto.reduce((n, it) => n + (it.size || 0), 0),
          batch,
          moved,
          movedBytes,
          failed,
          asks: plan.asks,
          kept: plan.kept,
          unknown: plan.unknown.concat((out.unknownIds || []).map((x) => 'unmatched: ' + x)),
          extra: {
            sweep: state.extra.sweep,
            optional: state.extra.optional,
            rejected: state.extra.rejected,
            hints: out.hints || 0,
            moved: extraMoved,
            movedBytes: extraMovedBytes,
          },
          raw: body.debug ? out.raw : undefined,
          trace: out.trace,
          tiers: report.tiers,
          items: report.items.length,
          // The scan the verdicts were computed against: the page compares it
          // with the current report and warns when a rescan moved the ground.
          scannedAt: report.scannedAt || 0,
        })
      } finally {
        state.reviewing = false
      }
    })

    // ── deep pass ────────────────────────────────────────────────────────────
    // Step 1 costs nothing but log reads and says how much the review would
    // cost in tokens, so the page can ask before anything is sent anywhere.
    // A plan that was invalidated while it was being built is rebuilt once
    // instead of being returned (or cached) as if the disk had not moved.
    const planDeepFresh = async (opts) => {
      let gen = deepPlanGen
      let plan = await planDeep(ctx, opts)
      if (deepPlanGen !== gen) {
        gen = deepPlanGen
        plan = await planDeep(ctx, opts)
        if (deepPlanGen !== gen) throw fail(409, 'the disk changed while planning; try again')
      }
      return plan
    }
    route(BASE + '/deep/plan', async (req, res) => {
      const q = String((req && req.url) || '')
      const force = /[?&]refresh=1/.test(q)
      const off = /[?&]offset=(\d+)/.exec(q)
      const offset = off ? Number(off[1]) : 0
      // Only the first window is cached: the rest is a deliberate walk through
      // rows that ranked below the cap, and that button is rare.
      const cached = offset === 0 && !force && !!deepPlan && Date.now() - deepPlanAt < cacheMs
      if (cached) {
        sendJSON(res, 200, { ...planView(deepPlan), cached: true, plannedAt: deepPlanAt })
        return
      }
      const plan = await planDeepFresh({ week: weekDays, limit: 24, offset })
      if (offset === 0) { deepPlan = plan; deepPlanAt = Date.now() }
      sendJSON(res, 200, { ...planView(plan), cached: false, plannedAt: Date.now() })
    })

    // Step 2: send each idle conversation's digest to the model, at most four
    // at a time, and merge each answer as it lands (the UI poll /deep/status).
    route(BASE + '/deep/start', async (req, res) => {
      const body = await readBody(req)
      requireToken(body)
      if (body.consent !== true) throw fail(400, 'this sends conversation summaries to your model; confirm it explicitly')
      if (deepStarting || (deepJob && deepJob.state === 'running')) throw fail(409, 'a deep pass is already running')
      deepStarting = true
      try {
      const startOffset = Math.max(0, Math.floor(Number(body.offset) || 0))
      // A plan is only reusable while it is still the cache's plan: an aged
      // one, or one invalidated because something moved on disk, would make
      // "start" analyse rows the page no longer shows.
      const planFresh = !!deepPlan && deepPlanAt > 0 && Date.now() - deepPlanAt < cacheMs
      let replanned = false
      let plan
      if (startOffset > 0) {
        plan = await planDeepFresh({ week: weekDays, limit: 24, offset: startOffset })
        replanned = true
      } else if (!planFresh || body.refresh === true) {
        plan = await planDeepFresh({ week: weekDays, limit: 24 })
        replanned = true
      } else {
        plan = deepPlan
      }
      // Planning reads conversation logs and awaits stat() calls, so the page
      // that sent this request may have been told to scan again in the
      // meantime. Re-check the token *after* that await, before caching this
      // plan or starting a paid pass from a list that is now stale.
      requireToken(body)
      const cap = Number(body.maxSessions)
      // `maxSessions` only limits this run. Caching the slice would make the
      // page show "1 conversation" for the next minute after a test run.
      let picked = plan.sessions
      // `only` exists for the self-test: it can aim one pass at a known
      // conversation instead of whatever the sorter put first.
      if (Array.isArray(body.only) && body.only.length > 0) {
        const prefixes = body.only.map(String)
        picked = picked.filter((s) => prefixes.some((prefix) => String(s.id).includes(prefix)))
      }
      const runPlan = (Number.isFinite(cap) && cap > 0 && picked.length > cap)
        ? { ...plan, sessions: picked.slice(0, cap) }
        : { ...plan, sessions: picked }
      // Starting a later page must not overwrite the cached first window: the
      // next time the tab opens without ?refresh it would show page two as
      // page one, with a "starts at row 25" hint under the wrong header.
      if (startOffset === 0) { deepPlan = plan; deepPlanAt = Date.now() }
      if (!runPlan.sessions.length) {
        sendJSON(res, 200, { jobId: null, sessions: 0, replanned, plannedAt: deepPlanAt || null, reason: 'no idle conversation still owns files' })
        return
      }
      const job = {
        id: randomUUID().slice(0, 8),
        startedAt: Date.now(),
        state: 'running',
        week: weekDays,
        baseline: (state.report && state.report.scannedAt) || 0,
        concurrency: Math.max(1, Math.min(Number(body.concurrency) || runPlan.concurrency, 8)),
        model: body.model && body.model.model ? String(body.model.model) : null,
        done: 0,
        fail: 0,
        ms: 0,
        estTokens: runPlan.sessions.reduce((n, s) => n + (s.estTokens || 0), 0),
        order: runPlan.sessions.map((s) => s.id),
        sessions: new Map(),
        cancelled: false,
        debug: body.debug === true,
        // Aborting this stops the calls that are already streaming, so 停止
        // does not keep spending tokens on the queued conversations.
        abort: typeof AbortController === 'function' ? new AbortController() : null,
      }
      for (const s of runPlan.sessions) {
        job.sessions.set(s.id, { ...s, status: 'queued', ms: 0, error: null, items: [] })
      }
      if (!job.model) {
        try {
          const sel = ctx.get('agentDefaultModel')
          const pick = sel && typeof sel.currentSelection === 'function' ? sel.currentSelection() : null
          if (pick && pick.provider && pick.model) job.model = pick.provider + '/' + pick.model
        } catch (err) { /* the label is cosmetic; never block the pass */ }
      }
      deepJob = job
      deep = null
      runDeep(ctx, runPlan.sessions, {
        concurrency: job.concurrency,
        model: body.model,
        agent: body.agent !== false,
        timeoutMs: body.timeoutMs,
        signal: job.abort ? job.abort.signal : undefined,
        onResult: async (session, payload) => {
          const row = job.sessions.get(session.id)
          if (!row) return
          try {
            if (job.cancelled) {
              row.status = 'cancelled'
              // A call that was already streaming may have been billed by the
              // host before 停止 reached it. The pass is cancelled, but that
              // real spend (and the turn it happened in) stays on the row.
              row.usage = payload.usage || null
              row.turns = payload.turns || 0
              row.calls = payload.calls || 0
              mergeDeep(job)
              return
            }
            if (!payload.ok) {
              row.status = 'failed'
              row.error = payload.error || 'model call failed'
              row.usage = payload.usage || null
              row.turns = payload.turns || 0
              row.calls = payload.calls || 0
              job.fail += 1
              mergeDeep(job)
              return
            }
            if (job.debug) {
              row.debug = {
                estTokens: payload.estTokens,
                digestChars: payload.digestChars,
                parsed: payload.parsed,
                trace: payload.trace,
                raw: String(payload.raw || '').slice(0, 1500),
              }
            }
            const veto = await deepVet(row, payload.parsed)
            row.items = veto.sweep.concat(veto.optional)
            row.rejected = veto.rejected
            row.status = 'done'
            row.agent = payload.agent === true
            row.turns = payload.turns || 0
            row.calls = payload.calls || 0
            row.usage = payload.usage || null
            row.cutShort = payload.cutShort === true
            row.ms = payload.ms || 0
            row.estTokens = payload.estTokens || row.estTokens
            job.done += 1
            if (job.rejectedAll === undefined) job.rejectedAll = []
            job.rejectedAll = job.rejectedAll.concat(veto.rejected)
            mergeDeep(job)
          } catch (err) {
            row.status = 'failed'
            row.error = 'vetting failed: ' + ((err && err.message) || String(err))
            job.fail += 1
            mergeDeep(job)
          }
        },
      }).then(() => {
        // anything the pool never got to is cancelled, not left looking queued
        for (const row of job.sessions.values()) if (row.status === 'queued') row.status = 'cancelled'
        job.state = job.cancelled ? 'cancelled' : 'done'
        job.finishedAt = Date.now()
        job.ms = job.finishedAt - job.startedAt
        mergeDeep(job)
      }).catch((err) => {
        job.state = 'failed'
        job.finishedAt = Date.now()
        job.ms = job.finishedAt - job.startedAt
        job.error = (err && err.message) || String(err)
      })
      sendJSON(res, 202, { jobId: job.id, sessions: job.order.length, estTokens: job.estTokens, concurrency: job.concurrency, replanned, plannedAt: deepPlanAt || null })
      } finally {
        deepStarting = false
      }
    })

    route(BASE + '/deep/status', async (req, res) => {
      if (!deepJob) { sendJSON(res, 200, { job: null }); return }
      sendJSON(res, 200, { job: deepView(deepJob) })
    })

    route(BASE + '/deep/cancel', async (req, res) => {
      const body = await readBody(req)
      if (!deepJob || deepJob.state !== 'running') throw fail(409, 'no deep pass is running')
      if (body.jobId && body.jobId !== deepJob.id) throw fail(409, 'that deep pass is not the current one')
      deepJob.cancelled = true
      if (deepJob.abort) { try { deepJob.abort.abort() } catch (err) { /* already aborted */ } }
      sendJSON(res, 200, { cancelled: true, jobId: deepJob.id })
    })


    route(BASE + '/trash', async (req, res) => {
      sendJSON(res, 200, { root: trashRoot(), batches: await listBatches() })
    })

    route(BASE + '/restore', async (req, res) => {
      const body = await readBody(req)
      const result = await restore(body.batchId)
      // Files that just went back to their old places must not stay on the page
      // as candidates: otherwise the next "clean" click would drop them into the
      // bin again, which makes restore look like it did nothing.
      // One call covers all three caches: the report, the scan-in-flight epoch
      // and the deep plan counts.
      noteDiskChanged()
      forgetRestored(deep, deepJob, result.restoredPaths)
      if (deepJob) mergeDeep(deepJob)
      if (state.extra) forgetRestored(state.extra, null, result.restoredPaths)
      sendJSON(res, 200, result)
    })

    route(BASE + '/purge', async (req, res) => {
      const body = await readBody(req)
      if (body.confirmed !== true) throw fail(400, 'confirmation required')
      if (body.all === true) {
        progress.begin('purge', 0)
        let all
        try {
          all = await purgeAll({ onProgress: (p) => progress.tick(p) })
        } finally {
          progress.end()
        }
        if (all.paths.length) {
          noteDiskChanged()
          forgetRestored(deep, deepJob, all.paths)
          if (deepJob) mergeDeep(deepJob)
          if (state.extra) forgetRestored(state.extra, null, all.paths)
          if (state.report) {
            const dead = new Set(all.paths.map((x) => _internal.normKey(x)).filter(Boolean))
            const keys = state.report.items.filter((it) => dead.has(it.key)).map((it) => it.key)
            if (keys.length) dropKeys(keys)
          }
        }
        sendJSON(res, 200, { all: true, ...all })
        return
      }
      // One batch used to be deleted with a single rm() and no progress at all,
      // so the strip sat at "0 / 0" until the batch was gone. purge() now
      // reports every group of files it removes, like a move does.
      progress.begin('purge', 0)
      let gone
      try {
        gone = await purge(body.batchId, { onProgress: (p) => progress.tick(p) })
      } finally {
        progress.end()
      }
      if (gone.missing) throw fail(404, 'that batch is already gone')
      // A purge makes those paths unrecoverable. Rows still naming them would
      // only fail on the next click ("the file is gone"), and the plan counts
      // are as stale as after any other move.
      const purged = Array.isArray(gone.paths) ? gone.paths : []
      if (purged.length) {
        noteDiskChanged()
        forgetRestored(deep, deepJob, purged)
        if (deepJob) mergeDeep(deepJob)
        if (state.extra) forgetRestored(state.extra, null, purged)
        if (state.report) {
          const dead = new Set(purged.map((x) => _internal.normKey(x)).filter(Boolean))
          const keys = state.report.items.filter((it) => dead.has(it.key)).map((it) => it.key)
          if (keys.length) dropKeys(keys)
        }
      }
      sendJSON(res, 200, gone)
    })

    // What the page polls while a move or a purge runs.
    route(BASE + '/progress', async (req, res) => {
      sendJSON(res, 200, { progress: state.progress })
    })

    // Closing the settings page does not stop a pass; this is how a reopened
    // page finds the one already running instead of starting a second one.
    route(BASE + '/status', async (req, res) => {
      const job = state.scanJob
      const r = state.report
      sendJSON(res, 200, {
        scanning: !!state.running,
        job: job ? {
          pass: job.pass,
          done: job.done,
          total: job.total,
          startedAt: job.startedAt,
          finishedAt: job.finishedAt || 0,
          ms: (job.finishedAt || Date.now()) - job.startedAt,
        } : null,
        hasReport: !!r,
        ageMs: r ? Date.now() - state.publishedAt : null,
        lastError: state.lastError,
      })
    })

    // ---- local disk cleanup -------------------------------------------------
    // The page picks a few directories, the rules sort what is there, and the
    // model writes one sentence about each file. Nothing here deletes: the only
    // write path is /disk/delete, which hands paths to the same quarantine.
    const diskView = () => {
      const rows = state.disk.rows
      const counts = diskTierCounts(rows)
      return {
        token: state.disk.token,
        scannedAt: state.disk.scannedAt,
        roots: state.disk.roots,
        rows: rows.map((r) => ({
          key: r.key,
          path: r.path,
          size: r.size,
          mtime: r.mtime,
          ageDays: rowAgeDays(r),
          tier: r.tier,
          ruleTier: r.ruleTier,
          note: r.note || '',
          reason: r.reason || '',
          reviewed: !!r.reviewed,
          dir: !!r.dir,
          deletable: !r.dir,
        })),
        tiers: counts,
        warnings: state.disk.warnings,
        truncated: state.disk.truncated,
        deeper: state.disk.deeper || 0,
        seen: (state.disk.seen || []).length,
        review: state.disk.review,
        job: state.disk.job ? diskJobView(state.disk.job) : null,
      }
    }

    const diskJobView = (job) => ({
      id: job.id,
      state: job.state,
      total: job.total,
      done: job.done,
      changed: job.changed,
      failed: job.failed,
      ms: job.ms || (job.state === 'running' ? Date.now() - job.startedAt : 0),
      usage: job.usage,
      errors: job.errors.slice(-3),
    })

    route(BASE + '/disk/roots', async (req, res) => {
      sendJSON(res, 200, {
        roots: state.disk.roots.length ? state.disk.roots : defaultDiskRoots(),
        limits: { maxEntries: diskLimits.maxEntries, maxBatch: diskLimits.maxBatch },
        scannedAt: state.disk.scannedAt,
      })
    })

    route(BASE + '/disk/pick', async (req, res) => {
      if (String((req && req.method) || 'GET').toUpperCase() !== 'POST') throw fail(405, 'method not allowed')
      // The dialog is painted on the host's display. A browser reached through
      // a tunnel, proxy or another machine would wait for a panel it cannot
      // see; tell it to type the path instead of hanging.
      if (pickRequestIsRemote(req)) throw fail(409, 'this page is not open on this machine, so the folder dialog would be invisible')
      let outcome = null
      // Prefer the host's own native capability (DSH Desktop's dialog); fall
      // back to our own child process (PowerShell / osascript / zenity).
      const dp = typeof ctx.get === 'function' ? ctx.get('directoryPicker') : null
      if (dp && typeof dp.capability === 'function') {
        try {
          const cap = await Promise.resolve(dp.capability())
          if (cap && cap.kind === 'native' && typeof cap.pick === 'function') {
            const picked = await Promise.resolve(cap.pick(null))
            outcome = (typeof picked === 'string' && picked) ? { path: picked } : { cancelled: true }
          }
        } catch (err) { outcome = null }
      }
      if (!outcome) outcome = await pickFolderNative()
      if (outcome.cancelled) { sendJSON(res, 200, { ok: true, cancelled: true }); return }
      sendJSON(res, 200, { ok: true, path: outcome.path })
    })

    route(BASE + '/disk/scan', async (req, res) => {
      const body = await readBody(req)
      if (state.disk.job && state.disk.job.state === 'running') throw fail(409, 'a disk review is already running')
      const { take: roots, extra } = splitDiskRoots(Array.isArray(body.roots) ? body.roots.map(String) : [])
      if (!roots.length) throw fail(400, 'choose at least one folder')
      // "Look further" walks the same folders again but skips everything the
      // page has already shown, so a folder with thousands of files can be
      // worked through in batches instead of stopping at the first 600.
      const more = body.more === true && roots.join('|') === (state.disk.roots || []).map((r) => r.path).join('|')
      const ignore = more ? state.disk.seen || [] : []
      if (!beginScan(state)) throw fail(409, 'a disk scan is already running')
      const started = Date.now()
      let result
      try {
        result = await scanDiskRoots(roots, { maxEntries: diskLimits.maxEntries, ignore })
      } finally {
        endScan(state)
      }
      // A fifth folder is not walked, but it is not swallowed either: the page
      // lists it under "跳过的目录" with the reason.
      for (const p of extra) result.warnings.push({ path: p, reason: 'only the first four folders are scanned' })
      const now = Date.now()
      const mapped = result.rows.map((r) => ({
        ...r,
        key: normKey(r.path),
        ruleTier: r.tier,
        note: '',
        reviewed: false,
        ageDays: r.mtime ? Math.max(0, Math.round((now - r.mtime) / DAY)) : null,
      }))
      // "Look further" adds a batch to what the page already has: replacing the
      // list would make the "seen so far" counter disagree with the rows, and
      // every file of the first batch (not deleted, just looked at) would be
      // unreachable until a fresh scan.
      state.disk.rows = more ? appendRows(state.disk.rows, mapped) : mapped
      state.disk.roots = roots.map((p) => ({ path: p }))
      state.disk.warnings = result.warnings
      state.disk.truncated = result.truncated
      state.disk.deeper = result.deeper || 0
      // Keep one key per file. On "look further" the old seen keys were
      // concatenated with every merged row (including the first page again),
      // so the page showed 1240 looked-at files after seeing 640 and the saved
      // list filled up with duplicates.
      state.disk.seen = [...new Set([...ignore, ...state.disk.rows.map((r) => r.key)])]
      state.disk.scannedAt = now
      state.disk.token = randomUUID()
      state.disk.review = null
      state.disk.job = null
      queueDiskSave()
      sendJSON(res, 200, { ...diskView(), ms: Date.now() - started })
    })

    route(BASE + '/disk/status', async (req, res) => {
      sendJSON(res, 200, diskView())
    })

    route(BASE + '/disk/review', async (req, res) => {
      const body = await readBody(req)
      if (body.token !== state.disk.token) throw fail(409, 'this disk list is out of date; scan again', { stale: true })
      // Folders are listed for context only: review the files, put the answers
      // back around the folders, and never let a folder note suggest a delete.
      const filesOnly = reviewableRows(state.disk.rows)
      if (!filesOnly.length) throw fail(409, 'nothing scanned yet')
      // "Continue" after a stop or a failed batch asks only about files that
      // still have no note; re-asking the finished ones spends the estimate
      // again and can overwrite notes the user already read.
      const pending = body.resume === true ? unreviewedRows(filesOnly) : filesOnly
      if (!pending.length) throw fail(409, 'every file already has a note')
      if (state.disk.job && state.disk.job.state === 'running') throw fail(409, 'a disk review is already running')
      const concurrency = Math.max(1, Math.min(4, Number(body.concurrency) || 2))
      const controller = new AbortController()
      const job = {
        id: 'disk-' + Date.now().toString(36),
        state: 'running',
        startedAt: Date.now(),
        total: pending.length,
        done: 0,
        changed: 0,
        failed: 0,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0 },
        errors: [],
        controller,
        concurrency,
      }
      state.disk.job = job
      state.disk.review = null
      void (async () => {
        try {
          const out = await reviewDiskRows(ctx, pending, {
            concurrency,
            signal: controller.signal,
            // The user can delete files while the model is still reading the
            // list; rows that are already in the trash must not be handed back.
            alive: () => reviewableRows(state.disk.rows).map((r) => r.key),
            onBatch: (rows, info) => {
              state.disk.rows = mergeReviewed(state.disk.rows, rows)
              job.done = info.done
              job.changed = info.changed
              job.failed = info.failed
              job.usage = info.usage
              queueDiskSave()
            },
          })
          state.disk.rows = mergeReviewed(state.disk.rows, out.rows)
          job.changed = out.changed
          job.failed = out.failed
          job.usage = out.usage
          job.errors = out.errors
          job.state = controller.signal.aborted ? 'cancelled' : 'done'
        } catch (err) {
          job.errors = [...job.errors, (err && err.message) || String(err)]
          job.state = 'failed'
        } finally {
          job.ms = Date.now() - job.startedAt
          queueDiskSave()
          state.disk.review = {
            state: job.state,
            ms: job.ms,
            total: job.total,
            reviewed: state.disk.rows.filter((r) => r.reviewed).length,
            changed: job.changed,
            failed: job.failed,
            usage: job.usage,
          }
        }
      })()
      sendJSON(res, 202, {
        jobId: job.id,
        total: job.total,
        concurrency,
        estTokens: Math.round(job.total * 70),
        job: diskJobView(job),
      })
    })

    route(BASE + '/disk/cancel', async (req, res) => {
      const body = await readBody(req)
      const job = state.disk.job
      if (!job || job.state !== 'running') throw fail(409, 'no disk review is running')
      if (body.jobId && body.jobId !== job.id) throw fail(409, 'that review already finished')
      job.controller.abort()
      sendJSON(res, 200, { cancelled: true })
    })

    route(BASE + '/disk/delete', async (req, res) => {
      const body = await readBody(req)
      if (body.token !== state.disk.token) throw fail(409, 'this disk list is out of date; scan and review again', { stale: true })
      if (body.confirmed !== true) throw fail(400, 'confirmation required')
      const keys = Array.isArray(body.keys) ? [...new Set(body.keys.map(String))] : []
      if (!keys.length) throw fail(400, 'nothing selected')
      // "Look further" merges batches on one page, so a selection can hold more
      // rows than a single scan lists. The limit here is the mover's, not the
      // scanner's: capping at MAX_ENTRIES made the page refuse to move a list
      // it had just built out of two passes.
      if (keys.length > MAX_MOVE_BATCH) throw fail(400, 'too many items in one call (max ' + MAX_MOVE_BATCH + ')')
      const dangerPicked = state.disk.rows.some((r) => keys.includes(r.key) && r.tier === 'danger')
      if (dangerPicked && body.acknowledge !== true) {
        throw fail(400, 'the selection includes files marked dangerous; confirm that explicitly')
      }
      const picked = []
      const refused = []
      // Selected files that are already gone (moved by another window, a Temp
      // cleaner, the user): refusing keeps the honesty, but leaving the row in
      // the list means the page offers a file that does not exist any more.
      const vanished = []
      for (const key of keys) {
        const row = state.disk.rows.find((r) => r.key === key)
        if (!row) { refused.push({ key, reason: 'not in the current disk list' }); continue }
        if (row.dir) { refused.push({ key, reason: 'folders are listed for information only' }); continue }
        const why = await rejectionReason(row.path)
        if (why) {
          // "gone" describes a row whose file is no longer on disk (another
          // window, a Temp cleaner, the user). It has to be recorded in
          // `vanished` so the row leaves the list and the page: refusing it
          // like any other file kept a dead row on screen for good, and every
          // later click met the same refusal.
          if (why === 'gone' || why === 'the file is gone') {
            vanished.push(key)
            refused.push({ key, reason: 'the file is gone' })
            continue
          }
          refused.push({ key, reason: why })
          continue
        }
        let st
        try { st = lstatSync(row.path) } catch { vanished.push(key); refused.push({ key, reason: 'the file is gone' }); continue }
        if (st.size !== row.size) { refused.push({ key, reason: 'the file changed after the scan' }); continue }
        if (Math.abs(st.mtimeMs - row.mtime) > 2000) { refused.push({ key, reason: 'the file changed after the scan' }); continue }
        picked.push({ path: row.path, key, size: row.size, mtime: row.mtime, tier: row.tier })
      }
      if (vanished.length) {
        forgetGoneRows(state, vanished)
        queueDiskSave()
      }
      if (!picked.length) {
        sendJSON(res, 200, { moved: [], gone: vanished, failed: [], refused, batch: null, review: state.disk.review, tiers: diskTierCounts(state.disk.rows) })
        return
      }
      // A disk move is a move like any other: while it runs the page polls
      // /progress for its strip. Without a report here the strip sat at
      // "0 / 0" over whatever finished purge was left behind (or nothing),
      // and hundreds of files looked like nothing was happening.
      progress.begin('move', picked.length)
      let result
      try {
        result = await quarantine(picked, { note: 'disk cleanup', onProgress: (p) => progress.tick(p) })
      } finally {
        progress.end()
      }
      noteDiskChanged()
      // The same file can sit in the other tabs too: a Temp file a session
      // wrote is a scan-report candidate and may also be a model proposal or
      // a deep-clean suggestion. Only the files that actually moved are
      // forgotten — a refused row is still on disk and stays listed there.
      forgetPaths(result.movedPaths || [])
      // `quarantine` answers with the moved keys (same array the report and
      // deep-sweep handlers feed straight into a Set). Reading `.key` here left
      // the disk list untouched: moved rows survived in the host, so /disk/status
      // kept showing files that were already in the trash and a second click
      // answered "the file is gone".
      const moved = new Set(result.moved || [])
      state.disk.rows = state.disk.rows.filter((r) => !moved.has(r.key))
      // The summary line says "N files have a note": it must count the rows
      // that are still there, not the ones that just left for the trash.
      if (state.disk.review) {
        state.disk.review = { ...state.disk.review, reviewed: state.disk.rows.filter((r) => r.reviewed).length }
      }
      queueDiskSave()
      sendJSON(res, 200, { ...result, refused, gone: vanished, review: state.disk.review, tiers: diskTierCounts(state.disk.rows) })
    })

    route(BASE + '/health', async (req, res) => {
      const r = state.report
      sendJSON(res, 200, {
        ok: true,
        error: state.lastError,
        hasReport: !!r,
        ageMs: r ? Date.now() - state.publishedAt : null,
        durationMs: r ? r.durationMs : null,
        items: r ? r.items.length : 0,
        tiers: r ? r.tiers : null,
        scanning: !!state.running,
        passes: state.passes,
        reviewing: state.reviewing,
        trashRoot: trashRoot(),
        weekDays,
      })
    })
  })

  applySelfTest(ctx, state, diskStatePath)
}

// ── in-process self test ───────────────────────────────────────────────────
// The HTTP routes sit behind DSH's browser trust check, so a terminal cannot
// call them. When `<plugin-data>/selftest.json` exists at load, this drives the
// real handlers in-process instead: scan → deep plan → one conversation's model
// call → the exact JSON the page polls. It never calls /delete or /purge.
// The one exception is `diskE2E: true` in the trigger: it creates its own
// scratch folder under the system temp dir, then drives the real disk routes on
// it (scan → move to trash → restore) to prove the path works end to end.
// Nothing outside that scratch folder is touched.
const SELFTEST_REPORT = 'selftest-out.json'

function makeFakeRequest(method, url, body) {
  const listeners = new Map()
  const req = {
    method,
    url,
    headers: { 'x-dsh-sweeper': '1', 'content-type': 'application/json' },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
      return req
    },
    destroy() {},
  }
  setTimeout(() => {
    const emit = (event, value) => (listeners.get(event) || []).forEach((fn) => fn(value))
    if (body !== undefined) emit('data', Buffer.from(JSON.stringify(body), 'utf8'))
    emit('end')
  }, 0)
  return req
}

function makeFakeResponse(resolve) {
  return {
    statusCode: 0,
    headersSent: false,
    writeHead(code, headers) { this.statusCode = code; this.headersSent = true; this.headers = headers },
    setHeader() {},
    end(payload) { resolve({ status: this.statusCode || 200, body: String(payload == null ? '' : payload) }) },
    write() {},
  }
}

function joinTmp(name) {
  return joinTmpPath(tmpdir(), name + '-' + randomBytes(3).toString('hex'))
}

// Read-only companion: point the real /disk/scan at folders the user actually
// cares about and record what came back (tiers, warnings, first rows). It never
// deletes anything; it only answers "would the page have anything to offer?".
async function runDiskRealScan(call, out, roots) {
  const step = { step: 'disk-real-scan', roots: roots.length }
  try {
    const r = await call('POST', '/plugins/dsh-sweeper/disk/scan', { roots })
    const d = JSON.parse(r.body)
    step.status = r.status
    step.rows = (d.rows || []).length
    step.tiers = d.tiers
    step.warnings = (d.warnings || []).length
    step.truncated = !!d.truncated
    step.ms = d.ms
    step.top = (d.rows || []).slice(0, 6).map((x) => x.tier + ' | ' + x.size + ' | ' + x.path)
  } catch (err) {
    step.error = String((err && err.message) || err)
  }
  out.steps.push(step)
}

// The step that answers "can the page go from a scan to a sentence per
// file?": it asks the real model about five scratch files, waits for the job,
// then deletes one reviewed file and restores it. The model call is the only
// part of the disk feature that a replay cannot prove.
async function runDiskReviewSelfTest(call, out) {
  const base = joinTmp('dsh-sweeper-e2e-review')
  const names = ['note-a.tmp', 'note-b.log', 'note-c.zip', 'note-d.jpg', 'note-e.txt']
  const old = new Date(Date.now() - 40 * 864e5)
  const step = { step: 'disk-e2e-review', entries: names.length }
  try {
    mkdirSync(base, { recursive: true })
    for (const n of names) {
      const p = joinPath(base, n)
      writeFileSync(p, 'x'.repeat(48 * 1024))
      utimesSync(p, old, old)
    }
    const scan = await call('POST', '/plugins/dsh-sweeper/disk/scan', { roots: [base] })
    const listed = JSON.parse(scan.body)
    step.rows = (listed.rows || []).length
    const started = await call('POST', '/plugins/dsh-sweeper/disk/review', { token: listed.token, concurrency: 2 })
    step.reviewStatus = started.status
    if (started.status !== 202) throw new Error(JSON.stringify({ reviewStatus: started.status, body: String(started.body).slice(0, 160) }))
    let view = null
    let state = ''
    const deadline = Date.now() + 180000
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1000))
      const st = await call('GET', '/plugins/dsh-sweeper/disk/status')
      view = JSON.parse(st.body)
      state = (view.review && view.review.state) || (view.job && view.job.state) || ''
      if (state && state !== 'running') break
    }
    step.state = state
    const rows = (view && view.rows) || []
    const noted = rows.filter((r) => !r.dir && r.reviewed && r.note)
    step.review = view && view.review ? { reviewed: view.review.reviewed, total: view.review.total, failed: view.review.failed, tokens: (view.review.usage || {}).totalTokens, ms: view.review.ms } : null
    step.errors = view && view.job && view.job.errors ? view.job.errors.slice(0, 2) : []
    step.notes = noted.length
    step.sample = noted.slice(0, 2).map((r) => r.tier + ' | ' + r.note)
    step.ok = state === 'done' && noted.length >= Math.ceil(names.length * 0.6)
    if (step.ok) {
      const del = await call('POST', '/plugins/dsh-sweeper/disk/delete', { token: view.token, keys: [noted[0].key], confirmed: true })
      const moved = JSON.parse(del.body)
      step.moved = (moved.moved || []).length
      step.left = existsSync(noted[0].path) ? 1 : 0
      // The page and the host must agree that the file left the list: a moved
      // row that stays in /disk/status comes back on the next poll and a second
      // click on it says "the file is gone".
      const after = await call('GET', '/plugins/dsh-sweeper/disk/status')
      const stale = (JSON.parse(after.body).rows || []).filter((r) => r.key === noted[0].key).length
      step.stale = stale
      const rest = await call('POST', '/plugins/dsh-sweeper/restore', { batchId: moved.batch && moved.batch.id })
      step.restored = Number(JSON.parse(rest.body).restored) || 0
      step.back = existsSync(noted[0].path) ? 1 : 0
      step.ok = step.ok && step.moved === 1 && step.stale === 0 && step.restored === 1 && step.back === 1
    }
  } catch (err) {
    step.error = String((err && err.message) || err)
    step.ok = false
  } finally {
    try { rmSync(base, { recursive: true, force: true }) } catch { /* scratch only */ }
  }
  out.steps.push(step)
}

// The only self-test step that moves files: it builds a scratch folder in the
// system temp dir, lists it through the real /disk/scan handler, moves the
// files into the trash through /disk/delete, then puts them back through
// /restore. Everything it touches was created two lines earlier.
async function runDiskSelfTest(call, out, ctx) {
  const base = joinTmp('dsh-sweeper-e2e')
  const names = ['a.txt', 'b.log', 'c.bin']
  const old = new Date(Date.now() - 40 * 864e5)
  mkdirSync(base, { recursive: true })
  for (const n of names) {
    const p = joinPath(base, n)
    writeFileSync(p, 'x'.repeat(64 * 1024))
    utimesSync(p, old, old)
  }
  const step = { step: 'disk-e2e', entries: names.length }
  try {
    const scanOut = await call('POST', '/plugins/dsh-sweeper/disk/scan', { roots: [base] })
    const listed = JSON.parse(scanOut.body)
    const baseKey = normKey(base)
    const mine = (listed.rows || []).filter((r) => { const k = normKey(r.path); return !!k && k !== baseKey && isInside(k, baseKey) })
    step.scanStatus = scanOut.status
    step.rows = (listed.rows || []).length
    step.listed = mine.length
    step.warnings = (listed.warnings || []).length
    if (!mine.length) throw new Error('the scratch files did not appear in the disk list')
    // Looking further adds to the list; it must not replace the batch already
    // on the page (the small folder is exhausted, so nothing new comes back).
    const again = await call('POST', '/plugins/dsh-sweeper/disk/scan', { roots: [base], more: true })
    const kept = JSON.parse(again.body)
    step.moreKept = (kept.rows || []).length
    step.moreDuplicate = new Set((kept.rows || []).map((r) => r.key)).size !== (kept.rows || []).length
    step.moreOk = step.moreKept === mine.length && !step.moreDuplicate
    // The "look further" scan hands out a new token; the delete below must use
    // the list that is current now, not the one from the first pass.
    const active = step.moreOk ? kept : listed
    const delOut = await call('POST', '/plugins/dsh-sweeper/disk/delete', {
      token: active.token,
      keys: mine.map((r) => r.key),
      confirmed: true,
    })
    const moved = JSON.parse(delOut.body)
    step.deleteStatus = delOut.status
    step.moved = (moved.moved || []).length
    step.refused = moved.refused || []
    step.batch = moved.batch
    step.left = names.filter((n) => existsSync(base + '/' + n)).length
    const restOut = await call('POST', '/plugins/dsh-sweeper/restore', { batchId: moved.batch && moved.batch.id })
    const back = JSON.parse(restOut.body)
    step.restoreStatus = restOut.status
    step.restored = Number(back.restored) || 0
    step.back = names.filter((n) => existsSync(base + '/' + n)).length
    step.ok = step.left === 0 && step.back === names.length

    // A whole scan selected at once: one pass lists at most 600 rows, so the
    // per-call delete limit must not be lower than that, or "select all" fails
    // on the list the plugin itself just produced. 510 files is above the old
    // 500 limit and below the scan cap, which is exactly the awkward middle.
    const capBase = joinTmp('dsh-sweeper-e2e-cap')
    const many = 510
    const capStep = { step: 'disk-e2e-cap', entries: many }
    try {
      mkdirSync(capBase, { recursive: true })
      for (let i = 0; i < many; i++) {
        const p = joinPath(capBase, 'f' + i + '.log')
        writeFileSync(p, 'x'.repeat(8192))
        utimesSync(p, old, old)
      }
      const scan2 = await call('POST', '/plugins/dsh-sweeper/disk/scan', { roots: [capBase] })
      const list2 = JSON.parse(scan2.body)
      const keys = (list2.rows || []).filter((r) => !r.dir).map((r) => r.key)
      capStep.listed = keys.length
      const del2 = await call('POST', '/plugins/dsh-sweeper/disk/delete', { token: list2.token, keys, confirmed: true })
      const res2 = JSON.parse(del2.body)
      capStep.status = del2.status
      capStep.moved = (res2.moved || []).length
      capStep.refused = (res2.refused || []).length
      capStep.left = Array.from({ length: many }, (_, i) => 'f' + i + '.log').filter((n) => existsSync(joinPath(capBase, n))).length
      capStep.ok = capStep.moved === many && capStep.left === 0
    } catch (err) {
      capStep.error = String((err && err.message) || err)
      capStep.ok = false
    } finally {
      try { rmSync(capBase, { recursive: true, force: true }) } catch { /* scratch only */ }
      out.steps.push(capStep)
    }
    // More than one pass: "look further" merges the second batch onto the
    // first, so "select all" can ask for more rows than one scan lists. The
    // per-call delete limit used to be the scan cap (600), which made the page
    // refuse to move a list it had just built.
    const moreBase = joinTmp('dsh-sweeper-e2e-more')
    const many2 = 640
    const moreStep = { step: 'disk-e2e-more', entries: many2 }
    try {
      mkdirSync(moreBase, { recursive: true })
      for (let i = 0; i < many2; i++) {
        const p = joinPath(moreBase, 'm' + i + '.log')
        writeFileSync(p, 'x'.repeat(6144))
        utimesSync(p, old, old)
      }
      const s1raw = await call('POST', '/plugins/dsh-sweeper/disk/scan', { roots: [moreBase] })
      const s1 = JSON.parse(s1raw.body)
      moreStep.firstPass = (s1.rows || []).length
      moreStep.firstTruncated = !!s1.truncated
      if (!s1.truncated || (s1.rows || []).length !== MAX_ENTRIES) throw new Error('the first pass did not stop at the scan cap')
      const s2raw = await call('POST', '/plugins/dsh-sweeper/disk/scan', { roots: [moreBase], more: true })
      const s2 = JSON.parse(s2raw.body)
      const keys2 = (s2.rows || []).filter((r) => !r.dir).map((r) => r.key)
      moreStep.rows = keys2.length
      moreStep.duplicates = keys2.length - new Set(keys2).size
      moreStep.truncated = !!s2.truncated
      if (moreStep.rows !== many2 || moreStep.duplicates !== 0 || moreStep.truncated) {
        throw new Error('the second page did not complete the list')
      }
      const del3 = await call('POST', '/plugins/dsh-sweeper/disk/delete', { token: s2.token, keys: keys2, confirmed: true })
      const out3 = JSON.parse(del3.body)
      moreStep.deleteStatus = del3.status
      moreStep.moved = (out3.moved || []).length
      moreStep.refused = (out3.refused || []).length
      moreStep.left = Array.from({ length: many2 }, (_, i) => 'm' + i + '.log').filter((n) => existsSync(joinPath(moreBase, n))).length
      moreStep.ok = moreStep.moved === many2 && moreStep.left === 0
    } catch (err) {
      moreStep.error = String((err && err.message) || err)
      moreStep.ok = false
    } finally {
      try { rmSync(moreBase, { recursive: true, force: true }) } catch { /* scratch only */ }
      out.steps.push(moreStep)
    }
    // A selected file can disappear between the scan and the click (another
    // window, a Temp cleaner, the user). The host has to name that key in
    // `gone` and drop its row; refusing it with the raw reason "gone" left the
    // dead row on the page, and the next click met the same refusal again.
    const goneBase = joinTmp('dsh-sweeper-e2e-vanished')
    const goneNames = ['v1.log', 'v2.log']
    const goneStep = { step: 'disk-e2e-vanished', entries: goneNames.length }
    try {
      mkdirSync(goneBase, { recursive: true })
      for (const n of goneNames) {
        const p = joinPath(goneBase, n)
        writeFileSync(p, 'x'.repeat(8192))
        utimesSync(p, old, old)
      }
      const g1raw = await call('POST', '/plugins/dsh-sweeper/disk/scan', { roots: [goneBase] })
      const g1 = JSON.parse(g1raw.body)
      const growing = (g1.rows || []).filter((r) => !r.dir)
      goneStep.listed = growing.length
      const victim = growing[0]
      const survivor = growing[1]
      // whoever cleaned Temp behind our back: the row now names a missing file
      rmSync(victim.path, { force: true })
      const gdel = await call('POST', '/plugins/dsh-sweeper/disk/delete', { token: g1.token, keys: growing.map((r) => r.key), confirmed: true })
      const gres = JSON.parse(gdel.body)
      goneStep.status = gdel.status
      goneStep.moved = (gres.moved || []).length
      goneStep.gone = (gres.gone || []).length
      goneStep.goneKeys = (gres.gone || []).includes(victim.key)
      goneStep.reason = (gres.refused && gres.refused[0] && gres.refused[0].reason) || ''
      const afterView = JSON.parse((await call('GET', '/plugins/dsh-sweeper/disk/status')).body)
      goneStep.rowsAfter = (afterView.rows || []).filter((r) => r && !r.dir).length
      goneStep.ok = goneStep.moved === 1 && goneStep.gone === 1 && goneStep.goneKeys === true
        && goneStep.reason === 'the file is gone' && goneStep.rowsAfter === 0
      if (gres.batch && gres.batch.id) await call('POST', '/plugins/dsh-sweeper/restore', { batchId: gres.batch.id })
    } catch (err) {
      goneStep.error = String((err && err.message) || err)
      goneStep.ok = false
    } finally {
      try { rmSync(goneBase, { recursive: true, force: true }) } catch { /* scratch only */ }
      out.steps.push(goneStep)
    }
    await runDiskReviewSelfTest(call, out)
    // The page polls /progress while a disk move runs. Until 1.9.3 the
    // /disk/delete route never opened a report, so the strip sat at "0 / 0"
    // and then jumped to whatever stale report the last purge had left (or
    // nothing). Drive the real route and read /progress while it runs: it has
    // to report a running "move" whose total is the number of selected files,
    // with intermediate counts and a final one equal to the total.
    const progBase = joinTmp('dsh-sweeper-e2e-progress')
    const manyP = 160
    const progStep = { step: 'disk-e2e-progress', entries: manyP }
    try {
      mkdirSync(progBase, { recursive: true })
      for (let i = 0; i < manyP; i++) {
        const p = joinPath(progBase, 'p' + i + '.log')
        writeFileSync(p, 'x'.repeat(16384))
        utimesSync(p, old, old)
      }
      const ps = JSON.parse((await call('POST', '/plugins/dsh-sweeper/disk/scan', { roots: [progBase] })).body)
      const keysP = (ps.rows || []).filter((r) => !r.dir).map((r) => r.key)
      progStep.listed = keysP.length
      let finished = false
      const pend = call('POST', '/plugins/dsh-sweeper/disk/delete', { token: ps.token, keys: keysP, confirmed: true }).then((r) => { finished = true; return r })
      const samples = []
      const t0 = Date.now()
      while (!finished && Date.now() - t0 < 20000) {
        const pr = JSON.parse((await call('GET', '/plugins/dsh-sweeper/progress')).body).progress
        if (pr) samples.push({ kind: pr.kind, done: pr.done, total: pr.total, finished: !!pr.finished })
        await new Promise((r) => setTimeout(r, 1))
      }
      const pres = JSON.parse((await pend).body)
      progStep.samples = samples.length
      progStep.moved = (pres.moved || []).length
      progStep.left = Array.from({ length: manyP }, (_, i) => 'p' + i + '.log').filter((n) => existsSync(joinPath(progBase, n))).length
      progStep.sawMove = samples.some((s) => s.kind === 'move' && s.total === keysP.length)
      progStep.sawPartial = samples.some((s) => s.kind === 'move' && s.done > 0 && s.done < s.total)
      progStep.sawDone = samples.some((s) => s.kind === 'move' && s.done === keysP.length)
      progStep.first = samples[0] || null
      progStep.last = samples[samples.length - 1] || null
      progStep.ok = progStep.listed === manyP && progStep.moved === manyP && progStep.left === 0
        && progStep.sawMove && progStep.sawPartial && progStep.sawDone
    } catch (err) {
      progStep.error = String((err && err.message) || err)
      progStep.ok = false
    } finally {
      try { rmSync(progBase, { recursive: true, force: true }) } catch { /* scratch only */ }
      out.steps.push(progStep)
    }
    // A Temp file a session wrote can also be a candidate in the scan report,
    // a model proposal or a deep suggestion. Selecting it on the disk page has
    // to drop it from those lists too: before this, the other tabs kept a row
    // whose file was already in the trash, and the next click there could only
    // fail with "the file is gone".
    const crossState = ctx && ctx.__sweeperState
    const crossStep = { step: 'disk-e2e-other-tabs', ran: false }
    if (crossState && crossState.report && Array.isArray(crossState.report.items) && crossState.extra) {
      const crossBase = joinTmp('dsh-sweeper-e2e-other-tabs')
      let crossKey = ''
      try {
        crossStep.ran = true
        mkdirSync(crossBase, { recursive: true })
        const crossPath = joinPath(crossBase, 'shared.tmp')
        writeFileSync(crossPath, 'x'.repeat(12288))
        utimesSync(crossPath, old, old)
        const csRaw = await call('POST', '/plugins/dsh-sweeper/disk/scan', { roots: [crossBase] })
        const cs = JSON.parse(csRaw.body)
        const crow = (cs.rows || []).find((r) => !r.dir)
        crossStep.listed = crow ? 1 : 0
        if (!crow) throw new Error('the scratch files did not appear in the disk list')
        crossKey = crow.key
        // Seed the other tabs with the same file, the way a report candidate
        // and a model proposal for that Temp file would look.
        const sample = crossState.report.items.find((it) => it && it.tier === 'safe') || crossState.report.items[0] || { kind: 'temp', tier: 'safe', size: 0 }
        const seed = { ...sample, key: crossKey, path: crow.path, size: crow.size, tier: 'safe' }
        crossStep.seeded = !crossState.report.items.some((it) => it && it.key === crossKey) && !crossState.extra.byKey.has(crossKey)
        if (crossStep.seeded) {
          crossState.report.items = crossState.report.items.concat([seed])
          crossState.byKey.set(crossKey, seed)
          crossState.extra.sweep = (crossState.extra.sweep || []).concat([{ ...seed }])
          crossState.extra.byKey.set(crossKey, { ...seed })
        }
        const cdRaw = await call('POST', '/plugins/dsh-sweeper/disk/delete', { token: cs.token, keys: [crossKey], confirmed: true })
        const cd = JSON.parse(cdRaw.body)
        crossStep.moved = (cd.moved || []).length
        crossStep.reportLeft = crossState.report.items.some((it) => it && it.key === crossKey)
        crossStep.byKeyLeft = crossState.byKey.has(crossKey)
        crossStep.extraLeft = (crossState.extra.sweep || []).some((it) => it && it.key === crossKey) || crossState.extra.byKey.has(crossKey)
        crossStep.ok = crossStep.seeded && crossStep.moved === 1 && !crossStep.reportLeft && !crossStep.byKeyLeft && !crossStep.extraLeft
        if (cd.batch && cd.batch.id) await call('POST', '/plugins/dsh-sweeper/restore', { batchId: cd.batch.id })
      } catch (err) {
        crossStep.error = String((err && err.message) || err)
        crossStep.ok = false
      } finally {
        try {
          if (crossKey && crossState.report) {
            if (crossState.report.items.some((it) => it && it.key === crossKey)) {
              crossState.report.items = crossState.report.items.filter((it) => !it || it.key !== crossKey)
              crossState.byKey.delete(crossKey)
            }
            if (crossState.extra) {
              crossState.extra.sweep = (crossState.extra.sweep || []).filter((it) => !it || it.key !== crossKey)
              crossState.extra.optional = (crossState.extra.optional || []).filter((it) => !it || it.key !== crossKey)
              crossState.extra.byKey.delete(crossKey)
            }
          }
        } catch { /* best effort cleanup of the seeded row */ }
        try { rmSync(crossBase, { recursive: true, force: true }) } catch { /* scratch only */ }
        out.steps.push(crossStep)
      }
    }

    // A partly failed cleanup: one file moved, one refused because it changed
    // after the scan. The moved one leaves every list; the refused one is still
    // on disk and has to stay visible, with its row, so it can be retried.
    const partState = ctx && ctx.__sweeperState
    const partStep = { step: 'partial-move-keeps-failed', ran: false }
    if (partState && partState.report && Array.isArray(partState.report.items) && partState.extra) {
      const partBase = joinTmp('dsh-sweeper-e2e-partial')
      const partKeys = []
      let movedId = null
      try {
        partStep.ran = true
        mkdirSync(partBase, { recursive: true })
        const goodPath = joinPath(partBase, 'good.tmp')
        const stalePath = joinPath(partBase, 'stale.tmp')
        writeFileSync(goodPath, 'g'.repeat(12288))
        writeFileSync(stalePath, 's'.repeat(12288))
        utimesSync(goodPath, old, old)
        utimesSync(stalePath, old, old)
        const goodKey = normKey(goodPath)
        const staleKey = normKey(stalePath)
        const sample = partState.report.items.find((it) => it && it.tier === 'safe') || partState.report.items[0] || { kind: 'temp', tier: 'safe', size: 0 }
        const seedFor = (key, path) => ({ ...sample, key, path, size: 12288, mtime: old.getTime(), tier: 'safe' })
        const goodSeed = seedFor(goodKey, goodPath)
        const staleSeed = seedFor(staleKey, stalePath)
        partKeys.push(goodKey, staleKey)
        partState.report.items = partState.report.items.concat([goodSeed, staleSeed])
        partState.byKey.set(goodKey, goodSeed)
        partState.byKey.set(staleKey, staleSeed)
        partState.extra.sweep = (partState.extra.sweep || []).concat([{ ...staleSeed }])
        partState.extra.byKey.set(staleKey, { ...staleSeed })
        partStep.seeded = partState.report.items.some((it) => it && it.key === staleKey) && partState.extra.byKey.has(staleKey)
        // Vary only the size after the scan, like a writer appending to the file: quarantine refuses this item.
        writeFileSync(stalePath, 's'.repeat(12289))
        const pdRaw = await call('POST', '/plugins/dsh-sweeper/delete', {
          token: partState.token || '', keys: [goodKey, staleKey], confirmed: true,
        })
        const pd = JSON.parse(pdRaw.body || '{}')
        partStep.status = pdRaw.status
        partStep.moved = (pd.moved || []).length
        partStep.failed = (pd.failed || []).length
        partStep.reason = pd.failed && pd.failed[0] ? pd.failed[0].reason : ''
        partStep.goodGone = !partState.report.items.some((it) => it && it.key === goodKey) && !partState.byKey.has(goodKey)
        partStep.staleKept = partState.report.items.some((it) => it && it.key === staleKey) && partState.byKey.has(staleKey)
        partStep.staleInExtra = (partState.extra.sweep || []).some((it) => it && it.key === staleKey) && partState.extra.byKey.has(staleKey)
        partStep.restored = 0
        movedId = pd.batch && pd.batch.id ? pd.batch.id : null
        if (movedId) {
          const pr = JSON.parse((await call('POST', '/plugins/dsh-sweeper/restore', { batchId: movedId })).body)
          partStep.restored = Number(pr.restored) || 0
        }
        partStep.goodBack = existsSync(goodPath)
        partStep.ok = partStep.seeded && partStep.moved === 1 && partStep.failed === 1 && /changed size/.test(partStep.reason) &&
          partStep.goodGone && partStep.staleKept && partStep.staleInExtra && partStep.restored === 1 && partStep.goodBack
      } catch (err) {
        partStep.error = String((err && err.message) || err)
        partStep.ok = false
      } finally {
        try {
          // Only the two seeded scratch rows leave; anything that was there before stays.
          const seeded = new Set(partKeys)
          partState.report.items = partState.report.items.filter((it) => !it || !seeded.has(it.key))
          for (const k of seeded) partState.byKey.delete(k)
          if (partState.extra) {
            partState.extra.sweep = (partState.extra.sweep || []).filter((it) => !it || !seeded.has(it.key))
            for (const k of seeded) partState.extra.byKey.delete(k)
          }
        } catch { /* best effort cleanup of the seeded rows */ }
        try { rmSync(partBase, { recursive: true, force: true }) } catch { /* scratch only */ }
        out.steps.push(partStep)
      }
    }
  } catch (err) {
    step.error = String((err && err.message) || err)
    step.ok = false
  } finally {
    try { rmSync(base, { recursive: true, force: true }) } catch { /* scratch only */ }
  }
  out.steps.push(step)
}

export function applySelfTest(ctx, state, diskStatePath) {
  const dir = dshHome() + '/plugin-data/dsh-sweeper'
  const trigger = dir + '/selftest.json'
  if (!existsSync(trigger)) return
  let triggerCfg = {}
  try { triggerCfg = JSON.parse(readFileSync(trigger, 'utf8')) || {} } catch (err) { triggerCfg = {} }
  setTimeout(async () => {
    const out = { at: new Date().toISOString(), steps: [], timeline: [], error: null }
    // Proves across a plugin reload that the saved list came back (the page
    // would otherwise ask the model to explain every file again).
    out.diskAtLoad = { rows: (state.disk.rows || []).length, scannedAt: state.disk.scannedAt || 0, saved: existsSync(diskStatePath) }
    const call = (method, path, body) =>
      new Promise((resolve, reject) => {
        const fn = ctx.__sweeperRoutes && ctx.__sweeperRoutes.get(String(path).split('?')[0])
        if (!fn) return reject(new Error('route not found: ' + path))
        const res = makeFakeResponse(resolve)
        Promise.resolve(fn(makeFakeRequest(method, path, body), res)).catch(reject)
      })
    try {
      const t0 = Date.now()
      // Test-only: pretend something moved while the scan is running, so the
      // pass has to notice the epoch change and read the disk again.
      if (triggerCfg.mutateDuringScan) {
        setTimeout(() => {
          try { ctx.__sweeperNoteChanged(); out.mutatedAt = Date.now() - t0 } catch { /* ignore */ }
        }, 400)
      }
      const scanOut = await call('GET', '/plugins/dsh-sweeper/report?refresh=1')
      const report = JSON.parse(scanOut.body)
      out.scanPasses = ctx.__sweeperState ? ctx.__sweeperState.passes : null
      out.steps.push({ step: 'scan', status: scanOut.status, items: (report.items || []).length, tiers: report.tiers, protected: report.protected, unreadable: (report.unreadable || []).length, truncated: !!report.truncated, scanMs: report.durationMs, scannedAt: report.scannedAt || 0 })
      // The panel shows a pass that is already running, which it learns from
      // /status. Check the bookkeeping: a finished pass must report done ==
      // total and a finish time, otherwise the banner would never clear.
      const idle = JSON.parse((await call('GET', '/plugins/dsh-sweeper/status')).body)
      out.steps.push({
        step: 'status-idle', scanning: !!idle.scanning, hasReport: !!idle.hasReport,
        done: idle.job && idle.job.done, total: idle.job && idle.job.total,
        finished: !!(idle.job && idle.job.finishedAt),
      })
      // Fire a refresh without waiting for it, then look for scanning:true.
      // The pass is short enough to finish first; a miss is reported, not failed.
      const pending = call('GET', '/plugins/dsh-sweeper/report?refresh=1')
      let observed = false
      let total = 0
      for (let i = 0; i < 15 && !observed; i++) {
        await new Promise((r) => setTimeout(r, 100))
        const s = JSON.parse((await call('GET', '/plugins/dsh-sweeper/status')).body)
        if (s.scanning) { observed = true; total = (s.job && s.job.total) || 0 }
      }
      // This second forced refresh publishes a new report and rotates the
      // token. Anything that acts on the page's list afterwards has to use the
      // newest one — carrying the first token here is how this probe spent days
      // reporting a 409 instead of exercising the deep pass.
      const refreshed = JSON.parse((await pending).body)
      out.steps.push({ step: 'status-running', observed, total })
      // Same disk twice in a row must not rotate the token: that is what makes
      // a second tab's list survive someone else's rescan.
      out.steps.push({ step: 'token-stable', same: refreshed.token === report.token, itemsA: (report.items || []).length, itemsB: (refreshed.items || []).length })

      if (triggerCfg.diskE2E === true) await runDiskSelfTest(call, out, ctx)
      if (Array.isArray(triggerCfg.diskRoots) && triggerCfg.diskRoots.length) await runDiskRealScan(call, out, triggerCfg.diskRoots.map(String))

      const planOut = await call('GET', '/plugins/dsh-sweeper/deep/plan?refresh=1')
      const plan = JSON.parse(planOut.body)
      out.steps.push({ step: 'plan', status: planOut.status, sessions: (plan.sessions || []).length, estTokens: plan.estTokens, concurrency: plan.concurrency })
      if (triggerCfg.deep === false) {
        out.note = 'deep step skipped by trigger'
      } else if (!plan.sessions || !plan.sessions.length) {
        out.note = 'no idle conversation still owns files; nothing was sent to the model'
      } else {
        const startOut = await call('POST', '/plugins/dsh-sweeper/deep/start', {
          token: refreshed.token || report.token,
          consent: true,
          maxSessions: Math.max(1, Math.min(Number(triggerCfg.sessions) || 1, 12)),
          only: Array.isArray(triggerCfg.only) ? triggerCfg.only : undefined,
          refresh: triggerCfg.refresh !== false,
          concurrency: Math.max(1, Math.min(Number(triggerCfg.concurrency) || 1, 4)),
          debug: triggerCfg.debug === true,
        })
        const started = JSON.parse(startOut.body)
        out.steps.push({ step: 'start', status: startOut.status, jobId: started.jobId, sessions: started.sessions, estTokens: started.estTokens })
        if (Number(triggerCfg.cancelAfterMs) > 0) {
          setTimeout(() => {
            call('POST', '/plugins/dsh-sweeper/deep/cancel', { jobId: started.jobId })
              .then((r) => out.steps.push({ step: 'cancel', status: r.status, at: Date.now() - t0 }))
              .catch((err) => out.steps.push({ step: 'cancel', status: 'error', error: String(err && err.message) }))
          }, Number(triggerCfg.cancelAfterMs))
        }
        let status = null
        for (let i = 0; i < 150; i++) {
          await new Promise((r) => setTimeout(r, 2000))
          const st = await call('GET', '/plugins/dsh-sweeper/deep/status')
          const parsed = JSON.parse(st.body)
          status = parsed.job
          if (status) {
            out.timeline.push({
              t: Date.now() - t0,
              done: status.totals ? status.totals.done : 0,
              failed: status.totals ? status.totals.failed : 0,
              rows: (status.sessions || []).map((row) => row.id.slice(0, 12) + ':' + row.status),
            })
          }
          if (!status || status.state !== 'running') break
        }
        out.deep = status
        out.steps.push({ step: 'status', state: status && status.state, finishedAt: status ? status.finishedAt : 0, ms: status ? status.ms : 0, sweep: status ? status.sweep.length : 0, optional: status ? status.optional.length : 0, rejected: status ? status.rejected.length : 0 })
        // A rescan that changed the list must not erase what the model found:
        // the page keeps showing those rows, so the host has to keep serving
        // them (they are re-checked against the disk when acted on).
        if (status && status.state === 'done') {
          await call('GET', '/plugins/dsh-sweeper/report?refresh=1')
          const after = JSON.parse((await call('GET', '/plugins/dsh-sweeper/deep/status')).body)
          out.steps.push({ step: 'deep-survives-rescan', kept: !!(after.job && after.job.id === status.id), rows: after.job ? after.job.sessions.length : 0 })
        }
      }
      // Test-only: let the trigger hand the review pass a fixture list. Nothing
      // is ever moved from here — the review call below runs with autoDelete off.
      // Read-only check of the stale-tab contract: a wrong token must be
      // refused *before* anything is looked at, and the refusal must say the
      // list is out of date so the page can refresh itself.
      if (triggerCfg.staleToken) {
        // Either shape is fine here: the handler may answer 409 or reject with
        // the same error object. What matters is that no file was touched.
        let stale = { status: 0, stale: false, error: '' }
        try {
          const r = await call('POST', '/plugins/dsh-sweeper/delete', {
            token: 'token-from-another-tab', keys: [], confirmed: true,
          })
          let body = {}
          try { body = JSON.parse(r.body) } catch { body = {} }
          stale = { status: r.status, stale: body.stale === true, error: body.error || '' }
        } catch (err) {
          stale = { status: (err && err.status) || 0, stale: !!(err && err.stale), error: (err && err.message) || String(err) }
        }
        out.staleToken = stale
        out.steps.push({ step: 'stale-token', status: stale.status, stale: stale.stale })
      }

      // Read-only check of the plan cache: after the plugin notes a disk change,
      // the next plan must be recomputed instead of served from the 60s cache.
      // Test-only: hand back the published report so the replay fixtures can be
      // checked against a real response instead of a hand-written one.
      if (triggerCfg.captureReport && ctx.__sweeperState && ctx.__sweeperState.report) {
        out.reportView = ctx.__sweeperState.report
        out.steps.push({ step: 'report-view', items: out.reportView.items.length })
      }

      if (triggerCfg.planStale) {
        const first = JSON.parse((await call('GET', '/plugins/dsh-sweeper/deep/plan?refresh=1')).body)
        try { ctx.__sweeperNoteChanged() } catch { /* older host */ }
        const second = JSON.parse((await call('GET', '/plugins/dsh-sweeper/deep/plan')).body)
        const invalidated = second.plannedAt !== first.plannedAt
        out.planStale = { before: first.plannedAt, after: second.plannedAt, invalidated, cached: second.cached === true }
        out.steps.push({ step: 'plan-stale', invalidated, cached: second.cached === true })
      }

      // Starting page two must not replace the cached first window: reopening
      // the tab would then show page two as page one. `only` filters to nothing,
      // so this costs no model call.
      if (triggerCfg.planAge) {
        // A plan cached by /deep/plan must not survive an invalidation: after
        // something moved, "start" has to plan again rather than run rows the
        // page no longer shows.
        await call('GET', '/plugins/dsh-sweeper/deep/plan?refresh=1')
        ctx.__sweeperNoteChanged()
        const started = JSON.parse((await call('POST', '/plugins/dsh-sweeper/deep/start', { token: report.token, consent: true, only: ['zzz-no-such-session'] })).body)
        out.steps.push({ step: 'plan-age', replanned: started.replanned === true, plannedAt: started.plannedAt || null })
      }
      if (triggerCfg.planCache) {
        const first = JSON.parse((await call('GET', '/plugins/dsh-sweeper/deep/plan?refresh=1')).body)
        let started = {}
        try {
          const r = await call('POST', '/plugins/dsh-sweeper/deep/start', {
            token: report.token, consent: true, offset: 24, only: ['no-such-conversation'],
          })
          started = JSON.parse(r.body)
        } catch (err) { started = { error: (err && err.message) || String(err) } }
        const after = JSON.parse((await call('GET', '/plugins/dsh-sweeper/deep/plan')).body)
        const kept = after.before === 0
        out.planCache = { firstBefore: first.before, refused: started.jobId === null, afterBefore: after.before, kept }
        out.steps.push({ step: 'plan-cache', kept, afterBefore: after.before })
      }

      if (Array.isArray(triggerCfg.items) && triggerCfg.items.length) {
        const items = triggerCfg.items.map((it, n) => ({
          key: it.key, path: it.path, tier: it.tier === 'unsure' ? 'unsure' : 'safe',
          kind: it.kind || 'scratch', size: it.size || 0, mtime: it.mtime || Date.now(),
          ageDays: it.ageDays || 10, refs: 0, uses: 0, failed: false,
          reasons: ['fixture'], origin: 'fixture', n: n + 1,
        }))
        const safe = items.filter((i) => i.tier === 'safe')
        const bytes = (arr) => arr.reduce((n, i) => n + (i.size || 0), 0)
        const tiers = {
          safe: { count: safe.length, bytes: bytes(safe) },
          unsure: { count: items.length - safe.length, bytes: bytes(items) - bytes(safe) },
        }
        const st = ctx.__sweeperState
        if (st && st.report) st.report = Object.assign({}, st.report, { items, tiers })
        out.steps.push({ step: 'fixture', items: items.length, tiers })
      }
      if (triggerCfg.agentProbe === true) {
        // A tiny sandbox so the probe proves the loop and the tools, not the
        // user's disk: one small file, one 3 MB file, one nested directory.
        const probeRoot = joinTmp('sweeper-agent-probe')
        mkdirSync(probeRoot + '/nested', { recursive: true })
        writeFileSync(probeRoot + '/notes.md', 'hello\n')
        writeFileSync(probeRoot + '/run.bin', Buffer.alloc(3 * 1024 * 1024, 7))
        writeFileSync(probeRoot + '/nested/keep.txt', 'keep\n')
        const tools = makeFsTools({ roots: rootsFor(probeRoot), deny: [dshHome()] })
        const result = await runAgentLoop(ctx, {
          system: 'You are auditing one directory for files a completed job left behind. Use the tools to look. Then answer in plain text with one line per file: "S <path> <reason>" for clearly disposable, "O <path> <reason>" for probably disposable, "K <path> <reason>" to keep. Never guess a path you have not listed.',
          goal: 'Directory: ' + probeRoot + '\n\nFind the files in it that look like leftovers, especially anything large. Use list_dir and find_files, then answer.',
          route: () => { const sel = ctx.get('agentDefaultModel')?.currentSelection?.(); return sel ? { provider: sel.provider, model: sel.model } : null },
          tools,
          maxTurns: 4,
          maxCalls: 6,
        })
        out.agentProbe = { turns: result.turns, calls: result.calls, finished: result.finished, text: (result.text || '').slice(0, 1200), trace: result.trace }
        out.steps.push({ step: 'agent-probe', turns: result.turns, calls: result.calls, text: (result.text || '').slice(0, 200) })
      }

      if (triggerCfg.review === true) {
        const revOut = await call('POST', '/plugins/dsh-sweeper/review', { token: refreshed.token || report.token, autoDelete: false })
        const rev = JSON.parse(revOut.body)
        out.steps.push({
          step: 'review', status: revOut.status, model: rev.model, ms: rev.ms,
          reviewed: rev.reviewed, auto: (rev.auto || []).length, asks: (rev.asks || []).length,
          unknown: (rev.unknown || []).length, extra: rev.extra ? {
            hints: rev.extra.hints, sweep: (rev.extra.sweep || []).length,
            optional: (rev.extra.optional || []).length, rejected: (rev.extra.rejected || []).length,
          } : null,
        })
        out.review = rev
      }
      out.ms = Date.now() - t0
    } catch (err) {
      out.error = (err && err.message) || String(err)
    }
    try {
      mkdirSync(dir, { recursive: true })
      writeFileSync(dir + '/' + SELFTEST_REPORT, JSON.stringify(out, null, 2), 'utf8')
      unlinkSync(trigger)
    } catch { /* ignore */ }
  }, 2000)
}

export const inject = ['webServer']
