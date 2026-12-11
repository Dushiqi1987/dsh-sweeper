const fs = require('fs')
const path = require('path')
const React = require('react')
const { renderToString } = require('react-dom/server')

const SRC = path.join(__dirname, '..', 'lib', 'client.js')

global.window = { __ModuleLoader__: { load(cfg) { global.__cfg = cfg } } }
global.document = {
  getElementById() { return { remove() {} } },
  head: { appendChild() {} },
  createElement() { return {} },
  addEventListener() {}, removeEventListener() {},
}
global.location = { reload() {} }
global.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })

const seed = (k, d) => `(global.__SEED && global.__SEED.${k} !== undefined ? global.__SEED.${k} : ${d})`

let src = fs.readFileSync(SRC, 'utf8')
const swaps = [
  ["const [status, setStatus] = useState('loading')", `const [status, setStatus] = useState(${seed('status', "'loading'")})`],
  ['const [report, setReport] = useState(null)', `const [report, setReport] = useState(${seed('report', 'null')})`],
  ['const [error, setError] = useState(null)', `const [error, setError] = useState(${seed('error', 'null')})`],
  ['const [selected, setSelected] = useState(() => new Set())', `const [selected, setSelected] = useState(${seed('selected', 'new Set()')})`],
  ["const [tab, setTab] = useState('report')", `const [tab, setTab] = useState(${seed('tab', "'report'")})`],
  ['const [dialog, setDialog] = useState(null)', `const [dialog, setDialog] = useState(${seed('dialog', 'null')})`],
  ['const [busy, setBusy] = useState(false)', `const [busy, setBusy] = useState(${seed('busy', 'false')})`],
  ['const [toast, setToast] = useState(null)', `const [toast, setToast] = useState(${seed('toast', 'null')})`],
  ["const [trash, setTrash] = useState({ batches: [], root: '' })", `const [trash, setTrash] = useState(${seed('trash', "{ batches: [], root: '' }")})`],
  ['const [extraSel, setExtraSel] = useState(() => new Set())', `const [extraSel, setExtraSel] = useState(${seed('extraSelected', 'new Set()')})`],
  ['const [review, setReview] = useState(null)', `const [review, setReview] = useState(${seed('review', 'null')})`],
  ['const [reviewing, setReviewing] = useState(false)', `const [reviewing, setReviewing] = useState(${seed('reviewing', 'false')})`],
  ['const [reviewErr, setReviewErr] = useState(null)', `const [reviewErr, setReviewErr] = useState(${seed('reviewErr', 'null')})`],
  ['const [deepPlan, setDeepPlan] = useState(null)', `const [deepPlan, setDeepPlan] = useState(${seed('deepPlan', 'null')})`],
  ['const [deepJob, setDeepJob] = useState(null)', `const [deepJob, setDeepJob] = useState(${seed('deepJob', 'null')})`],
  ['const [deepPlanning, setDeepPlanning] = useState(false)', `const [deepPlanning, setDeepPlanning] = useState(${seed('deepPlanning', 'false')})`],
  ['const [deepConsent, setDeepConsent] = useState(false)', `const [deepConsent, setDeepConsent] = useState(${seed('deepConsent', 'false')})`],
  ['const [deepErr, setDeepErr] = useState(null)', `const [deepErr, setDeepErr] = useState(${seed('deepErr', 'null')})`],
  ['const [deepSel, setDeepSel] = useState(() => new Set())', `const [deepSel, setDeepSel] = useState(${seed('deepSelected', 'new Set()')})`],
  ['const [bgScan, setBgScan] = useState(null)', `const [bgScan, setBgScan] = useState(${seed('bgScan', 'null')})`],
  ['const [disk, setDisk] = useState(null)', `const [disk, setDisk] = useState(${seed('disk', 'null')})`],
  ['const [diskRoots, setDiskRoots] = useState([])', `const [diskRoots, setDiskRoots] = useState(${seed('diskRoots', '[]')})`],
  ['const [diskErr, setDiskErr] = useState(null)', `const [diskErr, setDiskErr] = useState(${seed('diskErr', 'null')})`],
  ['const [diskBusy, setDiskBusy] = useState(false)', `const [diskBusy, setDiskBusy] = useState(${seed('diskBusy', 'false')})`],
  ['const [diskSel, setDiskSel] = useState(() => new Set())', `const [diskSel, setDiskSel] = useState(${seed('diskSelected', 'new Set()')})`],
  ['const [diskAck, setDiskAck] = useState(false)', `const [diskAck, setDiskAck] = useState(${seed('diskAck', 'false')})`],
]
for (const [a, b] of swaps) {
  if (!src.includes(a)) throw new Error('seed anchor missing: ' + a)
  src = src.replace(a, b)
}
src = src
  .replace(/^window\.__ModuleLoader__\.load\(\{/, '(function(){ const __cfg = ({')
  .replace(/\n\}\)\s*$/, '\n}); return __cfg })()')

