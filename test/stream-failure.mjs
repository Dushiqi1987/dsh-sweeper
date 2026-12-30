// The host LLM runtime does not throw when a provider call fails: it ends the
// stream with { type: 'finish', reason: { kind: 'error', failure: {...} } }.
// Every reader in this plugin must treat that as a failed call, not as an
// empty successful answer. This test drives all four readers with the same
// terminal error after a partial answer and checks they throw, keep the token
// bill, and let the disk review count the batch as failed.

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

import { runAgentLoop } from '../lib/agent.js'
import { askConversation } from '../lib/deep.js'
import { review } from '../lib/review.js'
import { askBatch, reviewRows } from '../lib/disk.js'

let failures = 0
function check(name, ok, detail) {
  if (ok) { console.log('  ✓ ' + name); return }
  failures += 1
  console.log('  ✗ ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'))
}

const MODEL = { provider: 'test', model: 'fake-model' }
const FAILURE = { code: 'HTTP_503', message: 'provider returned 503: the model service is temporarily unavailable' }
const usageChunk = (input, output) => ({ type: 'usage', usage: { inputTokens: input, outputTokens: output, totalTokens: input + output, reasoningTokens: 0 } })
const failedFinish = () => ({ type: 'finish', reason: { kind: 'error', failure: FAILURE } })

// The host bills the call before it reports the failure. A partial answer must
// not be accepted as the model's verdict just because it arrived before the
// terminal error chunk.
function ctxWith(makeChunks) {
  const llm = {
    async prepareCall() {
      return { config: {}, stream: async function* () { for (const chunk of makeChunks()) yield chunk } }
    },
  }
  return {
    get(name) {
      if (name === 'llm') return llm
      if (name === 'agentDefaultModel') return { currentSelection: () => MODEL }
      return null
    },
  }
}

async function caught(fn) {
  try { await fn(); return null } catch (err) { return err }
}

{
  const err = await caught(() => runAgentLoop(ctxWith(function* () {
    yield usageChunk(7, 5)
    yield { type: 'block-end', block: { type: 'text', text: 'S i1 | discard this' } }
    yield failedFinish()
  }), { system: 'system', goal: 'goal', route: MODEL, tools: [] }))
  check('the tool loop rejects a terminal error finish even after a partial answer',
    !!err && /provider returned 503/.test(err.message), err ? err.message : 'resolved without an error')
  check('the rejected tool loop keeps the tokens it spent', !!err && !!err.usage && err.usage.totalTokens === 12 && err.turns === 1,
    err ? { usage: err.usage, turns: err.turns } : null)
}

{
  const info = {
    title: 'stream failure fixture', cwd: 'D:\\tmp', createdAt: Date.now() - 1000, lastTime: Date.now(),
    tools: { write: 1 }, toolCalls: 1, errors: 0, tail: [], firstAsk: 'make a file', lastAnswer: '',
    events: 2, truncated: false,
  }
  const candidates = [{ key: 'D:\\tmp\\leftover.tmp', path: 'D:\\tmp\\leftover.tmp', size: 1024, mtime: Date.now(), kind: 'scratch', tool: 'write' }]
  const err = await caught(() => askConversation(ctxWith(function* () {
    yield usageChunk(11, 4)
    yield { type: 'text-delta', text: 'K i1 | partial answer\n' }
    yield failedFinish()
  }), info, candidates, { model: MODEL }))
  check('the single-prompt deep reader rejects a terminal error finish',
    !!err && /provider returned 503/.test(err.message), err ? err.message : 'resolved without an error')
  check('the rejected single-prompt call keeps its token usage', !!err && !!err.usage && err.usage.totalTokens === 15,
    err ? err.usage : null)
}

{
  const report = {
    items: [{ key: 'D:\\tmp\\review.tmp', path: 'D:\\tmp\\review.tmp', size: 2048, tier: 'unsure', ageDays: 40, uses: 0, failed: false }],
    hints: [],
  }
  const err = await caught(() => review(ctxWith(function* () {
    yield usageChunk(4000, 20)
    yield { type: 'text-delta', text: 'K i1 | partial answer' }
    yield failedFinish()
  }), report, { timeoutMs: 5000 }))
  check('model review rejects a terminal error finish instead of using the partial answer',
    !!err && /provider returned 503/.test(err.message), err ? err.message : 'resolved without an error')
  check('the review rejects it on the first call without spending a retry',
    !!err && !/empty answer/i.test(err.message), err ? err.message : null)
}

{
  const rows = [{ key: 'k0', path: 'C:/x/a.tmp', size: 9000, mtime: Date.now() - 86400000, tier: 'safe', ruleTier: 'safe', note: '', reviewed: false }]
  const err = await caught(() => askBatch(ctxWith(function* () {
    yield usageChunk(20, 5)
    yield { type: 'text-delta', text: '#1 S partial note' }
    yield failedFinish()
  }), rows, 0, { model: MODEL }))
  check('the disk batch reader rejects a terminal error finish',
    !!err && /provider returned 503/.test(err.message), err ? err.message : 'resolved without an error')
  check('the rejected disk batch keeps the tokens it spent',
    !!err && !!err.usage && err.usage.totalTokens === 25 && err.usage.inputTokens === 20 && err.usage.outputTokens === 5,
    err ? err.usage : null)

  const out = await reviewRows(ctxWith(function* () {
    yield usageChunk(20, 5)
    yield { type: 'text-delta', text: '#1 S partial note' }
    yield failedFinish()
  }), rows, { concurrency: 1 })
  check('a failed disk-review batch is counted as failed and leaves the row unreviewed',
    out.failed === 1 && out.rows.every((r) => !r.reviewed) && out.errors.some((e) => /provider returned 503/.test(e)),
    { failed: out.failed, reviewed: out.rows.map((r) => r.reviewed), errors: out.errors })
  check('a failed disk-review batch keeps the tokens it spent',
    out.usage.totalTokens === 25 && out.usage.inputTokens === 20 && out.usage.outputTokens === 5, out.usage)
}

if (failures) {
  console.log('\n' + failures + ' check(s) failed')
  process.exit(1)
}
console.log('\nstream-failure OK')
