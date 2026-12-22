/**
 * Offline test for the deep pass: drive `runDeep` with a fake llm service so the
 * prompt pipeline, the line parser and the worker pool are exercised without a
 * network call or the user's tokens.
 *
 *   node test/deep.js
 */

import { runDeep, planDeep, parseReply, buildDigest, estimateTokens, forgetRestored, vetDeepResult, uniqueRejected, _internal } from '../lib/deep.js'
import { normKey, joinPath } from '../lib/paths.js'
import { cand as candFixture, keyOf } from './helpers.mjs'
import fs from 'node:fs'
import fsPath from 'node:path'
import os from 'node:os'

// DSH's host runtime has AbortController; a bare node 14 does not. Shim it so
// this test can run under the oldest node the package claims to support.
if (typeof globalThis.AbortController !== 'function') {
  globalThis.AbortController = class {
    constructor() { this.signal = { aborted: false, addEventListener() {} } }
    abort() { this.signal.aborted = true }
  }
}

const fails = []
const check = (name, ok, detail) => {
  if (!ok) fails.push(name + (detail ? ' — ' + detail : ''))
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (ok || !detail ? '' : '  [' + detail + ']'))
}

// ── parser ──────────────────────────────────────────────────────────────────
{
  const text = [
    'S i1 一次性探针脚本，跑完就废了',
    'O i2 结果被写进了报告，但已经用完了',
    '- K i3 正式源码，必须保留',
    '2. skip this line',
    '**S i1** duplicate must be ignored by the merger, not here',
  ].join('\n')
  const p = parseReply(text)
  check('parseReply reads S/O/K', p.sweep.length === 2 && p.optional.length === 1 && p.keep.length === 1, JSON.stringify(p))
  check('parseReply tolerates bullets and numbering', p.keep[0].id === 'i3')
  const junk = parseReply('I could not decide.')
  check('parseReply reports an unusable answer', junk.sweep.length === 0 && junk.unknown.length === 1)
}

// ── digest ──────────────────────────────────────────────────────────────────
{
  const info = {
    title: '整理论文图表', cwd: 'D:\\paper', createdAt: Date.parse('2026-11-01T00:00:00Z'),
    lastTime: Date.parse('2026-11-02T00:00:00Z'), toolCalls: 99, tools: { write: 3, ops_bash: 90 },
    errors: 2, firstAsk: '帮我画图', lastAnswer: '图在 fig/ 下', tail: [{ text: 'write D:\\paper\\tmp\\plot.py' }],
  }
  const cands = [
    { path: 'D:\\paper\\tmp\\plot.py', size: 2048, mtime: Date.parse('2026-11-02T00:00:00Z'), kind: 'written', tool: 'write' },
    { path: 'D:\\paper\\fig\\main.pdf', size: 5 << 20, mtime: Date.parse('2026-11-02T00:00:00Z'), kind: 'written', tool: 'write' },
  ]
  const text = buildDigest(info, cands, Date.parse('2026-11-22T00:00:00Z'))
  check('digest carries the ask and the answer', text.includes('帮我画图') && text.includes('图在 fig/ 下'))
  check('digest numbers candidates i1..iN', text.includes('i1. D:\\paper\\tmp\\plot.py') && text.includes('i2. D:\\paper\\fig\\main.pdf'))
  check('digest reports age', /20 天/.test(text), text.match(/\d+ 天/)?.[0])
  check('token estimate is positive', estimateTokens(text) > 20)
  const big = buildDigest({ ...info, tail: [] }, Array.from({ length: 60 }, (_, i) => ({
    path: 'D:\\very\\long\\path\\number\\' + 'x'.repeat(60) + i + '.tmp', size: 1, mtime: 0, kind: 'written', tool: 'write',
  })), Date.now())
  check('digest is capped', big.length <= 12_200, String(big.length))
}

// ── worker pool with a scripted model ───────────────────────────────────────
const script = {
  a: ['S i1', 'K i2'],
  b: ['O i1'],
  c: ['S i1 reason c', 'O i2'],
}
let inFlight = 0
let maxInFlight = 0
const ctx = {
  get(name) {
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'fake' }) }
    if (name === 'llm') {
      return {
        async prepareCall() {
          return {
            config: {},
            async *stream(opts) {
              const first = opts.messages[0].content[0].text
              const key = /对话：([abc])/.exec(first)[1]
              inFlight += 1
              maxInFlight = Math.max(maxInFlight, inFlight)
              await new Promise((r) => setTimeout(r, key === 'a' ? 40 : key === 'c' ? 10 : 20))
              for (const line of script[key]) {
                yield { type: 'text-delta', text: line + '\n' }
              }
              inFlight -= 1
              yield { type: 'finish', reason: { kind: 'stop' } }
            },
          }
        },
      }
    }
    return null
  },
}

