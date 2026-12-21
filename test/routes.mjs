// The host's real route layer must keep the structured `stale` flag the page
// keys its self-healing refresh on. The replay server sends it by hand, so a
// missing flag on the real handler was invisible to those checks.

import { EventEmitter } from 'node:events'
import { apply } from '../lib/index.js'

let failures = 0
const check = (name, ok, detail) => {
  if (ok) { console.log('ok   ' + name); return }
  failures += 1
  console.log('FAIL ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail)))
}

const routes = new Map()
let releaseReview = null
const reviewGate = new Promise((resolve) => { releaseReview = resolve })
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
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'test-model' }) }
    if (name === 'llm') {
      return {
        async prepareCall() {
          return {
            config: {},
            stream: async function* () {
              await reviewGate
              yield { type: 'text-delta', text: 'K i1' }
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

if (failures > 0) {
  console.log('routes: ' + failures + ' check(s) failed')
  process.exit(1)
}
console.log('routes OK')
