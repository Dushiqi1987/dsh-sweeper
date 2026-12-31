// Regression check for the review tab: after a review finishes, the verdicts
// must STILL be on screen once the report refresh that follows has landed.
// v1.2.5 shipped because that refresh used to wipe them (load() called
// setReview(null) unconditionally), leaving the user with a flash.
//
// It boots the replay server, drives the page in headless Chrome and inspects
// the DOM after the virtual clock has run past the refresh.

import { spawn } from 'node:child_process'
import * as http from 'node:http'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

// Every headless run gets its own Chrome profile. Chrome never deletes them,
// and a run that is interrupted (Ctrl+C, a killed job, a full disk) leaves the
// profile behind — thousands of 11 MB directories, which is how this checkout
// once reached 40 GB. The set below is removed on close and on exit; the reaper
// covers the runs that never got to either.
const profiles = new Set()
const children = new Set()
const profilePath = (tag) => {
  const dir = path.join(here, '.chrome-' + tag + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 7))
  profiles.add(dir)
  return dir
}
const dropProfile = (dir) => {
  profiles.delete(dir)
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 2 }) } catch { /* chrome may still hold it */ }
}
const reapOldProfiles = () => {
  let names = []
  try { names = readdirSync(here) } catch { return 0 }
  const cutoff = Date.now() - 2 * 60 * 60 * 1000
  let removed = 0
  for (const name of names) {
    if (!name.startsWith('.chrome-')) continue
    const dir = path.join(here, name)
    try {
      if (statSync(dir).mtimeMs < cutoff) { rmSync(dir, { recursive: true, force: true, maxRetries: 1 }); removed++ }
    } catch { /* in use or already gone */ }
  }
  return removed
}
const reaped = reapOldProfiles()
if (reaped) console.log('reaped ' + reaped + ' leftover Chrome profile(s)')
process.on('exit', () => {
  // Chrome releases a profile's files only after it exits; kill first so the
  // removal below is not fighting open handles.
  for (const child of children) { try { child.kill('SIGKILL') } catch { /* already gone */ } }
  for (const dir of profiles) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } }
})


const PORT = Number(process.env.PORT || 8799)
const URL = `http://127.0.0.1:${PORT}/?mode=review&stop=2500`
const BUDGET = 20000

const CHROMES = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Users/杜世旗/AppData/Local/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean)

const chrome = CHROMES.find((p) => existsSync(p))
if (!chrome) {
  console.log('SKIP: no Chrome/Edge found; set CHROME=<path> to run this check')
  process.exit(0)
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const server = spawn(process.execPath, [path.join(here, 'server.mjs')], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
})

let ready = false
server.stdout.on('data', (b) => {
  if (String(b).includes('ready http')) ready = true
})
server.stderr.on('data', (b) => process.stderr.write(b))

const fails = []
const ok = (cond, msg) => (cond ? console.log('PASS ' + msg) : (fails.push(msg), console.log('FAIL ' + msg)))