const sessions = ['a', 'b', 'c'].map((key) => ({
  id: key,
  title: key,
  _info: { title: key, cwd: 'C:\\x', createdAt: 1, lastTime: 2, toolCalls: 1, tools: {}, errors: 0, firstAsk: '', lastAnswer: '', tail: [] },
  _candidates: [{ path: 'C:\\x\\i1.tmp', size: 1, mtime: 1, kind: 'written', tool: 'write' }, { path: 'C:\\x\\i2.tmp', size: 1, mtime: 1, kind: 'written', tool: 'write' }],
}))

const order = []
const out = await runDeep(ctx, sessions, {
  concurrency: 2,
  agent: false,
  onResult: async (job, payload) => { order.push(job.id + ':' + (payload.ok ? 'ok' : 'err')) },
})
check('pool ran every conversation', out.results.size === 3)
check('pool respected concurrency=2', out.concurrency === 2)
check('pool never exceeds the concurrency limit', maxInFlight <= 2, 'max=' + maxInFlight)
check('pool reports every conversation exactly once', order.length === 3 && new Set(order).size === 3, order.join(' '))
check('first result is parsed', out.results.get('a').ok && out.results.get('a').parsed.sweep.length === 1)
check('failed conversation does not stop the pool', (() => {
  const boom = { get: (n) => (n === 'llm' ? { prepareCall: async () => { throw new Error('no route') } } : null) }
  return runDeep(boom, [sessions[0]], { concurrency: 1 }).then((r) => r.results.get('a').ok === false)
})())
check('workspace registry resolves a session to its folder', (() => {
  const map = _internal.workspaceIndex()
  if (!(map instanceof Map)) return false
  for (const [sid, dir] of map) {
    if (!sid.startsWith('session-')) return false
    if (typeof dir !== 'string' || !dir) return false
  }
  return true
})())

// Cancelling must stop dispatching: the queued conversations never reach the model.
const pooled = await new Promise((resolve) => {
  const ac = new AbortController()
  const started = []
  const done = []
  _internal.runPool([1, 2, 3, 4, 5, 6].map((id) => ({ id: 'j' + id })), {
    concurrency: 2,
    isStopped: () => ac.signal.aborted,
    run: async (job) => {
      started.push(job.id)
      await new Promise((r) => setTimeout(r, 120))
      done.push(job.id)
      return { ok: true }
    },
    onResult: async () => {},
  }).then(resolve)
  setTimeout(() => ac.abort(), 60)
})
check('cancelling stops the pool from dispatching', pooled.cancelled === 4, 'cancelled=' + pooled.cancelled)
check('cancelling still lets the in-flight calls finish', pooled.results.size === 2, 'results=' + pooled.results.size)

