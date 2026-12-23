// A failed tool loop may still have spent tokens before it fell back to the
// single-prompt path.  The bill shown on the page must include both attempts,
// and a failed final attempt must not erase what was already spent.
//
// Drives the real route handlers in memory with a scripted LLM. No network,
// no user files.

import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

if (typeof globalThis.AbortController !== 'function') {
  globalThis.AbortController = class {
    constructor() {
      const listeners = new Set()
      this.signal = {
        aborted: false,
        addEventListener(type, fn) { if (type === 'abort') listeners.add(fn) },
        removeEventListener(type, fn) { if (type === 'abort') listeners.delete(fn) },
      }
      this._listeners = listeners
    }
    abort() {
      if (this.signal.aborted) return
      this.signal.aborted = true
      for (const fn of [...this._listeners]) {
        try { fn() } catch {}
      }
    }
  }
}

let failures = 0
const check = (name, ok, detail) => {
  if (ok) { console.log('ok   ' + name); return }
  failures += 1
  console.log('FAIL ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail)))
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const testHome = mkdtempSync(join(tmpdir(), 'dsh-sweeper-usage-'))
const workDir = mkdtempSync(join(tmpdir(), 'dsh-sweeper-usage-work-'))
process.env.DSH_HOME = testHome
const { apply } = await import('../lib/index.js')
const { normKey } = await import('../lib/paths.js')

const artifact = join(workDir, 'leftover.tmp')
writeFileSync(artifact, 'x')
const key = normKey(artifact)
const old = Date.now() - 30 * 24 * 3600 * 1000

const routes = new Map()
const web = { register(def) { routes.set(def.path, def.handler); return () => routes.delete(def.path) } }
const events = [
  { type: 'session', id: 'session-usage', createdAt: old, cwd: workDir },
  { type: 'user/message', time: old, text: 'make an old temp file' },
  { type: 'tool/call', time: old, data: { name: 'write', callId: 'c1', arguments: JSON.stringify({ file_path: artifact }) } },
]
const persistence = {
  list: async () => [{ header: { id: 'session-usage' } }],
  open: async () => ({
    read: async (off) => off ? { events: [] } : { events },
    close: async () => {},
  }),
}

const chunkUsage = (input, output) => ({ type: 'usage', usage: { inputTokens: input, outputTokens: output, totalTokens: input + output, reasoningTokens: 0 } })
let script = []
let hangReady = null
const llm = {
  async prepareCall() {
    const turn = script.shift()
    if (!turn) throw new Error('unexpected extra model call')
    return {
      config: {},
      async *stream(options) {
        if (turn.usage) yield chunkUsage(turn.usage[0], turn.usage[1])
        if (turn.hang) {
          if (hangReady) { const ready = hangReady; hangReady = null; ready() }
          await new Promise((resolve, reject) => {
            const signal = options && options.signal
            if (!signal) { reject(new Error('the test stream was started without a signal')); return }
            if (signal.aborted) { reject(new Error('aborted')); return }
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
          })
        }
        if (turn.fail) throw new Error(turn.fail)
        if (turn.tool) yield { type: 'block-end', block: { type: 'tool-call', id: turn.id || 'call-x', name: 'list_dir', arguments: JSON.stringify({ path: turn.tool }) } }
        if (turn.text) yield { type: 'text-delta', text: turn.text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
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
    if (name === 'llm') return llm
    return undefined
  },
}

apply(ctx, { cacheSeconds: 600 })
const state = ctx.__sweeperState
state.token = 'T'
state.report = {
  items: [{ key, path: artifact, tier: 'safe', kind: 'written', size: 1, mtime: Date.now() }],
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
const settle = async () => {
  for (let i = 0; i < 500; i++) {
    const st = await get('/plugins/dsh-sweeper/deep/status')
    if (st.body && st.body.job && st.body.job.state !== 'running') return st.body.job
    await wait(10)
  }
  return null
}

try {
  const plan = await get('/plugins/dsh-sweeper/deep/plan?refresh=1')
  check('the plan offers the old session', plan.status === 200 && plan.body && plan.body.sessions.length === 1, plan.body)

  // The tool loop spends 300 + 30, then the connection drops. The single-prompt
  // fallback spends 50 + 10. Both belong on the same bill.
  script = [
    { usage: [300, 30], fail: 'the connection dropped' },
    { usage: [50, 10], text: 'S i1 | old artifact' },
  ]
  const started = await post('/plugins/dsh-sweeper/deep/start', { token: 'T', consent: true, maxSessions: 1, concurrency: 1 })
  check('the pass starts with the tool loop enabled', started.status === 202 && !!started.body.jobId, started.body)
  const first = await settle()
  check('the fallback still finishes the conversation', !!first && first.sessions[0].status === 'done', first && first.sessions[0])
  check('the fallback bill includes the failed tool-loop call', !!first && first.sessions[0].usage && first.sessions[0].usage.inputTokens === 350 && first.sessions[0].usage.outputTokens === 40, first && first.sessions[0].usage)
  check('the pass total is the combined bill, not just the fallback', !!first && first.totals.tokens.input === 350 && first.totals.tokens.output === 40, first && first.totals.tokens)

  // Both attempts fail after reporting usage. The row is failed, but the cost
  // was still incurred and must stay visible in the pass total.
  script = [
    { usage: [100, 20], fail: 'the connection dropped again' },
    { usage: [40, 5], fail: 'the single prompt failed too' },
  ]
  const again = await post('/plugins/dsh-sweeper/deep/start', { token: 'T', consent: true, maxSessions: 1, concurrency: 1 })
  check('a second pass can start after the first settles', again.status === 202 && !!again.body.jobId, again.body)
  const second = await settle()
  check('both failed attempts leave the conversation failed', !!second && second.totals.failed === 1 && second.sessions[0].status === 'failed', second && second.sessions[0])
  check('a failed conversation keeps the tokens it spent', !!second && second.sessions[0].usage && second.sessions[0].usage.inputTokens === 140 && second.sessions[0].usage.outputTokens === 25, second && second.sessions[0].usage)
  check('the pass total includes tokens from a failed conversation', !!second && second.totals.tokens.input === 140 && second.totals.tokens.output === 25, second && second.totals.tokens)
  check('a failed conversation keeps the tool turn it used', !!second && second.sessions[0].turns === 1, second && second.sessions[0].turns)

  // The tool loop can spend its whole turn budget without giving an answer.
  // It then falls back to the single prompt. The six tool turns still happened
  // and must be on the same bill as the fallback.
  script = [
    ...Array.from({ length: 6 }, (_, i) => ({ usage: [100, 10], tool: workDir, id: 'c' + i })),
    { usage: [50, 5], text: 'S i1 | old artifact' },
  ]
  const budget = await post('/plugins/dsh-sweeper/deep/start', { token: 'T', consent: true, maxSessions: 1, concurrency: 1 })
  check('a pass whose tool loop runs out of turns can start', budget.status === 202 && !!budget.body.jobId, budget.body)
  const third = await settle()
  check('the answer still finishes through the fallback after the turn cap', !!third && third.sessions[0].status === 'done', third && third.sessions[0])
  check('the fallback bill includes all six tool-loop turns', !!third && third.sessions[0].usage && third.sessions[0].usage.inputTokens === 650 && third.sessions[0].usage.outputTokens === 65, third && third.sessions[0].usage)
  check('the answer records the tool turns it actually used', !!third && third.sessions[0].calls === 6 && third.sessions[0].turns === 6, third && third.sessions[0])
  check('the pass total includes the budget-exhausted turns', !!third && third.totals.tokens.input === 650 && third.totals.tokens.output === 65, third && third.totals.tokens)

  // If the fallback also fails, the six turns already spent must still show
  // on the failed row (not just on the success path).
  script = [
    ...Array.from({ length: 6 }, (_, i) => ({ usage: [100, 10], tool: workDir, id: 'd' + i })),
    { usage: [50, 5], fail: 'the single prompt failed after the turn cap' },
  ]
  const failedBudget = await post('/plugins/dsh-sweeper/deep/start', { token: 'T', consent: true, maxSessions: 1, concurrency: 1 })
  check('a pass whose turn cap is followed by a failed fallback can start', failedBudget.status === 202 && !!failedBudget.body.jobId, failedBudget.body)
  const fourth = await settle()
  check('the row fails but keeps the whole bill after a failed fallback', !!fourth && fourth.sessions[0].status === 'failed' && fourth.sessions[0].usage && fourth.sessions[0].usage.inputTokens === 650 && fourth.sessions[0].usage.outputTokens === 65, fourth && fourth.sessions[0])
  check('the failed row records the six tool turns it used', !!fourth && fourth.sessions[0].turns === 6 && fourth.sessions[0].calls === 6, fourth && fourth.sessions[0])
  check('the pass total keeps the budget-exhausted turns after failure', !!fourth && fourth.totals.tokens.input === 650 && fourth.totals.tokens.output === 65, fourth && fourth.totals.tokens)

  // Pressing 停止 after the host has already reported usage does not make that
  // spend disappear. The conversation is cancelled, but its real bill (and the
  // turn it was in) must still be on the row and in the pass total.
  let ready = null
  const reached = new Promise((resolve) => { ready = resolve })
  hangReady = ready
  script = [{ usage: [123, 45], hang: true }]
  const toCancel = await post('/plugins/dsh-sweeper/deep/start', { token: 'T', consent: true, maxSessions: 1, concurrency: 1 })
  check('a pass that will be cancelled can start', toCancel.status === 202 && !!toCancel.body.jobId, toCancel.body)
  await reached
  const cancelled = await post('/plugins/dsh-sweeper/deep/cancel', { jobId: toCancel.body.jobId })
  check('a running pass can be cancelled', cancelled.status === 200 && cancelled.body.cancelled === true, cancelled.body)
  const fifth = await settle()
  check('a cancelled conversation is marked cancelled', !!fifth && fifth.state === 'cancelled' && fifth.sessions[0].status === 'cancelled', fifth && fifth.sessions[0])
  check('a cancelled conversation keeps the tokens it already used', !!fifth && fifth.sessions[0].usage && fifth.sessions[0].usage.inputTokens === 123 && fifth.sessions[0].usage.outputTokens === 45, fifth && fifth.sessions[0].usage)
  check('the pass total includes the cancelled conversation tokens', !!fifth && fifth.totals.tokens.input === 123 && fifth.totals.tokens.output === 45, fifth && fifth.totals.tokens)
  check('a cancelled conversation keeps the turn it was in', !!fifth && fifth.sessions[0].turns === 1 && fifth.sessions[0].calls === 0, fifth && fifth.sessions[0])
} finally {
  rmSync(testHome, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
}

if (failures > 0) {
  console.log('deep-usage: ' + failures + ' check(s) failed')
  process.exit(1)
}
console.log('deep-usage OK')