function dumpDom(url) {
  return new Promise((resolve, reject) => {
    const profile = profilePath('dump')
    const p = spawn(chrome, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-sandbox',
      `--user-data-dir=${profile}`,
      `--virtual-time-budget=${BUDGET}`,
      '--dump-dom',
      url,
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
    children.add(p)
    // Collect raw chunks and decode once: joining strings chunk by chunk cuts
    // a multi-byte Chinese character in half whenever the pipe splits it, and
    // the dump then ends in "\uFFFD" for a page that is perfectly fine.
    const chunks = []
    const errChunks = []
    p.stdout.on('data', (b) => chunks.push(b))
    p.stderr.on('data', (b) => errChunks.push(b))
    p.on('error', (err) => { dropProfile(profile); reject(err) })
    p.on('close', () => {
      children.delete(p)
      dropProfile(profile)
      const out = Buffer.concat(chunks).toString('utf8')
      const err = Buffer.concat(errChunks).toString('utf8')
      return out ? resolve(out) : reject(new Error('chrome gave no DOM: ' + err.slice(0, 300)))
    })
  })
}

try {
  for (let i = 0; i < 50 && !ready; i++) await wait(100)
  if (!ready) throw new Error('replay server did not start')

  const dom = await dumpDom(URL)

  ok(/已移入回收站/.test(dom), 'the verdict cards survive the refresh that follows a review')
  ok(/待你决定|待你确认/.test(dom), 'the asking card is still there after the refresh')
  ok(/重试了 1 次（多花一次调用）/.test(dom), 'a retried review admits the extra call')
  ok(/实际约 10,700 tokens（输入 8,000 \/ 输出 2,700）/.test(dom), 'the review shows the tokens the host billed, summed over its retry')
  const text = dom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
  ok(!/undefined|NaN|\(\s*\)/.test(text), 'no blank, undefined or NaN cells')
  // The model only ever reads the first 100 candidates. Saying "reviewed 7"
  // while the report held 19 reads as "everything was checked".
  ok(/报告共 \d+ 条，只发送了前 \d+ 条/.test(text), 'a truncated review says how many candidates were never sent')
  ok(/清单外文件(共|至少) 96 个，只提交了前 80 个/.test(text), 'the review says how many outside files it did not send')
  ok(/磁盘上还有更多没有列出来/.test(text), 'the review admits the on-disk hint list was capped')

  // A pass belongs to the host, so a page opened while one is running must
  // show its progress instead of a blank skeleton that says nothing.
  const scanDom = await dumpDom(`http://127.0.0.1:${PORT}/?scanning=1&stop=700`)
  const scanText = scanDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
  ok(/正在扫描/.test(scanText), 'a running pass is announced above the tabs')
  ok(/第 2 遍（盘上有变动，重新扫一遍） · 31 \/ 46 个会话/.test(scanText), 'the banner counts the conversations it has walked')
  ok(!/\/2 遍/.test(scanText), 'the banner never divides by a fixed two passes')
  const thirdDom = await dumpDom(`http://127.0.0.1:${PORT}/?scanning=1&pass=3&stop=700`)
  const thirdText = thirdDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
  ok(/第 3 遍/.test(thirdText) && !/\/2 遍/.test(thirdText), 'a third pass is still readable')
  ok(/不会从头再来/.test(scanText), 'the banner says leaving the page is safe')
  await new Promise((resolve) => http.get(`http://127.0.0.1:${PORT}/status?scanning=0`, (r) => { r.resume(); r.on('end', resolve) }).on('error', resolve))

  // Same rule for the deep pass: 40 candidates per conversation is the cap,
  // and the row must admit the rest were not sent.
  const deepDom = await dumpDom(`http://127.0.0.1:${PORT}/?mode=tab&tab=deep&stop=2000`)
  const deepText = deepDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
  ok(/另有 12 个没发送给模型/.test(deepText), 'the deep row admits the candidates it did not send')
  ok(/另有 7 条更早的写入记录没纳入/.test(deepText), 'the deep row admits write records the current artifact window could not hold')
  ok(/另有 6 段没有列出/.test(deepText), 'the deep plan says how many conversations it left out')
  ok(/另有 1 个路径读不到，没有检查/.test(deepText), 'a row admits the paths it was not allowed to look at')
  const linkDom = await dumpDom(`http://127.0.0.1:${PORT}/?mode=tab&tab=report&stop=1500`)
  ok(/github\.com\/Dushiqi1987\/dsh-sweeper\/issues\/new/.test(linkDom), 'the page links to the issue tracker')
  ok(/点个 star|点个 star 支持一下/.test(linkDom), 'the page asks for a star')
  ok(/日志过长，只读了前面一部分/.test(deepText), 'a very long log says it was only read in part')
  // The finished-pass copy only exists in a normal run; LOST simulates the host
  // having forgotten the pass, so it checks the opposite thing.
  if (process.env.LOST) {
    const lostDom = await dumpDom(`http://127.0.0.1:${PORT}/?mode=deep&stop=3500`)
    const lostText = lostDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    ok(/已中断/.test(lostText), 'a lost pass marks its unfinished conversations interrupted')
    ok(!/分析中…/.test(lostText) && !/排队中/.test(lostText), 'a lost pass leaves no row claiming to still be working')
  } else {
  // The cut-short note only exists on a finished row, so this one has to run the
  // analysis instead of just looking at the plan.
  const doneDom = await dumpDom(`http://127.0.0.1:${PORT}/?mode=deep&stop=7000`)
  const doneText = doneDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
  ok(/实际约 10,200 tokens（输入 9,000 \/ 输出 1,200）/.test(doneText), 'a finished pass shows the tokens the host actually billed, not the estimate')
  ok(/到工具上限，结论可能不全/.test(doneText), 'a conversation cut off by the tool budget says so')
  // A page that opens while the host still holds the pass must adopt it: the
  // rows were never gone, only the page's memory of them was.
  const keptDom = await dumpDom(`http://127.0.0.1:${PORT}/?mode=tab&tab=deep&keepJob=1&stop=2200`)
  const keptText = keptDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
  ok(/本次分析/.test(keptText), 'a reopened page shows the pass the host still has')
  ok(/P4b mock launch/.test(keptText), 'and the conversations it covered')
  await dumpDom(`http://127.0.0.1:${PORT}/?mode=tab&tab=deep&keepJob=0&stop=600`)
  }

  // Empty walkthrough: with nothing to clean the page must say one thing, not
  // two empty sections sitting under a "it is clean" card.
  const emptyServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: { ...process.env, PORT: String(PORT + 1), EMPTY: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let emptyReady = false
  emptyServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) emptyReady = true })
  try {
    for (let i = 0; i < 50 && !emptyReady; i++) await wait(100)
    if (!emptyReady) throw new Error('empty replay server did not start')
    const emptyDom = await dumpDom(`http://127.0.0.1:${PORT + 1}/?mode=tab&tab=report`)
    const emptyText = emptyDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    ok(/很干净，没有发现对话垃圾/.test(emptyText), 'the empty report says it is clean')
    ok(!/没有可以无脑删的东西/.test(emptyText), 'no empty tier sections contradict the clean message')
    ok(!/没有需要你判断的条目/.test(emptyText), 'the second tier section is hidden too')
  } finally {
    emptyServer.kill()
  }

  // Trash tab: every batch kind must render a Chinese label. "model proposal"
  // used to fall through to the raw English string.
  const trashDom = await dumpDom(`http://127.0.0.1:${PORT}/?mode=trash&stop=2500`)
  const trashText = trashDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
  ok(/模型建议/.test(trashText), 'a model-proposal batch is labelled in Chinese')
  ok(!/model proposal/.test(trashText), 'no raw English note leaks into the bin')
  ok(/至少 2,000 个文件/.test(trashText), 'a damaged batch states a capped count as at least')

  // The permanent-delete dialog used to ship literal markdown (**无法恢复**),
  // which renders as two asterisks around the most important word on screen.
  const purgeDom = await dumpDom(`http://127.0.0.1:${PORT}/?mode=purge&stop=3000`)
  const purgeText = purgeDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
  ok(/无法恢复/.test(purgeText), 'the purge dialog warns that it cannot be undone')
  ok(!/\*\*/.test(purgeText), 'the purge dialog shows no raw markdown')

  // One click empties the whole trash; the dialog has to name what it destroys.
  ok(/全部彻底删除/.test(trashText), 'the trash header offers a one-click purge all')
  const purgeAllDom = await dumpDom(`http://127.0.0.1:${PORT}/?mode=purgeAll&stop=3000`)
  const purgeAllText = purgeAllDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
  ok(/彻底删除回收站里的全部批次/.test(purgeAllText), 'the purge-all dialog names the whole trash')
  ok(/4 个批次/.test(purgeAllText) && /无法恢复/.test(purgeAllText), 'the purge-all dialog says how much goes and that it is final')
  ok(!/\*\*/.test(purgeAllText), 'the purge-all dialog shows no raw markdown')

  // A purge in flight shows a count; a spinner alone reads as frozen.
  const progServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: { ...process.env, PORT: String(PORT + 13), PROGRESS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let progReady = false
  progServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) progReady = true })
  try {
    for (let i = 0; i < 50 && !progReady; i++) await wait(100)
    if (!progReady) throw new Error('progress replay server did not start')
    const progDom = await dumpDom(`http://127.0.0.1:${PORT + 13}/?mode=progress&stop=5000`)
    const progText = progDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    ok(/正在彻底删除/.test(progText), 'a running purge is shown as running')
    ok(/<b[^>]*>4<\/b> \/ <span[^>]*>10/.test(progText), 'the progress strip shows how many of how many')
    ok(/1 个没删掉/.test(progText), 'files that could not be removed are named as not removed, not as skipped')
  } finally {
    progServer.kill()
  }

  // Starting a deep pass with a token from an older report used to leave a
  // dead error card whose "retry" button could never work. The page should
  // rescan instead, which shows up as an extra /report call and exactly one
  // /deep/start for this page.
  const log = () => new Promise((resolve) => {
    http.get(`http://127.0.0.1:${PORT}/__log`, (r) => {
      let b = ''
      r.on('data', (d) => { b += d })
      r.on('end', () => { try { resolve(JSON.parse(b)) } catch { resolve({}) } })
    }).on('error', () => resolve({}))
  })
  // A fresh server: the page adopts whatever pass the host still holds, and a
  // stale start is only reachable when there is none. Reusing the shared one
  // would hand this page the previous test's finished job and hide the button.
  const staleServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: { ...process.env, PORT: String(PORT + 3) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let staleReady = false
  staleServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) staleReady = true })
  const logAt = (port) => new Promise((resolve) => {
    http.get(`http://127.0.0.1:${port}/__log`, (r) => {
      let b = ''
      r.on('data', (d) => { b += d })
      r.on('end', () => { try { resolve(JSON.parse(b)) } catch { resolve({}) } })
    }).on('error', () => resolve({}))
  })
  try {
    for (let i = 0; i < 50 && !staleReady; i++) await wait(100)
    if (!staleReady) throw new Error('stale replay server did not start')
    const before = await logAt(PORT + 3)
    await dumpDom(`http://127.0.0.1:${PORT + 3}/?mode=deepStale&startStale=1&stop=3600`)
    const after = await logAt(PORT + 3)
    ok(after.start - before.start === 1, 'the stale start is attempted exactly once')
    ok(after.report - before.report >= 2, 'a stale start token triggers a rescan instead of a dead retry')
  } finally { staleServer.kill() }

  // The same dead end used to exist on the review path: the model finished
  // reading a list that had been replaced, the server answered 409 stale, and
  // the error card's retry resent the same dead token forever.
  const rb = await log()
  await dumpDom(`http://127.0.0.1:${PORT}/?mode=review&reviewStale=1&stop=4200`)
  const ra = await log()
  ok(ra.review - rb.review === 1, 'the stale review is attempted exactly once')
  ok(ra.report - rb.report >= 2, 'a stale review rescan the report instead of leaving a dead card')

  // Model proposals are the least predictable input on the page; they must ask
  // like every other bulk deletion instead of moving files on one click.
  const extraServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: { ...process.env, PORT: String(PORT + 5), EXTRA: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let extraReady = false
  extraServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) extraReady = true })
  try {
    for (let i = 0; i < 50 && !extraReady; i++) await wait(100)
    if (!extraReady) throw new Error('extra replay server did not start')
    const xd = await dumpDom(`http://127.0.0.1:${PORT + 5}/?mode=extra&stop=6000`)
    const xt = xd.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    ok(/清理模型建议的文件/.test(xt), 'model proposals ask before moving files')
    ok(/其余 4 条同样已丢弃/.test(xt), 'the rejected list tells the user how many it is not showing')
  } finally { extraServer.kill() }

  // The validation fold caps its list. A cap the page does not admit is the
  // same lie as a truncated scan.
  const rejServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: { ...process.env, PORT: String(PORT + 6), REJ: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let rejReady = false
  rejServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) rejReady = true })
  try {
    for (let i = 0; i < 50 && !rejReady; i++) await wait(100)
    if (!rejReady) throw new Error('rejected replay server did not start')
    const rd = await dumpDom(`http://127.0.0.1:${PORT + 6}/?mode=deep&stop=7000`)
    const rt = rd.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    ok(/其余 10 条没有列出/.test(rt), 'the validation fold says how many rows it hides')
  } finally { rejServer.kill() }

  // A restarted host forgets the job. The panel must say so instead of sitting
  // on "分析中…" with a frozen bar forever.
  const lostServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: { ...process.env, PORT: String(PORT + 2), LOST: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let lostReady = false
  lostServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) lostReady = true })
  try {
    for (let i = 0; i < 50 && !lostReady; i++) await wait(100)
    if (!lostReady) throw new Error('lost replay server did not start')
    const lostDom = await dumpDom(`http://127.0.0.1:${PORT + 2}/?mode=deep&stop=5000`)
    const lostText = lostDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    ok(/后台已经没有这次分析的记录/.test(lostText), 'a vanished job is reported, not spun forever')
    ok(!/分析中…/.test(lostText), 'the lost job is no longer shown as running')
  } finally {
    lostServer.kill()
  }
  // A scan that failed must say so on every tab. It used to be rendered only
  // inside the report panel, so on the deep tab the header said "等待扫描"
  // forever and nothing else: a dead pass looked like one that never started.
  const failServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: { ...process.env, PORT: String(PORT + 4), FAIL: 'report' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let failReady = false
  failServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) failReady = true })
  try {
    for (let i = 0; i < 50 && !failReady; i++) await wait(100)
    if (!failReady) throw new Error('failing replay server did not start')
    const failDom = await dumpDom(`http://127.0.0.1:${PORT + 4}/?mode=tab&tab=deep&stop=3000`)
    const failText = failDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    ok(/扫描失败/.test(failText), 'a failed scan is named as a failure, not as a pending one')
    ok(/重试扫描/.test(failText), 'the failure offers a retry')
    ok(!/等待扫描/.test(failText), 'no stat keeps claiming it is still waiting')
  } finally {
    failServer.kill()
  }
  // Disk tab: the feature promises three priority levels and one sentence per
  // file. A dump that carries the levels but not the sentences is the exact
  // half-implemented state this checks against.
  const diskServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: { ...process.env, PORT: String(PORT + 6) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let diskReady = false
  diskServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) diskReady = true })
  try {
    for (let i = 0; i < 50 && !diskReady; i++) await wait(100)
    if (!diskReady) throw new Error('disk replay server did not start')
    const diskDom = await dumpDom(`http://127.0.0.1:${PORT + 6}/?mode=disk&stop=6000`)
    const diskText = diskDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    ok(/随便删/.test(diskText) && /适中/.test(diskText) && /危险/.test(diskText), 'the disk tab shows all three priority levels')
    ok(/上一次安装留下的临时包/.test(diskText), "each file carries the model's own sentence")
    ok(/看起来是签过的合同/.test(diskText), 'a file the model calls dangerous still says why')
    ok(/删除前请逐条确认/.test(diskText), 'the dangerous section warns before anyone selects it')
    ok(/类型不明，删之前先确认/.test(diskText), 'a file the model has not described falls back to Chinese, not English')
    ok(/跳过的目录：D:\\gone（目录不存在）/.test(diskText), 'a skipped folder says why, in Chinese')
    ok(/还有 2 个文件夹在第五层或更深，这一版没有往下看/.test(diskText), 'folders past the depth limit are counted, not dropped silently')
    ok(/大小未统计/.test(diskText), 'a folder of unknown size is not shown as 0 B')
    ok(/一次最多扫描 4 个目录，想加新的先移除一个/.test(diskText), 'the four-folder limit is stated, not silent')
    ok(/E:\\extra（一次最多扫描 4 个目录，这个没有扫）/.test(diskText), 'a fifth folder is reported as skipped, not dropped')

    // "用默认目录" on a page with no folders: the button knows the defaults,
    // so it must not answer "先添加至少一个目录" and do nothing.
    const emptyServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
      env: { ...process.env, PORT: String(PORT + 11), DISK_EMPTY: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let emptyReady = false
    emptyServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) emptyReady = true })
    let emptyPage = null
    try {
      for (let i = 0; i < 50 && !emptyReady; i++) await wait(100)
      if (!emptyReady) throw new Error('empty disk replay server did not start')
      emptyPage = await openPage(`http://127.0.0.1:${PORT + 11}/?mode=disk&stop=6000`)
      // The page boots asynchronously and opens the disk tab itself.
      let before = ''
      for (let i = 0; i < 80; i++) {
        before = await emptyPage.evaluate('document.body.innerText')
        if (/清理哪些目录/.test(before)) break
        await wait(150)
      }
      ok(/清理哪些目录/.test(before), 'the disk page offers to choose folders')
      // Take every folder off the list: the button still says it can use the
      // defaults, so it has to work with the list empty.
      for (let round = 0; round < 4; round++) {
        const n = await emptyPage.evaluate("(() => { const bs = [...document.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') || '').startsWith('移除 ')); bs.forEach((b) => b.click()); return bs.length })()")
        if (!n) break
        await wait(300)
      }
      const bare = await emptyPage.evaluate('document.body.innerText')
      ok(/还没有目录/.test(bare), 'with every folder removed the page says it has none')
      ok(!/随便删/.test(bare), 'and nothing is listed yet')
      let clicked = false
      for (let i = 0; i < 30 && !clicked; i++) {
        clicked = await emptyPage.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '用默认目录'); if (!b) return false; b.click(); return true })()")
        if (!clicked) await wait(150)
      }
      ok(clicked, 'the defaults button is offered on a page with no folders')
      for (let i = 0; i < 40; i++) {
        await wait(150)
        const t = await emptyPage.evaluate('document.body.innerText')
        if (/随便删/.test(t)) break
      }
      const after = await emptyPage.evaluate('document.body.innerText')
      ok(!/先添加至少一个目录/.test(after), 'the defaults button does not ask for a folder it was offering')
      ok(/Temp/.test(after), 'the defaults are filled in as folders after the click')
      ok(/随便删/.test(after), 'and the scan really ran on them')

      // The folder input has an installer-style picker: the host opens the OS
      // dialog and hands back the path.
      const pickHit = await emptyPage.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.indexOf('选择文件夹') >= 0); if (!b) return false; b.click(); return true })()")
      ok(pickHit === true, 'the folder picker button is offered')
      let picked = ''
      for (let i = 0; i < 30; i++) {
        await wait(150)
        picked = await emptyPage.evaluate('document.body.innerText')
        if (/picked-folder/.test(picked)) break
      }
      ok(/picked-folder/.test(picked), 'a folder picked in the dialog lands on the folder list')
    } finally {
      if (emptyPage) emptyPage.close()
      emptyServer.kill()
    }

    // A failed review used to print the host's raw English error, and the
    // "N 批没有拿到回答" line printed no reason at all.
    const revFailServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
      env: { ...process.env, PORT: String(PORT + 8), DISK_STATE: 'reviewFailed' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let revFailReady = false
    revFailServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) revFailReady = true })
    try {
      for (let i = 0; i < 50 && !revFailReady; i++) await wait(100)
      if (!revFailReady) throw new Error('failed-review replay server did not start')
      const revFailDom = await dumpDom(`http://127.0.0.1:${PORT + 8}/?mode=disk&stop=6000`)
      const revFailText = revFailDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
      ok(/上次分析失败：宿主没有提供模型服务/.test(revFailText), 'a failed review explains itself in Chinese, not the host error string')
      ok(/上次分析失败：宿主没有提供模型服务（llm），检查 DSH 的模型配置。\s*本次已消耗 1,100 tokens/.test(revFailText), 'a failed review still shows the tokens it spent')
      ok(/3 批没有拿到回答（宿主没有提供模型服务/.test(revFailText), 'batches without an answer also say why')
      ok(!/the host llm service is not available/.test(revFailText), 'the raw English error never reaches the page')
    } finally {
      revFailServer.kill()
    }

    const revCancelServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
      env: { ...process.env, PORT: String(PORT + 39), DISK_STATE: 'reviewCancelled' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let revCancelReady = false
    revCancelServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) revCancelReady = true })
    try {
      for (let i = 0; i < 50 && !revCancelReady; i++) await wait(100)
      if (!revCancelReady) throw new Error('cancelled-review replay server did not start')
      const revCancelDom = await dumpDom(`http://127.0.0.1:${PORT + 39}/?mode=disk&stop=6000`)
      const revCancelText = revCancelDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
      ok(/上次分析被停止，已经拿到的说明保留。\s*本次已消耗 1,100 tokens/.test(revCancelText), 'a stopped review still shows the tokens it spent')
    } finally {
      revCancelServer.kill()
    }

    // More files than one pass lists: the page must say the batch is capped and
    // offer to look further; taking that offer must show files the first pass
    // did not, and drop the note once nothing is left.
    if (typeof WebSocket === 'function' && typeof fetch === 'function') {
      const moreServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(PORT + 9), DISK_MORE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let moreReady = false
      moreServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) moreReady = true })
      for (let i = 0; i < 50 && !moreReady; i++) await wait(100)
      if (!moreReady) throw new Error('more replay server did not start')
      const morePage = await openPage(`http://127.0.0.1:${PORT + 9}/?mode=disk&stop=6000`)
      try {
        const bodyText = async () => String(await morePage.evaluate('document.body ? document.body.innerText : ""'))
        let first = ''
        for (let i = 0; i < 100; i++) {
          first = await bodyText()
          if (/600 项上限/.test(first)) break
          await wait(100)
        }
        ok(/这一批到 600 项上限了（累计看过 4 项）/.test(first), 'a capped batch says how many files were already shown')
        ok(/这次用了 2,580 tokens/.test(first), 'and what the review cost is on screen before going further')
        ok(/继续看后面的文件/.test(first), 'and offers to look further instead of stopping')
        const picked = await morePage.evaluate("(() => { const b = document.querySelector('input[type=checkbox]'); if (!b) return false; b.click(); return true })()")
        ok(picked === true, 'a row can be selected before looking further')
        await wait(300)
        const withSel = await bodyText()
        ok(/先把它们移到回收站或清除选择/.test(withSel), 'a selection stops the switch before it can throw that selection away')
        ok(!/继续看后面的文件/.test(withSel), 'and the look-further button steps aside while rows are selected')
        await morePage.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.indexOf('清除选择') >= 0); if (b) b.click(); return !!b })()")
        await wait(300)
        const clicked = await morePage.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.indexOf('继续看后面的文件') >= 0); if (!b) return false; b.click(); return true })()")
        ok(clicked === true, 'the look-further button is clickable')
        let after = ''
        for (let i = 0; i < 60; i++) {
          after = await bodyText()
          if (/next-1\.tmp/.test(after) && !/600 项上限/.test(after)) break
          await wait(100)
        }
        ok(/next-1\.tmp/.test(after), 'looking further lists files the first pass did not')
        ok(!/600 项上限/.test(after), 'the cap note goes away when the folder is exhausted')
        ok(/这次用了 2,580 tokens/.test(after), 'the token bill survives the second page instead of vanishing')
        // A rescan starts over from the folders. The page must say that it is
        // about to throw away everything already listed, and the notes the
        // model was paid for, instead of doing it on one click.
        const rescanHit = await morePage.evaluate("(() => { const b = [...document.querySelectorAll('button')].filter((x) => x.textContent.indexOf('重新扫描') >= 0).pop(); if (!b) return false; b.click(); return true })()")
        ok(rescanHit === true, 'the rescan button exists once a list is on screen')
        await wait(400)
        const rescanText = await bodyText()
        ok(/已看过的文件和模型的说明会被清空/.test(rescanText), 'a rescan warns that it clears the list and the paid-for notes')
        // Editing the folder chips and then clicking "look further" is not the
        // same list any more: the host would start a fresh scan from the chips.
        // That has to ask the rescan question rather than silently replace the
        // rows (and keep the old review bill on files it never read).
        const editedPage = await openPage(`http://127.0.0.1:${PORT + 9}/?mode=disk&stop=6000`)
        try {
          const editedText = async () => String(await editedPage.evaluate('document.body ? document.body.innerText : ""'))
          let editSeen = ''
          for (let i = 0; i < 100; i++) {
            editSeen = await editedText()
            if (/600 项上限/.test(editSeen)) break
            await wait(100)
          }
          ok(/继续看后面的文件/.test(editSeen), 'a capped page offers to look further before any folder is edited')
          const removed = await editedPage.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') || '').startsWith('移除 ')); if (!b) return false; b.click(); return true })()")
          ok(removed === true, 'a folder chip can be removed before looking further')
          await wait(300)
          const clickedAgain = await editedPage.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.indexOf('继续看后面的文件') >= 0); if (!b) return false; b.click(); return true })()")
          ok(clickedAgain === true, 'look further can be clicked after the folder list was edited')
          await wait(600)
          const afterEdit = await editedText()
          ok(/已看过的文件和模型的说明会被清空/.test(afterEdit), 'edited folders plus look further asks the rescan question instead of replacing the list silently')
          ok(!/next-1\.tmp/.test(afterEdit), 'and the edited folders are not walked until the question is answered')
          const confirmedEdit = await editedPage.evaluate("(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.trim() === '重新扫描'); if (!b) return false; b.click(); return true })()")
          ok(confirmedEdit === true, 'the rescan question can be confirmed')
          let freshAfter = ''
          for (let i = 0; i < 80; i++) {
            freshAfter = await editedText()
            if (/msi9f2\.tmp/.test(freshAfter) && !/已看过的文件和模型的说明会被清空/.test(freshAfter)) break
            await wait(100)
          }
          ok(/msi9f2\.tmp/.test(freshAfter), 'confirming the fresh scan from edited folders lists the first-pass files again')
          ok(!/next-1\.tmp/.test(freshAfter), 'and second-page files are not mixed into the fresh list')
        } finally {
          editedPage.close()
        }
      } finally {
        morePage.close()
        moreServer.kill()
      }
    }

    // Deleting is the one action the user takes on this page that changes the
    // counts above the list. A --dump-dom run can never see what happens after
    // a click, so drive the page over the DevTools protocol instead: select the
    // row, move it to the trash, and read the numbers back.
    if (typeof WebSocket === 'function' && typeof fetch === 'function') {
      const page = await openPage(`http://127.0.0.1:${PORT + 6}/?mode=disk&stop=6000`)
      let partial = null
      let refuseServer = null
      let lockServer = null
      let lockPage = null
      let dangerServer = null
      let dangerPage = null
      try {
        const bodyText = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
        let seen = ''
        for (let i = 0; i < 100; i++) {
          seen = await bodyText()
          if (seen.includes('msi9f2')) break
          await wait(100)
        }
        const safeCount = (text) => {
          const m = /随便删[\s\S]{0,40}?(\d+) 项/.exec(text)
          return m ? Number(m[1]) : -1
        }
        ok(safeCount(seen) === 2, 'the disk tab starts with two safe files in its own count')
        const picked = await page.evaluate(`(() => {
          const boxes = [...document.querySelectorAll('input[type=checkbox]')]
          const rowBox = boxes.find((b) => !b.getAttribute('aria-label'))
          if (rowBox) { rowBox.click(); return 'ok' }
          return 'no row checkbox; boxes=' + boxes.length + ' labels=' + boxes.map((b) => b.getAttribute('aria-label')).join(',')
        })()`)
        ok(picked === 'ok', 'the row can be selected: ' + picked)
        const opened = await page.evaluate(`(() => {
          const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          if (!b) return 'no button'
          b.click()
          return 'ok'
        })()`)
        ok(opened === 'ok', 'the selection bar offers to move the file: ' + opened)
        const confirmed = await page.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          if (!b) return 'no confirm'
          b.click()
          return 'ok'
        })()`)
        ok(confirmed === 'ok', 'the confirmation dialog can be accepted: ' + confirmed)
        let after = ''
        for (let i = 0; i < 60; i++) {
          after = await bodyText()
          if (after.includes('已移到回收站')) break
          await wait(100)
        }
        ok(after.includes('已移到回收站：1 个文件'), 'moving a file says so')
        ok(!after.includes('msi9f2'), 'the moved file leaves the list')
        ok(safeCount(after) === 1, 'the safe count follows the list: expected 1, got ' + safeCount(after))
        ok(/清空回收站之后空间才会真正释放/.test(after), 'the page says the space is not freed until the trash is emptied')
        ok(/去回收站/.test(after), 'and the hint links to the trash tab')
        ok(/另有 1 个文件夹/.test(after), 'a section header counts files, and names the folders it shows')

        // A partial move is the normal case in a live Temp folder: one file is
        // already gone. The toast must say why the rest stayed, not just count them.
        refuseServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
          env: { ...process.env, PORT: String(PORT + 7), DISK_STATE: 'refuse' },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let refuseReady = false
        refuseServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) refuseReady = true })
        for (let i = 0; i < 50 && !refuseReady; i++) await wait(100)
        if (!refuseReady) throw new Error('partial replay server did not start')
        partial = await openPage(`http://127.0.0.1:${PORT + 7}/?mode=disk&stop=6000`)
        const textOf = async () => String(await partial.evaluate('document.body ? document.body.innerText : ""'))
        for (let i = 0; i < 100; i++) {
          if ((await textOf()).includes('msi9f2')) break
          await wait(100)
        }
        await partial.evaluate(`(() => {
          const boxes = [...document.querySelectorAll('input[type=checkbox]')]
          const row = boxes.find((b) => !b.getAttribute('aria-label'))
          if (row) row.click()
          return 'ok'
        })()`)
        await partial.evaluate(`(() => {
          const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          if (b) b.click()
          return 'ok'
        })()`)
        await partial.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          if (b) b.click()
          return 'ok'
        })()`)
        let partialText = ''
        for (let i = 0; i < 60; i++) {
          partialText = await textOf()
          if (partialText.includes('已移到回收站')) break
          await wait(100)
        }
        ok(/已移到回收站：1 个文件/.test(partialText), 'a partial move still says what moved')
        const skippedLine = (partialText.match(/[^\n]*没移动[^\n]*/) || [''])[0]
        ok(/1 个没移动（扫描之后这个文件变了/.test(skippedLine), 'a partial move says why the rest stayed: ' + skippedLine)

        // A selected file that is already gone must not sit in the list: the page
        // says it was removed, and the row goes away without a rescan.
        let goneServer = null
        let gonePage = null
        try {
          goneServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
            env: { ...process.env, PORT: String(PORT + 11), DISK_STATE: 'vanished' },
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          let goneReady = false
          goneServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) goneReady = true })
          for (let i = 0; i < 50 && !goneReady; i++) await wait(100)
          if (!goneReady) throw new Error('vanished replay server did not start')
          gonePage = await openPage(`http://127.0.0.1:${PORT + 11}/?mode=disk&stop=6000`)
          const goneText = async () => String(await gonePage.evaluate('document.body ? document.body.innerText : ""'))
          for (let i = 0; i < 100; i++) {
            if ((await goneText()).includes('msi9f2')) break
            await wait(100)
          }
          await gonePage.evaluate(`(() => {
            const row = [...document.querySelectorAll('input[type=checkbox]')].find((b) => !b.getAttribute('aria-label'))
            if (row) row.click()
            return 'ok'
          })()`)
          await gonePage.evaluate(`(() => {
            const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
            if (b) b.click()
            return 'ok'
          })()`)
          await gonePage.evaluate(`(() => {
            const d = document.querySelector('[role=dialog]')
            const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
            if (b) b.click()
            return 'ok'
          })()`)
          let goneAfter = ''
          for (let i = 0; i < 60; i++) {
            goneAfter = await goneText()
            if (/已经不在磁盘上/.test(goneAfter)) break
            await wait(100)
          }
          ok(/1 个文件已经不在磁盘上了，已从列表里移除/.test(goneAfter), 'a vanished file is named as gone, not as refused')
          ok(!goneAfter.includes('msi9f2'), 'and its row leaves the list without a rescan')
          ok(safeCount(goneAfter) === 1, 'the safe count follows the host recount: expected 1, got ' + safeCount(goneAfter))
        } finally {
          if (gonePage) await gonePage.close()
          if (goneServer) goneServer.kill()
        }

        // The same file can also be moved by a second window: the host has no
        // row left and refuses with "not in the current disk list". The page
        // must drop it as gone too, not present it as a safety refusal.
        let staleServer = null
        let stalePage = null
        try {
          staleServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
            env: { ...process.env, PORT: String(PORT + 12), DISK_STATE: 'staleList' },
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          let staleReady = false
          staleServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) staleReady = true })
          for (let i = 0; i < 50 && !staleReady; i++) await wait(100)
          if (!staleReady) throw new Error('stale-list replay server did not start')
          stalePage = await openPage(`http://127.0.0.1:${PORT + 12}/?mode=disk&stop=6000`)
          const staleText = async () => String(await stalePage.evaluate('document.body ? document.body.innerText : ""'))
          for (let i = 0; i < 100; i++) {
            if ((await staleText()).includes('msi9f2')) break
            await wait(100)
          }
          await stalePage.evaluate(`(() => {
            const row = [...document.querySelectorAll('input[type=checkbox]')].find((b) => !b.getAttribute('aria-label'))
            if (row) row.click()
            return 'ok'
          })()`)
          await stalePage.evaluate(`(() => {
            const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
            if (b) b.click()
            return 'ok'
          })()`)
          await stalePage.evaluate(`(() => {
            const d = document.querySelector('[role=dialog]')
            const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
            if (b) b.click()
            return 'ok'
          })()`)
          let staleAfter = ''
          for (let i = 0; i < 60; i++) {
            staleAfter = await staleText()
            if (/已经不在磁盘上/.test(staleAfter)) break
            await wait(100)
          }
          ok(/1 个文件已经不在磁盘上了/.test(staleAfter), 'a file another window moved first is also named as gone: ' + staleAfter.slice(0, 120))
          ok(!staleAfter.includes('msi9f2'), 'and its stale row leaves this page too')
        } finally {
          if (stalePage) await stalePage.close()
          if (staleServer) staleServer.kill()
        }

        // One gone file and one locked file in the same answer: the failure
        // sentence must stay, with the locked file's own reason, next to the
        // note that another file was already gone.
        let mixedServer = null
        let mixedPage = null
        try {
          mixedServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
            env: { ...process.env, PORT: String(PORT + 13), DISK_STATE: 'mixedMove' },
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          let mixedReady = false
          mixedServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) mixedReady = true })
          for (let i = 0; i < 50 && !mixedReady; i++) await wait(100)
          if (!mixedReady) throw new Error('mixed replay server did not start')
          mixedPage = await openPage(`http://127.0.0.1:${PORT + 13}/?mode=disk&stop=6000`)
          const mixedText = async () => String(await mixedPage.evaluate('document.body ? document.body.innerText : ""'))
          for (let i = 0; i < 100; i++) {
            if ((await mixedText()).includes('msi9f2')) break
            await wait(100)
          }
          await mixedPage.evaluate(`(() => {
            const rows = [...document.querySelectorAll('input[type=checkbox]')].filter((b) => !b.getAttribute('aria-label'))
            for (const r of rows.slice(0, 2)) r.click()
            return rows.length
          })()`)
          await mixedPage.evaluate(`(() => {
            const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
            if (b) b.click()
            return 'ok'
          })()`)
          await mixedPage.evaluate(`(() => {
            const d = document.querySelector('[role=dialog]')
            const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
            if (b) b.click()
            return 'ok'
          })()`)
          let mixedAfter = ''
          for (let i = 0; i < 60; i++) {
            mixedAfter = await mixedText()
            if (mixedAfter.includes('已移到回收站')) break
            await wait(100)
          }
          const mixedLine = (mixedAfter.match(/[^\n]*已移到回收站[^\n]*/) || [''])[0]
          ok(/1 个没移动（还有程序在用这个文件/.test(mixedLine), 'with a gone file and a locked file the locked one is still named: ' + mixedLine)
          ok(/另有 1 个已经不在了/.test(mixedLine), 'and the file already gone is still named: ' + mixedLine)
          ok(!/没移动（文件已经不在/.test(mixedLine), 'the locked file is not explained with the gone reason: ' + mixedLine)
          ok(!mixedAfter.includes('msi9f2'), 'the moved row leaves the list')
          ok(!/Thumbs\.db/.test(mixedAfter), 'the gone row leaves the list')
        } finally {
          if (mixedPage) await mixedPage.close()
          if (mixedServer) mixedServer.kill()
        }

        // A move can fail after every check passed (a locked file). The toast
        // must count it and name it, otherwise "1 moved" reads as "all moved".
        lockServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
          env: { ...process.env, PORT: String(PORT + 9), DISK_STATE: 'partialMove' },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let lockReady = false
        lockServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) lockReady = true })
        for (let i = 0; i < 50 && !lockReady; i++) await wait(100)
        if (!lockReady) throw new Error('locked-move replay server did not start')
        lockPage = await openPage(`http://127.0.0.1:${PORT + 9}/?mode=disk&stop=6000`)
        const lockTextOf = async () => String(await lockPage.evaluate('document.body ? document.body.innerText : ""'))
        for (let i = 0; i < 100; i++) {
          if ((await lockTextOf()).includes('msi9f2')) break
          await wait(100)
        }
        await lockPage.evaluate(`(() => {
          const boxes = [...document.querySelectorAll('input[type=checkbox]')]
          const row = boxes.find((b) => !b.getAttribute('aria-label'))
          if (row) row.click()
          return 'ok'
        })()`)
        await lockPage.evaluate(`(() => {
          const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          if (b) b.click()
          return 'ok'
        })()`)
        await lockPage.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          if (b) b.click()
          return 'ok'
        })()`)
        let lockText = ''
        for (let i = 0; i < 60; i++) {
          lockText = await lockTextOf()
          if (lockText.includes('已移到回收站')) break
          await wait(100)
        }
        const lockLine = (lockText.match(/[^\n]*没移动[^\n]*/) || [''])[0]
        ok(/1 个没移动（还有程序在用这个文件/.test(lockLine), 'a move that failed after the checks is counted and explained: ' + lockLine)

        // A row the model called dangerous needs the acknowledgement box.
        // The confirm button used to look active and silently do nothing:
        // doDiskClean returns early when the box is unticked, with no feedback.
        dangerServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
          env: { ...process.env, PORT: String(PORT + 10), DISK_STATE: 'danger' },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let dangerReady = false
        dangerServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) dangerReady = true })
        for (let i = 0; i < 50 && !dangerReady; i++) await wait(100)
        if (!dangerReady) throw new Error('danger replay server did not start')
        dangerPage = await openPage(`http://127.0.0.1:${PORT + 10}/?mode=disk&stop=6000`)
        const dangerTextOf = async () => String(await dangerPage.evaluate('document.body ? document.body.innerText : ""'))
        for (let i = 0; i < 100; i++) {
          if ((await dangerTextOf()).includes('合同扫描件')) break
          await wait(100)
        }
        const pickedDanger = await dangerPage.evaluate(`(() => {
          const box = [...document.querySelectorAll('input[type=checkbox]')].find((b) => (b.getAttribute('aria-label') || '') === '全选 危险')
          if (!box) return 'no danger select-all'
          box.click()
          return 'ok'
        })()`)
        ok(pickedDanger === 'ok', 'the dangerous section can be selected at once: ' + pickedDanger)
        await dangerPage.evaluate(`(() => {
          const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          if (b) b.click()
          return 'ok'
        })()`)
        const beforeAck = await dangerPage.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          if (!d) return { error: 'no dialog' }
          const b = [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          return { disabled: b ? b.disabled : null, hasBox: !!d.querySelector('input[type=checkbox]') }
        })()`)
        ok(beforeAck.disabled === true, 'a dangerous move cannot be confirmed before the box is ticked: ' + JSON.stringify(beforeAck))
        await dangerPage.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          const box = d && d.querySelector('input[type=checkbox]')
          if (box) box.click()
          return 'ok'
        })()`)
        const afterAck = await dangerPage.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          return b ? b.disabled : null
        })()`)
        ok(afterAck === false, 'ticking the box enables the confirm button')
        await dangerPage.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          if (b) b.click()
          return 'ok'
        })()`)
        let dangerText = ''
        for (let i = 0; i < 60; i++) {
          dangerText = await dangerTextOf()
          if (dangerText.includes('已移到回收站')) break
          await wait(100)
        }
        const movedLine = (dangerText.match(/已移到回收站[^\n]*/) || [''])[0]
        ok(/已移到回收站：1 个文件/.test(movedLine), 'after acknowledging, the dangerous file moves: ' + movedLine)
        ok(!/合同扫描件\.pdf/.test(dangerText), 'and leaves the list')
      } finally {
        if (partial) partial.close()
        if (lockPage) lockPage.close()
        if (lockServer) lockServer.kill()
        if (dangerPage) dangerPage.close()
        if (dangerServer) dangerServer.kill()
        if (refuseServer) refuseServer.kill()
        page.close()
      }

      // A review that is still running can move a selected row from moderate
      // to dangerous while the confirm dialog is open. The dialog used to keep
      // the count it took when it opened: confirm stayed enabled, there was no
      // box to tick, and the host answered 400 "confirm that explicitly" with
      // no way to do so.
      let upgradeServer = null
      let upgradePage = null
      try {
        upgradeServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
          env: { ...process.env, PORT: String(PORT + 19), DISK_STATE: 'upgradedDanger' },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let upgradeReady = false
        upgradeServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) upgradeReady = true })
        for (let i = 0; i < 50 && !upgradeReady; i++) await wait(100)
        if (!upgradeReady) throw new Error('upgrade replay server did not start')
        upgradePage = await openPage(`http://127.0.0.1:${PORT + 19}/?mode=disk&stop=6000`)
        const upgradeText = async () => String(await upgradePage.evaluate('document.body ? document.body.innerText : ""'))
        for (let i = 0; i < 100; i++) {
          if ((await upgradeText()).includes('old-installer.exe')) break
          await wait(100)
        }
        const pickedOne = await upgradePage.evaluate(`(() => {
          const hit = [...document.querySelectorAll('label')].map((l) => ({ l, input: l.querySelector('input[type=checkbox]') })).find((x) => x.input && x.l.textContent.includes('old-installer.exe'))
          if (!hit) return 'no row checkbox'
          hit.input.click()
          return 'ok'
        })()`)
        ok(pickedOne === 'ok', 'the old installer row can be selected on its own: ' + pickedOne)
        await upgradePage.evaluate(`(() => {
          const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          if (b) b.click()
          return 'ok'
        })()`)
        const dialogState = () => upgradePage.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          if (!d) return { open: false }
          const b = [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          return { open: true, text: d.innerText, disabled: b ? b.disabled : null, hasBox: !!d.querySelector('input[type=checkbox]') }
        })()`)
        let openedState = { open: false }
        for (let i = 0; i < 40; i++) {
          openedState = await dialogState()
          if (openedState.open) break
          await wait(100)
        }
        ok(openedState.open === true && openedState.hasBox === false && openedState.disabled === false,
          'before the review changes anything the dialog has no dangerous box and can be confirmed: ' + JSON.stringify(openedState))

        // The review finishes one more batch while the dialog is still open:
        // the host now considers old-installer.exe dangerous.
        await upgradePage.evaluate("fetch('/plugins/dsh-sweeper/disk/status?upgrade=1').then((r) => r.text())")
        let upgraded = null
        for (let i = 0; i < 80; i++) {
          const st = await dialogState()
          if (st.open && st.hasBox) { upgraded = st; break }
          await wait(100)
        }
        ok(upgraded !== null && upgraded.hasBox === true && upgraded.disabled === true && /项被判为危险/.test(upgraded ? upgraded.text : ''),
          'a row that turns dangerous while the dialog is open brings up the box and disables confirm: ' + JSON.stringify(upgraded))
        if (upgraded) {
          await upgradePage.evaluate(`(() => {
            const d = document.querySelector('[role=dialog]')
            const box = d && d.querySelector('input[type=checkbox]')
            if (box) box.click()
            return 'ok'
          })()`)
          const afterTick = await dialogState()
          ok(afterTick.disabled === false, 'ticking the box the dialog just showed enables confirm')
          await upgradePage.evaluate(`(() => {
            const d = document.querySelector('[role=dialog]')
            const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
            if (b) b.click()
            return 'ok'
          })()`)
          let after = ''
          for (let i = 0; i < 80; i++) {
            after = await upgradeText()
            if (after.includes('已移到回收站')) break
            await wait(100)
          }
          const movedLine2 = (after.match(/已移到回收站[^\n]*/) || [''])[0]
          ok(/已移到回收站：1 个文件/.test(movedLine2), 'after the dialog caught up, the file moves: ' + movedLine2)
          ok(!/old-installer\.exe/.test(after), 'and the upgraded row leaves the list')
        }
      } catch (e) {
        fails.push(String(e && e.message ? e.message : e))
        console.log('FAIL ' + e.message)
      } finally {
        if (upgradePage) await upgradePage.close()
        if (upgradeServer) upgradeServer.kill()
      }
    } else {
      console.log('SKIP: clicking needs Node 21+ (WebSocket); set NODE to the bundled v24 to run it')
    }
    // A review that was stopped part-way leaves some files described and the
    // rest without a note. Offering "让模型说明" again would re-read (and
    // re-bill) the finished ones; the button must offer only the rest.
    // Chrome sometimes ends the dump before the first fetch lands (the page
    // is otherwise identical): retry a couple of times before believing it.
    let resumeText = ''
    for (let i = 0; i < 3; i++) {
      const resumeDom = await dumpDom(`http://127.0.0.1:${PORT + 6}/?mode=disk&resume=1&stop=6000`)
      resumeText = resumeDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
      if (/继续让模型说明/.test(resumeText)) break
      await wait(300)
    }
    ok(/继续让模型说明（还剩 1 个）/.test(resumeText), 'a stopped review offers to finish the files without a note')
    ok(/5 个已经有说明/.test(resumeText), 'and says how many already have one')

    // Skipped folders: three named, the rest counted — not "3 … 等 5 个".
    const warnDom = await dumpDom(`http://127.0.0.1:${PORT + 6}/?mode=disk&warn=1&stop=6000`)
    const warnText = warnDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    ok(/还有 2 个没有列出/.test(warnText), 'skipped folders say how many were hidden, not the total')

    // First visit: no scan yet, so explain that instead of three empty sections.
    const freshDom = await dumpDom(`http://127.0.0.1:${PORT + 6}/?mode=disk&fresh=1&stop=6000`)
    const freshText = freshDom.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '')
    ok(/还没有扫描过磁盘/.test(freshText), 'a disk page that has never scanned says so')
  } finally {
    diskServer.kill()
  }
} catch (e) {
  fails.push(String(e && e.message ? e.message : e))
  console.log('FAIL ' + e.message)
} finally {
  server.kill()
}