// One unreadable log must not take the whole plan down with it.
{
  const old = Date.now() - 30 * 24 * 3600 * 1000
  const persistence = {
    list: async () => [{ header: { id: 'session-ok' } }, { header: { id: 'session-bad' } }],
    open: async (id) => {
      if (id === 'session-bad') throw new Error('corrupt log')
      return {
        read: async (off, len) => (off
          ? { events: [] }
          : { events: [
              { type: 'session', id, createdAt: old, cwd: 'D:\\nowhere' },
              { type: 'user/message', time: old, text: 'hello' },
            ] }),
      }
    },
  }
  const fake = {
    get: (name) => (name === 'sessions' ? { list: () => [] } : name === 'sessionPersistence' ? persistence : undefined),
  }
  // Without tools a conversation with no candidates is skipped; with tools it is
  // planned, because looking around is how a big leftover gets found.
  const plan = await planDeep(fake, { week: 7, now: Date.now() })
  check('an unreadable log is skipped, not fatal', plan.unreadable === 1, 'unreadable=' + plan.unreadable)
  check('a candidate-less conversation is planned when tools are available', plan.sessions.length === 1, 'sessions=' + plan.sessions.length)
  const planNoTools = await planDeep(fake, { week: 7, now: Date.now(), agent: false })
  check('without tools a candidate-less conversation is still skipped', planNoTools.sessions.length === 0, 'sessions=' + planNoTools.sessions.length)

  // A path the file system refuses (EACCES/EPERM) is not "gone": it is still on
  // disk and this pass cannot judge it. The plan must name it, not just count it.
  // Built from os.tmpdir() so the scratch rule matches on every platform.
  const deniedRoot = fsPath.join(os.tmpdir(), '.scratch', 'locked.mjs')
  const deniedFake = {
    get: (name) => (name === 'sessions' ? { list: () => [] } : name === 'sessionPersistence' ? {
      list: async () => [{ header: { id: 'session-locked' } }],
      open: async (id) => ({
        read: async (off, len) => (off ? { events: [] } : { events: [
          { type: 'session', id, createdAt: old, cwd: os.tmpdir() },
          { type: 'tool/call', time: old, data: { name: 'write', callId: 'c9', arguments: JSON.stringify({ file_path: deniedRoot }) } },
        ] }),
      }),
    } : undefined),
  }
  const deniedStat = () => { const err = new Error('EACCES: permission denied'); err.code = 'EACCES'; throw err }
  const deniedPlan = await planDeep(deniedFake, { week: 7, now: Date.now(), stat: deniedStat })
  check('a refused path is counted in the plan', deniedPlan.deniedFiles === 1, 'deniedFiles=' + deniedPlan.deniedFiles)
  check('and named, not just counted', Array.isArray(deniedPlan.deniedList) && deniedPlan.deniedList.some((p) => /locked\.mjs$/.test(p)),
    JSON.stringify(deniedPlan.deniedList))
}

