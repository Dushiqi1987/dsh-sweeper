// Every place that moves a file out of the workspace has to tell the rest of
// the plugin that the disk changed: bump the scan epoch, drop the published
// report and forget the deep-clean plan. Forgetting it leaves the page showing
// rows for files that are already in the bin (this happened twice: the review
// pass, then the proposal pass).
//
// This is a structural check: for each `quarantine(` call in lib/index.js, the
// next few lines must call `noteDiskChanged()`. Same for `restore(` and
// `forgetRestored(`.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, '..', 'lib', 'index.js'), 'utf8').split('\n')
const client = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8').split('\n')

// The plan cache is only the first window. Starting page two used to write it
// unconditionally, so the tab reopened showing page two as page one.
const startAt = source.findIndex((l) => /route\(BASE \+ '\/deep\/start'/.test(l))
const planRouteAt = source.findIndex((l) => /route\(BASE \+ '\/deep\/plan'/.test(l))
const planWrites = []
source.forEach((line, i) => { if (!line.trim().startsWith('//') && /\bdeepPlan = plan\b/.test(line)) planWrites.push(i) })

let failures = 0
function ok(cond, name, extra) {
  if (cond) {
    console.log('  ✓ ' + name)
  } else {
    failures += 1
    console.log('  ✗ ' + name + (extra === undefined ? '' : ' [' + JSON.stringify(extra) + ']'))
  }
}

const WINDOW = 16

function sites(call) {
  const out = []
  source.forEach((line, i) => {
    if (new RegExp('\\b' + call.replace('(', '\\(')).test(line) && !line.trim().startsWith('//')) {
      out.push(i)
    }
  })
  return out
}

// Only look as far as the next move: a later block's bookkeeping must not
// make an earlier, bare move look fine (that is exactly how the review pass
// hid behind the proposal pass in the first version of this check).
function followedBefore(nextMove, index, needle) {
  const stop = nextMove === undefined ? index + WINDOW : Math.min(index + WINDOW, nextMove)
  return source.slice(index, stop).some((line) => line.includes(needle))
}

const moves = sites('quarantine(')
ok(moves.length >= 3, 'the file mover is called from every route that moves files', moves.length)
moves.forEach((at, n) => {
  const next = moves[n + 1]
  ok(followedBefore(next, at, 'noteDiskChanged()'), 'a move at line ' + (at + 1) + ' resets the report and the plan cache')
})

const restores = sites('restore(')
ok(restores.length >= 1, 'the restore route exists', restores.length)
for (const at of restores) {
  ok(followedBefore(undefined, at, 'forgetRestored('), 'a restore at line ' + (at + 1) + ' forgets the restored keys')
}

ok(planWrites.length === 2, 'the plan cache is written in exactly two places', planWrites)
const startWrite = planWrites.find((i) => i > startAt)
ok(startWrite !== undefined && /startOffset === 0/.test(source[startWrite]), 'starting a later page keeps the cached first window', startWrite)
const planWrite = planWrites.find((i) => i > planRouteAt && i < startAt)
ok(planWrite !== undefined && /offset === 0/.test(source[planWrite]), 'the plan route caches only the first window', planWrite)

// Starting a pass must not run an aged or invalidated plan: the page would
// analyse rows it no longer shows.
// A cleanup started from one tab must also clear the model's rows: they name
// the same paths and would otherwise only refuse on the next click.
const delAt = source.findIndex((l) => /BASE \+ '\/delete'/.test(l))
const revAt = source.findIndex((l) => /BASE \+ '\/review'/.test(l))
const delBody = delAt > 0 && revAt > delAt ? source.slice(delAt, revAt).join('\n') : ''
ok(/forgetPaths\(/.test(delBody), 'a manual cleanup forgets the model rows for those paths', delAt)
const reviewEnd = source.findIndex((l) => /BASE \+ '\/deep\/plan'/.test(l))
const revBody = revAt > 0 && reviewEnd > revAt ? source.slice(revAt, reviewEnd).join('\n') : ''
const forgetCalls = (revBody.match(/forgetPaths\(/g) || []).length
ok(forgetCalls >= 2, 'both review auto-cleanups forget their paths', revAt, 'found ' + forgetCalls)

// Findings from the model belong to the disk, not to one report: a rescan that
// changes the list must not clear them while the page still shows them.
const publishAt = source.findIndex((l) => /const publish = \(report\) =>/.test(l))
const runAt = source.findIndex((l) => /const run = async \(force\) =>/.test(l))
const publishBody = publishAt > 0 && runAt > publishAt ? source.slice(publishAt, runAt).join('\n') : ''
ok(!/deepJob = null/.test(publishBody), 'a rescan keeps the model findings it already has', publishAt)

// Purging is a disk change like delete and restore: rows naming those paths
// must be forgotten, and the plan counts recomputed.
const purgeAt = source.findIndex((l) => /BASE \+ '\/purge'/.test(l))
const statusAt = source.findIndex((l) => /BASE \+ '\/status'/.test(l))
const purgeBody = purgeAt > 0 && statusAt > purgeAt ? source.slice(purgeAt, statusAt).join('\n') : ''
ok(/noteDiskChanged\(\)/.test(purgeBody), 'a purge invalidates the report and the deep plan', purgeAt)

// Deleting one batch used to run with no progress at all: the strip stayed at
// "0 / 0" until the files were gone. The single-batch branch has to open a
// 'purge' report and hand the tick to purge(), just like the empty-all branch.
const purgeTickAt = source.findIndex((l) => /gone = await purge\(body\.batchId, \{ onProgress/.test(l))
ok(purgeTickAt > purgeAt && /progress\.tick\(p\)/.test(source[purgeTickAt] || ''), 'a single-batch purge reports the files it removes', purgeTickAt)
ok(purgeTickAt > purgeAt && source.slice(purgeAt, purgeTickAt).some((l) => /progress\.begin\('purge', 0\)/.test(l)), 'a single-batch purge opens a progress report', purgeTickAt)
ok(source.slice(purgeTickAt, purgeTickAt + 5).some((l) => /progress\.end\(\)/.test(l)), 'a single-batch purge closes its progress report', purgeTickAt)

const freshness = source.findIndex((l) => /const planFresh = !!deepPlan && deepPlanAt > 0 && Date\.now\(\) - deepPlanAt < cacheMs/.test(l))
ok(freshness > startAt, 'starting a pass re-plans once the cached plan is stale or invalidated', freshness)

// A finished pass keeps the moment it ended. `ms` used to be recomputed as
// now - startedAt on every poll, so the duration kept growing and the page had
// no way to say when these results were actually made.
const all = source.join('\n')
const after = (at, pattern, n = 4) => source.slice(at, at + n).some((l) => pattern.test(l))
const afterClient = (at, pattern, n = 8) => client.slice(at, at + n).some((l) => pattern.test(l))
const doneAt = source.findIndex((l) => /job\.state = job\.cancelled \? 'cancelled' : 'done'/.test(l))
const failedAt = source.findIndex((l) => /job\.state = 'failed'/.test(l))
ok(doneAt > 0 && after(doneAt, /job\.finishedAt = Date\.now\(\)/), 'a completed pass records job.finishedAt', doneAt)
ok(failedAt > doneAt && after(failedAt, /job\.finishedAt = Date\.now\(\)/), 'a failed pass records job.finishedAt too', failedAt)
ok(
  all.includes('ms: (job.finishedAt || Date.now()) - job.startedAt,'),
  'deepView derives ms from finishedAt instead of now',
  source.findIndex((l) => /finishedAt \|\| Date\.now\(\)/.test(l)),
)

// A pass is planned against one scan. A later rescan changes the list under
// it, so the job remembers which scan it started from and the view exposes the
// current one; the page only speaks up when they differ.
const jobStart = source.findIndex((l) => /baseline: \(state\.report && state\.report\.scannedAt\) \|\| 0,/.test(l))
ok(jobStart > 0, 'a deep pass records the report scan it was planned against', jobStart)
const viewAt = source.findIndex((l) => /baseline: job\.baseline \|\| 0,/.test(l))
ok(
  viewAt > 0 && after(viewAt, /scannedAt: \(state\.report && state\.report\.scannedAt\) \|\| 0,/),
  'deepView exposes both the baseline and the current scan time',
  viewAt,
)
const noticeAt = client.findIndex((l) => /job\.scannedAt > job\.baseline/.test(l))
ok(
  noticeAt > 0 && afterClient(noticeAt, /重新扫描过/),
  'the page only warns about stale results when a rescan actually happened',
  noticeAt,
)

// A disk row whose file was deleted behind our back used to stay on the page:
// the route declared `vanished` and answered `gone: vanished`, but nothing
// ever pushed a key into it. The page only removes rows named by `gone` (or by
// the "not in the current disk list" refusal), so the dead row stayed until a
// full rescan. The host's own selftest (disk-e2e-vanished) proves the
// behaviour; this check keeps the route from silently losing the record again.
const diskDelAt = source.findIndex((l) => /BASE \+ '\/disk\/delete'/.test(l))
const healthAt = source.findIndex((l) => /BASE \+ '\/health'/.test(l))
const diskDelBody = diskDelAt > 0 && healthAt > diskDelAt ? source.slice(diskDelAt, healthAt).join('\n') : ''
ok(/vanished\.push\(key\)/.test(diskDelBody), 'a disk row proved gone is recorded in vanished', diskDelAt)
ok(/forgetGoneRows\(state, vanished\)/.test(diskDelBody), 'the rows proved gone leave the disk list', diskDelAt)
ok(/gone: vanished/.test(diskDelBody), 'the answer names the gone keys the page has to remove', diskDelAt)

// Moving files off the disk page used to run with no progress report at all:
// the strip polled /progress and got whatever finished purge was left there
// (or nothing), so a move of hundreds of files showed "0 / 0" and then went
// silent. The route has to open a 'move' report with the number of picked
// files, hand the tick to quarantine() and close it when the move settles.
// The host selftest (disk-e2e-progress) drives the real route and reads
// /progress while it runs; these checks keep the wiring in place.
const diskQAt = source.findIndex((l) => /await quarantine\(picked, \{ note: 'disk cleanup'/.test(l))
ok(diskQAt > diskDelAt, 'the disk delete route still moves picked files through quarantine', diskQAt)
ok(diskQAt > 0 && /onProgress: \(p\) => progress\.tick\(p\)/.test(source[diskQAt] || ''), 'a disk move reports how many files it has moved so far', diskQAt)
ok(diskQAt > diskDelAt && source.slice(diskDelAt, diskQAt).some((l) => /progress\.begin\('move', picked\.length\)/.test(l)), 'a disk move opens a progress report with the picked count', diskQAt)
ok(diskQAt > 0 && source.slice(diskQAt, diskQAt + 8).some((l) => /progress\.end\(\)/.test(l)), 'a disk move closes its progress report when it settles', diskQAt)

// Moving files from the disk page also moves them out of every other list:
// the same Temp file can be a candidate in the scan report, a model proposal
// or a deep-clean suggestion. Without forgetting the moved paths here those
// tabs kept a row whose file was already in the trash, and the next click
// there could only fail. Only the files that really moved may be forgotten:
// a refused row is still on disk and must stay listed.
ok(/forgetPaths\(result\.movedPaths \|\| \[\]\)/.test(diskDelBody), 'a disk move forgets the moved paths from the report and model rows', diskDelAt)
ok(!/forgetPaths\(picked/.test(diskDelBody), 'a disk move only forgets files that actually moved, not refused ones', diskDelAt)

// A disk move that fails is an error, not a success: the catch used to set
// tone 'bad', which Toast does not know and draws with its success colour.
const diskCatchAt = client.findIndex((l) => /setToast\(\{ tone: 'bad', text: humanError\(err\) \}\)/.test(l))
ok(diskCatchAt < 0, 'no toast asks for a tone the toast does not know', diskCatchAt)
const diskFailAt = client.findIndex((l) => /setToast\(\{ tone: 'danger', text: '移到回收站失败：' \+ humanError\(err\) \}\)/.test(l))
ok(diskFailAt > 0, 'a failed disk move is toasted as a failure in red', diskFailAt)

// A finished deep pass used to stay glued on screen while the plan buttons
// loaded another page behind it: 重新分析 then started on a batch nobody had
// seen. The panel's plan actions have to go through browseDeepPlan, which
// drops a finished pass (never a running job) before loading the page.
const browseAt = client.findIndex((l) => /const browseDeepPlan = useCallback\(/.test(l))
ok(browseAt > 0, 'plan navigation on the deep tab goes through browseDeepPlan', browseAt)
const browseEnd = browseAt > 0 ? client.findIndex((l, i) => i > browseAt && /\}, \[loadDeepPlan\]\)/.test(l)) : -1
const browseBody = browseAt > 0 && browseEnd > browseAt ? client.slice(browseAt, browseEnd + 1) : []
ok(browseBody.some((l) => /setDeepJob\(\(j\) => \(j && j\.state !== 'running' \? null : j\)\)/.test(l)), 'browsing another plan page drops only a finished pass, never a running job', browseAt)
ok(browseBody.some((l) => /loadDeepPlan\(force, offset\)/.test(l)), 'browseDeepPlan still loads the requested plan page', browseAt)
ok(client.some((l) => /onPlan: browseDeepPlan/.test(l)), 'the deep panel plan buttons use browseDeepPlan', browseAt)

// A move that only partly succeeds must not forget the files that stayed on
// disk: a failed item is still a candidate. /delete used to forget every picked
// path, and /review did the same for items whose quarantine had failed — a
// locked file vanished from the report while still sitting in the temp folder.
// Only the paths the quarantine reports as moved may be forgotten.
ok(/forgetPaths\(result\.movedPaths \|\| \[\]\)/.test(delBody), 'a manual cleanup forgets only the paths that actually moved', delAt)
ok(!/forgetPaths\(picked/.test(delBody), 'a manual cleanup keeps the files its batch failed to move', delAt)
ok((revBody.match(/forgetPaths\(result\.movedPaths \|\| \[\]\)/g) || []).length >= 2, 'both review auto-cleanups forget only the paths that actually moved', revAt)
ok(!/forgetPaths\(plan\.auto/.test(revBody), 'a review item that could not be moved stays in the report', revAt)
ok(!/forgetPaths\(state\.extra\.sweep/.test(revBody), 'a model proposal that could not be moved stays in the proposals', revAt)

// The error card retry button sends summaries to the model again, so it must
// obey the same consent checkbox as 开始分析. Un-ticking it has to disable the
// retry, and startDeep must refuse without consent even if a click slips through.
const startDeepAt = client.findIndex((l) => /const startDeep = async \(\) => \{/.test(l))
ok(startDeepAt > 0, 'startDeep is still the one entry point for starting a deep pass', startDeepAt)
ok(client.slice(startDeepAt, startDeepAt + 4).some((l) => /if \(!deepConsent\) return/.test(l)), 'startDeep refuses to send summaries once consent is withdrawn', startDeepAt)
const retryAt = client.findIndex((l) => /label: plan && plan\.sessions\.length \? '重试分析' : '重新估算'/.test(l))
ok(retryAt > 0, 'the error card still offers its retry button', retryAt)
ok(client.slice(retryAt, retryAt + 6).some((l) => /disabled: busy \|\| \(!!plan && plan\.sessions\.length > 0 && !consent\)/.test(l)), 'the error card retry is disabled while consent is withdrawn', retryAt)

// doDelete() used to ask the progress strip for the 'purge' wording, so the
// first paint of a reversible move to the trash said "正在彻底删除… 0 / 0"
// until a /progress answer arrived. The move must open the 'move' strip; the
// permanent-delete callers keep asking for 'purge'.
const doDeleteAt = client.findIndex((l) => /const doDelete = async \(\) => \{/.test(l))
ok(doDeleteAt > 0, 'doDelete is still the one entry point for moving report candidates', doDeleteAt)
const doDeleteHead = client.slice(doDeleteAt, doDeleteAt + 12).join('\n')
ok(/watchProgress\('move'\)/.test(doDeleteHead), 'moving files to the trash opens the move strip, not the purge strip', doDeleteAt)
ok(!/watchProgress\('purge'\)/.test(doDeleteHead), 'the move path never asks the strip for the permanent-delete wording', doDeleteAt)
const doPurgeAllAt = client.findIndex((l) => /const doPurgeAll = async \(\) => \{/.test(l))
ok(doPurgeAllAt > 0 && /watchProgress\('purge'\)/.test(client.slice(doPurgeAllAt, doPurgeAllAt + 8).join('\n')), 'emptying the trash still opens the purge strip', doPurgeAllAt)
const doPurgeAt = client.findIndex((l) => /const doPurge = async \(\) => \{/.test(l))
ok(doPurgeAt > 0 && /watchProgress\('purge'\)/.test(client.slice(doPurgeAt, doPurgeAt + 8).join('\n')), 'destroying one trash batch still opens the purge strip', doPurgeAt)
const doPurgeEnd = doPurgeAt > 0 ? client.findIndex((l, i) => i > doPurgeAt && /const refreshAfterMove = \(keepReview\) => \{/.test(l)) : -1
const doPurgeBody = doPurgeAt > 0 && doPurgeEnd > doPurgeAt ? client.slice(doPurgeAt, doPurgeEnd).join('\n') : ''
const purgeGoneAt = doPurgeBody.indexOf('if (err.status === 404) {')
const purgeGoneBody = purgeGoneAt >= 0 ? doPurgeBody.slice(purgeGoneAt) : ''
ok(purgeGoneAt >= 0 && /load\(false\)/.test(purgeGoneBody) && /refreshDeepAfterMove\(\)/.test(purgeGoneBody),
  'a purge answered 404 also refreshes the report and the deep pass another tab invalidated', doPurgeAt)

// Answering one model question moves a single file and refreshes the report.
// The host stores no model verdicts: the remaining questions and the moved
// stats live only in the page, so that refresh must keep them. answerAsk used
// to call load(false) and clear the whole review, and it recorded the answered
// key's moved count without adding its size to the moved bytes.
const answerAskAt = client.findIndex((l) => /const answerAsk = async \(key, clean\) => \{/.test(l))
const answerAskEnd = answerAskAt > 0 ? client.findIndex((l, i) => i > answerAskAt && /const toggleExtra = \(key\) => \{/.test(l)) : -1
const answerAskBody = answerAskAt > 0 && answerAskEnd > answerAskAt ? client.slice(answerAskAt, answerAskEnd).join('\n') : ''
ok(answerAskAt > 0 && answerAskEnd > answerAskAt, 'answerAsk is still the one handler for a review question', answerAskAt)
ok(/load\(false, true\)/.test(answerAskBody), 'answering a review question refreshes the report without discarding the review', answerAskAt)
ok(!/load\(false\)/.test(answerAskBody), 'answering a review question no longer clears the questions still waiting', answerAskAt)
ok(/movedBytes: \(r\.movedBytes \|\| 0\) \+ \(Number\.isFinite\(res\.movedBytes\)/.test(answerAskBody), 'the moved stat adds the size the host reports for the answered file', answerAskAt)
ok(/if \(!\(res\.moved \|\| \[\]\)\.includes\(key\)\)/.test(answerAskBody), 'answering a review question checks the host response before counting the key as moved', answerAskAt)
ok(/tone: 'warn'/.test(answerAskBody) && /没有文件被移动/.test(answerAskBody), 'a cleanup that moved nothing says so instead of claiming success', answerAskAt)
ok(/已移入回收站的文件/.test(client.join('\n')) && !/已自动清理/.test(client.join('\n')), 'files moved by a manual answer are not filed under "cleaned automatically"', answerAskAt)
ok(/refreshDeepAfterMove\(\)/.test(answerAskBody), 'answering a review question also re-reads the deep pass a move invalidated', answerAskAt)

// Moving files from 深度清理, 磁盘清理 or 模型建议 changes more than the trash
// list: the host's forgetPaths drops them from the published report and from
// any deep results it keeps. Those handlers used to refresh only /trash, so
// other tabs kept offering files that had just moved to the recycle bin.
const refreshMoveAt = client.findIndex((l) => /const refreshAfterMove = \(keepReview\) => \{/.test(l))
const refreshMoveEnd = refreshMoveAt > 0 ? client.findIndex((l, i) => i > refreshMoveAt && /^\s+\}\s*$/.test(l)) : -1
const refreshMoveBody = refreshMoveAt > 0 && refreshMoveEnd > refreshMoveAt ? client.slice(refreshMoveAt, refreshMoveEnd + 1).join('\n') : ''
ok(refreshMoveAt > 0 && refreshMoveEnd > refreshMoveAt, 'there is one helper refreshing the data a move invalidates', refreshMoveAt)
ok(/load\(false, keepReview === true\)/.test(refreshMoveBody), 'the post-move refresh keeps the review only when its own tab asks to', refreshMoveAt)
ok(/refreshDeepAfterMove\(\)/.test(refreshMoveBody), 'the post-move refresh delegates to the shared deep-pass refresh', refreshMoveAt)
const deepRefreshAt = client.findIndex((l) => /const refreshDeepAfterMove = \(\) => \{/.test(l))
const deepRefreshEnd = deepRefreshAt > 0 ? client.findIndex((l, i) => i > deepRefreshAt && /^\s+\}\s*$/.test(l)) : -1
const deepRefreshBody = deepRefreshAt > 0 && deepRefreshEnd > deepRefreshAt ? client.slice(deepRefreshAt, deepRefreshEnd + 1).join('\n') : ''
ok(deepRefreshAt > 0 && deepRefreshEnd > deepRefreshAt, 'there is one helper that re-reads a deep pass after files moved', deepRefreshAt)
ok(/getJSON\('\/deep\/status'\)/.test(deepRefreshBody) && /setDeepJob\(d\.job\)/.test(deepRefreshBody), 'the deep-pass refresh re-reads the job the host kept', deepRefreshAt)
const doDeleteEnd = doDeleteAt > 0 ? client.findIndex((l, i) => i > doDeleteAt && /const doRestore = async \(id\) => \{/.test(l)) : -1
const doDeleteBody = doDeleteAt > 0 && doDeleteEnd > doDeleteAt ? client.slice(doDeleteAt, doDeleteEnd).join('\n') : ''
ok(/refreshDeepAfterMove\(\)/.test(doDeleteBody), 'moving report candidates also re-reads the deep pass a move invalidated', doDeleteAt)
const runReviewAt = client.findIndex((l) => /const runReview = async \(\) => \{/.test(l))
const runReviewEnd = runReviewAt > 0 ? client.findIndex((l, i) => i > runReviewAt && /const answerAsk = async \(key, clean\) => \{/.test(l)) : -1
const runReviewBody = runReviewAt > 0 && runReviewEnd > runReviewAt ? client.slice(runReviewAt, runReviewEnd).join('\n') : ''
ok(/refreshDeepAfterMove\(\)/.test(runReviewBody), 'a finished model review also re-reads the deep pass a move invalidated', runReviewAt)
const cleanExtraAt = client.findIndex((l) => /const cleanExtra = async \(keys\) => \{/.test(l))
const cleanExtraEnd = cleanExtraAt > 0 ? client.findIndex((l, i) => i > cleanExtraAt && /const startDeep = async/.test(l)) : -1
const cleanExtraBody = cleanExtraAt > 0 && cleanExtraEnd > cleanExtraAt ? client.slice(cleanExtraAt, cleanExtraEnd).join('\n') : ''
ok(cleanExtraAt > 0 && cleanExtraEnd > cleanExtraAt, 'cleanExtra is still the one handler for model proposals', cleanExtraAt)
ok(/if \(gone\.size > 0\) refreshAfterMove\(true\)/.test(cleanExtraBody), 'cleaning model proposals refreshes the report and keeps this review', cleanExtraAt)
const doDiskCleanAt = client.findIndex((l) => /const doDiskClean = async \(\) => \{/.test(l))
const doDiskCleanEnd = doDiskCleanAt > 0 ? client.findIndex((l, i) => i > doDiskCleanAt && /useEffect\(\(\) => \{ loadDiskRoots\(\); loadDisk\(\) \}/.test(l)) : -1
const doDiskCleanBody = doDiskCleanAt > 0 && doDiskCleanEnd > doDiskCleanAt ? client.slice(doDiskCleanAt, doDiskCleanEnd).join('\n') : ''
ok(doDiskCleanAt > 0 && doDiskCleanEnd > doDiskCleanAt, 'doDiskClean is still the one handler for disk moves', doDiskCleanAt)
ok(/if \(moved > 0\) refreshAfterMove\(false\)/.test(doDiskCleanBody), 'a successful disk move refreshes the report and the deep pass', doDiskCleanAt)
const doDeepCleanAt = client.findIndex((l) => /const doDeepClean = async \(\) => \{/.test(l))
const doDeepCleanEnd = doDeepCleanAt > 0 ? client.findIndex((l, i) => i > doDeepCleanAt && /const exportJSON = \(\) => \{/.test(l)) : -1
const doDeepCleanBody = doDeepCleanAt > 0 && doDeepCleanEnd > doDeepCleanAt ? client.slice(doDeepCleanAt, doDeepCleanEnd).join('\n') : ''
ok(doDeepCleanAt > 0 && doDeepCleanEnd > doDeepCleanAt, 'doDeepClean is still the one handler for deep-pass moves', doDeepCleanAt)
ok(/if \(moved > 0\) refreshAfterMove\(false\)/.test(doDeepCleanBody), 'a successful deep clean refreshes the report instead of leaving moved rows on it', doDeepCleanAt)
ok(/const gone = new Set\(res\.moved \|\| \[\]\)/.test(doDeepCleanBody) && /!gone\.has\(k\)/.test(doDeepCleanBody),
  'a deep clean unticks only the rows whose move succeeded, keeping failed rows ready to retry', doDeepCleanAt)
ok(/const failed = \(res\.failed \|\| \[\]\)\.length/.test(doDeepCleanBody) && /个跳过/.test(doDeepCleanBody),
  'a deep clean reads the per-file failures and reports the skipped rows', doDeepCleanAt)

if (failures) {
  console.log('\n' + failures + ' check(s) failed')
  process.exit(1)
}
console.log('\nbookkeeping OK')