// ── a purge that could only remove some files: the toast must say so ─────────
// Reported against the 1.9.x purge: one locked file made Promise.all reject
// the whole group, the batch answered 409 as if nothing had happened, and the
// page turned that into 删除失败 for a batch whose other files were already
// gone. The replay server answers a partial purge; the page has to name what
// went, what stayed and why — for one batch and for emptying the whole trash.
{
  const partialServers = []
  const openPartial = async (port, env) => {
    const srv = spawn(process.execPath, [path.join(here, 'server.mjs')], { env: { ...process.env, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    partialServers.push(srv)
    let ready = false
    srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
    for (let i = 0; i < 80 && !ready; i++) await wait(100)
    if (!ready) throw new Error('partial replay server did not start on ' + port)
    return srv
  }
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    try {
      // One batch: row button 彻底删除 → dialog 永久删除.
      await openPartial(PORT + 14, { PURGE_PARTIAL: 'single' })
      let page = await openPage(`http://127.0.0.1:${PORT + 14}/?mode=trash&stop=3000`)
      try {
        const bodyText = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
        let text = ''
        for (let i = 0; i < 100; i++) { text = await bodyText(); if (text.includes('全部彻底删除')) break; await wait(100) }
        const opened = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '彻底删除' && !x.closest('[role=dialog]')); if (!b) return 'no batch button'; b.click(); return 'ok' })()")
        ok(opened === 'ok', 'a trash row offers to purge that batch: ' + opened)
        let confirmed = 'no confirm'
        for (let i = 0; i < 40; i++) {
          confirmed = await page.evaluate("(() => { const d = document.querySelector('[role=dialog]'); const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '永久删除'); if (!b) return 'no confirm'; b.click(); return 'ok' })()")
          if (confirmed === 'ok') break
          await wait(100)
        }
        ok(confirmed === 'ok', 'the purge dialog can be accepted: ' + confirmed)
        for (let i = 0; i < 80; i++) { text = await bodyText(); if (text.includes('留在回收站里没删掉')) break; await wait(100) }
        const line = (text.match(/已彻底删除[^\n]*/) || [''])[0]
        ok(text.includes('已彻底删除 7 个文件，还有 2 个留在回收站里没删掉（还有程序在用这个文件，关掉它再试）。关掉占用文件的程序后再试一次。'), 'a partly purged batch says how many went, how many stayed and why: ' + line)
        ok(!text.includes('已彻底删除该批次'), 'a partly purged batch is not announced as fully deleted')
      } finally {
        await page.close()
      }

      // Emptying the whole trash: header 全部彻底删除 → dialog 全部彻底删除.
      await openPartial(PORT + 15, { PURGE_PARTIAL: 'all' })
      page = await openPage(`http://127.0.0.1:${PORT + 15}/?mode=trash&stop=3000`)
      try {
        const bodyText = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
        let text = ''
        for (let i = 0; i < 100; i++) { text = await bodyText(); if (text.includes('全部彻底删除')) break; await wait(100) }
        const opened = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '全部彻底删除'); if (!b) return 'no purge-all button'; b.click(); return 'ok' })()")
        ok(opened === 'ok', 'the trash header offers to purge everything: ' + opened)
        let confirmed = 'no confirm'
        for (let i = 0; i < 40; i++) {
          confirmed = await page.evaluate("(() => { const d = document.querySelector('[role=dialog]'); const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '全部彻底删除'); if (!b) return 'no confirm'; b.click(); return 'ok' })()")
          if (confirmed === 'ok') break
          await wait(100)
        }
        ok(confirmed === 'ok', 'the purge-all dialog can be accepted: ' + confirmed)
        for (let i = 0; i < 80; i++) { text = await bodyText(); if (text.includes('只删掉了一部分')) break; await wait(100) }
        const line = (text.match(/已彻底删除[^\n]*/) || [''])[0]
        ok(text.includes('已彻底删除 1 个批次，另有 1 个批次只删掉了一部分（这几个批次还有 2 个文件留在回收站里：还有程序在用这个文件，关掉它再试），1 个批次没删掉（还有程序在用这个文件，关掉它再试）。这次一共删掉了 7 个文件。'), 'emptying the trash reports a partly removed batch apart from whole ones and failures: ' + line)
      } finally {
        await page.close()
      }
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      for (const srv of partialServers) srv.kill()
    }
  } else {
    console.log('SKIP: purge toasts need Node 21+ (WebSocket)')
  }
}