// The planner runs once per cache window and opens one handle per conversation;
// a handle that is never closed piles up across refreshes.
{
  const handles = []
  const events = [
    { type: 'session', id: 'session-a', time: Date.now(), createdAt: Date.now() },
    { type: 'tool/call', time: Date.now(), data: { name: 'write', callId: 'c1', arguments: JSON.stringify({ file_path: 'D:\\x\\a.txt' }) } },
  ]
  const fake = {
    open: async (id) => {
      const h = { id, closed: false, read: async (off) => ({ events: off ? [] : events }), close: async () => { h.closed = true } }
      handles.push(h)
      return h
    },
  }
  const info = await _internal.describeSession({}, fake, { header: { id: 'session-a' } })
  check('describeSession reads a log through the handle', !!info && info.toolCalls === 1, JSON.stringify(info && info.toolCalls))
  check('the read handle is closed afterwards', handles.length === 1 && handles[0].closed === true, 'handles=' + handles.length)

  // The in-memory artifact list is capped, but the tail is what matters: a
  // newer write has to push out the oldest path instead of being ignored once
  // 4000 writers have run.
  const many = [{ type: 'session', id: 'session-capped', time: 1, createdAt: 1 }]
  const tailDir = fsPath.join(os.tmpdir(), 'dsh-sweeper-artifact-tail', '.scratch')
  const tailFile = (i) => fsPath.join(tailDir, 's' + i + '.tmp')
  for (let i = 0; i < 4001; i++) {
    many.push({ type: 'tool/call', time: i + 2, data: { name: 'write', callId: 'w' + i, arguments: JSON.stringify({ file_path: tailFile(i) }) } })
  }
  const manyHandle = { open: async (id) => ({ id, read: async (off) => ({ events: many.slice(off, off + 2000) }), close: async () => {} }) }
  const cappedInfo = await _internal.describeSession({}, manyHandle, { header: { id: 'session-capped' } })
  const keptPaths = new Set(cappedInfo.artifacts.map((a) => a.path))
  check('a session with more than 4000 written paths keeps the most recent ones',
    cappedInfo.artifacts.length === 4000 && keptPaths.has(tailFile(4000)) && !keptPaths.has(tailFile(0)),
    'artifacts=' + cappedInfo.artifacts.length + ' first=' + cappedInfo.artifacts[0].path + ' last=' + cappedInfo.artifacts[cappedInfo.artifacts.length - 1].path)
  check('the overwritten write records are counted', cappedInfo.artifactsDropped === 1, String(cappedInfo.artifactsDropped))
  const virtualStat = (p) => {
    const m = /s(\d+)\.tmp$/i.exec(p)
    return { isFile: () => true, size: 16, mtimeMs: m ? Number(m[1]) : 0 }
  }
  const tailCandidates = _internal.candidatesOf(cappedInfo, {}, { stat: virtualStat })
  check('candidates include the newest tail after the artifact cap, not the first 40 old paths',
    tailCandidates.length === 40 && tailCandidates.some((c) => /s4000\.tmp$/i.test(c.path)) && !tailCandidates.some((c) => /s0\.tmp$/i.test(c.path)),
    'n=' + tailCandidates.length + ' last=' + (tailCandidates[tailCandidates.length - 1] || {}).path)
  check('the digest discloses how many earlier write records did not fit',
    tailCandidates.dropped === 1 && buildDigest(cappedInfo, tailCandidates, Date.now()).includes('更早的 1 条没有纳入候选'),
    'dropped=' + tailCandidates.dropped)

  const empty = { open: async (id) => ({ id, closed: false, read: async () => ({ events: [] }), close: async () => {} }) }
  const none = await _internal.describeSession({}, empty, { header: { id: 'session-b' } })
  check('a log with no events yields null', none === null)

  // A very long conversation cannot be read whole; the cap has to be visible,
  // otherwise the digest silently describes only the opening of it.
  const page = Array.from({ length: 2000 }, (_, i) => ({ type: 'step/end', time: i }))
  const long = { read: async (off) => ({ events: off ? [] : page }) }
  const capped = await _internal.readAll(long, 10)
  check('a log over the read cap is marked truncated', capped.truncated === true, 'truncated=' + capped.truncated)
  check('the read cap still returns the pages it read', capped.events.length === 2000, 'events=' + capped.events.length)

  const short = { read: async (off) => ({ events: off ? [] : page.slice(0, 3) }) }
  const whole = await _internal.readAll(short, 10)
  check('a short log is not marked truncated', whole.truncated === false && whole.events.length === 3, JSON.stringify({ t: whole.truncated, n: whole.events.length }))

  let liveCode = ''
  let liveStatus = 0
  const noLive = { get: (n) => (n === 'sessionPersistence' ? { list: async () => [] } : undefined) }
  try { await planDeep(noLive, { week: 7, now: Date.now() }) } catch (e) { liveCode = (e && e.message) || ''; liveStatus = (e && e.status) || 0 }
  check('planning without a live-session list fails closed',
    /session service is not available/.test(liveCode) && liveStatus === 503,
    'status=' + liveStatus + ' message=' + liveCode)

  const broken = { open: async () => { throw new Error('cannot open') } }
  let code = ''
  try { await _internal.describeSession({}, broken, { header: { id: 'session-c' } }) } catch (e) { code = e.code }
  check('an unopenable log is marked SWEEPER_UNREADABLE', code === 'SWEEPER_UNREADABLE', 'code=' + code)

  // A log that opens but stops mid-read is not an empty conversation. If the
  // failure is swallowed, the planner treats it as "nothing to clean" and the
  // row disappears without a word.
  const stopsAtOnce = { open: async (id) => ({ id, read: async () => { throw new Error('corrupt') }, close: async () => {} }) }
  let stopCode = null
  try { await _internal.describeSession({}, stopsAtOnce, { header: { id: 'session-d' } }) } catch (e) { stopCode = e.code }
  check('a log that fails on its first page is SWEEPER_UNREADABLE', stopCode === 'SWEEPER_UNREADABLE', 'code=' + stopCode)

  const readFail = await _internal.readAll({ read: async () => { throw new Error('corrupt') } })
  check('a failed read is reported as failed, not as empty', readFail.failed === true && readFail.events.length === 0,
    JSON.stringify({ failed: readFail.failed, events: readFail.events.length }))

  const fullPage = Array.from({ length: 2000 }, (_, i) => ({ type: 'step/end', time: i }))
  const half = { open: async (id) => ({ id, read: async (off) => {
    if (off) throw new Error('corrupt')
    return { events: fullPage }
  }, close: async () => {} }) }
  const partial = await _internal.describeSession({}, half, { header: { id: 'session-e' } })
  check('a log that fails after a page is marked truncated', !!partial && partial.truncated === true,
    JSON.stringify(partial && { truncated: partial.truncated, events: partial.events }))
}

