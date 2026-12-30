// Node 14 (the version DSH bundles) has no AbortController; the host does.
if (typeof globalThis.AbortController !== 'function') {
  globalThis.AbortController = class {
    constructor() {
      this.signal = { aborted: false, addEventListener() {}, removeEventListener() {} }
    }
    abort() {
      this.signal.aborted = true
    }
  }
}

// The review pass has two sections and two caps. A clean workspace can have
// zero candidates and still have files the scan never saw, and both lists can
// be longer than what the model is allowed to read. This checks that the model
// still runs in the first case, and that the second case is reported instead of
// quietly shrinking the answer.
import { review } from '../lib/review.js'

let failures = 0
function ok(cond, name, extra) {
  if (cond) {
    console.log('  ✓ ' + name)
  } else {
    failures += 1
    console.log('  ✗ ' + name + (extra === undefined ? '' : ' [' + JSON.stringify(extra) + ']'))
  }
}

function fakeCtx(answer, calls) {
  const llm = {
    prepareCall: async () => {
      calls.n += 1
      calls.last = true
      return {
        config: { provider: 'test', model: 'test-model' },
        stream: async function* (opts) {
          calls.lastOpts = opts
          // The host bills per call; the review must report what it was charged.
          yield { type: 'usage', usage: { inputTokens: 4000, outputTokens: 120, totalTokens: 4120 } }
          yield { type: 'text-delta', text: answer }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
  return {
    get(name) {
      if (name === 'llm') return llm
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'test-model' }) }
      return null
    },
  }
}

const hint = (i) => ({ key: 'D:\\tmp\\old-' + i + '.bin', path: 'D:\\tmp\\old-' + i + '.bin', size: 1024 * (i + 1), ageDays: 40 + i })

// The hint walk stops at 160 files on disk. When it does, the model must be
// told there is more, not handed a list that looks complete.
{
  const calls = { n: 0 }
  const hints = [hint(1), hint(2), hint(3)]
  const out = await review(fakeCtx('S x1 | junk', calls), { items: [], hints, hintsTruncated: true })
  ok(out.hintsCapped === true, 'a truncated hint walk is reported', out.hintsCapped)
  ok(out.usage.inputTokens === 4000 && out.usage.outputTokens === 120, 'a single review reports the tokens it was billed', out.usage)
  const prompt = JSON.stringify(calls.lastOpts || {})
  ok(/还有更多没有列出来/.test(prompt), 'the model is told the hint list is incomplete', prompt.slice(0, 120))

  const complete = await review(fakeCtx('S x1 | junk', { n: 0 }), { items: [], hints })
  ok(complete.hintsCapped === false, 'a complete hint walk is not flagged')
}

// 1. Nothing to review at all: the model must not be called.
{
  const calls = { n: 0 }
  const out = await review(fakeCtx('S x1 | never sent', calls), { items: [], hints: [] })
  ok(calls.n === 0, 'an empty report does not call the model', calls.n)
  ok(out.reviewed === 0 && out.hintsTotal === 0, 'an empty report reports zero work', out)
}

// 2. Zero candidates but hints exist: the model still gets the B section.
{
  const calls = { n: 0 }
  const out = await review(fakeCtx('A x1 | 旧构建产物\nS x2 | 可能还要用', calls), {
    items: [],
    hints: [hint(0), hint(1)],
  })
  ok(calls.n === 1, 'a hints-only report still calls the model', calls.n)
  ok(out.reviewed === 0, 'a hints-only report reviewed no candidates', out.reviewed)
  ok((out.proposals.sweep || []).length === 1, 'the sweep proposal survives translation', out.proposals)
  ok((out.proposals.optional || []).length === 1, 'the optional proposal survives translation', out.proposals)
  ok(out.hints === 2 && out.hintsTotal === 2 && out.hintsSkipped === 0, 'nothing was dropped', out)
}

// 3. Both caps: candidates and hints are truncated, and the count says so.
{
  const calls = { n: 0 }
  const items = Array.from({ length: 120 }, (_, i) => ({
    key: 'D:\\w\\junk-' + i + '.tmp',
    path: 'D:\\w\\junk-' + i + '.tmp',
    tier: 'safe',
    kind: 'scratch',
    size: 100 + i,
    ageDays: 30,
    uses: 0,
    failed: false,
  }))
  const hints = Array.from({ length: 100 }, (_, i) => hint(i))
  const out = await review(fakeCtx('S i1 | 临时文件', calls), { items, hints })
  ok(out.reviewed === 100, 'candidates are capped at the send limit', out.reviewed)
  ok(out.skipped === 20, 'the unread candidates are counted', out.skipped)
  ok(out.hints === 80, 'hints are capped at the send limit', out.hints)
  ok(out.hintsTotal === 100 && out.hintsSkipped === 20, 'the unread hints are counted', {
    total: out.hintsTotal,
    skipped: out.hintsSkipped,
  })
}

// A reasoning-heavy model can spend the whole output budget thinking and answer
// with nothing. That used to surface as "model returned an empty answer", which
// looks like a broken plugin; the pass should retry once with a bigger ceiling
// and, if that also comes back empty, say what actually happened.
const budgetCtx = (answerSecond) => {
  let attempts = 0
  const ctx = {
    get(name) {
      if (name === 'llm') {
        return {
          prepareCall: async () => {
            attempts += 1
            const first = attempts === 1
            return {
              config: { provider: 'test', model: 'test-model' },
              stream: async function* () {
                // Both attempts are billed, so the retry must add up, not replace.
                yield { type: 'usage', usage: { inputTokens: 4000, outputTokens: 60, totalTokens: 4060 } }
                if (first || !answerSecond) {
                  yield { type: 'reasoning-delta', text: 'thinking…' }
                  yield { type: 'finish', reason: { kind: 'max-tokens' } }
                  return
                }
                yield { type: 'text-delta', text: 'K i1' }
                yield { type: 'finish', reason: { kind: 'stop' } }
              },
            }
          },
        }
      }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'test-model' }) }
      return null
    },
  }
  return { ctx, attempts: () => attempts }
}