// ── feedback while files move: a real progress strip, and a failure that looks
// like one. A disk move used to call quarantine() with no report: the strip sat
// at "0 / 0" (or showed a stale report and then vanished). And a move the host
// refused was toasted with tone 'bad', which Toast does not know — it drew it
// in its success green with no "failed" in front. The replay server can hold a
// move open (DISK_STATE=slowMove) and refuse one (DISK_STATE=deleteFails); the
// host's own selftest (disk-e2e-progress) proves the host really publishes
// the report.
{
  const moveServers = []
  const openMove = async (port, state) => {
    const srv = spawn(process.execPath, [path.join(here, 'server.mjs')], { env: { ...process.env, PORT: String(port), DISK_STATE: state }, stdio: ['ignore', 'pipe', 'pipe'] })
    moveServers.push(srv)
    let ready = false
    srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
    for (let i = 0; i < 80 && !ready; i++) await wait(100)
    if (!ready) throw new Error('move replay server did not start on ' + port)
    return srv
  }
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    try {
      // 1) A move that takes a couple of seconds: the strip has to show the
      //    running "move" report from /progress (0 / 1), then give way to the
      //    done toast and clear once the report is finished.
      await openMove(PORT + 16, 'slowMove')
      const slowPage = await openPage(`http://127.0.0.1:${PORT + 16}/?mode=disk&stop=6000`)
      try {
        const bodyText = async () => String(await slowPage.evaluate('document.body ? document.body.innerText : ""'))
        let text = ''
        for (let i = 0; i < 100; i++) { text = await bodyText(); if (text.includes('msi9f2')) break; await wait(100) }
        const picked = await slowPage.evaluate("(() => { const b = [...document.querySelectorAll('input[type=checkbox]')].find((x) => !x.getAttribute('aria-label')); if (!b) return 'no row checkbox'; b.click(); return 'ok' })()")
        const opened = await slowPage.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站'); if (!b) return 'no button'; b.click(); return 'ok' })()")
        if (picked === 'ok' && opened === 'ok') {
          await slowPage.evaluate("(() => { const d = document.querySelector('[role=dialog]'); const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站'); if (b) b.click(); return 'ok' })()")
          let during = ''
          for (let i = 0; i < 20; i++) {
            during = await bodyText()
            if (/正在移到回收站…\s*0 \/ 1/.test(during)) break
            await wait(100)
          }
          ok(/正在移到回收站…\s*0 \/ 1/.test(during), 'while a move runs the strip counts the files already moved out of the picked total: ' + (during.match(/正在移到回收站[^\n]*/) || ['none'])[0])
          let done = ''
          for (let i = 0; i < 60; i++) { done = await bodyText(); if (done.includes('已移到回收站：1 个文件')) break; await wait(100) }
          ok(done.includes('已移到回收站：1 个文件'), 'after the move the strip is replaced by the done toast')
          let cleared = ''
          for (let i = 0; i < 30; i++) { cleared = await bodyText(); if (!cleared.includes('正在移到回收站')) break; await wait(100) }
          ok(!cleared.includes('正在移到回收站'), 'the strip clears once the finished report is read')
        } else {
          ok(false, 'the row and the move button are there for the slow move: ' + picked + ' / ' + opened)
        }
      } finally {
        await slowPage.close()
      }

      // 2) A genuine host failure: the toast is an error (red, "move to trash
      //    failed" in front), not a green success notice. A stale token is not
      //    a failure — the two scenarios below require it to reload instead.
      await openMove(PORT + 17, 'deleteFails')
      const failPage = await openPage(`http://127.0.0.1:${PORT + 17}/?mode=disk&stop=6000`)
      try {
        const bodyText = async () => String(await failPage.evaluate('document.body ? document.body.innerText : ""'))
        let text = ''
        for (let i = 0; i < 100; i++) { text = await bodyText(); if (text.includes('msi9f2')) break; await wait(100) }
        await failPage.evaluate("(() => { const b = [...document.querySelectorAll('input[type=checkbox]')].find((x) => !x.getAttribute('aria-label')); if (b) b.click(); return 'ok' })()")
        await failPage.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站'); if (b) b.click(); return 'ok' })()")
        await failPage.evaluate("(() => { const d = document.querySelector('[role=dialog]'); const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站'); if (b) b.click(); return 'ok' })()")
        let info = null
        for (let i = 0; i < 60; i++) {
          info = await failPage.evaluate(`(() => {
            const t = document.querySelector('.sw-toast')
            if (!t) return null
            const probe = (color) => { const d = document.createElement('div'); d.style.borderLeft = '3px solid ' + color; document.body.appendChild(d); const c = getComputedStyle(d).borderLeftColor; d.remove(); return c }
            return { text: t.textContent, color: getComputedStyle(t).borderLeftColor, danger: probe('var(--dsw-alias-state-error-primary, #d33b3b)'), success: probe('var(--dsw-alias-state-success-primary, #2f9e5f)') }
          })()`)
          if (info && info.text.includes('移到回收站失败')) break
          await wait(100)
        }
        ok(!!info && info.text.includes('移到回收站失败：simulated host failure'), 'a genuine move failure is toasted with "failed" in front and the reason: ' + (info ? info.text : 'no toast'))
        ok(!!info && info.color === info.danger && info.color !== info.success, 'a genuine move failure is drawn in the error colour, not the success green: ' + (info ? info.color + ' vs danger ' + info.danger + ' / success ' + info.success : 'no toast'))
      } finally {
        await failPage.close()
      }

      // 3) Another tab rescanned the disk while this one was showing the old
      //    list. The host's 409 stale is not a dead-end: reload its status and
      //    drop the row that is no longer there, instead of showing an error
      //    and leaving the stale list in place.
      await openMove(PORT + 40, 'deleteStale')
      const staleDelPage = await openPage(`http://127.0.0.1:${PORT + 40}/?mode=disk&stop=6000`)
      try {
        const bodyText = async () => String(await staleDelPage.evaluate('document.body ? document.body.innerText : ""'))
        let text = ''
        for (let i = 0; i < 100; i++) { text = await bodyText(); if (text.includes('msi9f2')) break; await wait(100) }
        ok(text.includes('msi9f2'), 'the stale-delete scenario starts with the old row on the page')
        await staleDelPage.evaluate("(() => { const b = [...document.querySelectorAll('input[type=checkbox]')].find((x) => !x.getAttribute('aria-label')); if (b) b.click(); return 'ok' })()")
        await staleDelPage.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站'); if (b) b.click(); return 'ok' })()")
        await staleDelPage.evaluate("(() => { const d = document.querySelector('[role=dialog]'); const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站'); if (b) b.click(); return 'ok' })()")
        let info = null
        for (let i = 0; i < 60; i++) {
          info = await staleDelPage.evaluate(`(() => {
            const t = document.querySelector('.sw-toast')
            if (!t) return null
            const probe = (color) => { const d = document.createElement('div'); d.style.borderLeft = '3px solid ' + color; document.body.appendChild(d); const c = getComputedStyle(d).borderLeftColor; d.remove(); return c }
            return { text: t.textContent, color: getComputedStyle(t).borderLeftColor, danger: probe('var(--dsw-alias-state-error-primary, #d33b3b)'), success: probe('var(--dsw-alias-state-success-primary, #2f9e5f)') }
          })()`)
          if (info && info.text.includes('这份磁盘列表在别处刷新过了')) break
          await wait(100)
        }
        ok(!!info && info.text.includes('这份磁盘列表在别处刷新过了，已重新载入最新列表。'), 'a stale disk delete reloads instead of reporting a failed move: ' + (info ? info.text : 'no toast'))
        ok(!!info && info.color !== info.danger && info.color !== info.success, 'a stale disk delete is an informational warning, not the failure red: ' + (info ? info.color + ' vs danger ' + info.danger : 'no toast'))
        let after = ''
        for (let i = 0; i < 40; i++) { after = await bodyText(); if (!after.includes('msi9f2')) break; await wait(100) }
        ok(!after.includes('msi9f2'), 'the stale delete reloads the new status: the file another tab moved is gone from the page')
        const dlgAfter = await staleDelPage.evaluate("(() => document.querySelector('[role=dialog]') ? 'open' : 'closed')()")
        ok(dlgAfter === 'closed', 'the stale delete closes its confirmation dialog: ' + dlgAfter)
      } finally {
        await staleDelPage.close()
      }

      // 4) The same race on the model-description button: its review POST gets
      //    409 stale. The page has to clear the would-be error and reload the
      //    new scan, not keep showing rows that no longer exist.
      await openMove(PORT + 41, 'reviewStale')
      const staleRevPage = await openPage(`http://127.0.0.1:${PORT + 41}/?mode=disk&stop=6000`)
      try {
        const bodyText = async () => String(await staleRevPage.evaluate('document.body ? document.body.innerText : ""'))
        let text = ''
        for (let i = 0; i < 100; i++) { text = await bodyText(); if (text.includes('msi9f2')) break; await wait(100) }
        ok(text.includes('msi9f2'), 'the stale-review scenario starts with the old row on the page')
        const clicked = await staleRevPage.evaluate(`(() => {
          const c = [...document.querySelectorAll('.sw-card')].find((x) => x.innerText.includes('让模型给每个文件写一句说明'))
          const b = c && [...c.querySelectorAll('button')].find((x) => x.textContent.includes('模型说明'))
          if (!b) return 'no button'
          b.click()
          return b.textContent.trim()
        })()`)
        ok(clicked !== 'no button', 'the model-description button is there to get a stale response: ' + clicked)
        let info = null
        for (let i = 0; i < 60; i++) {
          info = await staleRevPage.evaluate(`(() => {
            const t = document.querySelector('.sw-toast')
            if (!t) return null
            const probe = (color) => { const d = document.createElement('div'); d.style.borderLeft = '3px solid ' + color; document.body.appendChild(d); const c = getComputedStyle(d).borderLeftColor; d.remove(); return c }
            return { text: t.textContent, color: getComputedStyle(t).borderLeftColor, danger: probe('var(--dsw-alias-state-error-primary, #d33b3b)'), success: probe('var(--dsw-alias-state-success-primary, #2f9e5f)') }
          })()`)
          if (info && info.text.includes('这份磁盘列表在别处刷新过了')) break
          await wait(100)
        }
        ok(!!info && info.text.includes('这份磁盘列表在别处刷新过了，已重新载入最新列表。'), 'a stale disk review reloads instead of showing an error: ' + (info ? info.text : 'no toast'))
        let after = ''
        for (let i = 0; i < 40; i++) { after = await bodyText(); if (!after.includes('msi9f2')) break; await wait(100) }
        ok(!after.includes('msi9f2'), 'the stale review reloads the new status: the file another tab moved is gone from the page')
        ok(!after.includes('磁盘列表已经过期'), 'the stale review does not leave the old error message on the page')
      } finally {
        await staleRevPage.close()
      }
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      for (const srv of moveServers) srv.kill()
    }
  } else {
    console.log('SKIP: move progress and failure toasts need Node 21+ (WebSocket)')
  }
}