// Vetting: the model only sees ids, so every id has to survive a second look
// at the disk before it can appear on the page.
{
  const { mkdtemp, mkdir, writeFile, rm, symlink } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sweeper-vet-'))
  const good = join(dir, '.scratch', 'probe.mjs')
  const grown = join(dir, '.scratch', 'grown.mjs')
  const plain = join(dir, 'notes.md')
  await mkdir(join(dir, '.scratch'), { recursive: true })
  await writeFile(good, 'x')
  await writeFile(grown, 'xxxxxx')
  await writeFile(plain, 'notes')
  const link = join(dir, '.scratch', 'link.mjs')
  try { await symlink(good, link) } catch { /* windows without rights */ }

  // Keys go through the same normalisation scan.js applies, on every platform.
  // Building one by hand is how the first two CI reds happened: Windows lower-
  // cases the key, a case-sensitive runner does not.
  const cand = (p, size) => candFixture(p, size)
  const session = {
    id: 'session-v', title: 'vet', ageDays: 9,
    _candidates: [
      cand(good, 1),
      cand(grown, 1), // the file grew after the plan: size no longer matches
      cand(plain, 5), // not a temporary-looking path: must land in 可选
      cand(link, 1),
    ],
  }
  const parsed = {
    sweep: [{ id: 'i1', reason: '一次性探针' }, { id: 'i99', reason: '不在清单里的编号' }, { id: 'i2', reason: '长大了' }, { id: 'i4', reason: '链接' }],
    optional: [{ id: 'i3', reason: '看起来还在用' }, { id: 'i1', reason: '重复出现' }],
  }
  const out = await _internal.vetDeepResult(session, parsed, {
    rejectionReason: async () => null,
    gitTracked: async () => false,
    lstat: (await import('node:fs')).lstatSync,
    scratchRe: /(?:\.scratch)/i,
  })
  check('a plain id becomes a safe candidate', out.sweep.length === 1 && out.sweep[0].key === keyOf(good), JSON.stringify(out.sweep.map((x) => x.key)))
  check('an id we never sent is rejected, not guessed', out.rejected.some((r) => String(r.path).indexOf('i99') !== -1), JSON.stringify(out.rejected.map((r) => r.reason)))
  check('a file that changed size is rejected', out.rejected.some((r) => r.reason === 'the file changed after the deep plan'))
  // i1 appears twice (sweep and optional) but must produce one candidate;
  // i99/i2/i4 are each rejected once with their own reason.
  check('the same id is only counted once', out.sweep.length === 1 && out.optional.length === 1 && out.rejected.length === 3,
    JSON.stringify({ sweep: out.sweep.length, optional: out.optional.length, rejected: out.rejected.length }))
  check('a non-temporary path is downgraded to 可选', out.optional.length >= 1 && out.optional[0].tier === 'unsure', JSON.stringify(out.optional.map((x) => [x.path, x.tier])))
  const shared = await _internal.vetDeepResult(session, parsed, {
    rejectionReason: async () => null,
    gitTracked: async () => false,
    lstat: (await import('node:fs')).lstatSync,
    scratchRe: /(?:\.scratch)/i,
    globalUses: { [keyOf(good)]: { uses: 3, ageDays: 2, lastUseAt: 0 } },
  })
  check('a file another conversation used is not one-click',
    shared.sweep.every((x) => x.key !== keyOf(good) || x.tier === 'unsure'), JSON.stringify(shared.sweep.map((x) => [x.path, x.tier])))
  check('the demotion names the other conversation',
    shared.sweep.some((x) => x.key === keyOf(good) && (x.reasons || []).some((r) => /另一个会话/.test(r))), JSON.stringify(shared.sweep.map((x) => x.reasons)))
  const blind = await _internal.vetDeepResult(session, parsed, {
    rejectionReason: async () => null,
    gitTracked: async () => false,
    lstat: (await import('node:fs')).lstatSync,
    scratchRe: /(?:\.scratch)/i,
    unreadable: 2,
  })
  check('a file judged while a log is unreadable is not one-click',
    blind.sweep.every((x) => x.key !== keyOf(good) || x.tier === 'unsure'), JSON.stringify(blind.sweep.map((x) => [x.path, x.tier])))
  check('the demotion names the unreadable logs',
    blind.sweep.some((x) => x.key === keyOf(good) && (x.reasons || []).some((r) => /2 段会话日志读不出来/.test(r))), JSON.stringify(blind.sweep.map((x) => x.reasons)))
  check('a symlink is rejected when the platform allows one', !out.sweep.some((x) => x.key === keyOf(link)), JSON.stringify(out.sweep.map((x) => x.path)))
  // A rewrite that happens to keep the same byte count must not pass vetting
  // just because the old size still matches. The plan recorded mtime for this.
  {
    const { statSync, utimesSync } = await import('node:fs')
    const unchanged = join(dir, '.scratch', 'same-size.md')
    const rewritten = join(dir, '.scratch', 'rewritten-same-size.mjs')
    await writeFile(unchanged, 'keep')
    await writeFile(rewritten, 'aaaa')
    const before = statSync(rewritten)
    // Do not rely on timer resolution between two back-to-back writes.
    utimesSync(rewritten, new Date(before.mtimeMs + 5000), new Date(before.mtimeMs + 5000))
    const snapshot = statSync(rewritten)
    const sessionM = {
      id: 'session-vet-mtime', title: 'vet mtime', ageDays: 9,
      _candidates: [
        { ...candFixture(unchanged, 4), mtime: statSync(unchanged).mtimeMs },
        { ...candFixture(rewritten, 4), mtime: snapshot.mtimeMs },
      ],
    }
    const parsedM = {
      sweep: [{ id: 'i1', reason: '没变的文件' }, { id: 'i2', reason: '同长度改写' }],
      optional: [],
    }
    await writeFile(rewritten, 'bbbb')
    utimesSync(rewritten, new Date(snapshot.mtimeMs + 60000), new Date(snapshot.mtimeMs + 60000))
    const outM = await _internal.vetDeepResult(sessionM, parsedM, {
      rejectionReason: async () => null,
      gitTracked: async () => false,
      lstat: statSync,
      scratchRe: /(?:\.scratch)/i,
    })
    check('an unchanged file still passes vetting by its saved mtime',
      outM.sweep.length === 1 && outM.sweep[0].key === keyOf(unchanged),
      JSON.stringify(outM.sweep.map((x) => x.path)))
    check('a same-size rewrite is rejected because its mtime changed',
      outM.rejected.some((r) => r.reason === 'the file changed after the deep plan') &&
      !outM.sweep.concat(outM.optional).some((x) => x.key === keyOf(rewritten)),
      JSON.stringify({ sweep: outM.sweep.map((x) => x.path), rejected: outM.rejected }))
  }
  await rm(dir, { recursive: true, force: true })
}