const cfg = eval(src)
const mod = cfg.factory((n) => (n === 'react' ? React : require(n)))
let captured = null
mod.apply({ slots: { inject(n, run) { run() }, register(def, comp) { if (def.name === 'settings.section') captured = comp; return () => {} } } })
if (!captured) throw new Error('no settings.section component registered')

const now = Date.now()
const mk = (i, tier, o) => Object.assign({
  key: 'k' + i, path: 'D:\\OpenFuture\\.scratch\\shot-' + i + '.mjs', kind: 'scratch', tier,
  reasons: ['临时目录里的脚本/产物', '产生后再没被用过'], size: 1000 + i * 731, ageDays: 8 + i, uses: 0,
  failed: false, session: i % 2 ? { id: 's' + i, title: '会话 ' + i } : null, mtime: now,
}, o || {})
const items = [
  mk(1, 'safe'), mk(2, 'safe', { path: 'C:\\Users\\x\\AppData\\Local\\Temp\\dsh-spill-abc\\session-1\\x-web_fetch.txt', kind: 'spill', size: 66422 }),
  mk(3, 'safe', { path: 'D:\\OpenFuture\\proj\\tmp\\build-out\\index.js', size: 99122 }),
  mk(4, 'unsure', { path: 'D:\\OpenFuture\\.scratch\\launch-p3.2.ps1', reasons: ['临时目录，但之后还被用过 1 次'], uses: 1 }),
  mk(5, 'unsure', { kind: 'failed', failed: true, reasons: ['产生它的工具调用失败了，可能是半成品'], size: 640 }),
]
const report = {
  generatedAt: now - 60000, scannedAt: now - 60000, durationMs: 12649, weekDays: 7,
  trashRoot: 'C:\\Users\\x\\.dsh\\plugin-data\\dsh-sweeper\\trash',
  stats: { sessions: 46, events: 100464, toolCalls: 16400, errors: 420, openJobs: 6, artifacts: 578, candidates: 5, listed: 5, liveSessions: 15, unreadableSessions: 0 },
  protected: { recent: 66, live: 15, tracked: 0, gone: 71, unsafe: 2 },
  tiers: { safe: { count: 3, bytes: 167000 }, unsure: { count: 2, bytes: 3000 } },
  unreadable: [], truncated: false, token: 'tok', items,
}
const review = {
  model: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }, ms: 13866, reviewed: 5, skipped: 0, note: '看起来都是调试产物',
  usage: { inputTokens: 8000, outputTokens: 900 },
  moved: [items[0].key, items[1].key, items[2].key], movedBytes: 167000,
  batch: { id: 'mwm3flop-pekl0l', count: 3, bytes: 167000 },
  asks: [{ key: items[3].key, path: items[3].path, tier: 'unsure', size: items[3].size, question: '这个启动脚本用过一次，还要留着复用吗？' }],
  extra: {
    hints: 42,
    sweep: [
      { key: 'x1', path: 'D:\\OpenFuture\\.scratch\\build\\out\\bundle.js', size: 99122, ageDays: 21 },
      { key: 'x2', path: 'D:\\OpenFuture\\.scratch\\.cache\\types.d.ts', size: 4120, ageDays: 33 },
    ],
    optional: [
      { key: 'x3', path: 'D:\\OpenFuture\\.scratch\\notes\\case-study.md', size: 8123, ageDays: 14 },
      { key: 'x4', path: 'D:\\OpenFuture\\.scratch\\shot-2026-10.png', size: 220144, ageDays: 19 },
    ],
    rejected: [{ path: 'D:\\OpenFuture\\.scratch\\app.ts', reason: 'tracked by git' }],
  },
  unknown: ['unmatched: i99'], failed: [], kept: [],
}
const trash = { root: report.trashRoot, batches: [{ id: 'mwm3flop-pekl0l', createdAt: now - 5000, count: 3, bytes: 167000, note: 'model review' }] }

