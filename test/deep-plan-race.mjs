// A deep plan is computed asynchronously from conversation logs and stat().
// If a cleanup moves a file while that plan is being built, the invalidation
// from noteDiskChanged() must win: the finished plan describes the disk as it
// was before the move and must not be cached as fresh.
//
// This drives the real route handlers in memory with a gated session store and
// a real temporary file moved through /delete. No network, no user files.

import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

if (typeof globalThis.AbortController !== 'function') {
  globalThis.AbortController = class {
    constructor() { this.signal = { aborted: false, addEventListener() {}, removeEventListener() {} } }
    abort() { this.signal.aborted = true }
  }
}

let failures = 0
const check = (name, ok, detail) => {
  if (ok) { console.log('ok   ' + name); return }
  failures += 1
  console.log('FAIL ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail)))
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const testHome = mkdtempSync(join(tmpdir(), 'dsh-sweeper-plan-race-'))
const workDir = mkdtempSync(join(tmpdir(), 'dsh-sweeper-plan-work-'))
process.env.DSH_HOME = testHome
const { apply } = await import('../lib/index.js')
const { normKey } = await import('../lib/paths.js')

const fileA = join(workDir, 'race-a.tmp')
const fileB = join(workDir, 'race-b.tmp')
writeFileSync(fileA, 'a')
writeFileSync(fileB, 'b')
const keyA = normKey(fileA)
let fileForA = fileA
let fileForB = fileB

const routes = new Map()
const web = { register(def) { routes.set(def.path, def.handler); return () => routes.delete(def.path) } }
const old = Date.now() - 30 * 24 * 3600 * 1000
let openCalls = 0
let paidCalls = 0
let releaseB
const gateB = new Promise((resolve) => { releaseB = resolve })
let gateB2 = null
let releaseB2 = null

const eventsFor = (id, file) => [
  { type: 'session', id, createdAt: old, cwd: workDir },
  { type: 'user/message', time: old, text: 'please clean old temp files' },
  { type: 'tool/call', time: old, data: {
    name: 'write', callId: 'c1',
    arguments: JSON.stringify({ file_path: file }),
  } },
]

const persistence = {
  list: async () => [{ header: { id: 'session-a' } }, { header: { id: 'session-b' } }],
  open: async (id) => {
    openCalls += 1
    if (id === 'session-b') {
      await gateB
      if (gateB2) await gateB2
    }
    return {
      read: async (off) => off ? { events: [] } : { events: eventsFor(id, id === 'session-a' ? fileForA : fileForB) },
      close: async () => {},
    }
  },
}

const ctx = {
  fiber: { uid: 1 },
  effect(fn) { return fn() },
  inject(names, cb) { cb(ctx) },
  logger: { warn() {} },
  get(name) {
    if (name === 'webServer') return web
    if (name === 'connection') return undefined
    if (name === 'sessions') return { list: () => [] }
    if (name === 'sessionPersistence') return persistence
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'test-model' }) }
    if (name === 'llm') return {
      async prepareCall() {
        paidCalls += 1
        return { config: {}, async *stream() { yield { type: 'text-delta', text: 'K i1\n' }; yield { type: 'finish', reason: { kind: 'stop' } } } }
      },
    }
    return undefined
  },
}

apply(ctx, { cacheSeconds: 600 })
const state = ctx.__sweeperState
state.token = 'T'
state.report = {
  items: [{ key: keyA, path: fileA, tier: 'safe', kind: 'written', size: 1, mtime: Date.now() }],
  hints: [], tiers: { safe: { count: 1, bytes: 1 }, unsure: { count: 0, bytes: 0 } },
  stats: { candidates: 1, kinds: { written: 1 } }, scannedAt: Date.now(),
}
state.byKey = new Map(state.report.items.map((it) => [it.key, it]))

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const handler = routes.get(path.split('?')[0])
    const req = new EventEmitter()
    req.method = method; req.url = path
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
        try { parsed = JSON.parse(text) } catch {}
        resolve({ status, body: parsed, text })
      },
    }
    Promise.resolve(handler(req, res)).catch(reject)
    if (body === undefined) process.nextTick(() => req.emit('end'))
    else {
      const payload = Buffer.from(JSON.stringify(body))
      process.nextTick(() => { req.emit('data', payload); req.emit('end') })
    }
  })
}
const get = (path) => request('GET', path)
const post = (path, body) => request('POST', path, body)