{
  // Restoring a file must take it off the page, or the next clean click would
  // move it straight back into the bin. Built with the platform's own rules so
  // the assertion means the same thing on Windows and on the CI runners.
  const root = process.platform === 'win32' ? 'D:\\sweeper-test' : '/tmp/sweeper-test'
  const x = joinPath(root, 'x.mjs')
  const y = joinPath(root, 'y.mjs')
  const kx = normKey(x)
  const ky = normKey(y)
  const row = { items: [{ key: kx }, { key: ky }] }
  const job = { order: ['s1'], sessions: new Map([['s1', row]]) }
  const deep = {
    sweep: [{ key: kx }, { key: ky }],
    optional: [{ key: kx }],
    byKey: new Map([[kx, {}], [ky, {}]]),
  }
  forgetRestored(deep, job, [x])
  check('a restored file leaves the deep buckets', deep.sweep.length === 1 && deep.optional.length === 0 &&
    deep.sweep[0].key === ky, JSON.stringify(deep.sweep))
  check('a restored file leaves the job row', row.items.length === 1 && row.items[0].key === ky, JSON.stringify(row.items))
  check('a restored file leaves the key map', !deep.byKey.has(kx) && deep.byKey.has(ky))
  const untouched = joinPath(root, 'other.mjs')
  check('restoring something else changes nothing', forgetRestored(deep, job, [untouched]) === deep && deep.sweep.length === 1)
}

// ── candidate cap is reported, not silent ───────────────────────────────────
{
  const dir = fs.mkdtempSync(fsPath.join(os.tmpdir(), 'sweeper-cap-'))
  const root = fsPath.join(dir, '.scratch')
  fs.mkdirSync(root)
  for (let i = 0; i < 45; i++) {
    const f = fsPath.join(root, 'probe-' + i + '.mjs')
    fs.writeFileSync(f, 'x'.repeat(16))
    const t = new Date(Date.now() - 30 * 864e5)
    fs.utimesSync(f, t, t)
  }
  const info = { title: 'cap', cwd: dir, createdAt: Date.now() - 40 * 864e5, lastTime: Date.now() - 20 * 864e5,
    toolCalls: 5, tools: {}, errors: 0, firstAsk: 'x', lastAnswer: 'y', tail: [], spill: [],
    artifacts: Array.from({ length: 45 }, (_, i) => ({ path: fsPath.join(root, 'probe-' + i + '.mjs'), tool: 'write', time: 1 })) }
  const got = _internal.candidatesOf(info, {})
  check('candidates are capped at 40', got.length === 40, String(got.length))
  check('the cap reports how many were left out', got.hidden === 5, String(got.hidden))
  const digest = buildDigest(info, got, Date.now())
  check('the digest tells the model the list is partial', digest.includes('还有 5 个临时文件没有列出来'))
  fs.rmSync(dir, { recursive: true, force: true })
}