const deepRow = (i, o) => Object.assign({
  key: 'dk' + i, path: 'D:\\OpenFuture\\.scratch\\deep-' + i + '.py', tier: 'safe', kind: 'scratch',
  size: 3000 + i * 991, ageDays: 12 + i, refs: 0, uses: 0, failed: false,
  reasons: ['模型判断：临时脚本，摘要里没提要留'], origin: 'deep', session: { id: 'sess-' + i, title: '重构抓取脚本 ' + i },
}, o || {})
const deepSweep = [deepRow(1), deepRow(2, { path: 'C:\\Users\\x\\AppData\\Local\\Temp\\dsh-spill-zz\\session-9\\a-web_fetch.txt', kind: 'spill', size: 88213 })]
const deepOptional = [
  deepRow(3, { tier: 'unsure', path: 'D:\\OpenFuture\\.scratch\\launch.ps1', reasons: ['模型判断：像启动脚本，可能还要用'] }),
  deepRow(4, { tier: 'unsure', path: 'D:\\OpenFuture\\.scratch\\notes\\plan.md', size: 5120, reasons: ['模型判断：笔记文件，不确定'] }),
]
const deepPlan = {
  week: 7, concurrency: 4, totalEstTokens: 24180,
  sessions: [
    { id: 'sess-1', title: '重构抓取脚本', cwd: 'D:\\OpenFuture', ageDays: 12, toolCalls: 288, candidates: 4, estTokens: 9310 },
    { id: 'sess-2', title: '论文插图批处理', cwd: 'C:\\Users\\x\\Desktop\\iccv', ageDays: 19, toolCalls: 94, candidates: 2, estTokens: 6120 },
    { id: 'sess-3', title: '数据清洗脚本', cwd: 'D:\\OpenFuture', ageDays: 31, toolCalls: 402, candidates: 9, estTokens: 8750 },
  ],
}
const deepJob = {
  id: 'dp-1', state: 'running', startedAt: now - 22000, week: 7, concurrency: 4,
  model: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
  totals: { sessions: 3, done: 1, failed: 0, candidates: 15, estTokens: 24180, tokens: { input: 9000, output: 1200 }, ms: 22000 },
  sessions: [
    { id: 'sess-1', title: '重构抓取脚本', cwd: 'D:\\OpenFuture', ageDays: 12, toolCalls: 288, candidates: 4, estTokens: 9310, status: 'done', ms: 6800, found: 3 },
    { id: 'sess-2', title: '论文插图批处理', cwd: 'C:\\Users\\x\\Desktop\\iccv', ageDays: 19, toolCalls: 94, candidates: 2, estTokens: 6120, status: 'running' },
    { id: 'sess-3', title: '数据清洗脚本', cwd: 'D:\\OpenFuture', ageDays: 31, toolCalls: 402, candidates: 9, estTokens: 8750, status: 'queued' },
  ],
  sweep: deepSweep, optional: deepOptional, rejected: [{ path: 'D:\\OpenFuture\\.scratch\\keep.ts', reason: 'tracked by git' }],
}