// ── a disk scan whose only row is a folder (node_modules, which is listed for
// context and never offered for deletion). The review card used to show
// "0 个文件 · 分 1 批 · 预计约 0 tokens", leave 让模型说明 enabled, and on click
// the host's 409 came back as "还没有扫描过磁盘，先选目录扫描" even though the
// disk had just been scanned.
{
  let srv = null
  let page = null
  try {
    srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
      env: { ...process.env, PORT: String(PORT + 20), DISK_STATE: 'dirsOnly' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let ready = false
    srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
    for (let i = 0; i < 60 && !ready; i++) await wait(100)
    if (!ready) throw new Error('dirsOnly replay server did not start')
    page = await openPage(`http://127.0.0.1:${PORT + 20}/?mode=disk&stop=6000`)
    let text = ''
    for (let i = 0; i < 100; i++) {
      text = String(await page.evaluate('document.body ? document.body.innerText : ""'))
      if (text.includes('node_modules')) break
      await wait(100)
    }
    const card = await page.evaluate(`(() => {
      const c = [...document.querySelectorAll('.sw-card')].find((x) => x.innerText.includes('让模型给每个文件写一句说明'))
      if (!c) return null
      const b = [...c.querySelectorAll('button')].find((x) => x.textContent.includes('模型说明'))
      return { text: c.innerText, disabled: b ? b.disabled : null, label: b ? b.textContent : '' }
    })()`)
    ok(!!card && card.disabled === true, 'a scan with only a folder row leaves the review button disabled: ' + JSON.stringify(card))
    ok(!!card && /文件夹/.test(card.text) && !/0 个文件/.test(card.text), 'and the card says there is nothing for the model to describe, not "0 个文件": ' + (card ? card.text : 'no card'))
    const clicked = await page.evaluate(`(() => {
      const c = [...document.querySelectorAll('.sw-card')].find((x) => x.innerText.includes('让模型给每个文件写一句说明'))
      const b = c && [...c.querySelectorAll('button')].find((x) => x.textContent.includes('模型说明'))
      if (!b) return 'no button'
      b.click()
      return 'clicked'
    })()`)
    let toast = ''
    for (let i = 0; i < 12; i++) {
      toast = String(await page.evaluate("(() => { const t = document.querySelector('.sw-toast'); return t ? t.textContent : '' })()"))
      if (toast) break
      await wait(100)
    }
    ok(clicked === 'no button' || !/还没有扫描过磁盘/.test(toast || ''), 'clicking the disabled button does not come back as "还没有扫描过磁盘": ' + (toast || 'no toast'))
  } catch (e) {
    fails.push(String(e && e.message ? e.message : e))
    console.log('FAIL ' + e.message)
  } finally {
    if (page) await page.close()
    if (srv) srv.kill()
  }
}

// ── restoring a batch from the trash tab: the host puts the files back, so the
// page has to say so. It used to throw "batches is not defined" after the
// restore had already succeeded, toast a red failure and leave the batch (and
// the trash count) on screen as if nothing happened.
{
  const restoreServers = []
  const openRestore = async (port) => {
    const srv = spawn(process.execPath, [path.join(here, 'server.mjs')], { env: { ...process.env, PORT: String(port), DISK_BATCH: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    restoreServers.push(srv)
    let ready = false
    srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
    for (let i = 0; i < 80 && !ready; i++) await wait(100)
    if (!ready) throw new Error('restore replay server did not start on ' + port)
    return srv
  }
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    try {
      await openRestore(PORT + 18)
      const restorePage = await openPage(`http://127.0.0.1:${PORT + 18}/?mode=tab&tab=trash&stop=12000`)
      try {
        const bodyText = async () => String(await restorePage.evaluate('document.body ? document.body.innerText : ""'))
        // Wait for the disk batch's own 恢复 button, not for the word 恢复
        // anywhere: the report tab's footer already says 「随时可以整批恢复」
        // while the tab click is still being handled, and this used to click
        // too early and flake with "no restore button".
        for (let i = 0; i < 100; i++) {
          const ready = await restorePage.evaluate("(() => { const c = [...document.querySelectorAll('.sw-card')].find((x) => x.innerText.includes('磁盘清理')); return !!(c && [...c.querySelectorAll('button')].find((x) => x.textContent.trim() === '恢复')) })()")
          if (ready) break
          await wait(100)
        }
        const clicked = await restorePage.evaluate("(() => { const card = [...document.querySelectorAll('.sw-card')].find((c) => c.innerText.includes('磁盘清理')); const b = card && [...card.querySelectorAll('button')].find((x) => x.textContent.trim() === '恢复'); if (!b) return 'no restore button'; b.click(); return 'ok' })()")
        let toast = ''
        let after = ''
        if (clicked === 'ok') {
          for (let i = 0; i < 60; i++) {
            toast = await restorePage.evaluate("(() => { const t = document.querySelector('.sw-toast'); return t ? t.textContent : '' })()")
            if (toast.includes('已恢复') || toast.includes('恢复失败')) break
            await wait(100)
          }
          for (let i = 0; i < 30; i++) { after = await bodyText(); if (!after.includes('mreplay5-eeeeee')) break; await wait(100) }
        }
        ok(clicked === 'ok', 'the trash tab offers 恢复 for a disk batch: ' + clicked)
        ok(toast.includes('已恢复 3 个文件') && toast.includes('磁盘页要重新扫描才会看到它们'), 'a restored batch is announced as restored, with the disk-page hint: ' + (toast || 'no toast'))
        ok(!/恢复失败|batches is not defined/.test(toast), 'a successful restore is not reported as a failure')
        ok(!after.includes('mreplay5-eeeeee'), 'the restored batch leaves the list without a manual refresh')
      } finally {
        await restorePage.close()
      }
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      for (const srv of restoreServers) srv.kill()
    }
  } else {
    console.log('SKIP: restore toast needs Node 21+ (WebSocket)')
  }
}

// A live page, so a check can click and then read the state that follows. The
// DOM dumps below are frozen at load; this is the only way to see an update.
async function openPage(url) {
  const profile = profilePath('cdp')
  const p = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-sandbox',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  children.add(p)
  p.on('close', () => children.delete(p))
  let wsUrl = ''
  p.stderr.on('data', (b) => {
    const m = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+)/.exec(String(b))
    if (m && !wsUrl) wsUrl = m[1]
  })
  for (let i = 0; i < 100 && !wsUrl; i++) await wait(100)
  if (!wsUrl) throw new Error('chrome did not open a debugging port')
  const targets = await (await fetch(wsUrl.replace(/^ws:\/\//, 'http://') + '/json/list')).json()
  const target = targets.find((t) => t.type === 'page')
  if (!target) throw new Error('chrome has no page target')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true })
    ws.addEventListener('error', rej, { once: true })
  })
  let seq = 0
  const pending = new Map()
  ws.addEventListener('message', (e) => {
    const d = JSON.parse(String(e.data))
    const done = pending.get(d.id)
    if (done) { pending.delete(d.id); done(d) }
  })
  const cmd = (method, params) => new Promise((res) => {
    const id = ++seq
    pending.set(id, res)
    ws.send(JSON.stringify({ id, method, params }))
  })
  await cmd('Page.enable', {})
  await cmd('Page.navigate', { url })
  const evaluate = async (expression) => {
    const r = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    const out = r.result || {}
    if (out.exceptionDetails) {
      throw new Error('the page threw: ' + ((out.exceptionDetails.exception && out.exceptionDetails.exception.description) || out.exceptionDetails.text))
    }
    return out.result ? out.result.value : undefined
  }
  return {
    evaluate,
    // Waits for Chrome to exit before deleting the profile: on Windows the
    // directory stays locked until the process is really gone, so removing it
    // right after kill() leaves another 11 MB behind on every run.
    close() {
      try { ws.close() } catch { /* already closed */ }
      return new Promise((resolve) => {
        const done = () => { dropProfile(profile); resolve() }
        if (p.exitCode !== null) return done()
        p.once('close', done)
        try { p.kill() } catch { done() }
        setTimeout(done, 3000).unref()
      })
    },
  }
}

// ── emptying the trash leaves the report tab pointing at files that are gone ─
// The host drops purged paths from the report it publishes, but the page only
// reloaded the trash list. Going back to 扫描结果 still showed every file of
// the batch that had just been permanently deleted, so the next click on it
// could only fail. PURGE_REPORT=1 makes the mock forget purged files the same
// way the host does, and counts /report requests.
{
  const purgeServers = []
  const startPurgeReplay = async (port, kind) => {
    const srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
      env: { ...process.env, PORT: String(port), PURGE_REPORT: kind },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    purgeServers.push(srv)
    let ready = false
    srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
    for (let i = 0; i < 80 && !ready; i++) await wait(100)
    if (!ready) throw new Error('purge report replay server did not start on ' + port)
    return srv
  }
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    try {
      // One batch purged: the two safe files go, the unsure one stays.
      const singlePort = PORT + 22
      await startPurgeReplay(singlePort, 'single')
      const single = await openPage(`http://127.0.0.1:${singlePort}/?mode=tab&tab=trash&stop=6000`)
      try {
        const text = async () => String(await single.evaluate('document.body ? document.body.innerText : ""'))
        const log = async () => (await (await fetch(`http://127.0.0.1:${singlePort}/__log`)).json())
        let shown = ''
        for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('mreplay1-aaaaaa')) break; await wait(100) }
        const before = await log()
        const clickedOne = await single.evaluate(`(() => {
          const card = [...document.querySelectorAll('.sw-card')].find((c) => c.innerText.includes('mreplay1-aaaaaa'))
          const b = card && [...card.querySelectorAll('button')].find((x) => x.textContent.trim() === '彻底删除')
          if (!b) return 'no button'
          b.click()
          return 'ok'
        })()`)
        ok(clickedOne === 'ok', 'the first trash batch offers 彻底删除: ' + clickedOne)
        for (let i = 0; i < 30; i++) {
          if (await single.evaluate("!!document.querySelector('[role=dialog]')")) break
          await wait(100)
        }
        await single.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '永久删除')
          if (b) b.click()
          return 'ok'
        })()`)
        let toast = ''
        for (let i = 0; i < 80; i++) {
          toast = String(await single.evaluate("(() => { const t = document.querySelector('.sw-toast'); return t ? t.textContent : '' })()"))
          if (toast.includes('已彻底删除该批次')) break
          await wait(100)
        }
        ok(toast.includes('已彻底删除该批次，无法恢复。'), 'purging one batch reports it as permanently deleted: ' + (toast || 'no toast'))
        let after = before
        for (let i = 0; i < 60; i++) {
          after = await log()
          if (after.report > before.report) break
          await wait(100)
        }
        ok(after.report > before.report, 'the page asks the host for a fresh report after purging a batch: /report ' + before.report + ' → ' + after.report)
        await single.evaluate(`(() => {
          const b = [...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.includes('扫描结果'))
          if (b) b.click()
          return 'ok'
        })()`)
        let reportText = ''
        for (let i = 0; i < 60; i++) {
          reportText = await text()
          // Wait for the refreshed report, not for one of its names: the old
          // report also says graph-restore.ts, and it shows launch-p4b.ps1
          // for a moment after the tab click until the new state renders.
          if (reportText.includes('graph-restore.ts') && !reportText.includes('launch-p4b.ps1')) break
          await wait(100)
        }
        ok(reportText.includes('graph-restore.ts'), 'after the refresh the remaining candidate is still listed')
        ok(!reportText.includes('launch-p4b.ps1') && !reportText.includes('probe.sh'), 'a purged batch no longer shows its files on the report tab: ' + (reportText.match(/launch-p4b\.ps1|probe\.sh/) || ['clean'])[0])
      } finally {
        await single.close()
      }

      // Every batch purged: the report becomes empty and says so.
      const allPort = PORT + 23
      await startPurgeReplay(allPort, 'all')
      const all = await openPage(`http://127.0.0.1:${allPort}/?mode=tab&tab=trash&stop=6000`)
      try {
        const text = async () => String(await all.evaluate('document.body ? document.body.innerText : ""'))
        const log = async () => (await (await fetch(`http://127.0.0.1:${allPort}/__log`)).json())
        let shown = ''
        for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('全部彻底删除')) break; await wait(100) }
        const before = await log()
        const clickedAll = await all.evaluate(`(() => {
          const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '全部彻底删除')
          if (!b) return 'no button'
          b.click()
          return 'ok'
        })()`)
        ok(clickedAll === 'ok', 'the trash tab offers 全部彻底删除: ' + clickedAll)
        for (let i = 0; i < 30; i++) {
          if (await all.evaluate("!!document.querySelector('[role=dialog]')")) break
          await wait(100)
        }
        await all.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '全部彻底删除')
          if (b) b.click()
          return 'ok'
        })()`)
        let toast = ''
        for (let i = 0; i < 80; i++) {
          toast = String(await all.evaluate("(() => { const t = document.querySelector('.sw-toast'); return t ? t.textContent : '' })()"))
          if (toast.includes('已彻底删除')) break
          await wait(100)
        }
        ok(/已彻底删除 2 个批次.*无法恢复/.test(toast), 'emptying the trash reports the batches as permanently deleted: ' + (toast || 'no toast'))
        let after = before
        for (let i = 0; i < 60; i++) {
          after = await log()
          if (after.report > before.report) break
          await wait(100)
        }
        ok(after.report > before.report, 'the page asks the host for a fresh report after emptying the trash: /report ' + before.report + ' → ' + after.report)
        await all.evaluate(`(() => {
          const b = [...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.includes('扫描结果'))
          if (b) b.click()
          return 'ok'
        })()`)
        let reportText = ''
        for (let i = 0; i < 60; i++) {
          reportText = await text()
          if (reportText.includes('很干净')) break
          await wait(100)
        }
        ok(/很干净，没有发现对话垃圾/.test(reportText), 'the refreshed report says there is nothing left to clean')
        ok(!/launch-p4b\.ps1|probe\.sh|graph-restore\.ts/.test(reportText), 'no purged file is still offered on the report tab: ' + (reportText.match(/launch-p4b\.ps1|probe\.sh|graph-restore\.ts/) || ['clean'])[0])
      } finally {
        await all.close()
      }
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      for (const srv of purgeServers) srv.kill()
    }
  } else {
    console.log('SKIP: purged-report refresh needs Node 21+ (WebSocket)')
  }
}

// ── a finished pass must not swallow the plan buttons ───────────────────────
// With a done job on screen, 看下一批 / 回到最前面 / 重新估算 still rendered,
// loaded another plan page behind the job rows, and 重新分析 then started on
// that silently-loaded page. Each of these buttons has to show its page.
{
  const pagedServers = []
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    try {
      const pagedPort = PORT + 24
      const srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(pagedPort), KEEP_JOB: '1', DEEP_PAGED: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      pagedServers.push(srv)
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('paged deep replay server did not start on ' + pagedPort)
      const at = async (page, expr) => String(await page.evaluate(expr))
      const bodyText = (page) => at(page, 'document.body ? document.body.innerText : ""')
      const log = async () => (await (await fetch(`http://127.0.0.1:${pagedPort}/__log`)).json())

      const page = await openPage(`http://127.0.0.1:${pagedPort}/?mode=tab&tab=deep&keepJob=1&stop=6000`)
      try {
        let shown = ''
        for (let i = 0; i < 100; i++) { shown = await bodyText(page); if (shown.includes('本次分析') && shown.includes('P4b mock launch')) break; await wait(100) }
        ok(shown.includes('本次分析') && shown.includes('P4b mock launch'), 'the kept finished pass is on screen first')
        const before = await log()
        // The pass card can paint before its plan page has loaded: the button
        // is on screen but still disabled for a moment. One headless run read
        // it in that gap and failed "no button" although nothing was wrong.
        let clicked = 'no button'
        for (let i = 0; i < 60; i++) {
          clicked = await at(page, `(() => {
            const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '看下一批' && !x.disabled)
            if (!b) return 'no button'
            b.click(); return 'ok'
          })()`)
          if (clicked === 'ok') break
          await wait(100)
        }
        ok(clicked === 'ok', 'the finished pass still offers 看下一批: ' + clicked)
        let next = ''
        for (let i = 0; i < 80; i++) { next = await bodyText(page); if (next.includes('Second page artwork')) break; await wait(100) }
        ok(next.includes('Second page artwork'), '看下一批 shows the candidates on the next page')
        ok(!next.includes('本次分析') && !next.includes('P4b mock launch'), '看下一批 takes the finished pass off screen instead of hiding the new page behind it')
        ok((await log()).plan > before.plan, 'the page asked the host for the next plan page')
        ok(next.includes('待分析对话') && next.includes('开始分析') && !next.includes('重新分析'), 'the next page reads as an unanalysed batch ready to start')
        const back = await at(page, `(() => {
          const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '回到最前面' && !x.disabled)
          if (!b) return 'no back button'
          b.click(); return 'ok'
        })()`)
        ok(back === 'ok', 'the second page offers 回到最前面: ' + back)
        let first = ''
        for (let i = 0; i < 80; i++) { first = await bodyText(page); if (first.includes('v02a UI smoke') && !first.includes('Second page artwork')) break; await wait(100) }
        ok(first.includes('待分析对话') && first.includes('v02a UI smoke') && !first.includes('本次分析'), '回到最前面 shows the first page of candidates, not the old pass')
      } finally {
        await page.close()
      }

      // Opening the tab again brings the host's finished pass back; 重新估算 is
      // still a plan action and has to surface the refreshed preview it loads.
      const again = await openPage(`http://127.0.0.1:${pagedPort}/?mode=tab&tab=deep&keepJob=1&stop=6000`)
      try {
        let shown = ''
        for (let i = 0; i < 100; i++) { shown = await bodyText(again); if (shown.includes('本次分析') && shown.includes('P4b mock launch')) break; await wait(100) }
        ok(shown.includes('本次分析'), 'reopening the tab adopts the kept pass again')
        const before = await log()
        let clicked = 'no button'
        for (let i = 0; i < 60; i++) {
          clicked = await at(again, `(() => {
            const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '重新估算' && !x.disabled)
            if (!b) return 'no button'
            b.click(); return 'ok'
          })()`)
          if (clicked === 'ok') break
          await wait(100)
        }
        ok(clicked === 'ok', 'a finished pass offers 重新估算: ' + clicked)
        let fresh = ''
        for (let i = 0; i < 80; i++) { fresh = await bodyText(again); if (fresh.includes('待分析对话') && !fresh.includes('本次分析')) break; await wait(100) }
        ok((await log()).plan > before.plan, '重新估算 asks the host for a fresh plan')
        ok(fresh.includes('待分析对话') && fresh.includes('v02a UI smoke') && !fresh.includes('本次分析') && !fresh.includes('重新分析'), '重新估算 shows the refreshed preview instead of keeping the old results over it')
      } finally {
        await again.close()
      }
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      for (const s of pagedServers) s.kill()
    }
  } else {
    console.log('SKIP: finished-pass plan navigation needs Node 21+ (WebSocket)')
  }
}


