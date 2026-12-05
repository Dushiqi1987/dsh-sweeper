/**
 * Offline test for the git guard: a file git tracks must never become a delete
 * candidate. A worktree (or a submodule) keeps a `.git` *file* at the root
 * instead of a directory, so a check that only accepted directories reported
 * "not a repository" and let every tracked file through.
 *
 *   node test/scan.mjs
 */

import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { _internal } = await import('../lib/scan.js')
const { collectHints, useLedger } = _internal

const fails = []
const check = (name, ok, detail) => {
  if (ok) { console.log('  ✓ ' + name); return }
  fails.push(name + (detail ? ' [' + detail + ']' : ''))
  console.log('  ✗ ' + name + (detail ? ' [' + detail + ']' : ''))
}

const root = await mkdtemp(join(tmpdir(), 'dsh-sweeper-scan-'))
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, windowsHide: true, stdio: 'ignore' })

try {
  const repo = join(root, 'repo')
  await mkdir(repo)
  await writeFile(join(repo, 'app.js'), 'x')
  git(repo, 'init', '-q')
  git(repo, 'add', 'app.js')
  git(repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'one')

  check('a tracked file reports tracked',
    (await _internal.gitTracked(join(repo, 'app.js'), new Map())) === true)

  await writeFile(join(repo, 'loose.tmp'), 'x')
  check('an untracked file reports untracked',
    (await _internal.gitTracked(join(repo, 'loose.tmp'), new Map())) === false)

  const loose = join(root, 'loose')
  await mkdir(loose)
  await writeFile(join(loose, 'x.tmp'), 'x')
  check('a folder with no repository reports norepo',
    (await _internal.gitTracked(join(loose, 'x.tmp'), new Map())) === 'norepo')

  const tree = join(root, 'tree')
  git(repo, 'worktree', 'add', '-q', tree)
  const inWorktree = await _internal.gitTracked(join(tree, 'app.js'), new Map())
  check('a git worktree keeps the tracked file tracked', inWorktree === true, 'result=' + inWorktree)
  // A relative mention in a log must map to the same suffix key the artefact
  // keys use. The old code folded separators to backslashes and lowercased
  // unconditionally, so on POSIX it never matched and a file used through a
  // relative path was never counted as used.
  const probe = join(repo, 'src', 'deep', 'probe.mjs')
  const want = _internal.last2(_internal.normKey(probe))
  check('a relative mention maps to the artefact suffix key',
    _internal.relKey('src/deep/probe.mjs') === want,
    _internal.relKey('src/deep/probe.mjs') + ' vs ' + want)

  // A log we could not open is a hole in the evidence: a file that looks unused
  // here may have been used by the conversation we failed to read. The page
  // already claimed "fail-closed", so the tier has to follow it.
  {
    const items = [
      { tier: 'safe', reasons: ['临时目录里的脚本/产物'] },
      { tier: 'unsure', reasons: ['临时目录'] },
    ]
    const none = _internal.guardUnreadable(items, 0)
    check('nothing changes when every log could be read', none === 0 && items[0].tier === 'safe' && items[1].tier === 'unsure')
    const moved = _internal.guardUnreadable(items, 2)
    check('a safe item is demoted when a log could not be read', moved === 1 && items[0].tier === 'unsure', items[0])
    check('the demotion says why', /2 .*读不出来/.test(items[0].reasons[items[0].reasons.length - 1]), items[0].reasons)
    check('items already outside the one-click tier are untouched', items[1].tier === 'unsure' && items[1].reasons.length === 1)
  }
  check('mixed separators map to the same key',
    _internal.relKey('src\\deep\\probe.mjs') === want)
  check('a bare file name is not a relative reference',
    _internal.relKey('probe.mjs') === '')
  if (process.platform === 'win32') {
    check('windows folds case so a differently-cased mention still matches',
      _internal.relKey('SRC/Deep/Probe.MJS') === want)
  } else {
    check('posix keeps case so a different path stays a different file',
      _internal.relKey('SRC/Deep/Probe.MJS') !== want)
  }

  // A scan that cannot tell which conversations are running must stop, not
  // assume none are: an empty set lets a live conversation's files through.
  const noService = await _internal.liveSessionIds({ get: () => undefined }).then(() => null, (e) => e)
  check('a missing session service stops the scan', noService && noService.status === 503, String(noService && noService.status))
  check('the refusal says what it could not tell',
    !!(noService && /still running/.test(noService.message)), noService && noService.message)

  const boom = await _internal.liveSessionIds({ get: () => ({ list() { throw new Error('nope') } }) }).then(() => null, (e) => e)
  check('a session service that throws stops the scan', boom && boom.status === 503, String(boom && boom.status))

  const ids = new Set(['session-a'])
  const many = await _internal.liveSessionIds({ get: () => ({ list: () => ['session-a', { id: 'session-b' }, { header: { id: 'session-c' } }, {}] }) })
  check('live ids are read from strings, id fields and headers',
    many.size === 3 && many.has('session-b') && many.has('session-c'), [...many].join(','))
  const asyncOk = await _internal.liveSessionIds({ get: () => ({ list: () => Promise.resolve(ids) }) })
  check('an async list is awaited', asyncOk.has('session-a'))

} finally {
  await rm(root, { recursive: true, force: true })
}

console.log(fails.length ? '\nFAIL\n- ' + fails.join('\n- ') : '\nscan pass OK')
process.exitCode = fails.length ? 1 : 0

// The hint walk stops at 160 files; if it stops silently the review tab says
// "there are 160 files outside the list" as if that were the whole truth.
{
  const dir = await mkdtemp(join(tmpdir(), 'sw-hints-'))
  for (let i = 0; i < 165; i++) {
    const f = join(dir, 'old-' + i + '.bin')
    await writeFile(f, 'x')
    const old = new Date(Date.now() - 40 * 86_400_000)
    await utimes(f, old, old)
  }
  const hints = collectHints([dir], new Map(), Date.now() - 7 * 86_400_000, Date.now())
  check('the hint walk stops at its limit', hints.length === 160, 'len=' + hints.length)
  check('a stopped hint walk says it stopped', hints.truncated === true)

  const small = await mkdtemp(join(tmpdir(), 'sw-hints2-'))
  const one = join(small, 'old.bin')
  await writeFile(one, 'x')
  const old = new Date(Date.now() - 40 * 86_400_000)
  await utimes(one, old, old)
  const few = collectHints([small], new Map(), Date.now() - 7 * 86_400_000, Date.now())
  check('a complete hint walk does not claim truncation', few.length === 1 && few.truncated !== true)
}

// The scan keeps a server-side ledger of every use it saw, so a later deep pass
// can tell whether another conversation still relies on a file this one dropped.
{
  const now = 1_800_000_000_000
  const artifacts = new Map([
    ['d:\\a\\used.mjs', { uses: 3, lastUse: now - 2 * 86_400_000, firstTime: now - 9 * 86_400_000 }],
    ['d:\\a\\fresh.mjs', { firstTime: now - 86_400_000 }],
  ])
  const ledger = useLedger(artifacts, now)
  const hit = ledger['d:\\a\\used.mjs']
  check('the ledger remembers a used file', !!hit && hit.uses === 3, JSON.stringify(hit))
  check('the ledger carries the age of the last use', !!hit && hit.ageDays === 2, JSON.stringify(hit))
  check('an unused file stays out of the ledger', !ledger['d:\\a\\fresh.mjs'], JSON.stringify(Object.keys(ledger)))
}
process.exitCode = fails.length ? 1 : process.exitCode