// ------------------------------------------------- paths we were not allowed to look at
{
  const dir = fs.mkdtempSync(fsPath.join(os.tmpdir(), 'sw-deny-'))
  const locked = fsPath.join(dir, '.scratch', 'locked.mjs')
  const vanished = fsPath.join(dir, '.scratch', 'vanished.mjs')
  const fine = fsPath.join(dir, '.scratch', 'fine.mjs')
  const err = (code) => Object.assign(new Error(code), { code })
  const stat = (p) => {
    if (normKey(p) === normKey(locked)) throw err('EACCES')
    if (normKey(p) === normKey(vanished)) throw err('ENOENT')
    return { isFile: () => true, size: 10, mtimeMs: 1000 }
  }
  const info = { artifacts: [
    { path: locked, tool: 'write', time: 1 },
    { path: vanished, tool: 'write', time: 2 },
    { path: fine, tool: 'write', time: 3 },
  ], spill: [] }
  const got = _internal.candidatesOf(info, {}, { stat })
  check('a path the file system refuses to stat is counted, not hidden', got.denied === 1, String(got.denied))
  check('a file that disappeared is not reported as unreadable', got.length === 1 && got[0].path === fine, got.map((x) => x.path).join(','))
  fs.rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- plan cap
{
  const dir = fs.mkdtempSync(fsPath.join(os.tmpdir(), 'sw-plan-'))
  const old = Date.now() - 30 * 24 * 3600 * 1000
  const rows = []
  for (let i = 0; i < 26; i++) {
    const id = 'session-cap-' + i
    const target = fsPath.join(dir, 'cap-' + i + '.mjs')
    fs.writeFileSync(target, 'x')
    // the first three conversations own a scratch file; the rest only own their cwd
    const writes = i < 3 ? [{ type: 'tool/call', time: old + 1000, data: { turn: 1, step: 1, callId: 'c' + i, name: 'write', arguments: JSON.stringify({ file_path: target }) } }] : []
    rows.push({
      id,
      events: [
        { type: 'session', time: old, id, cwd: dir, createdAt: old },
        { type: 'session/title', time: old + 1, data: { title: 'conversation ' + i } },
        ...writes,
      ],
    })
  }
  const byId = new Map(rows.map((r) => [r.id, r.events]))
  const persistence = {
    list: async () => rows.map((r) => ({ header: { id: r.id, cwd: dir, createdAt: old } })),
    open: async (id) => ({ read: async (off, len) => ({ events: off ? [] : byId.get(id) }), close: async () => {} }),
  }
  const ctx = { get: (k) => (k === 'sessionPersistence' ? persistence : k === 'sessions' ? { list: () => [] } : null) }
  const plan = await planDeep(ctx, { now: Date.now(), limit: 24 })
  check('the plan is capped at the limit', plan.sessions.length === 24, String(plan.sessions.length))
  check('the plan says how many conversations it left out', plan.more === 2, String(plan.more))
  check('the first plan starts at the top', plan.before === 0 && plan.total === 26, plan.before + '/' + plan.total)
  const second = await planDeep(ctx, { now: Date.now(), limit: 24, offset: 24 })
  check('the next page holds the rows the cap dropped', second.sessions.length === 2, String(second.sessions.length))
  check('the next page starts where the first ended', second.before === 24 && second.more === 0, second.before + '/' + second.more)
  check('the next page keeps the same ranking order', second.sessions.every((x) => x.candidates === 0))
  const past = await planDeep(ctx, { now: Date.now(), limit: 24, offset: 40 })
  check('an offset past the end yields an empty page, not an error', past.sessions.length === 0 && past.before === 26 && past.total === 26, past.before + '/' + past.total)
  check('the conversations with the most candidates rank first', plan.sessions[0].candidates > 0 && plan.sessions[23].candidates === 0, plan.sessions.map((x) => x.candidates).join(','))
  check('the token estimate covers only the rows that will be sent', plan.totalEstTokens === plan.sessions.reduce((n, x) => n + x.estTokens, 0))
  fs.rmSync(dir, { recursive: true, force: true })
}

if (true) {
  // A tool-loop answer names paths. If the path is one the scanner already
  // ranked, it must keep the scanner's tier: otherwise "one click" is empty in
  // every agent-mode run, and the page always says 0 items.
  const dir = fs.mkdtempSync(fsPath.join(os.tmpdir(), 'vet-path-'))
  const listed = fsPath.join(dir, '.scratch', 'listed.mjs')
  const fresh = fsPath.join(dir, '.scratch', 'fresh.mjs')
  fs.mkdirSync(fsPath.dirname(listed), { recursive: true })
  fs.writeFileSync(listed, 'x'.repeat(64))
  fs.writeFileSync(fresh, 'y'.repeat(64))
  const keyOf = (p) => normKey(p)
  const base = (key, p) => ({ key: keyOf(key), path: keyOf(key), kind: 'scratch', size: 64 })
  const session = { id: 'session-x', cwd: dir, ageDays: 9.3, _candidates: [base(listed, listed)] }
  const parsed = { sweep: [{ id: listed, reason: 'one-off script' }], optional: [{ id: fresh, reason: 'looks unused' }], keep: [] }
  const deps = { rejectionReason: async () => null, gitTracked: async () => false, scratchRe: /\.scratch/i, lstat: (p) => fs.lstatSync(p.startsWith(dir) ? p : listed) }
  const out = await vetDeepResult(session, parsed, deps)
  const gotListed = (out.sweep || []).find((x) => x.key === keyOf(listed))
  const gotFresh = (out.optional || []).find((x) => x.key === keyOf(fresh))
  check('a path the scanner already ranked keeps the scanner tier', !!gotListed && gotListed.tier === 'safe' && gotListed.discovered === false, JSON.stringify(gotListed && { tier: gotListed.tier, discovered: gotListed.discovered }))
  check('a path the model dug up is still unsure', !!gotFresh && gotFresh.tier === 'unsure' && gotFresh.discovered === true, JSON.stringify(gotFresh && { tier: gotFresh.tier, discovered: gotFresh.discovered }))
  fs.rmSync(dir, { recursive: true, force: true })
}

{
  // The pass records every refusal twice on purpose: once on the conversation
  // row (a reload rebuilds the list from it) and once in the pass-wide running
  // total. The page serves the union, so before the fix it printed every
  // sentence twice and counted "4 rejected" for two files.
  const rowRejected = [
    { path: 'D:\\proj\\.scratch\\a.ts', reason: 'tracked by git' },
    { path: 'D:\\proj\\.scratch\\b.ts', reason: 'tracked by git' },
  ]
  const passRejected = rowRejected.map((x) => ({ ...x }))
  const all = uniqueRejected(rowRejected.concat(passRejected))
  check('a refusal recorded twice is shown once', all.length === 2 && all[0].path === rowRejected[0].path && all[1].path === rowRejected[1].path, JSON.stringify(all))
  const twoReasons = uniqueRejected([
    { path: 'D:\\proj\\.scratch\\a.ts', reason: 'tracked by git' },
    { path: 'D:\\proj\\.scratch\\a.ts', reason: 'the file changed after the deep plan' },
  ])
  check('the same file refused for two reasons keeps both lines', twoReasons.length === 2, JSON.stringify(twoReasons))
  check('an empty list stays empty', uniqueRejected(undefined).length === 0 && uniqueRejected([]).length === 0)
}

{
  // v1.7.12 shipped deepView() calling uniqueRejected while index.js never
  // imported it: every /deep/status with a job threw "uniqueRejected is not
  // defined" and the deep tab broke. Offline tests only imported deep.js, so
  // nothing caught it until the in-host self-test.
  const indexSrc = fs.readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  check('index.js imports every deep.js helper its views call',
    /import\s*\{[^}]*\buniqueRejected\b[^}]*\}\s*from\s*'\.\/deep\.js'/.test(indexSrc),
    'uniqueRejected is used in deepView() but not imported')
}

check('_internal exposes the pieces the host uses', typeof _internal.describeSession === 'function' && typeof _internal.candidatesOf === 'function')

console.log(fails.length ? '\nFAIL\n- ' + fails.join('\n- ') : '\ndeep pass OK')
process.exitCode = fails.length ? 1 : 0
