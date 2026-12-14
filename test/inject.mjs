// Route effects must never be created on a context that is already gone.
//
// On 2026-12-12 the desktop host exited with
//   CordisError: cannot create effect on inactive context
// right after a plugin toggle. `ctx.inject` callbacks can arrive after unload;
// cordis then throws, and inside the desktop host that throw is fatal for every
// plugin. The host's own `installOperationDiagnostics` had the same shape (it
// registers a listener unconditionally after startup), so this file only covers
// what the plugin controls: a stale callback goes quiet instead of raising.

import { safeEffect } from '../lib/index.js'

let failures = 0
const check = (name, ok, detail) => {
  if (ok) { console.log('ok   ' + name); return }
  failures += 1
  console.log('FAIL ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail)))
}

// Still active: the effect is created and its own return value survives.
{
  let created = 0
  let labelled = null
  const inner = {
    fiber: { uid: 7 },
    effect(fn, label) { created += 1; labelled = label; return fn() },
  }
  let ran = 0
  const value = safeEffect(inner, () => { ran += 1; return 'registered' }, 'dsh-sweeper: /x')
  check('active effect runs', created === 1 && ran === 1 && value === 'registered', { created, ran, value })
  check('active effect keeps its label', labelled === 'dsh-sweeper: /x', labelled)
}

// Disposed fiber: no effect is attempted at all.
{
  let created = 0
  const inner = {
    fiber: { uid: null },
    effect() { created += 1; throw Object.assign(new Error('boom'), { code: 'INACTIVE_EFFECT' }) },
  }
  let ran = 0
  const value = safeEffect(inner, () => { ran += 1 }, 'dsh-sweeper: /x')
  check('disposed fiber creates nothing', created === 0 && ran === 0 && value === null, { created, ran, value })
}

// A fiber that reports active but whose effect still refuses: swallowed.
{
  let ran = 0
  const inner = {
    fiber: { uid: 3 },
    effect() { throw Object.assign(new Error('cannot create effect on inactive context'), { code: 'INACTIVE_EFFECT' }) },
  }
  const value = safeEffect(inner, () => { ran += 1 }, 'dsh-sweeper: /x')
  check('INACTIVE_EFFECT is absorbed', value === null && ran === 0, { value, ran })
}

// Same refusal without a code, only the message (cordis has changed shapes before).
{
  const inner = {
    fiber: { uid: 3 },
    effect() { throw new Error('cannot create effect on inactive context') },
  }
  const value = safeEffect(inner, () => 'never', 'dsh-sweeper: /x')
  check('message-only refusal is absorbed', value === null, value)
}

// Anything else is a real bug and must keep travelling.
{
  const inner = {
    fiber: { uid: 3 },
    effect() { throw Object.assign(new Error('port in use'), { code: 'EADDRINUSE' }) },
  }
  let thrown = null
  try { safeEffect(inner, () => 'never', 'dsh-sweeper: /x') } catch (err) { thrown = err }
  check('other errors are rethrown', thrown !== null && thrown.code === 'EADDRINUSE', thrown && thrown.code)
}

// Older hosts may not expose fiber at all; behave as before.
{
  const inner = { effect(fn) { return fn() } }
  const value = safeEffect(inner, () => 'ok', 'dsh-sweeper: /x')
  check('missing fiber still registers', value === 'ok', value)
}

if (failures) {
  console.log(failures + ' failed')
  process.exitCode = 1
} else {
  console.log('all inject checks passed')
}