{
  const run = budgetCtx(true)
  const item = { key: 'D:\\tmp\\a.bin', path: 'D:\\tmp\\a.bin', size: 10, tier: 'unsure', ageDays: 40, uses: 0, failed: false }
  const out = await review(run.ctx, { items: [item], hints: [] })
  ok(run.attempts() === 2, 'a budget-starved answer is retried once', run.attempts())
  ok(out.verdict.keep.length === 1, 'the retried answer is used', out.verdict)
  ok(out.attempts === 2, 'the result says it took two calls', out.attempts)
  ok(out.usage.inputTokens === 8000 && out.usage.outputTokens === 120, 'usage from both attempts is summed, not replaced', out.usage)
}

{
  const run = budgetCtx(false)
  const item = { key: 'D:\\tmp\\b.bin', path: 'D:\\tmp\\b.bin', size: 10, tier: 'unsure', ageDays: 40, uses: 0, failed: false }
  let err = null
  try { await review(run.ctx, { items: [item], hints: [] }) } catch (e) { err = e }
  ok(!!err && /output budget/i.test(err.message), 'a hopeless budget failure says why', err && err.message)
}

// A failed review is still a billed review when the provider has already
// reported usage (a dropped stream, or an answer the parser cannot read).
// The error has to carry the usage so the host can tell the user what it cost.
const failCtx = (streams) => {
  let attempts = 0
  return {
    get(name) {
      if (name === 'llm') {
        return {
          prepareCall: async () => {
            const chunks = streams[Math.min(attempts, streams.length - 1)]
            attempts += 1
            return {
              config: { provider: 'test', model: 'test-model' },
              stream: async function* () { for (const chunk of chunks) yield chunk },
            }
          },
        }
      }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'test-model' }) }
      return null
    },
  }
}

{
  const item = { key: 'D:\\tmp\\failed-usage.bin', path: 'D:\\tmp\\failed-usage.bin', size: 10, tier: 'unsure', ageDays: 40, uses: 0, failed: false }
  const ctx = failCtx([[
    { type: 'usage', usage: { inputTokens: 4000, outputTokens: 50, totalTokens: 4050 } },
    { type: 'text-delta', text: 'D i1 | 删除' },
    { type: 'finish', reason: { kind: 'error', failure: { message: 'connection dropped' } } },
  ]])
  let err = null
  try { await review(ctx, { items: [item], hints: [] }) } catch (e) { err = e }
  ok(!!err && /connection dropped|model call failed/i.test(err.message), 'a stream failure still reports its error', err && err.message)
  ok(!!err && !!err.usage && err.usage.totalTokens === 4050, 'a stream that fails after reporting usage keeps the bill on the error', err && err.usage)
  ok(!!err && !!err.usage && err.usage.inputTokens === 4000 && err.usage.outputTokens === 50, 'the failed stream keeps input and output token counts', err && err.usage)
}

{
  const item = { key: 'D:\\tmp\\failed-parse.bin', path: 'D:\\tmp\\failed-parse.bin', size: 10, tier: 'unsure', ageDays: 40, uses: 0, failed: false }
  const ctx = failCtx([[
    { type: 'usage', usage: { inputTokens: 700, outputTokens: 70, totalTokens: 770 } },
    { type: 'text-delta', text: 'this is not a verdict' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]])
  let err = null
  try { await review(ctx, { items: [item], hints: [] }) } catch (e) { err = e }
  ok(!!err && !!err.usage && err.usage.totalTokens === 770, 'an unreadable answer keeps its bill on the error', err && err.usage)
}

{
  const item = { key: 'D:\\tmp\\failed-retry.bin', path: 'D:\\tmp\\failed-retry.bin', size: 10, tier: 'unsure', ageDays: 40, uses: 0, failed: false }
  const ctx = failCtx([
    [
      { type: 'usage', usage: { inputTokens: 4000, outputTokens: 60, totalTokens: 4060 } },
      { type: 'finish', reason: { kind: 'max-tokens' } },
    ],
    [
      { type: 'usage', usage: { inputTokens: 900, outputTokens: 90, totalTokens: 990 } },
      { type: 'text-delta', text: 'D i1 | 删除' },
      { type: 'finish', reason: { kind: 'error', failure: { message: 'connection dropped' } } },
    ],
  ])
  let err = null
  try { await review(ctx, { items: [item], hints: [] }) } catch (e) { err = e }
  ok(!!err && !!err.usage && err.usage.inputTokens === 4900 && err.usage.outputTokens === 150, 'a failed retry sums the bill from every attempt', err && err.usage)
  ok(!!err && !!err.usage && err.usage.totalTokens === 5050 && err.attempts === 2, 'the failed review says how many attempts it made', err && { usage: err.usage, attempts: err.attempts })
}

if (failures) {
  console.log('\n' + failures + ' check(s) failed')
  process.exit(1)
}
console.log('\nreview OK')