// ── the error card's retry button must also respect the consent checkbox ──
// A failed /deep/start shows an error card with 重试分析. That button used to
// stay enabled after the user un-ticked 同意把摘要发给模型, so retrying sent the
// summary to the model without the consent they had just withdrawn.
{
  const consentServers = []
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    try {
      const consentPort = PORT + 25
      const srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(consentPort), FAIL_ONCE: 'start' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      consentServers.push(srv)
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('deep consent replay server did not start on ' + consentPort)

      const page = await openPage(`http://127.0.0.1:${consentPort}/?mode=tab&tab=deep&stop=15000`)
      const at = async (expr) => page.evaluate(expr)
      const text = () => at('document.body ? document.body.innerText : ""')
      const log = async () => (await (await fetch(`http://127.0.0.1:${consentPort}/__log`)).json())
      const BOX = 'input[type=checkbox][aria-label="同意把摘要发给模型"]'
      const clickEl = (sel) => `(() => { const b = ${sel}; if (!b) return 'missing'; b.click(); return 'ok' })()`
      const btnState = (label) => `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); return b ? (b.disabled ? 'disabled' : 'enabled') : 'missing' })()`
      try {
        let shown = ''
        for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('同意把摘要发给模型') && shown.includes('开始分析')) break; await wait(100) }
        ok(shown.includes('开始分析') && await at(`!!document.querySelector('${BOX}')`), 'the deep tab shows the plan and its consent checkbox first')

        ok(await at(btnState('开始分析')) === 'disabled', '开始分析 starts out disabled until consent is given')
        ok(await at(clickEl(`document.querySelector('${BOX}')`)) === 'ok', 'the consent checkbox can be ticked')
        let state = ''
        for (let i = 0; i < 40; i++) { state = await at(btnState('开始分析')); if (state === 'enabled') break; await wait(100) }
        ok(state === 'enabled', 'ticking consent enables 开始分析')
        await at(clickEl(`[...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '开始分析')`))

        let retry = ''
        for (let i = 0; i < 80; i++) { retry = await at(btnState('重试分析')); if (retry !== 'missing') break; await wait(100) }
        const failedText = await text()
        ok(retry !== 'missing' && failedText.includes('模型服务返回 502'), 'a failed start shows its error card with 重试分析: ' + (retry === 'missing' ? 'no retry button' : failedText.slice(0, 140)))
        ok((await log()).start === 0, 'the failed start never counted as a run')

        ok(await at(clickEl(`document.querySelector('${BOX}')`)) === 'ok', 'the consent box can be un-ticked again')
        await wait(200)
        const off = await at(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '重试分析'); const c = document.querySelector('${BOX}'); return { consent: !!(c && c.checked), retry: b ? (b.disabled ? 'disabled' : 'enabled') : 'missing' } })()`)
        ok(off.consent === false && off.retry === 'disabled', 'un-ticking consent disables 重试分析 on the error card: ' + JSON.stringify(off))

        ok(await at(clickEl(`document.querySelector('${BOX}')`)) === 'ok', 'consent can be given again')
        for (let i = 0; i < 40; i++) { state = await at(btnState('重试分析')); if (state === 'enabled') break; await wait(100) }
        ok(state === 'enabled', 'ticking consent again lets the user retry')
        const before = await log()
        await at(clickEl(`[...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '重试分析')`))
        let after = before
        for (let i = 0; i < 80; i++) { after = await log(); if (after.start > before.start) break; await wait(100) }
        ok(after.start === before.start + 1, 'the retry starts the deep pass: start ' + before.start + ' → ' + after.start)
        let settled = ''
        for (let i = 0; i < 100; i++) { settled = await text(); if (settled.includes('本次分析') || settled.includes('分析中')) break; await wait(100) }
        ok(!settled.includes('重试分析') && settled.includes('本次分析'), 'after a successful retry the error card is replaced by the pass: ' + (settled.includes('本次分析') ? 'pass shown' : settled.slice(0, 120)))
      } finally {
        await page.close()
      }
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      for (const s of consentServers) s.kill()
    }
  } else {
    console.log('SKIP: deep consent retry needs Node 21+ (WebSocket)')
  }
}

// ── moving files to the trash is not a permanent delete ─────────────────────
// doDelete() asked the progress strip for the 'purge' wording until the first
// /progress answer: "正在彻底删除… 0 / 0". Moving to the recycle bin is
// reversible, and the strip must not tell the user those files are being
// permanently deleted. SLOW_DELETE=1 keeps the POST open so the first paint of
// the strip can be read.
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(PORT + 26), SLOW_DELETE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('slow-delete replay server did not start')
      page = await openPage(`http://127.0.0.1:${PORT + 26}/?mode=tab&tab=report&stop=9000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      let shown = ''
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('一键清理')) break; await wait(100) }
      const clicked = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.indexOf('一键清理') >= 0); if (!b) return 'no button'; b.click(); return 'ok' })()")
      ok(clicked === 'ok', 'the report tab offers 一键清理: ' + clicked)
      let opened = ''
      for (let i = 0; i < 40; i++) {
        opened = await page.evaluate("(() => { const d = document.querySelector('[role=dialog]'); return d ? d.innerText : '' })()")
        if (opened) break
        await wait(100)
      }
      ok(opened.includes('移到回收站'), 'the confirmation names the recycle bin: ' + opened.slice(0, 60))
      const confirmed = await page.evaluate(`(() => {
        const d = document.querySelector('[role=dialog]')
        const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
        if (!b) return 'no confirm'
        b.click()
        return 'ok'
      })()`)
      ok(confirmed === 'ok', 'the confirmation dialog can be accepted: ' + confirmed)
      let during = ''
      for (let i = 0; i < 20; i++) {
        during = String(await page.evaluate("(() => { const s = document.querySelector('[role=status]'); return s ? s.innerText : '' })()"))
        if (during) break
        await wait(20)
      }
      ok(/正在移到回收站/.test(during), 'moving to the recycle bin is shown as moving, not as deleting: ' + (during || 'no status'))
      ok(!/彻底删除/.test(during), 'the strip never says 彻底删除 while a restorable move runs: ' + (during || 'no status'))
      let toast = ''
      for (let i = 0; i < 100; i++) {
        toast = String(await page.evaluate("(() => { const t = document.querySelector('.sw-toast'); return t ? t.textContent : '' })()"))
        if (toast.includes('已移到回收站') || toast.includes('没有文件被移动')) break
        await wait(100)
      }
      ok(toast.includes('已移到回收站'), 'the move finishes with its own toast: ' + (toast || 'no toast'))
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: move wording needs Node 21+ (WebSocket)')
  }
}

// ── answering one model question must not wipe the rest of the review ───────
// Clicking 清理 on a question in the review tab moves that one file and then
// refreshes the report. The host does not keep model verdicts, so that refresh
// is the only place the remaining questions and the moved stats live; it used
// to call load(false) without keepReview and clear all of them. ASK_KEEP=1
// makes the replay review ask about two files and drop only the answered one
// from /report, the way the host does after moving a file to the trash.
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const port = PORT + 27
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(port), ASK_KEEP: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('ask-keep replay server did not start')
      page = await openPage(`http://127.0.0.1:${port}/?mode=tab&tab=review&stop=9000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      const log = async () => (await (await fetch(`http://127.0.0.1:${port}/__log`)).json())
      const askCards = () => page.evaluate("(() => [...document.querySelectorAll('.sw-card')].filter((c) => c.textContent.includes('模型问：')).map((c) => c.textContent))()")
      let shown = ''
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('让模型复核')) break; await wait(100) }
      // The button text is in the SSR markup before React has attached the
      // click handler. Clicking in that gap was a rare no-op (then the ten
      // second review wait timed out); give hydration a beat to finish.
      await wait(500)
      const ran = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '让模型复核'); if (!b) return 'no button'; b.click(); return 'ok' })()")
      ok(ran === 'ok', 'the review tab offers 让模型复核: ' + ran)
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('需要你决定') && shown.includes('late-cache.json')) break; await wait(100) }
      ok(shown.includes('需要你决定') && shown.includes('graph-restore.ts') && shown.includes('late-cache.json'), 'the review asks about both uncertain files')
      let asks = await askCards()
      ok(Array.isArray(asks) && asks.length === 2, 'two questions are waiting for the user: ' + (asks && asks.length))
      const before = await log()
      const clicked = await page.evaluate(`(() => {
        const card = [...document.querySelectorAll('.sw-card')].find((c) => c.textContent.includes('模型问：') && c.textContent.includes('graph-restore.ts'))
        const b = card && [...card.querySelectorAll('button')].find((x) => x.textContent.trim() === '清理')
        if (!b) return 'no button'
        b.click()
        return 'ok'
      })()`)
      ok(clicked === 'ok', 'the first uncertain file offers 清理: ' + clicked)
      let toast = ''
      for (let i = 0; i < 80; i++) {
        toast = String(await page.evaluate("(() => { const t = document.querySelector('.sw-toast'); return t ? t.textContent : '' })()"))
        if (toast.includes('已移到回收站')) break
        await wait(100)
      }
      ok(toast.includes('已移到回收站'), 'cleaning one uncertain file reports it moved: ' + (toast || 'no toast'))
      let afterLog = before
      for (let i = 0; i < 80; i++) {
        afterLog = await log()
        if (afterLog.report > before.report) break
        await wait(100)
      }
      ok(afterLog.report > before.report, 'the page re-reads the report after moving one file: /report ' + before.report + ' → ' + afterLog.report)
      await wait(500)
      const after = await text()
      ok(after.includes('需要你决定') && after.includes('late-cache.json'), 'the remaining question survives the refresh that follows the move')
      asks = await askCards()
      ok(Array.isArray(asks) && asks.length === 1 && !asks[0].includes('graph-restore.ts'), 'only the answered question leaves the ask list: ' + (asks && asks.length) + ' left')
      ok(/待你决定\s*1 项/.test(after), 'the review still counts the one question left open: ' + (after.match(/待你决定[\s\S]{0,16}/) || ['missing'])[0].replace(/\s+/g, ' '))
      ok(/已移入回收站\s*1 项\s*1\.7 KB/.test(after), 'the moved stat counts the answered file and adds its size: ' + (after.match(/已移入回收站[\s\S]{0,28}/) || ['missing'])[0].replace(/\s+/g, ' '))
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: review answer refresh needs Node 21+ (WebSocket)')
  }
}