const cases = [
  ['loading', { status: 'loading', report: null }],
  ['ready', { status: 'ready', report }],
  ['refreshing', { status: 'refreshing', report }],
  ['empty', { status: 'ready', report: { ...report, items: [], tiers: { safe: { count: 0, bytes: 0 }, unsure: { count: 0, bytes: 0 } } } },
    { expect: [/很干净/, /^(?![\s\S]*日志读不出来)/] }],
  // Nothing to clean, but some logs could not be read: the headline must not
  // claim cleanliness over conversations that were never looked at.
  ['emptyUnreadable', {
    status: 'ready',
    report: { ...report, items: [], tiers: { safe: { count: 0, bytes: 0 }, unsure: { count: 0, bytes: 0 } },
      unreadable: ['sess-a', 'sess-b'], stats: { ...report.stats, demoted: 2 } },
  }, { expect: [/没有找到可以清理的东西/, /2 个会话的日志读不出来/, /^(?![\s\S]*很干净)/] }],
  ['error', { status: 'error', error: 'sessionPersistence service is not available' }],
  ['review', { status: 'ready', report, tab: 'review', review },
    { expect: [/被 git 跟踪/, /^(?![\s\S]*tracked by git)/] }],
  ['reviewSel', { status: 'ready', report, tab: 'review', review, extraSelected: new Set(['x3']) }],
  ['reviewErr', { status: 'ready', report, tab: 'review', reviewErr: 'model review failed: MissingSessionID' },
    { expect: [/复核没有完成/, /^(?![\s\S]*上一次成功的复核结果)/] }],
  // A failed re-review leaves the previous attempt's verdicts and moved-file
  // stats on screen; the error card has to say those numbers are not from it.
  ['reviewErrStale', { status: 'ready', report, tab: 'review', review, reviewErr: 'model review failed: 502 from the provider' },
    { expect: [/复核没有完成/, /上一次成功的复核结果/, /这次尝试没有移动任何文件/] }],
  // Verdicts are computed against one scan. After a rescan the page used to
  // keep presenting them as current with no hint that the list had changed.
  ['reviewStale', { status: 'ready', report, tab: 'review', review: { ...review, scannedAt: report.scannedAt - 3600000 } },
    { expect: [/这份复核基于/, /重新扫描过/] }],
  ['reviewFresh', { status: 'ready', report, tab: 'review', review: { ...review, scannedAt: report.scannedAt } },
    { expect: [/^(?![\s\S]*这份复核基于)/] }],
  ['trash', { status: 'ready', report, tab: 'trash', trash }],
  // A batch with no manifest entries: restoring it would delete files it cannot
  // place, so the page must offer purge only and say why.
  ['trashStranded', { status: 'ready', report, tab: 'trash',
    trash: { root: trash.root, batches: [{ id: 'mwstrand-abc123', createdAt: Date.now() - 3600000, kind: 'quarantine', note: '', count: 3, bytes: 4096, stranded: true }] } },
    { expect: [/没有记录/, /只能整批删除/] }],
  ['dialog', { status: 'ready', report, dialog: { kind: 'delete', keys: [], count: 3, bytes: 167000, unsure: 1 } }],
  ['purge', { status: 'ready', report, tab: 'trash', trash, dialog: { kind: 'purge', batchId: 'mwm3flop-pekl0l', count: 3, bytes: 167000 } }],
  ['selected', { status: 'ready', report, selected: new Set([items[0].key, items[3].key]) }],
  ['deepPlan', { status: 'ready', report, tab: 'deep', deepPlan }],
  ['deepRun', { status: 'ready', report, tab: 'deep', deepPlan, deepJob },
    { expect: [/被 git 跟踪/, /^(?![\s\S]*tracked by git)/] }],
  ['deepSel2', { status: 'ready', report, tab: 'deep', deepPlan, deepJob, deepSelected: new Set(['dk3']) }],
  ['deepDone', { status: 'ready', report, tab: 'deep', deepPlan, deepJob: { ...deepJob, state: 'done', startedAt: Date.now() - 60000, finishedAt: Date.now() - 10000, baseline: Date.now() - 3600000, scannedAt: Date.now(), totals: { ...deepJob.totals, done: 3, candidates: 33, ms: 50000 } } },
    { expect: [/分析于 [^·]*\d{1,2}:\d{2}/, /用时 50\.0 s/, /这份结论基于 .* 的扫描；之后在 .* 重新扫描过/] }],
  // No rescan since the pass: the notice would be noise.
  ['deepNoRescan', { status: 'ready', report, tab: 'deep', deepPlan, deepJob: { ...deepJob, state: 'done', finishedAt: Date.now() - 120000, baseline: report.scannedAt, scannedAt: report.scannedAt } },
    { expect: [/分析于 [^·]*\d{1,2}:\d{2}/, /^(?![\s\S]*之后在 [^·]*重新扫描过)/] }],
  // A finished pass keeps its own header. The plan's page-2 counters describe a
  // list that is not on screen yet, so they must not appear beside the pass rows
  // (they used to be appended, reading as if this pass started at row 25).
  ['deepDonePaged', {
    status: 'ready', report, tab: 'deep',
    deepJob: { ...deepJob, state: 'done', finishedAt: Date.now() - 10000, totals: { ...deepJob.totals, done: 3 } },
    deepPlan: { ...deepPlan, before: 24, total: 31, more: 5, skipped: 9 },
  }, { expect: [/本次分析/, /^(?![\s\S]*从第 25 段开始)/, /^(?![\s\S]*段无临时产物已跳过)/] }],
  ['deepErr2', { status: 'ready', report, tab: 'deep', deepPlan, deepErr: 'model is not configured' }],
  // A pass that stopped at job level: no rows explain it, so the reason has to
  // be on screen or the tab looks like a pass that simply found nothing.
  ['deepFailed', { status: 'ready', report, tab: 'deep', deepPlan, deepJob: { ...deepJob, state: 'failed', error: 'dsh-sweeper: model call failed: 401 unauthorized', sessions: [], totals: { ...deepJob.totals, done: 0 } } },
    { expect: [/这次分析没有跑完/, /401 unauthorized/, /重新分析/] }],
  ['deepCancelledEmpty', { status: 'ready', report, tab: 'deep', deepPlan, deepJob: { ...deepJob, state: 'cancelled', sessions: [], sweep: [], optional: [], totals: { ...deepJob.totals, done: 0 } } },
    { expect: [/已停止。这次没有得出任何结论/] }],
  ['deepDialog', { status: 'ready', report, tab: 'deep', deepPlan, deepJob, dialog: { kind: 'deepDelete', keys: ['dk1', 'dk3'], count: 2, bytes: 8912, unsure: 1 } }],
  // The count of unreadable paths is not actionable on its own; the page has to
  // say which paths this pass could not look at.
  ['deepDenied', { status: 'ready', report, tab: 'deep', deepPlan: { ...deepPlan, deniedFiles: 2, deniedList: ['Notes/.scratch/locked.mjs', 'Notes/.scratch/locked2.mjs'] } },
    { expect: [/没有权限/, /locked\.mjs/] }],
  // 57 suggestions do not fit on a card; the old fixed slice left 17 of them
  // unselectable, so they could never be cleaned from this page.
  ['diskEmpty', { status: 'ready', report, tab: 'disk', diskRoots: ['C:\\Users\\me\\AppData\\Local\\Temp', 'C:\\Users\\me\\Downloads'] }],
  ['extraMany', { status: 'ready', report, tab: 'review', review: { ...review, extra: { ...review.extra, optional: Array.from({ length: 57 }, (_, i) => ({ key: 'many' + i, path: '/tmp/replay/.scratch/m' + i + '.mjs', size: 1000 + i, ageDays: 9 })) } } },
    { expect: [/m56\.mjs/, /收起，只看前 40 项/] }],
  ['deepSkip', { status: 'ready', report, tab: 'deep', deepPlan: { week: 7, concurrency: 4, totalEstTokens: 0, skipped: 9, sessions: [] } }],
  ['diskScan', { status: 'ready', report, tab: 'disk', disk: {
    token: 'tok', scannedAt: Date.now() - 5000, roots: [{ path: 'C:\\Users\\me\\AppData\\Local\\Temp' }],
    warnings: [], truncated: false, review: null, job: null,
    tiers: { safe: { count: 2, bytes: 9000 }, moderate: { count: 1, bytes: 4000 }, danger: { count: 1, bytes: 20000 } },
    rows: [
      { key: 'k1', path: 'C:\\Users\\me\\AppData\\Local\\Temp\\a.log', size: 5000, ageDays: 9, tier: 'safe', ruleTier: 'safe', note: '', reason: 'left in the system temp folder for over a day', dir: false, deletable: true, reviewed: false },
      { key: 'k2', path: 'C:\\Users\\me\\AppData\\Local\\Temp\\setup.tmp', size: 4000, ageDays: 3, tier: 'safe', ruleTier: 'safe', note: '安装程序的临时文件，可以删。', reason: 'temporary file', dir: false, deletable: true, reviewed: true },
      { key: 'k3', path: 'C:\\Users\\me\\Downloads\\old.zip', size: 4000, ageDays: 90, tier: 'moderate', ruleTier: 'moderate', note: '', reason: 'archive: needed only if you still extract it', dir: false, deletable: true, reviewed: false },
      { key: 'k4', path: 'C:\\Users\\me\\Downloads\\report.docx', size: 20000, ageDays: 40, tier: 'danger', ruleTier: 'danger', note: '可能是你改过的工作文档，删前确认。', reason: 'looks like user content', dir: false, deletable: true, reviewed: true },
    ],
  }, diskRoots: ['C:\\Users\\me\\AppData\\Local\\Temp'] }],
  ['diskReviewing', { status: 'ready', report, tab: 'disk', disk: {
    token: 'tok', scannedAt: Date.now() - 5000, roots: [], warnings: [], truncated: false,
    review: null, tiers: { safe: { count: 1, bytes: 4000 }, moderate: { count: 0, bytes: 0 }, danger: { count: 0, bytes: 0 } },
    rows: [{ key: 'k1', path: 'C:\\t\\a.log', size: 4000, ageDays: 9, tier: 'safe', ruleTier: 'safe', note: '', reason: 'temp', dir: false, deletable: true, reviewed: false }],
    job: { id: 'd1', state: 'running', total: 60, done: 30, changed: 12, failed: 0, ms: 4000, usage: {}, errors: [] },
  }, diskRoots: ['C:\\t'] }],
  ['diskDialog', { status: 'ready', report, tab: 'disk', dialog: { kind: 'disk', keys: ['k1', 'k4'], count: 2, bytes: 25000, danger: 1 }, diskSelected: new Set(['k1', 'k4']), disk: {
    token: 'tok', scannedAt: Date.now() - 5000, roots: [], warnings: [], truncated: false, review: null, job: null,
    tiers: { safe: { count: 1, bytes: 5000 }, moderate: { count: 0, bytes: 0 }, danger: { count: 1, bytes: 20000 } },
    rows: [
      { key: 'k1', path: 'C:\\t\\a.log', size: 5000, ageDays: 9, tier: 'safe', ruleTier: 'safe', note: '', reason: 'temp', dir: false, deletable: true, reviewed: false },
      { key: 'k4', path: 'C:\\Users\\me\\Downloads\\report.docx', size: 20000, ageDays: 40, tier: 'danger', ruleTier: 'danger', note: '文档', reason: 'user content', dir: false, deletable: true, reviewed: true },
    ],
  } }],
  ['deepSkip2', { status: 'ready', report, tab: 'deep', deepPlan: { ...deepPlan, skipped: 9 } }],
  ['deepEmptyPage', {
    status: 'ready', report, tab: 'deep',
    deepPlan: { ...deepPlan, sessions: [], before: 24, total: 31, more: 0 },
  }, { expect: [/这一页后面没有更多对话了/, /回到最前面/] }],
  ['deepMore', {
    status: 'ready', report, tab: 'deep',
    deepPlan: { ...deepPlan, before: 24, total: 31, more: 5 },
  }, { expect: [/看下一批/, /回到最前面/] }],
  ['deepPartial', {
    status: 'ready', report, tab: 'deep', deepPlan,
    deepJob: {
      ...deepJob, state: 'done',
      totals: { ...deepJob.totals, sessions: 3, done: 2, failed: 1, candidates: 0, tokens: { input: 4000, output: 500 }, ms: 15000 },
      sessions: [
        { ...deepJob.sessions[0], status: 'done', found: 0 },
        { ...deepJob.sessions[1], status: 'failed', error: 'deep pass failed: quota exceeded' },
        { ...deepJob.sessions[2], status: 'done', found: 0 },
      ],
      sweep: [], optional: [], rejected: [],
    },
  }, { expect: [/模型看完了 2 段对话/, /1 段没能分析/, /^(?![\s\S]*没有建议删除任何文件)/] }],
  ['deepLost', { status: 'ready', report, tab: 'deep', deepPlan, deepJob: { ...deepJob, state: 'lost' }, deepErr: '后台已经没有这次分析的记录（DSH 可能重启过），返回的结果不会自己回来。' }, { expect: [/已中断/, /^(?![\s\S]*分析中…)/, /^(?![\s\S]*排队中)/] }],
  ['scanning', { status: 'loading', report: null, bgScan: { pass: 1, done: 12, total: 46, startedAt: Date.now() } }],
  ['scanningSecondPass', { status: 'loading', report: null, bgScan: { pass: 2, done: 44, total: 46, startedAt: Date.now() - 8000 } }],
  ['scanningThirdPass', { status: 'loading', report: null, bgScan: { pass: 3, done: 3, total: 46, startedAt: Date.now() - 12000 } }],
  ['purgeDamaged', {
    status: 'ready', report, tab: 'trash',
    trash: { root: 'C:\\x', batches: [] },
    dialog: { kind: 'purge', batchId: 'mreplay4-dddddd', count: 2000, countCapped: true, bytes: 512000, bytesCapped: true, damaged: true },
  }, { expect: [/至少 2,000 个文件/, /至少 500 KB/, /清单读不出来/] }],
]

