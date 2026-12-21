// Two clicks on "开始深度分析" (or two tabs) must not both start a paid pass.
// The route used to check for a running job, then await planning, and only then
// publish the new job. Two requests could both pass that check, both call the
// model, and only the second job stayed visible/cancellable.
//
// This drives the real route handler in memory with a gated session store and a
// counting llm mock. No network, no real conversation logs, no user files.

import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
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

const testHome = mkdtempSync(join(tmpdir(), 'dsh-sweeper-deep-race-'))
process.env.DSH_HOME = testHome
const { apply } = await import('../lib/index.js')

const routes = new Map()
const web = { register(def) { routes.set(def.path, def.handler); return () => routes.delete(def.path) } }
const old = Date.now() - 30 * 24 * 3600 * 1000
const llmCalls = []
let openCalls = 0
let releaseOpens
const openGate = new Promise((resolve) => { releaseOpens = resolve })

const persistence = {
  list: async () => [{ header: { id: 'session-a' } }, { header: { id: 'session-b' } }],
  open: async (id) => {
    openCalls += 1
    await openGate
    return {
      read: async (off) => off ? { events: [] } : { events: [
        { type: 'session', id, createdAt: old, cwd: process.cwd() },
        { type: 'user/message', time: old, text: 'please clean old temp files' },
        { type: 'tool/call', time: old, data: {
          name: 'write', callId: 'c1',
          arguments: JSON.stringify({ file_path: join(process.cwd(), 'tmp-fixture-' + id + '.tmp') }),
        } },
      ] },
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
        return { config: {}, async *stream() {
          llmCalls.push(Date.now())
          yield { type: 'text-delta', text: 'K i1\n' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        } }
      },
    }
    return undefined
  },
}

apply(ctx, { cacheSeconds: 0 })
const state = ctx.__sweeperState
state.token = 'T'
state.report = {
  items: [], hints: [], tiers: { safe: { count: 0, bytes: 0 }, unsure: { count: 0, bytes: 0 } }, scannedAt: Date.now(),
}

function post(path, body) {
  return new Promise((resolve, reject) => {
    const handler = routes.get(path)
    const req = new EventEmitter()
    req.method = 'POST'; req.url = path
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
    const payload = Buffer.from(JSON.stringify(body))
    process.nextTick(() => { req.emit('data', payload); req.emit('end') })
  })
}

function get(path) {
  return new Promise((resolve, reject) => {
    const handler = routes.get(path.split('?')[0])
    const req = new EventEmitter()
    req.method = 'GET'; req.url = path; req.headers = { host: '127.0.0.1:58030' }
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
    process.nextTick(() => req.emit('end'))
  })
}

try {
  const body = { token: 'T', consent: true, refresh: true, maxSessions: 1, concurrency: 1, agent: false }
  const first = post('/plugins/dsh-sweeper/deep/start', body)
  const second = post('/plugins/dsh-sweeper/deep/start', body)

  // Let the second request try to enter while the first is held inside planning.
  for (let i = 0; i < 200 && openCalls === 0; i++) await wait(5)
  await wait(25)
  check('the first start reached the asynchronous plan', openCalls === 1, openCalls)
  check('a second start did not enter the plan while the first is planning', openCalls === 1, openCalls)
  releaseOpens()

  const responses = await Promise.all([first, second])
  const accepted = responses.filter((r) => r.status === 202)
  const rejected = responses.filter((r) => r.status === 409)
  check('only one concurrent deep start is accepted', accepted.length === 1, responses.map((r) => ({ status: r.status, body: r.body })))
  check('the other concurrent start gets a conflict', rejected.length === 1, responses.map((r) => r.status))
  check('the accepted start still returns one job id', accepted.length === 1 && !!accepted[0].body.jobId, accepted[0] && accepted[0].body)

  // The accepted job runs asynchronously; let it finish before checking the
  // model was called once (the bug used to leave a second hidden job calling
  // the model after the first response).
  let status
  for (let i = 0; i < 200; i++) {
    status = await get('/plugins/dsh-sweeper/deep/status')
    if (status.body && status.body.job && status.body.job.state !== 'running') break
    await wait(10)
  }
  check('the accepted pass finished', !!(status.body && status.body.job && status.body.job.state === 'done'), status && status.body)
  check('only one paid model call was made', llmCalls.length === 1, llmCalls.length)
} finally {
  rmSync(testHome, { recursive: true, force: true })
}

if (failures > 0) {
  console.log('deep-race: ' + failures + ' check(s) failed')
  process.exit(1)
}
console.log('deep-race OK')
