// The host's real route layer must keep the structured `stale` flag the page
// keys its self-healing refresh on. The replay server sends it by hand, so a
// missing flag on the real handler was invisible to those checks.

import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { _internal as scanInternal } from '../lib/scan.js'

// This file really moves one proposal file below (to prove it remains usable
// after a rescan). Keep the batch and any state file in a throwaway DSH home.
const testHome = mkdtempSync(join(tmpdir(), 'dsh-sweeper-routes-'))
process.env.DSH_HOME = testHome

let failures = 0
const check = (name, ok, detail) => {
  if (ok) { console.log('ok   ' + name); return }
  failures += 1
  console.log('FAIL ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail)))
}

const routes = new Map()
let releaseReview = null
const reviewGate = new Promise((resolve) => { releaseReview = resolve })
let reviewReply = 'K i1'
let reviewUsage = null
let reviewEndsInError = false
const web = {
  register(def) {
    routes.set(def.path, def.handler)
    return () => { routes.delete(def.path) }
  },
}
const ctx = {
  fiber: { uid: 1 },
  effect(fn) { return fn() },
  inject(names, cb) { cb(ctx) },
  get(name) {
    if (name === 'webServer') return web
    if (name === 'connection') return undefined
    if (name === 'sessions') return { list: () => [] }
    if (name === 'sessionPersistence') return { list: async () => [] }
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'test-model' }) }
    if (name === 'llm') {
      return {
        async prepareCall() {
          return {
            config: {},
            stream: async function* () {
              await reviewGate
              if (reviewUsage) {
                yield { type: 'usage', usage: reviewUsage }
                reviewUsage = null
              }
              if (reviewEndsInError) {
                yield { type: 'finish', reason: { kind: 'error', failure: { message: 'connection dropped' } } }
                return
              }
              yield { type: 'text-delta', text: reviewReply }
            },
          }
        },
      }
    }
    return undefined
  },
  logger: { warn() {} },
}

apply(ctx)
const state = ctx.__sweeperState

function post(path, body) {
  return new Promise((resolve, reject) => {
    const handler = routes.get(path)
    if (!handler) { reject(new Error('no route ' + path)); return }
    const req = new EventEmitter()
    req.method = 'POST'
    req.url = path
    req.headers = { host: '127.0.0.1:58030', 'x-dsh-sweeper': '1', 'content-type': 'application/json' }
    let status = 0
    let text = ''
    const res = {
      writableEnded: false,
      headersSent: false,
      writeHead(code) { status = code; this.headersSent = true },
      end(chunk) {
        if (chunk !== undefined) text += String(chunk)
        this.writableEnded = true
        let parsed = null
        try { parsed = JSON.parse(text) } catch { parsed = null }
        resolve({ status, body: parsed, text })
      },
    }
    Promise.resolve(handler(req, res)).catch(reject)
    const payload = Buffer.from(JSON.stringify(body))
    process.nextTick(() => {
      req.emit('data', payload)
      req.emit('end')
    })
  })
}