// ── a review cleanup that moved nothing must say so and keep its question ────
// POST /delete answers 200 even when the file is already gone: quarantine
// reports it per-file as failed reason "gone" and moved stays []. answerAsk
// used to ignore the response, delete the ask and count its bytes as moved.
// ASK_GONE=1 replays that host answer while ASK_KEEP=1 supplies two questions.
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const port = PORT + 30
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(port), ASK_KEEP: '1', ASK_GONE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('ask-gone replay server did not start')
      page = await openPage(`http://127.0.0.1:${port}/?mode=tab&tab=review&stop=9000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      const askCards = () => page.evaluate("(() => [...document.querySelectorAll('.sw-card')].filter((c) => c.textContent.includes('模型问：')).map((c) => c.textContent))()")
      let shown = ''
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('让模型复核')) break; await wait(100) }
      // The button text is in the SSR markup before React has attached the
      // click handler. Clicking in that gap was a rare no-op (then the ten
      // second review wait timed out); give hydration a beat to finish.
      await wait(500)
      const ran = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '让模型复核'); if (!b) return 'no button'; b.click(); return 'ok' })()")
      ok(ran === 'ok', 'the replay page for a gone question offers 让模型复核: ' + ran)
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('需要你决定') && shown.includes('late-cache.json')) break; await wait(100) }
      let asks = await askCards()
      ok(Array.isArray(asks) && asks.length === 2, 'two questions wait before the gone answer: ' + (asks && asks.length))
      const clicked = await page.evaluate(`(() => {
        const card = [...document.querySelectorAll('.sw-card')].find((c) => c.textContent.includes('模型问：') && c.textContent.includes('graph-restore.ts'))
        const b = card && [...card.querySelectorAll('button')].find((x) => x.textContent.trim() === '清理')
        if (!b) return 'no button'
        b.click()
        return 'ok'
      })()`)
      ok(clicked === 'ok', 'the gone question still offers 清理: ' + clicked)
      let toast = ''
      for (let i = 0; i < 80; i++) {
        toast = String(await page.evaluate("(() => { const t = document.querySelector('.sw-toast'); return t ? t.textContent : '' })()"))
        if (toast.includes('已移到回收站') || toast.includes('没有文件被移动')) break
        await wait(100)
      }
      ok(toast.includes('没有文件被移动'), 'a review cleanup that moved nothing says so: ' + (toast || 'no toast'))
      ok(!toast.includes('已移到回收站'), 'and does not claim the gone file moved to the trash: ' + toast)
      await wait(500)
      const after = await text()
      asks = await askCards()
      ok(Array.isArray(asks) && asks.length === 2 && asks.some((c) => c.includes('graph-restore.ts')),
        'the question whose file was already gone stays on screen: ' + (asks && asks.length) + ' left')
      ok(/待你决定\s*2 项/.test(after), 'the review still counts both questions open after the failed cleanup: ' + (after.match(/待你决定[\s\S]{0,16}/) || ['missing'])[0].replace(/\s+/g, ' '))
      ok(!/已移入回收站\s*1 项/.test(after), 'the failed cleanup is not counted in the moved stat: ' + (after.match(/已移入回收站[\s\S]{0,24}/) || ['missing'])[0].replace(/\s+/g, ' '))
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: review gone answer needs Node 21+ (WebSocket)')
  }
}

// ── a deep clean must refresh the report it publishes to other tabs ──────────
// The host forgets moved paths in its published report and kept deep pass
// (forgetPaths). The deep tab used to update only the trash list, so switching
// to 扫描结果 still offered the very files that had just been moved to the
// recycle bin. DEEP_CLEAN=1 replays that host behaviour for a deep delete of
// the three safe sweep items from the kept pass.
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const port = PORT + 29
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(port), KEEP_JOB: '1', DEEP_CLEAN: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('deep clean replay server did not start')
      page = await openPage(`http://127.0.0.1:${port}/?mode=tab&tab=deep&keepJob=1&stop=6000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      const log = async () => (await (await fetch(`http://127.0.0.1:${port}/__log`)).json())
      let shown = ''
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('本次分析') && shown.includes('全部清理')) break; await wait(100) }
      ok(shown.includes('本次分析') && shown.includes('全部清理'), 'the kept deep pass offers its sweep to clean')
      const before = await log()
      const clicked = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '全部清理' && !x.disabled); if (!b) return 'no button'; b.click(); return 'ok' })()")
      ok(clicked === 'ok', 'the deep sweep offers 全部清理: ' + clicked)
      let opened = ''
      for (let i = 0; i < 40; i++) {
        opened = await page.evaluate("(() => { const d = document.querySelector('[role=dialog]'); return d ? d.innerText : '' })()")
        if (opened) break
        await wait(100)
      }
      ok(opened.includes('移到回收站'), 'a deep clean asks for confirmation first: ' + (opened || 'no dialog').slice(0, 60))
      const confirmed = await page.evaluate(`(() => {
        const d = document.querySelector('[role=dialog]')
        const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
        if (!b) return 'no confirm'
        b.click()
        return 'ok'
      })()`)
      ok(confirmed === 'ok', 'the deep clean confirmation can be accepted: ' + confirmed)
      let toast = ''
      for (let i = 0; i < 100; i++) {
        toast = await page.evaluate("(() => { const t = document.querySelector('.sw-toast'); return t ? t.textContent : '' })()")
        if (toast.includes('已移到回收站')) break
        await wait(100)
      }
      ok(toast.includes('已移到回收站'), 'the deep clean reports the move: ' + (toast || 'no toast'))
      let after = before
      for (let i = 0; i < 60; i++) {
        after = await log()
        if (after.report > before.report) break
        await wait(100)
      }
      ok(after.report > before.report, 'the page re-reads the host report after a deep clean: /report ' + before.report + ' → ' + after.report)
      const tabClicked = await page.evaluate("(() => { const b = [...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.includes('扫描结果')); if (!b) return 'no tab'; b.click(); return 'ok' })()")
      ok(tabClicked === 'ok', 'the report tab can be opened after a deep clean: ' + tabClicked)
      let reportText = ''
      for (let i = 0; i < 30; i++) { reportText = await text(); if (reportText.includes('graph-restore.ts')) break; await wait(100) }
      ok(reportText.includes('graph-restore.ts'), 'the report still lists the file the deep pass did not move')
      ok(!/launch-p4b\.ps1|probe\.sh|start-p4b-mock\.ps1/.test(reportText), 'no file moved by the deep clean is still offered on the report tab: ' + (reportText.match(/launch-p4b\.ps1|probe\.sh|start-p4b-mock\.ps1/g) || ['none']).join(', '))
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: deep clean report refresh needs Node 21+ (WebSocket)')
  }
}

// ── a disk selection must not outlive the row it points at ───────────────────
// While a disk review is running the page polls /disk/status every 1.5 s. If
// another tab (or the review itself) removes a file the user has ticked, the
// next poll has no row for that key. The bottom strip used to keep counting it:
// "已选 1 项 · 0 B" with nothing ticked, and 移到回收站 silently did nothing
// because the dialog found no picked rows. DISK_STATE=pruneSel holds a running
// job open; ?prune=1 makes the next status answer drop the ticked temp file.
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const port = PORT + 28
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(port), DISK_STATE: 'pruneSel' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('prune-selection replay server did not start')
      page = await openPage(`http://127.0.0.1:${port}/?mode=disk&stop=6000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      let shown = ''
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('msi9f2')) break; await wait(100) }
      ok(shown.includes('msi9f2'), 'the disk tab lists the temp file before anything is ticked')
      const picked = await page.evaluate("(() => { const b = [...document.querySelectorAll('input[type=checkbox]')].find((x) => !x.getAttribute('aria-label')); if (!b) return 'no row checkbox'; b.click(); return 'ok' })()")
      ok(picked === 'ok', 'the temp file row can be ticked: ' + picked)
      for (let i = 0; i < 30; i++) { shown = await text(); if (shown.includes('已选 1 项')) break; await wait(100) }
      ok(shown.includes('已选 1 项'), 'ticking the row shows the selection strip: ' + (shown.match(/已选[^\n]*/) || ['none'])[0])
      await page.evaluate("fetch('/plugins/dsh-sweeper/disk/status?prune=1').then((r) => r.json()).then((j) => j.rows.length)")
      for (let i = 0; i < 30; i++) { shown = await text(); if (!shown.includes('msi9f2')) break; await wait(200) }
      ok(!shown.includes('msi9f2'), 'after the next status poll the removed file is no longer listed')
      await wait(300)
      shown = await text()
      const controls = await page.evaluate("(() => ({ checked: [...document.querySelectorAll('input[type=checkbox]:checked')].filter((x) => !x.getAttribute('aria-label')).length, clear: [...document.querySelectorAll('button')].some((x) => x.textContent.trim() === '清除选择') }))()")
      ok(!shown.includes('已选 '), 'a selection whose row vanished in a refresh is dropped instead of showing 已选 1 项 · 0 B: ' + (shown.match(/已选[^\n]*/) || ['no selection strip'])[0])
      ok(controls.checked === 0 && controls.clear === false, 'no selection control outlives the row it pointed at: ' + JSON.stringify(controls))
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: disk selection pruning needs Node 21+ (WebSocket)')
  }
}

// ── a report-tab cleanup must also refresh the kept deep pass ────────────────
// The host forgets moved paths from the report and from the kept deep job
// (forgetPaths). If a finished pass was already adopted on mount, the page used
// to re-read only /report, so switching to 深度清理 still offered rows that
// were in the recycle bin and clicking one failed with "not in the current
// deep results". REPORT_DELETE_DEEP=1 replays the host forgetting moved rows
// from keptJob().
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const port = PORT + 31
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(port), KEEP_JOB: '1', REPORT_DELETE_DEEP: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('post-clean deep refresh replay server did not start')
      page = await openPage(`http://127.0.0.1:${port}/?mode=tab&tab=report&stop=9000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      const log = async () => (await (await fetch(`http://127.0.0.1:${port}/__log`)).json())
      let shown = ''
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('一键清理')) break; await wait(100) }
      ok(shown.includes('一键清理 2 项'), 'the report tab offers its two safe rows to clean: ' + (shown.match(/一键清理[^\n]*/) || ['missing'])[0])
      await wait(400)
      const before = await log()
      const clicked = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.indexOf('一键清理') >= 0); if (!b) return 'no button'; b.click(); return 'ok' })()")
      ok(clicked === 'ok', 'the report one-click cleanup can be opened: ' + clicked)
      let opened = ''
      for (let i = 0; i < 40; i++) {
        opened = await page.evaluate("(() => { const d = document.querySelector('[role=dialog]'); return d ? d.innerText : '' })()")
        if (opened) break
        await wait(100)
      }
      ok(opened.includes('移到回收站'), 'the report cleanup asks for confirmation first: ' + (opened || 'no dialog').slice(0, 60))
      const confirmed = await page.evaluate(`(() => {
        const d = document.querySelector('[role=dialog]')
        const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
        if (!b) return 'no confirm'
        b.click()
        return 'ok'
      })()`)
      ok(confirmed === 'ok', 'the report cleanup confirmation can be accepted: ' + confirmed)
      let toast = ''
      for (let i = 0; i < 100; i++) {
        toast = String(await page.evaluate("(() => { const t = document.querySelector('.sw-toast'); return t ? t.textContent : '' })()"))
        if (toast.includes('已移到回收站')) break
        await wait(100)
      }
      ok(toast.includes('已移到回收站'), 'the report cleanup reports the move: ' + (toast || 'no toast'))
      let after = before
      for (let i = 0; i < 80; i++) { after = await log(); if (after.report > before.report) break; await wait(100) }
      ok(after.report > before.report, 'the page re-reads the report after the cleanup: /report ' + before.report + ' → ' + after.report)
      const tabClicked = await page.evaluate("(() => { const b = [...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.includes('深度清理')); if (!b) return 'no tab'; b.click(); return 'ok' })()")
      ok(tabClicked === 'ok', 'the deep tab can be opened after a report cleanup: ' + tabClicked)
      let deepText = ''
      for (let i = 0; i < 60; i++) { deepText = await text(); if (deepText.includes('start-p4b-mock.ps1') && !/launch-p4b\.ps1|probe\.sh/.test(deepText)) break; await wait(100) }
      ok(deepText.includes('start-p4b-mock.ps1'), 'the deep pass still offers the sweep row that was not moved: ' + (deepText.match(/start-p4b-mock\.ps1/) || ['missing'])[0])
      ok(!/launch-p4b\.ps1|probe\.sh/.test(deepText), 'after a report cleanup the kept deep pass no longer offers the moved rows: ' + (deepText.match(/launch-p4b\.ps1|probe\.sh/g) || ['none']).join(', '))
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: report cleanup deep refresh needs Node 21+ (WebSocket)')
  }
}

// ── a stale 409 from the deep, extra or ask cleanup must really rescan ──────
// These three clicks all explain a 409 via humanReason ("正在重新扫描") but
// their catch blocks only showed a danger toast and never called load(true).
// The old token stays on screen, so the retry can only fail again. STALE=409
// is checked before the mock's success branches for these same delete flows;
// each check reads /__log to tell a real re-read from a toast that only says so.
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const runStaleClean = async (name, port, extra, url, drive) => {
      let srv = null
      let page = null
      try {
        srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
          env: { ...process.env, PORT: String(port), STALE: '409', ...extra },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let ready = false
        srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
        for (let i = 0; i < 80 && !ready; i++) await wait(100)
        if (!ready) throw new Error(name + ' stale replay server did not start')
        page = await openPage(`http://127.0.0.1:${port}${url}`)
        const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
        const log = async () => (await (await fetch(`http://127.0.0.1:${port}/__log`)).json())
        await drive(page, text, log)
      } catch (e) {
        fails.push(String(e && e.message ? e.message : e))
        console.log('FAIL ' + e.message)
      } finally {
        if (page) await page.close()
        if (srv) srv.kill()
      }
    }
    const waitToast = async (page, until) => {
      let toast = ''
      for (let i = 0; i < 80; i++) {
        toast = String(await page.evaluate("(() => { const t = document.querySelector('.sw-toast'); return t ? t.textContent : '' })()"))
        if (until.test(toast)) break
        await wait(100)
      }
      return toast
    }
    const toastSaysRescan = (name, toast) => {
      ok(toast.includes('正在重新扫描') && !toast.includes('清理失败'),
        'a stale ' + name + ' cleanup says it is rescanning, not a failed cleanup: ' + (toast || 'no toast'))
    }
    const reportReread = async (name, page, log, before) => {
      let after = before
      for (let i = 0; i < 80; i++) { after = await log(); if (after.report > before.report) break; await wait(100) }
      ok(after.report > before.report, 'a stale ' + name + ' cleanup really re-reads /report: ' + before.report + ' → ' + after.report)
    }

    await runStaleClean('deep', PORT + 32, { KEEP_JOB: '1', DEEP_CLEAN: '1' }, '/?mode=tab&tab=deep&keepJob=1&stop=9000',
      async (page, text, log) => {
        let shown = ''
        for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('本次分析') && shown.includes('全部清理')) break; await wait(100) }
        ok(shown.includes('全部清理'), 'the stale-deep replay starts with a kept pass: ' + (shown.match(/全部清理/) || ['missing'])[0])
        const before = await log()
        const clicked = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '全部清理' && !x.disabled); if (!b) return 'no button'; b.click(); return 'ok' })()")
        ok(clicked === 'ok', 'the deep sweep can open its confirmation: ' + clicked)
        for (let i = 0; i < 40; i++) { if (await page.evaluate("!!document.querySelector('[role=dialog]')")) break; await wait(100) }
        const confirmed = await page.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          if (!b) return 'no confirm'
          b.click()
          return 'ok'
        })()`)
        ok(confirmed === 'ok', 'the deep sweep confirmation can be accepted: ' + confirmed)
        const toast = await waitToast(page, /正在重新扫描|清理失败|已移到回收站/)
        toastSaysRescan('deep', toast)
        await reportReread('deep', page, log, before)
      })

    await runStaleClean('extra', PORT + 33, { EXTRA: '1' }, '/?mode=tab&tab=review&stop=9000',
      async (page, text, log) => {
        let shown = ''
        for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('让模型复核')) break; await wait(100) }
        await wait(500)
        const ran = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '让模型复核'); if (!b) return 'no button'; b.click(); return 'ok' })()")
        ok(ran === 'ok', 'the extra stale replay offers 让模型复核: ' + ran)
        for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('模型建议 · 可选清理') && shown.includes('a.mjs')) break; await wait(100) }
        ok(shown.includes('模型建议 · 可选清理') && shown.includes('a.mjs'), 'the replay shows the two optional suggestions')
        const picked = await page.evaluate("(() => { const x = [...document.querySelectorAll('input[type=checkbox]')].find((c) => String(c.getAttribute('aria-label') || '').endsWith('a.mjs')); if (!x) return 'no checkbox'; x.click(); return 'ok' })()")
        ok(picked === 'ok', 'an optional suggestion can be ticked: ' + picked)
        for (let i = 0; i < 40; i++) { shown = await text(); if (shown.includes('清理选中 1 项')) break; await wait(100) }
        const before = await log()
        const opened = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '清理选中 1 项'); if (!b) return 'no button'; b.click(); return 'ok' })()")
        ok(opened === 'ok', 'the optional selection opens its confirmation: ' + opened)
        for (let i = 0; i < 40; i++) { if ((await page.evaluate("(() => { const d = document.querySelector('[role=dialog]'); return d ? d.innerText : '' })()")).includes('清理模型建议的文件')) break; await wait(100) }
        const confirmed = await page.evaluate(`(() => {
          const d = document.querySelector('[role=dialog]')
          const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
          if (!b) return 'no confirm'
          b.click()
          return 'ok'
        })()`)
        ok(confirmed === 'ok', 'the optional cleanup confirmation can be accepted: ' + confirmed)
        const toast = await waitToast(page, /正在重新扫描|清理失败|已移到回收站/)
        toastSaysRescan('extra', toast)
        await reportReread('extra', page, log, before)
      })

    await runStaleClean('ask', PORT + 34, { ASK_KEEP: '1' }, '/?mode=tab&tab=review&stop=9000',
      async (page, text, log) => {
        let shown = ''
        for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('让模型复核')) break; await wait(100) }
        await wait(500)
        const ran = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '让模型复核'); if (!b) return 'no button'; b.click(); return 'ok' })()")
        ok(ran === 'ok', 'the ask stale replay offers 让模型复核: ' + ran)
        for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('需要你决定') && shown.includes('late-cache.json')) break; await wait(100) }
        ok(shown.includes('需要你决定') && shown.includes('graph-restore.ts') && shown.includes('late-cache.json'), 'the review asks about both uncertain files before the stale answer')
        const before = await log()
        const clicked = await page.evaluate(`(() => {
          const card = [...document.querySelectorAll('.sw-card')].find((c) => c.textContent.includes('模型问：') && c.textContent.includes('graph-restore.ts'))
          const b = card && [...card.querySelectorAll('button')].find((x) => x.textContent.trim() === '清理')
          if (!b) return 'no button'
          b.click()
          return 'ok'
        })()`)
        ok(clicked === 'ok', 'the stale ask still offers 清理: ' + clicked)
        const toast = await waitToast(page, /正在重新扫描|清理失败|已移到回收站/)
        toastSaysRescan('ask', toast)
        await reportReread('ask', page, log, before)
      })
  } else {
    console.log('SKIP: stale deep/extra/ask cleanup rescan needs Node 21+ (WebSocket)')
  }
}

// ── a partially failed deep clean must not look like a green success ────────
// DEEP_CLEAN_PARTIAL=1 replays one sweep file being held open while the other
// two go to the recycle bin. The old deep cleanup reported only the moved
// files as a green success, hid the skipped row's reason, and unticked every
// row including the one that was still there and needs a retry.
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const port = PORT + 35
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(port), KEEP_JOB: '1', DEEP_CLEAN: '1', DEEP_CLEAN_PARTIAL: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('deep clean partial replay server did not start')
      page = await openPage(`http://127.0.0.1:${port}/?mode=tab&tab=deep&keepJob=1&stop=9000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      let shown = ''
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('本次分析') && shown.includes('全部清理')) break; await wait(100) }
      ok(shown.includes('全部清理') && shown.includes('launch-p4b.ps1') && shown.includes('probe.sh'), 'the partial-deep-clean replay starts with the three sweep rows')
      const picked = await page.evaluate("(() => { const x = [...document.querySelectorAll('input[type=checkbox]')].find((c) => String(c.getAttribute('aria-label') || '').startsWith('全选 ')); if (!x) return 'no select-all'; x.click(); return 'ok' })()")
      ok(picked === 'ok', 'the deep sweep can be selected for a partial cleanup: ' + picked)
      for (let i = 0; i < 40; i++) { shown = await text(); if (shown.includes('已选 3 项')) break; await wait(100) }
      ok(shown.includes('已选 3 项'), 'ticking all three sweep rows shows the deep selection strip: ' + (shown.match(/已选[^\n]*/) || ['missing'])[0])
      const opened = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站' && !x.disabled); if (!b) return 'no button'; b.click(); return 'ok' })()")
      ok(opened === 'ok', 'the deep selection opens its confirmation: ' + opened)
      for (let i = 0; i < 40; i++) { if (await page.evaluate("!!document.querySelector('[role=dialog]')")) break; await wait(100) }
      const confirmed = await page.evaluate(`(() => {
        const d = document.querySelector('[role=dialog]')
        const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
        if (!b) return 'no confirm'
        b.click()
        return 'ok'
      })()`)
      ok(confirmed === 'ok', 'the partial deep-clean confirmation can be accepted: ' + confirmed)
      let ui = null
      for (let i = 0; i < 100; i++) {
        ui = await page.evaluate(`(() => { const t = document.querySelector('.sw-toast'); return { toast: t ? t.textContent : '', tone: t ? getComputedStyle(t).borderLeftColor : '', body: document.body.innerText, checked: [...document.querySelectorAll('input[type=checkbox]')].filter((c) => c.checked && String(c.getAttribute('aria-label') || '').startsWith('选择 ')).map((c) => String(c.getAttribute('aria-label') || '')) } })()`)
        if (ui.toast.includes('已移到回收站') || ui.toast.includes('没有文件被移动')) break
        await wait(100)
      }
      ok(ui.toast.includes('已移到回收站：2 个文件') && ui.toast.includes('1 个跳过'),
        'a partially failed deep clean reports the moved files and the skipped one: ' + (ui.toast || 'no toast'))
      ok(ui.toast.includes('还有程序在用这个文件'),
        'a partially failed deep clean names why the skipped row stayed: ' + (ui.toast || 'no toast'))
      ok(ui.tone !== 'rgb(63, 185, 80)' && ui.tone !== '',
        'a partially failed deep clean uses the warning tone, not the success green: ' + ui.tone)
      ok(ui.checked.length === 1 && ui.checked[0].endsWith('launch-p4b.ps1'),
        'only the deep-clean row that failed its move stays selected for a retry: ' + (ui.checked.join(' | ') || 'none selected'))
      ok(ui.body.includes('已选 1 项'), 'the deep selection strip still counts the failed row: ' + (ui.body.match(/已选[^\n]*/) || ['missing'])[0])
      ok(ui.body.includes('launch-p4b.ps1') && !/probe\.sh|start-p4b-mock\.ps1/.test(ui.body),
        'the deep list keeps the failed row and drops the two that moved: ' + (ui.body.match(/launch-p4b\.ps1|probe\.sh|start-p4b-mock\.ps1/g) || ['none']).join(', '))
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: partial deep clean needs Node 21+ (WebSocket)')
  }
}