let failed = 0
for (const [name, s, checks] of cases) {
  global.__SEED = s
  try {
    const html = renderToString(React.createElement(captured))
    // Cases may pass the expectations as `[re, re]` or as `{ expect: [re] }`.
    // Only the second shape was read, so a case written the first way asserted
    // nothing and still printed PASS — a green light over no check at all.
    const expect = Array.isArray(checks) ? checks : ((checks && checks.expect) || [])
    const missing = expect.filter((re) => !re.test(html))
    if (missing.length) throw new Error('missing text: ' + missing.map(String).join(', '))
    if (!html || html.length < 200) throw new Error('render produced ' + html.length + ' chars')
    const bad = html.match(/.{0,30}(undefined|NaN|\[object Object\]).{0,30}/)
    console.log((bad ? 'WARN ' : 'PASS ') + name.padEnd(10), String(html.length).padStart(5) + ' chars' + (bad ? '  ← ' + bad[0] : ''))
    if (bad) failed++
  } catch (err) {
    failed++
    console.log('FAIL ' + name + '\n    ' + String((err && err.stack) || err).split('\n').slice(0, 5).join('\n    '))
  }
}
console.log(failed ? 'PROBLEMS: ' + failed : 'ALL STATES OK')
process.exit(failed ? 1 : 0)