function get(url) {
  return new Promise((resolve, reject) => {
    const handler = routes.get(url.split('?')[0])
    if (!handler) { reject(new Error('no route ' + url)); return }
    const req = new EventEmitter()
    req.method = 'GET'
    req.url = url
    req.headers = { host: '127.0.0.1:58030' }
    let status = 0
    let text = ''
    const res = {
      writableEnded: false,
      headersSent: false,
      writeHead(code) { status = code; this.headersSent = true },
      end(chunk) {
        if (chunk !== undefined) text += String(chunk)
        this.writableEnded = true
        let parsed = null
        try { parsed = JSON.parse(text) } catch { parsed = null }
        resolve({ status, body: parsed, text })
      },
    }
    Promise.resolve(handler(req, res)).catch(reject)
    process.nextTick(() => req.emit('end'))
  })
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// A thrown fail(409, ..., { stale: true }) must reach the page intact.
state.report = { items: [], hints: [] }
state.token = 'fresh-token'
const staleDelete = await post('/plugins/dsh-sweeper/delete', {
  token: 'old-token', keys: ['k1'], confirmed: true,
})
check('stale token response keeps its status', staleDelete.status === 409, staleDelete)
check('stale token response carries stale:true', staleDelete.body && staleDelete.body.stale === true, staleDelete.body)
check('stale token response keeps the error text', !!(staleDelete.body && /out of date/.test(staleDelete.body.error || '')), staleDelete.body)

// The model review can itself notice the rescan while it was in flight; that
// direct sendJSON must also carry the flag.
state.token = 'review-token'
state.report = {
  scannedAt: Date.now(),
  items: [{
    key: 'k1', path: 'C:/tmp/leftover.tmp', name: 'leftover.tmp', tier: 'safe', kind: 'temp', size: 3,
    mtime: Date.now(), ageDays: 2, uses: 0, refs: 0, failed: false, reasons: ['tmp'], origin: 'fixture',
  }],
  hints: [],
  tiers: { safe: { count: 1, bytes: 3 }, unsure: { count: 0, bytes: 0 } },
}
const reviewCall = post('/plugins/dsh-sweeper/review', { token: 'review-token', autoDelete: false })
for (let i = 0; i < 100 && !state.reviewing; i++) await wait(5)
check('review is in flight', state.reviewing === true)
state.token = 'rescanned-token'
releaseReview()
const staleReview = await reviewCall
check('in-flight review whose report changed returns 409', staleReview.status === 409, staleReview)
check('in-flight review stale response carries stale:true', staleReview.body && staleReview.body.stale === true, staleReview.body)
check('review flag is cleared after the stale answer', state.reviewing === false, state.reviewing)

// A rescan can also land after the model answered but while the proposed
// files are being vetted: gitTracked() is async. That window must reject the
// whole review too, not install proposals made against the replaced report.
const vetDir = mkdtempSync(join(tmpdir(), 'dsh-sweeper-vet-'))
const vetFile = join(vetDir, 'from-review.tmp')
writeFileSync(vetFile, 'vet me')
const vetHint = { key: 'vet-key', path: vetFile, size: 6, mtime: statSync(vetFile).mtimeMs, ageDays: 2, bucket: 'sweep' }
state.token = 'vet-token'
state.report = { scannedAt: Date.now(), items: [], hints: [vetHint], tiers: { safe: { count: 0, bytes: 0 }, unsure: { count: 0, bytes: 0 } } }
const vetSentinel = { sweep: [], optional: [], rejected: [], byKey: new Map() }
state.extra = vetSentinel
let releaseVet = null
const vetGate = new Promise((resolve) => { releaseVet = resolve })
let vetStarted = false
const originalGitTracked = scanInternal.gitTracked
scanInternal.gitTracked = async () => { vetStarted = true; await vetGate; return false }
reviewReply = 'A x1'
const vetCall = post('/plugins/dsh-sweeper/review', { token: 'vet-token', autoDelete: false })
for (let i = 0; i < 400 && !vetStarted; i++) await wait(5)
check('the proposal check is reached in flight', vetStarted === true)
state.token = 'vet-new-token'
releaseVet()
const lateVet = await vetCall
scanInternal.gitTracked = originalGitTracked
check('a review whose report changed while vetting returns 409', lateVet.status === 409, lateVet)
check('the late-vetting rejection carries stale:true', lateVet.body && lateVet.body.stale === true, lateVet.body)
check('the late-vetting rejection does not install the old proposals', state.extra === vetSentinel && state.extra.sweep.length === 0, { sweep: state.extra.sweep.length })
check('the review flag is cleared after the late-vetting answer', state.reviewing === false, state.reviewing)
rmSync(vetDir, { recursive: true, force: true })

// A model proposal is a file the scan observed outside the rule candidates.
// After a rescan changes the report the client keeps the old review on screen
// (with its stale warning); the server must keep the vetted proposal too, or
// the still-visible cleanup button can only answer "not in the current model
// proposals". quarantine() re-checks the path/size/mtime again when clicked.
const hintDir = mkdtempSync(join(tmpdir(), 'dsh-sweeper-hint-'))
const hintFile = join(hintDir, 'old-hint.tmp')
writeFileSync(hintFile, 'old hint')
const hintKey = 'hint-key'
const hint = { key: hintKey, path: hintFile, size: 8, mtime: statSync(hintFile).mtimeMs, ageDays: 3, bucket: 'sweep' }
state.extra = { sweep: [hint], optional: [], rejected: [], byKey: new Map([[hintKey, hint]]) }
state.token = 'before-refresh'
state.report = {
  scannedAt: Date.now(),
  items: [{
    key: 'old-item', path: 'C:/tmp/other.tmp', name: 'other.tmp', tier: 'safe', kind: 'temp', size: 3,
    mtime: Date.now(), ageDays: 2, uses: 0, refs: 0, failed: false, reasons: ['tmp'], origin: 'fixture',
  }],
  hints: [], unreadable: [], truncated: false,
  tiers: { safe: { count: 1, bytes: 3 }, unsure: { count: 0, bytes: 0 } },
}
const refresh = await get('/plugins/dsh-sweeper/report?refresh=1')
check('a changed rescan answers 200', refresh.status === 200, refresh.status)
check('a changed rescan rotates the report token', !!(refresh.body && typeof refresh.body.token === 'string' && refresh.body.token !== 'before-refresh'), refresh.body && refresh.body.token)
check('a changed rescan keeps the validated model proposals', state.extra.sweep.length === 1 && state.extra.byKey.has(hintKey), { sweep: state.extra.sweep.length, byKey: state.extra.byKey.size })
const extraDelete = await post('/plugins/dsh-sweeper/delete', { token: refresh.body && refresh.body.token, keys: [hintKey], confirmed: true, extra: true })
check('a kept model proposal can still be cleaned after the rescan', extraDelete.status === 200 && !!extraDelete.body && (extraDelete.body.moved || []).includes(hintKey) && (extraDelete.body.refused || []).length === 0, extraDelete)
check('cleaning the kept proposal moves the file it names', !existsSync(hintFile), extraDelete.body)
rmSync(hintDir, { recursive: true, force: true })

// The provider reported usage before the stream failed. A 502 is honest about
// the review failing, but it must also carry the tokens that were already
// spent; the page cannot recover that number on its own.
state.token = 'failed-review-token'
state.report = {
  scannedAt: Date.now(),
  items: [{
    key: 'usage-key', path: 'C:/tmp/usage.tmp', name: 'usage.tmp', tier: 'safe', kind: 'temp', size: 12,
    mtime: Date.now(), ageDays: 2, uses: 0, refs: 0, failed: false, reasons: ['tmp'], origin: 'fixture',
  }],
  hints: [],
  tiers: { safe: { count: 1, bytes: 12 }, unsure: { count: 0, bytes: 0 } },
}
reviewUsage = { inputTokens: 900, outputTokens: 200, totalTokens: 1100, reasoningTokens: 30 }
reviewEndsInError = true
const usageFailed = await post('/plugins/dsh-sweeper/review', { token: 'failed-review-token', autoDelete: false })
check('a model review that fails after usage still answers 502', usageFailed.status === 502, usageFailed)
check('a failed review 502 carries the tokens already spent', !!(usageFailed.body && usageFailed.body.usage) && usageFailed.body.usage.totalTokens === 1100 && usageFailed.body.usage.inputTokens === 900 && usageFailed.body.usage.outputTokens === 200, usageFailed.body)
check('the review flag is cleared after a usage-bearing 502', state.reviewing === false, state.reviewing)

// The disk reviewer uses the same provider path. If it fails after the host
// already reported usage, the status page must still show what was spent.
state.disk.token = 'disk-usage-token'
state.disk.rows = [{
  key: 'disk-usage-row', path: 'C:/tmp/disk-usage.tmp', size: 12, mtime: Date.now(),
  tier: 'safe', ruleTier: 'safe', note: '', reviewed: false, dir: false,
}]
reviewUsage = { inputTokens: 900, outputTokens: 200, totalTokens: 1100, reasoningTokens: 0 }
reviewEndsInError = true
const diskStarted = await post('/plugins/dsh-sweeper/disk/review', { token: 'disk-usage-token', concurrency: 1 })
check('a disk review starts', diskStarted.status === 202, diskStarted.body)
let diskAfter = null
for (let i = 0; i < 100; i++) {
  const status = await get('/plugins/dsh-sweeper/disk/status')
  if (status.body && status.body.job && status.body.job.state !== 'running') { diskAfter = status.body; break }
  await wait(20)
}
check('a failed disk review still reports the tokens already spent',
  !!diskAfter && diskAfter.job.state === 'done' && diskAfter.job.failed === 1 && !!diskAfter.job.usage &&
  diskAfter.job.usage.totalTokens === 1100 && diskAfter.job.usage.inputTokens === 900 && diskAfter.job.usage.outputTokens === 200,
  diskAfter && diskAfter.job)
check('the disk review summary also keeps the tokens already spent',
  !!diskAfter && !!diskAfter.review && diskAfter.review.state === 'done' && diskAfter.review.failed === 1 &&
  !!diskAfter.review.usage && diskAfter.review.usage.totalTokens === 1100,
  diskAfter && diskAfter.review)
reviewEndsInError = false
rmSync(testHome, { recursive: true, force: true })

if (failures > 0) {
  console.log('routes: ' + failures + ' check(s) failed')
  process.exit(1)
}
console.log('routes OK')