try {
  const first = get('/plugins/dsh-sweeper/deep/plan?refresh=1')
  for (let i = 0; i < 200 && openCalls < 2; i++) await wait(5)
  check('the plan reached the second session while the first was already read', openCalls === 2, openCalls)

  const del = await post('/plugins/dsh-sweeper/delete', { token: 'T', keys: [keyA], confirmed: true })
  check('the cleanup moved the first session file while planning was in flight', del.status === 200 && (del.body.moved || []).includes(keyA), del.body)

  releaseB()
  const firstPlan = await first
  const a1 = firstPlan.body && firstPlan.body.sessions && firstPlan.body.sessions.find((s) => s.id === 'session-a')
  check('the plan returned after the cleanup does not count the moved file', firstPlan.status === 200 && !!a1 && a1.candidates === 0, a1)

  const second = await get('/plugins/dsh-sweeper/deep/plan')
  check('the rebuilt plan is cached fresh', second.body && second.body.cached === true, second.body && second.body.cached)
  const a2 = second.body && second.body.sessions && second.body.sessions.find((s) => s.id === 'session-a')
  check('the next plan no longer counts the file that was moved', !a2 || a2.candidates === 0, a2)

  // Second scenario: /deep/start must not start a paid pass from a plan that
  // was invalidated while it was being planned.
  const fileC = join(workDir, 'race-c.tmp')
  writeFileSync(fileC, 'c')
  const keyC = normKey(fileC)
  fileForA = fileC
  state.token = 'T'
  state.report = {
    items: [{ key: keyC, path: fileC, tier: 'safe', kind: 'written', size: 1, mtime: Date.now() }],
    hints: [], tiers: { safe: { count: 1, bytes: 1 }, unsure: { count: 0, bytes: 0 } },
    stats: { candidates: 1, kinds: { written: 1 } }, scannedAt: Date.now(),
  }
  state.byKey = new Map(state.report.items.map((it) => [it.key, it]))
  gateB2 = new Promise((resolve) => { releaseB2 = resolve })
  openCalls = 0
  const start = post('/plugins/dsh-sweeper/deep/start', { token: 'T', consent: true, refresh: true, maxSessions: 1, concurrency: 1, agent: false })
  for (let i = 0; i < 200 && openCalls < 2; i++) await wait(5)
  check('the start reached the second session while the first was already read', openCalls === 2, openCalls)
  const delC = await post('/plugins/dsh-sweeper/delete', { token: 'T', keys: [keyC], confirmed: true })
  check('the cleanup moved the file while the start was planning', delC.status === 200 && (delC.body.moved || []).includes(keyC), delC.body)
  releaseB2()
  const started = await start
  check('the start accepted a job after rebuilding the invalidated plan', started.status === 202 && !!started.body.jobId, started.body)
  let st
  for (let i = 0; i < 200; i++) {
    st = await get('/plugins/dsh-sweeper/deep/status')
    if (st.body && st.body.job && st.body.job.state !== 'running') break
    await wait(10)
  }
  const ids = st.body && st.body.job ? st.body.job.sessions.map((s) => s.id) : []
  check('the started pass does not include the session whose file was moved', ids.length === 1 && ids[0] === 'session-b', ids)

  // Third scenario: a plan is computed asynchronously. If another tab rescans
  // while /deep/start is awaiting that plan, the request still carries the old
  // token. It must be rejected after the await, before any model call is paid
  // for or a job replaces the current one.
  const previousJobId = st.body && st.body.job ? st.body.job.id : null
  const fileD = join(workDir, 'race-d.tmp')
  writeFileSync(fileD, 'd')
  const keyD = normKey(fileD)
  fileForA = fileD
  state.token = 'T'
  state.report = {
    items: [{ key: keyD, path: fileD, tier: 'safe', kind: 'written', size: 1, mtime: Date.now() }],
    hints: [], tiers: { safe: { count: 1, bytes: 1 }, unsure: { count: 0, bytes: 0 } },
    stats: { candidates: 1, kinds: { written: 1 } }, scannedAt: Date.now(),
  }
  state.byKey = new Map(state.report.items.map((it) => [it.key, it]))
  gateB2 = new Promise((resolve) => { releaseB2 = resolve })
  openCalls = 0
  paidCalls = 0
  const staleStart = post('/plugins/dsh-sweeper/deep/start', { token: 'T', consent: true, refresh: true, maxSessions: 1, concurrency: 1, agent: false })
  for (let i = 0; i < 200 && openCalls < 2; i++) await wait(5)
  check('the token-race start reached the second session while the first was already read', openCalls === 2, openCalls)
  state.token = 'rotated-token'
  releaseB2()
  const rejected = await staleStart
  const afterRejected = await get('/plugins/dsh-sweeper/deep/status')
  const afterRejectedJob = afterRejected.body && afterRejected.body.job
  check('a token rotated while /deep/start awaited the plan is rejected', rejected.status === 409 && rejected.body && rejected.body.stale === true, rejected.body)
  check('a stale start leaves no running paid job',
    (!afterRejectedJob || (afterRejectedJob.id === previousJobId && afterRejectedJob.state !== 'running')) && paidCalls === 0,
    { job: afterRejectedJob, paidCalls })
} finally {
  rmSync(testHome, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
}

if (failures > 0) {
  console.log('deep-plan-race: ' + failures + ' check(s) failed')
  process.exit(1)
}
console.log('deep-plan-race OK')
