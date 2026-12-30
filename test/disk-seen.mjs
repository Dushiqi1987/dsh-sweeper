// “Look further” keeps the earlier rows and skips the keys already shown.
// That skip list must stay one key per file: it is restored across reloads and
// the page shows its length as “looked at so far”. Appending every merged row
// (including the rows from the first page) doubles the count on every click.
//
// Drives the real /disk/scan handlers in memory against a temp folder with
// more files than one page, so no real user folder or model is involved.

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

const testHome = mkdtempSync(join(tmpdir(), 'dsh-sweeper-disk-seen-'))
const workDir = mkdtempSync(join(tmpdir(), 'dsh-sweeper-disk-seen-work-'))
process.env.DSH_HOME = testHome
const payload = Buffer.alloc(5000, 1)
for (let i = 0; i < 640; i += 1) writeFileSync(join(workDir, 'seen-' + String(i).padStart(4, '0') + '.bin'), payload)

const { apply } = await import('../lib/index.js')

const routes = new Map()
const web = { register(def) { routes.set(def.path, def.handler); return () => routes.delete(def.path) } }
const ctx = {
  fiber: { uid: 1 },
  effect(fn) { return fn() },
  inject(names, cb) { cb(ctx) },
  logger: { warn() {} },
  get(name) {
    if (name === 'webServer') return web
    if (name === 'connection') return undefined
    if (name === 'sessions') return { list: () => [] }
    return undefined
  },
}
apply(ctx, { cacheSeconds: 600 })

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
      const raw = Buffer.from(JSON.stringify(body))
      process.nextTick(() => { req.emit('data', raw); req.emit('end') })
    }
  })
}
const get = (path) => request('GET', path)
const post = (path, body) => request('POST', path, body)

try {
  const first = await post('/plugins/dsh-sweeper/disk/scan', { roots: [workDir] })
  check('the first scan returns a full page', first.status === 200 && first.body && first.body.rows.length === 600,
    first.body && { status: first.status, rows: first.body.rows.length, error: first.body.error })
  check('the first page counts each shown file once', first.body && first.body.seen === first.body.rows.length,
    first.body && { seen: first.body.seen, rows: first.body.rows.length })

  const further = await post('/plugins/dsh-sweeper/disk/scan', { roots: [workDir], more: true })
  check('look further adds the rest of the folder', further.status === 200 && further.body && further.body.rows.length === 640,
    further.body && { status: further.status, rows: further.body.rows.length, error: further.body.error })
  check('the looked-at counter counts files, not page overlaps', further.body && further.body.seen === further.body.rows.length,
    further.body && { seen: further.body.seen, rows: further.body.rows.length })

  const status = await get('/plugins/dsh-sweeper/disk/status')
  check('the status poll reports the same deduplicated counter', status.body && status.body.seen === 640,
    status.body && { seen: status.body.seen, rows: status.body.rows.length })
} finally {
  rmSync(testHome, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
}

if (failures > 0) {
  console.log('disk-seen: ' + failures + ' check(s) failed')
  process.exit(1)
}
console.log('disk-seen OK')