// ── a purge answered 404 by another tab must refresh the kept tabs too ───────
// PURGE_GONE=1 with PURGE_REPORT=single: the click reaches the host after
// another tab has already permanently deleted this batch. The warning says
// "正在刷新", so the report and any kept deep pass must actually be re-read;
// the old branch only called loadTrash().
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const port = PORT + 36
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(port), PURGE_REPORT: 'single', PURGE_GONE: '1', KEEP_JOB: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('purge gone replay server did not start on ' + port)
      page = await openPage(`http://127.0.0.1:${port}/?mode=tab&tab=trash&keepJob=1&stop=9000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      const log = async () => (await (await fetch(`http://127.0.0.1:${port}/__log`)).json())
      let shown = ''
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('mreplay1-aaaaaa') && shown.includes('彻底删除')) break; await wait(100) }
      ok(shown.includes('mreplay1-aaaaaa'), 'the already-purged replay starts with the batch still shown in the trash')
      const before = await log()
      const clicked = await page.evaluate(`(() => {
        const card = [...document.querySelectorAll('.sw-card')].find((c) => c.innerText.includes('mreplay1-aaaaaa'))
        const b = card && [...card.querySelectorAll('button')].find((x) => x.textContent.trim() === '彻底删除')
        if (!b) return 'no button'
        b.click()
        return 'ok'
      })()`)
      ok(clicked === 'ok', 'the vanished batch still offers its purge button: ' + clicked)
      for (let i = 0; i < 30; i++) {
        if (await page.evaluate("!!document.querySelector('[role=dialog]')")) break
        await wait(100)
      }
      await page.evaluate(`(() => {
        const d = document.querySelector('[role=dialog]')
        const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '永久删除')
        if (b) b.click()
        return 'ok'
      })()`)
      let toast = ''
      for (let i = 0; i < 80; i++) {
        toast = String(await page.evaluate("(() => { const t = document.querySelector('.sw-toast'); return t ? t.textContent : '' })()"))
        if (toast.includes('已经不在回收站里了')) break
        await wait(100)
      }
      ok(toast.includes('这一批已经不在回收站里了，正在刷新。'), 'an already-purged batch closes its dialog and promises a refresh: ' + (toast || 'no toast'))
      let after = before
      for (let i = 0; i < 60; i++) {
        after = await log()
        if (after.report > before.report) break
        await wait(100)
      }
      ok(after.report > before.report, 'a 404 purge asks for a fresh report after promising one: /report ' + before.report + ' → ' + after.report)
      await page.evaluate(`(() => {
        const b = [...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.includes('扫描结果'))
        if (b) b.click()
        return 'ok'
      })()`)
      let reportText = ''
      for (let i = 0; i < 60; i++) {
        reportText = await text()
        if (reportText.includes('graph-restore.ts') && !reportText.includes('launch-p4b.ps1')) break
        await wait(100)
      }
      ok(!reportText.includes('launch-p4b.ps1') && !reportText.includes('probe.sh'), 'after a 404 purge the report tab no longer offers files another tab deleted: ' + (reportText.match(/launch-p4b\.ps1|probe\.sh/g) || ['clean']).join(', '))
      ok(reportText.includes('graph-restore.ts'), 'the surviving unsure row is still listed in the report after the 404 refresh')
      await page.evaluate(`(() => {
        const b = [...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.includes('深度清理'))
        if (b) b.click()
        return 'ok'
      })()`)
      let deepText = ''
      for (let i = 0; i < 60; i++) {
        deepText = await text()
        if (deepText.includes('start-p4b-mock.ps1') && !/launch-p4b\.ps1|probe\.sh/.test(deepText)) break
        await wait(100)
      }
      ok(deepText.includes('start-p4b-mock.ps1'), 'the kept deep pass still offers the sweep row that was not moved: ' + (deepText.match(/start-p4b-mock\.ps1/) || ['missing'])[0])
      ok(!/launch-p4b\.ps1|probe\.sh/.test(deepText), 'after a 404 purge the kept deep pass no longer offers files another tab deleted: ' + (deepText.match(/launch-p4b\.ps1|probe\.sh/g) || ['none']).join(', '))
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: 404 purge refresh needs Node 21+ (WebSocket)')
  }
}


// ── a review auto-clean that skipped a file must not be announced as done ───
// REVIEW_PARTIAL=1: the model marks two safe files for automatic cleanup; the
// host moves one and leaves the other because its size changed after the scan.
// The page used to show a green "模型判定完成：自动清理 1 项" and never
// mention the file that was left behind (review.failed was not rendered).
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const port = PORT + 37
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(port), REVIEW_PARTIAL: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('partial review replay server did not start on ' + port)
      page = await openPage(`http://127.0.0.1:${port}/?mode=tab&tab=review&stop=9000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      let shown = ''
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('让模型复核')) break; await wait(100) }
      await wait(500)
      const ran = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '让模型复核'); if (!b) return 'no button'; b.click(); return 'ok' })()")
      ok(ran === 'ok', 'the partial review replay offers 让模型复核: ' + ran)
      let ui = null
      for (let i = 0; i < 100; i++) {
        ui = await page.evaluate(`(() => { const t = document.querySelector('.sw-toast'); return { toast: t ? t.textContent : '', tone: t ? getComputedStyle(t).borderLeftColor : '', body: document.body ? document.body.innerText : '' } })()`)
        if (ui.toast.includes('模型判定完成')) break
        await wait(100)
      }
      ok(ui.toast.includes('1 个跳过'), 'a review whose auto-clean skipped a file says so in the toast: ' + (ui.toast || 'no toast'))
      ok(ui.toast.includes('扫描之后文件大小变了'), 'the review toast names why the file was left in place: ' + (ui.toast || 'no toast'))
      ok(ui.tone !== 'rgb(63, 185, 80)' && ui.tone !== '', 'a partly failed review cleanup uses a warning colour: ' + ui.tone)
      ok(/已移入回收站\s*1 项/.test(ui.body), 'the moved stat still counts only the file that really moved: ' + (ui.body.match(/已移入回收站[\s\S]{0,24}/) || ['missing'])[0].replace(/\s+/g, ' '))
      ok(/1 个文件没有移动/.test(ui.body) && ui.body.includes('扫描之后文件大小变了'), 'the review view keeps the skipped file notice after the toast: ' + (ui.body.match(/[^\n]*没有移动[^\n]*/) || ['missing'])[0])
      await page.evaluate(`(() => {
        const b = [...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.includes('扫描结果'))
        if (b) b.click()
        return 'ok'
      })()`)
      let reportText = ''
      for (let i = 0; i < 60; i++) {
        reportText = await text()
        if (reportText.includes('graph-restore.ts') && !reportText.includes('launch-p4b.ps1')) break
        await wait(100)
      }
      ok(reportText.includes('probe.sh') && !reportText.includes('launch-p4b.ps1'), 'the skipped file stays in the report while the moved one is gone: ' + (reportText.match(/launch-p4b\.ps1|probe\.sh/g) || ['none']).join(', '))
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: partial review toast needs Node 21+ (WebSocket)')
  }
}


// ── a failed review that was already billed must say what it cost ────────────
// REVIEW_FAIL=1: /review answers 502 with a usage record; the provider charged
// the attempt even though the stream dropped before an answer arrived.
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const port = PORT + 38
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(port), REVIEW_FAIL: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('failed review replay server did not start on ' + port)
      page = await openPage(`http://127.0.0.1:${port}/?mode=tab&tab=review&stop=9000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      let shown = ''
      for (let i = 0; i < 100; i++) { shown = await text(); if (shown.includes('让模型复核')) break; await wait(100) }
      await wait(500)
      const ran = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '让模型复核'); if (!b) return 'no button'; b.click(); return 'ok' })()")
      ok(ran === 'ok', 'the failed review replay offers 让模型复核: ' + ran)
      let body = ''
      for (let i = 0; i < 100; i++) {
        body = await text()
        if (body.includes('复核没有完成')) break
        await wait(100)
      }
      ok(body.includes('复核没有完成'), 'a failed review still shows the error card: ' + (body.match(/[^\n]*没有完成[^\n]*/) || ['missing'])[0])
      ok(body.includes('本次已消耗 1,100 tokens'), 'a failed review shows the tokens already spent: ' + (body.match(/[^\n]*已消耗[^\n]*/) || ['missing'])[0])
      ok(body.includes('输入 900') && body.includes('输出 200'), 'the failed-review bill splits input and output tokens')
      ok(body.includes('已经计费'), 'the failed review says the spent tokens are billed')
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: failed review usage needs Node 21+ (WebSocket)')
  }
}


// ── a short host connection blip must not turn a running pass into 已中断 ─────
// DEEP_STATUS_FLAKY=3: after one good answer the next three /deep/status polls
// get HTTP 500, then real answers resume. The host never lost the paid pass;
// the page must keep polling and eventually show the real completed result.
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const port = PORT + 39
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(port), DEEP_STATUS_FLAKY: '3' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('flaky deep status replay server did not start on ' + port)
      page = await openPage(`http://127.0.0.1:${port}/?mode=deep&stop=12000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      let body = ''
      let sawRetry = false
      let sawLost = false
      let finished = false
      let retryLine = ''
      for (let i = 0; i < 140; i++) {
        body = await text()
        if (body.includes('暂时连不上后台，正在自动重试')) {
          sawRetry = true
          if (!retryLine) retryLine = (body.match(/[^\n]*重试[^\n]*/) || [''])[0]
        }
        if (body.includes('已中断') || body.includes('这次分析的进度已经看不到了')) sawLost = true
        if (body.includes('重新分析') && body.includes('实际约 10,200 tokens（输入 9,000 / 输出 1,200）')) { finished = true; break }
        await wait(100)
      }
      ok(sawRetry, 'a short deep-status outage says it is retrying without calling the pass interrupted: ' + (retryLine || 'no retrying hint'))
      ok(!sawLost, 'a brief deep-status outage never marks the running pass interrupted')
      ok(finished, 'the section recovers after the status endpoint returns and shows the completed result')
      ok(sawRetry && !body.includes('暂时连不上后台，正在自动重试'), 'the retrying hint disappears after the next good status arrives')
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: a brief deep-status outage needs Node 21+ (WebSocket)')
  }
}


// ── a short blip in the disk-status poll must not leave an old error banner ───
// DISK_REVIEWING=1 keeps the mock review running; DISK_STATUS_FLAKY=1 makes
// the poll after the first good status fail once. The job never stopped, so
// once /disk/status answers again the red error must disappear with the list.
{
  if (typeof WebSocket === 'function' && typeof fetch === 'function') {
    const port = PORT + 42
    let srv = null
    let page = null
    try {
      srv = spawn(process.execPath, [path.join(here, 'server.mjs')], {
        env: { ...process.env, PORT: String(port), DISK_REVIEWING: '1', DISK_STATUS_FLAKY: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let ready = false
      srv.stdout.on('data', (b) => { if (String(b).includes('ready http')) ready = true })
      for (let i = 0; i < 80 && !ready; i++) await wait(100)
      if (!ready) throw new Error('disk status flake replay server did not start on ' + port)
      page = await openPage(`http://127.0.0.1:${port}/?mode=disk&stop=12000`)
      const text = async () => String(await page.evaluate('document.body ? document.body.innerText : ""'))
      let sawError = false
      let errorLine = ''
      let recovered = false
      let body = ''
      for (let i = 0; i < 160; i++) {
        body = await text()
        if (body.includes('temporary disk status outage')) {
          sawError = true
          if (!errorLine) errorLine = (body.match(/[^\n]*outage[^\n]*/) || [''])[0]
        }
        if (sawError && !body.includes('temporary disk status outage')) { recovered = true; break }
        await wait(100)
      }
      ok(sawError, 'a failed disk-status poll shows the connection error: ' + (errorLine || 'never shown'))
      ok(recovered, 'the disk error clears on the next good status poll (the review never stopped)')
      ok(body.includes('随便删') && body.includes('适中') && body.includes('危险'), 'the disk rows remain visible after the recovered status')
    } catch (e) {
      fails.push(String(e && e.message ? e.message : e))
      console.log('FAIL ' + e.message)
    } finally {
      if (page) await page.close()
      if (srv) srv.kill()
    }
  } else {
    console.log('SKIP: disk status poll recovery needs Node 21+ (WebSocket)')
  }
}


if (fails.length) {
  console.log('\n' + fails.length + ' check(s) failed')
  process.exit(1)
}
console.log('\ntab regression check OK')
