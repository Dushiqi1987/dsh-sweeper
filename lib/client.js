window.__ModuleLoader__.load({
  id: 'dsh-sweeper',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo, useRef, useCallback } = React

    const API = '/plugins/dsh-sweeper'
    // A pass can run more than twice: a delete or a restore while one is in
// flight makes the scanner start over, so the banner never divides by two.
const passLabel = (pass) => '第 ' + (pass || 1) + ' 遍' + ((pass || 1) > 1 ? '（盘上有变动，重新扫一遍）' : '')

const REPO_URL = 'https://github.com/Dushiqi1987/dsh-sweeper'
const ISSUE_URL = 'https://github.com/Dushiqi1987/dsh-sweeper/issues/new'

const STYLE_ID = 'dsh-sweeper-style'

    // ── theme ───────────────────────────────────────────────────────────────
    // Everything is expressed with host tokens so light/dark both work; the
    // rgba fallbacks only matter if a token disappears.
    const T = {
      text: 'var(--dsw-alias-label-primary, #1f2328)',
      dim: 'var(--dsw-alias-label-secondary, #5c6672)',
      faint: 'var(--dsw-alias-label-tertiary, #8a929e)',
      border: 'var(--dsw-alias-border-l2, rgba(128,128,128,.22))',
      borderStrong: 'var(--dsw-alias-border-l3, rgba(128,128,128,.4))',
      layer: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,.06))',
      layer2: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.1))',
      hover: 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12))',
      overlay: 'var(--dsw-alias-bg-overlay, #1c1d20)',
      accent: 'var(--dsw-alias-button-primary-fill, #3b6ef5)',
      onAccent: 'var(--dsw-alias-label-primary-foreground, #fff)',
      success: 'var(--dsw-alias-state-success-primary, #2f9e5f)',
      warn: 'var(--dsw-alias-state-warning-secondary, #b07800)',
      danger: 'var(--dsw-alias-state-error-primary, #d33b3b)',
    }

    const CSS = `
.sw-root{--sw-border:${T.border};--sw-hover:${T.hover};color:${T.text};font-size:13px;line-height:1.55}
.sw-root *{box-sizing:border-box}
.sw-root button{font-family:inherit}
.sw-num{font-variant-numeric:tabular-nums}
.sw-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:8px;
  border:1px solid var(--sw-border);background:transparent;color:${T.text};font-size:12px;font-weight:500;
  cursor:pointer;white-space:nowrap;transition:background .14s,border-color .14s,opacity .14s,transform .06s}
.sw-btn:hover:not(:disabled){background:${T.hover}}
.sw-btn:active:not(:disabled){transform:translateY(.5px)}
.sw-btn:disabled{opacity:.45;cursor:not-allowed}
.sw-btn:focus-visible{outline:2px solid ${T.accent};outline-offset:2px}
.sw-btn[data-kind=primary]{background:${T.accent};border-color:transparent;color:${T.onAccent}}
.sw-btn[data-kind=primary]:hover:not(:disabled){filter:brightness(1.06)}
.sw-btn[data-kind=danger]{color:${T.danger};border-color:rgba(211,59,59,.45)}
.sw-btn[data-kind=danger]:hover:not(:disabled){background:rgba(211,59,59,.1)}
.sw-btn[data-kind=quiet]{border-color:transparent;color:${T.dim}}
.sw-btn[data-kind=quiet]:hover:not(:disabled){color:${T.text};background:${T.hover}}
.sw-iconbtn{width:30px;height:30px;padding:0;justify-content:center}
.sw-row{display:grid;grid-template-columns:18px minmax(0,1fr) 88px 74px;gap:12px;align-items:center;
  padding:9px 14px;border-top:1px solid var(--sw-border);cursor:pointer;transition:background .12s}
.sw-row:hover{background:var(--sw-hover)}
.sw-row[data-on="1"]{background:rgba(59,110,245,.08)}
.sw-row:first-child{border-top:0}
.sw-mono{font-family:Consolas,ui-monospace,SFMono-Regular,Menlo,monospace}
.sw-chip{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 7px;border-radius:6px;
  background:${T.layer};color:${T.dim};font-size:11px;white-space:nowrap}
.sw-dot{width:6px;height:6px;border-radius:50%;flex:none}
.sw-card{border:1px solid var(--sw-border);border-radius:12px;background:${T.layer}}
.sw-progress{height:3px;background:${T.layer};overflow:hidden}
.sw-progress-fill{height:100%;background:${T.accent};transition:width .35s ease}
.sw-tabbar{display:inline-flex;gap:2px;padding:3px;border-radius:10px;background:${T.layer};border:1px solid var(--sw-border)}
.sw-tab{height:28px;padding:0 12px;border:0;border-radius:8px;background:transparent;color:${T.faint};
  font-size:12px;font-weight:500;cursor:pointer;transition:background .14s,color .14s;white-space:nowrap}
.sw-tab:hover{color:${T.text}}
.sw-tab[data-on="1"]{background:${T.layer2};color:${T.text};box-shadow:0 1px 2px rgba(0,0,0,.12)}
.sw-tab:focus-visible{outline:2px solid ${T.accent};outline-offset:1px}
.sw-skel{background:linear-gradient(90deg,${T.layer} 25%,${T.layer2} 37%,${T.layer} 63%);
  background-size:400% 100%;animation:sw-shimmer 1.4s ease infinite;border-radius:6px}
.sw-spin{width:13px;height:13px;border:2px solid ${T.borderStrong};border-top-color:${T.accent};
  border-radius:50%;animation:sw-spin .7s linear infinite;flex:none}
.sw-toast{animation:sw-toast-in .18s ease-out}
.sw-modal-in{animation:sw-modal-in .16s ease-out}
.sw-scroll::-webkit-scrollbar{width:10px;height:10px}
.sw-scroll::-webkit-scrollbar-thumb{background:${T.borderStrong};border-radius:6px;border:3px solid transparent;background-clip:content-box}
@keyframes sw-shimmer{0%{background-position:100% 0}100%{background-position:0 0}}
@keyframes sw-spin{to{transform:rotate(360deg)}}
@keyframes sw-toast-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes sw-modal-in{from{opacity:0;transform:translateY(8px) scale(.99)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.sw-root *{animation:none!important;transition:none!important}}
@media (max-width:720px){.sw-row{grid-template-columns:18px minmax(0,1fr) 74px}.sw-col-age{display:none}}
`

    function useStyles() {
      useEffect(() => {
        if (document.getElementById(STYLE_ID)) return
        const el = document.createElement('style')
        el.id = STYLE_ID
        el.textContent = CSS
        document.head.appendChild(el)
      }, [])
    }

    // ── formatting ──────────────────────────────────────────────────────────
    const fmtBytes = (n) => {
      if (!n || n < 0) return '0 B'
      if (n < 1024) return n + ' B'
      if (n < 1048576) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB'
      if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB'
      return (n / 1073741824).toFixed(2) + ' GB'
    }
    const fmtNum = (n) => (typeof n === 'number' ? n.toLocaleString('zh-CN') : String(n == null ? '—' : n))
    // What an empty result actually means. A row that failed, was cancelled or
    // never ran leaves its conversation without a conclusion; saying "looked at
    // N conversations, nothing to delete" would hide exactly that.
    const emptySummary = (job) => {
      const t = job.totals || {}
      const sessions = t.sessions || 0
      const done = t.done || 0
      const failed = t.failed || 0
      const missing = Math.max(0, sessions - done - failed)
      if (!failed && !missing) return '模型看完了 ' + done + ' 段对话，没有建议删除任何文件。'
      const parts = []
      if (failed) parts.push(failed + ' 段没能分析')
      if (missing) parts.push(missing + ' 段没轮到分析')
      return '模型看完了 ' + done + ' 段对话，' + parts.join('，') + '；这些对话没有结论，可以重试分析。'
    }
    const batchSize = (b) =>
      (b.countCapped ? '至少 ' : '') + fmtNum(b.count) + ' 个文件 · ' +
      (b.bytesCapped ? '至少 ' : '') + fmtBytes(b.bytes)
    const pad = (x) => (x < 10 ? '0' + x : '' + x)
    const fmtDateTime = (ts) => {
      if (!ts) return '—'
      const d = new Date(ts)
      return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
    }
    const fmtDuration = (ms) => (ms == null ? '—' : ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s')
    const fmtClock = (ts) => {
      const d = new Date(ts)
      const now = new Date()
      const hh = String(d.getHours()).padStart(2, '0')
      const mm = String(d.getMinutes()).padStart(2, '0')
      return (d.toDateString() === now.toDateString() ? '' : (d.getMonth() + 1) + '月' + d.getDate() + '日 ') + hh + ':' + mm
    }
    // Server messages are written for the API; the page says them in Chinese.
    // Anything unrecognised falls through unchanged, so a new error is never
    // swallowed by this table.
    // Server errors arrive as whole English sentences. Each entry here is a
    // "this message means X" test; the card shows the Chinese sentence only, so
    // no half-translated mixture can reach the user.
    const REASONS = [
      [/report is stale/i, '报告在后台刷新过，请重新扫描再试'],
      [/DSH state/i, 'DSH 自己的数据（会话、附件、插件状态），插件永远不碰'],
      [/no report yet/i, '还没有扫描结果，先点右上角「重新扫描」'],
      [/already running/i, '上一次还在跑，等它结束或先点「停止」'],
      [/no deep pass is running/i, '当前没有在跑的深度分析'],
      [/not the current one/i, '这一轮已经被新的分析取代了'],
      [/confirm it explicitly/i, '需要先勾选同意，才会把摘要发给模型'],
      [/no keys selected/i, '没有选中任何文件'],
      [/too many items in one batch/i, '一次最多移入 5000 个文件，请分几批处理'],
      [/confirmation required/i, '这个操作需要二次确认'],
      [/scratch files did not appear/i, '自测时刚写进临时目录的文件没有出现在磁盘列表里，宿主没读到它们'],
      [/acknowledge/i, '选中的文件里有「需要确认」档，需要单独勾选后才能清理'],
      [/batch is busy/i, '这个批次正在被恢复或删除，稍等一下'],
      [/bad batch id/i, '批次号不合法'],
      [/already gone/i, '这一批已经被删掉了（可能是另一个标签页刚删的）'],
      [/^route not found:/i, '服务不认识这个地址，可能是插件版本不匹配，刷新页面再试'],
      [/the session service is not available, so whether a conversation is still running cannot be told/i, '读不到正在运行的对话列表，分不清哪些文件还在用，这次先不扫'],
      [/the session service failed while listing running conversations/i, '列正在运行的对话时出错了，这次先不扫'],
      [/the model used its tool budget without answering/i, '模型把工具调用次数用完了，还没给出结论'],
      [/the folder for that file is gone/i, '原来的文件夹已经不在了，文件还在回收站里'],
      [/not a folder/i, '这不是一个文件夹，没法扫描'],
      [/cannot read this folder/i, '这个文件夹读不出来（没有权限，或正被占用）'],
      [/permission denied while moving the file/i, '系统不让动这个文件（可能被程序占用，或被安全软件拦住）'],
      [/the file inside the batch was replaced by a folder/i, '回收站里这个文件的位置变成了文件夹，没法彻底删除'],
      [/the file is still open by another program/i, '还有程序在用这个文件，关掉它再试'],
      [/^the disk is full$/i, '磁盘空间不够了，没法把它写回去'],
      [/something else is now at that path/i, '原来的位置现在被别的东西占着'],
      [/the path is too long for this file system/i, '路径太长，这个磁盘不认'],
      [/still open by another program/i, '批次里有文件正被别的程序占用，关掉占用它的程序再试'],
      [/no files were moved/i, '这次没有移动任何文件'],
      [/a file already exists there/i, '原位置已经有同名文件，没有覆盖'],
      [/no record of where its files came from/i, '这批文件没有原位置记录，只能彻底删除'],
      [/missing from trash/i, '回收站里找不到这个文件了'],
      [/path contains \.\./i, '路径里带 ..，拒绝处理'],
      [/not an absolute path/i, '不是绝对路径，拒绝处理'],
      [/model call cancelled/i, '模型调用被取消了'],
      [/model call timed out/i, '模型调用超时'],
      [/unreadable session log/i, '这段对话的日志读不出来'],
      [/scan failed/i, '扫描时读会话日志失败，可能某个日志正在写入；稍后点「重新扫描」'],
      [/quarantine index/i, '回收站索引读不出来，可能有一次清理被中断；文件仍按原样留在盘上'],
      [/model provider is not reachable/i, '连不上模型服务，检查 DSH 里的模型配置是否可用'],
      [/provider returned (\d+)/i, (m) => '模型服务返回 ' + m[1] + '，稍后再试'],
      [/model review failed/i, '模型复核失败，本次没有移动任何文件'],
      [/the report changed while/i, '模型读的时候报告变了，这次没有移动任何文件；重新扫描后再试'],
      [/the disk changed while planning/i, '规划的时候磁盘又变了，请再试一次'],
      [/^gone$/i, '文件已经不在那个位置了（可能被别的标签页清理过，或你已经还原了）'],
      [/choose at least one folder/i, '先选一个要清理的目录'],
      [/folders are listed for information only/i, '目录只用于展示总大小，不会移动'],
      [/no disk review is running/i, '当前没有在跑的磁盘分析'],
      [/not in the current disk list/i, '这个文件已经不在当前列表里了，重新扫描再看'],
      [/nothing scanned yet/i, '还没有扫描过磁盘，先选目录扫描'],
      [/that review already finished/i, '这一轮分析已经结束'],
      [/the file changed after the scan/i, '扫描之后这个文件变了，为安全起见跳过它'],
      [/the selection includes files marked dangerous/i, '选中的文件里有「危险」档，需要单独勾选确认'],
      [/this disk list is out of date/i, '磁盘列表已经过期（可能重新扫描过），重新扫描再看'],
      [/every file already has a note/i, '这次清单里的每个文件都有说明了；想从头再来请重新扫描'],
      [/too many items in one call/i, '一次最多处理 5000 个文件，请分批'],
      [/not a regular file/i, '不是普通文件（是目录或链接），插件不动它'],
      [/method not allowed/i, '请求方式不对，刷新页面后再试'],
      [/this page is not open on this machine/i, '这个页面不是在本机打开的，弹出的文件夹选择框你看不到；请直接在输入框填路径'],
      [/the folder dialog is disabled on this host/i, '这个宿主禁用了系统文件夹选择框，请直接在输入框填路径'],
      [/the folder dialog timed out/i, '文件夹选择框等待超时，请重试或直接在输入框填路径'],
      [/the folder picker program is missing/i, '找不到系统文件夹选择器（请直接在输入框填路径）'],
      [/the folder dialog could not open/i, '无法打开系统文件夹选择框，请直接在输入框填路径'],
      [/this system has no folder picker/i, '当前系统不支持文件夹选择框，请直接在输入框填路径'],
      [/path crosses a link/i, '路径穿过了链接或目录联接，插件不动它'],
      [/changed since the scan/i, '扫描之后这个文件被改过，插件不动它'],
      [/did not stop at the scan cap/i, '自测：第一次扫描没有停在清单上限'],
      [/did not complete the list/i, '自测：第二批没有把清单补全'],
      [/changed size since the scan/i, '扫描之后文件大小变了，插件不动它'],
      [/modified since the scan/i, '扫描之后这个文件被改过，插件不动它'],
      [/copy was incomplete/i, '复制不完整，已经把文件放回原位'],
      [/^the file is gone$/i, '文件已经不在那个位置了'],
      [/the file changed after the deep plan/i, '深度分析之后文件变过，插件不动它'],
      [/not one of the files the scan observed/i, '这个文件不在这次扫描的记录里，重新扫描后再试'],
      [/not one of the files this conversation produced/i, '这个文件不在该对话记录的产物里'],
      [/outside the workspace this conversation wrote to/i, '这个文件不在该对话的工作目录里，插件不动它'],
      [/^tracked by git$/i, '被 git 跟踪，插件不动它'],
      [/could not confirm whether it is tracked/i, '查不到 git 跟踪状态，按保护处理'],
      [/no idle conversation still owns files/i, '没有闲置对话还留着临时产物，不用花 token 去问模型'],
      [/session service is not available/i, '读不到正在运行的对话列表，分不清哪段是闲置的，这次先不动'],
      [/session service failed while listing live conversations/i, '列正在运行的对话时出错了，分不清哪段是闲置的，这次先不动'],
      [/the deep pass has no results yet/i, '深度分析还没有结果'],
      [/^nothing selected$/i, '没有选中任何文件'],
      [/no model route/i, '没有可用的模型：先在 DSH 里设好默认模型（或在插件那一行配置 provider / model）'],
      [/model returned an empty answer/i, '模型返回了空内容，这次没有移动任何文件'],
      [/model returned no usable line/i, '模型的回答里没有可用的判定行，这次没有移动任何文件'],
      [/^model answer has no decisions/i, '模型的回答里没有判定行'],
      [/^nothing could be moved/i, '一个都没能移动'],
      [/sessionPersistence service is not available/i, '读不到会话服务（sessionPersistence），DSH 可能刚重启'],
      [/host llm service is not available/i, '宿主没有提供模型服务（llm），检查 DSH 的模型配置'],
      [/whole output budget/i, '模型把输出预算全花在思考上了，没来得及给结论；把推理等级调低一点，或再试一次'],
      [/^not in the current report$/i, '这一项已经不在当前列表里了，页面可能过期，点「重新扫描」再来一次'],
      [/^not in the current deep results$/i, '这一项已经不在这次的深度分析结果里了'],
      [/^not in the current model proposals$/i, '这一项已经不在模型的建议清单里了'],
      [/^unknown$/i, '这条没有对应的候选，可能是页面过期了'],
      [/this list is out of date/i, '这份列表在别处刷新过了，正在重新扫描'],
      [/^bad batch id$/i, '这个批次号不对，页面可能过期了，点「回收站」刷新一下'],
      [/cache directory, rebuilt on demand/i, '缓存目录，用到时会自动重建'],
      [/dependencies, removed only if this project can reinstall them/i, '项目依赖，只有能重装时才动它'],
      [/thumbnail\/desktop metadata, recreated automatically/i, '缩略图/桌面元数据，系统会自动重建'],
      [/temporary or backup file by extension/i, '按扩展名看是临时或备份文件'],
      [/left in the system temp folder for over a day/i, '在系统临时目录放了一天以上'],
      [/archive: needed only if you still extract it/i, '压缩包，只有还要解压时才用得上'],
      [/old installer\/download, likely already used/i, '旧的安装包或下载，多半已经用过'],
      [/looks like user content or source code/i, '看起来是文档、照片或源码'],
      [/large file, size does not say what it is/i, '大文件，体积说明不了用途'],
      [/unknown type, ask before removing/i, '类型不明，删之前先确认'],
      [/a whole drive is not a cleanup target/i, '整个磁盘根目录不作为清理目标'],
      [/not a directory path/i, '不是目录路径'],
      [/that folder belongs to DSH itself/i, '这是 DSH 自己的目录'],
      [/a Windows system folder/i, '这是 Windows 系统目录'],
      [/^not found$/i, '目录不存在'],
      [/only the first four folders are scanned/i, '一次最多扫描 4 个目录，这个没有扫'],
      [/a disk scan is already running/i, '正在扫描，等这一轮走完再试'],
      [/^skipped hidden folders$/i, '跳过了隐藏目录（以「.」开头，没有展开）'],
      [/^skipped small files$/i, '跳过了小于 4 KB 的小文件（太碎，没有逐个列出）'],
    [/bad manifest entry/i, '回收站清单里这一条坏了，跳过'],
      [/^body too large$/i, '请求体太大，被拒绝'],
      [/^bad JSON$/i, '请求格式不对'],
      [/^POST required$/i, '这个接口只接受 POST'],
      [/missing x-dsh-sweeper header/i, '请求缺少插件标记，被拒绝'],
      [/^request (aborted|closed before the body arrived)$/i, '请求被中断了，这次没有做任何改动'],
    ]
    const humanReason = (text) => {
      const raw = String(text == null ? '' : text).trim()
      // The host wraps some failures in its own prefix ("model call failed: …").
      // Strip it, translate what is inside, then put a Chinese wrapper back.
      const WRAP = /^(model call failed|model review failed|deep pass failed|scan failed)\s*:\s*/i
      const wrap = (raw.match(WRAP) || [])[1]
      const body = (wrap ? raw.replace(WRAP, '') : raw).trim()
      const head = !wrap ? ''
        : /review/i.test(wrap) ? '模型复核失败：'
        : /scan/i.test(wrap) ? '扫描失败：'
        : '模型调用失败：'
      const hit = REASONS.find(([re]) => re.test(body))
      if (hit) return head + (typeof hit[1] === 'function' ? hit[1](body.match(hit[0])) : hit[1])
      if (/^HTTP \d+$/.test(body)) return head + '服务返回 ' + body.slice(5) + '，请重试'
      if (/failed to fetch|networkerror|load failed/i.test(body)) return head + '连不上插件服务，DSH 可能刚重启'
      if (/^[A-Z][A-Z0-9_]{2,}$/.test(body)) return head + '系统拒绝了这次操作（' + body + '）'
      return raw
    }
    const humanError = (err) => humanReason((err && err.message) || err)

    // Older payloads and fixtures may omit generatedAt; fall back to the age
    // the server already computed, so the chip never shows a bare dash.
    const agoText = (ms) => {
      const s = Math.max(0, Math.round((ms || 0) / 1000))
      if (s < 60) return s + ' 秒前'
      const m = Math.round(s / 60)
      if (m < 60) return m + ' 分钟前'
      const hh = Math.round(m / 60)
      if (hh < 24) return hh + ' 小时前'
      return Math.round(hh / 24) + ' 天前'
    }

    // A batch remembers what moved it; the page names that in Chinese.
    const NOTE_LABELS = {
      scan: '扫描清理',
      'model review': '模型复核',
      'model proposal': '模型建议',
      'deep review': '深度分析',
      'manual selection': '手动清理',
      'disk cleanup': '磁盘清理',
    }
    const noteLabel = (n) => NOTE_LABELS[String(n)] || String(n)

    function Timer({ start, running, prefix }) {
      const [now, setNow] = useState(Date.now())
      useEffect(() => {
        if (!running) return
        const id = setInterval(() => setNow(Date.now()), 500)
        return () => clearInterval(id)
      }, [running])
      return h('span', { className: 'sw-num' }, (prefix || '') + fmtDuration(running ? Math.max(0, now - start) : 0))
    }

    const splitPath = (p) => {
      const s = String(p || '')
      const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'))
      return i < 0 ? { dir: '', name: s } : { dir: s.slice(0, i + 1), name: s.slice(i + 1) }
    }
    const extOf = (p) => {
      const { name } = splitPath(p)
      const i = name.lastIndexOf('.')
      return i > 0 ? name.slice(i + 1).toLowerCase().slice(0, 5) : ''
    }

    const fail = (r, data) => {
      const err = new Error((data && data.error) || ('HTTP ' + r.status))
      err.status = r.status
      err.data = data || {}
      return err
    }
    const post = (path, body) => fetch(API + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dsh-sweeper': '1' },
      body: JSON.stringify(body || {}),
    }).then(async (r) => {
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw fail(r, data)
      return data
    })
    const getJSON = (path) => fetch(API + path, { cache: 'no-store' })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}))
        if (!r.ok) throw fail(r, data)
        return data
      })

    // ── primitives ──────────────────────────────────────────────────────────
    function Btn({ kind, label, icon, onClick, disabled, title, className }) {
      return h('button', {
        type: 'button',
        className: 'sw-btn' + (className ? ' ' + className : ''),
        'data-kind': kind || 'ghost',
        onClick: disabled ? undefined : onClick,
        disabled: !!disabled,
        title: title || undefined,
      }, icon || null, label || null)
    }

    function Icon({ name, size }) {
      const s = size || 16
      const common = { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }
      const paths = {
        broom: [h('path', { key: 'a', d: 'M14.2 3.2l6.6 6.6-2.6 2.6-6.6-6.6 2.6-2.6z' }), h('path', { key: 'b', d: 'M11.2 13.4l-6.4 6.4a1.5 1.5 0 002.1 2.1l6.4-6.4' }), h('path', { key: 'c', d: 'M9.4 17.2l-1.5 1.5M12.4 20.2l-1.5 1.5' })],
        refresh: [h('path', { key: 'a', d: 'M20 11a8 8 0 10-2.3 5.7' }), h('path', { key: 'b', d: 'M20 5v6h-6' })],
        download: [h('path', { key: 'a', d: 'M12 3v12' }), h('path', { key: 'b', d: 'M7 11l5 5 5-5' }), h('path', { key: 'c', d: 'M4 20h16' })],
        trash: [h('path', { key: 'a', d: 'M4 7h16' }), h('path', { key: 'b', d: 'M9 7V4h6v3' }), h('path', { key: 'c', d: 'M6 7l1 13h10l1-13' })],
        restore: [h('path', { key: 'a', d: 'M4 11a8 8 0 1 1 2.3 5.7' }), h('path', { key: 'b', d: 'M4 5v6h6' })],
        spark: [h('path', { key: 'a', d: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z' }), h('path', { key: 'b', d: 'M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z' })],
        check: [h('path', { key: 'a', d: 'M4.5 12.5l5 5 10-11' })],
        close: [h('path', { key: 'a', d: 'M6 6l12 12M18 6L6 18' })],
        info: [h('circle', { key: 'a', cx: 12, cy: 12, r: 9 }), h('path', { key: 'b', d: 'M12 11v6M12 7.6v.4' })],
        alert: [h('path', { key: 'a', d: 'M12 3l9.5 17H2.5L12 3z' }), h('path', { key: 'b', d: 'M12 9v5M12 17.2v.3' })],
        box: [h('path', { key: 'a', d: 'M3 8l9-5 9 5-9 5-9-5z' }), h('path', { key: 'b', d: 'M3 8v9l9 5 9-5V8' })],
        disk: [h('path', { key: 'a', d: 'M3 13.5h18V18a2 2 0 01-2 2H5a2 2 0 01-2-2v-4.5z' }), h('path', { key: 'b', d: 'M5 13.5L6.8 6h10.4L19 13.5' }), h('path', { key: 'c', d: 'M7.6 16.7h.01' })],
        shield: [h('path', { key: 'a', d: 'M12 3l8 3v6c0 5-3.6 8.2-8 9-4.4-.8-8-4-8-9V6l8-3z' }), h('path', { key: 'b', d: 'M9 12l2.2 2.2L15.5 10' })],
        chevron: [h('path', { key: 'a', d: 'M9 6l6 6-6 6' })],
      }
      return h('svg', common, paths[name] || null)
    }

    function Check({ checked, onChange, disabled, label }) {
      return h('input', {
        type: 'checkbox',
        checked: !!checked,
        disabled: !!disabled,
        'aria-label': label || '选择',
        onChange: (e) => onChange(e.target.checked),
        style: { width: 15, height: 15, margin: 0, cursor: disabled ? 'not-allowed' : 'pointer', accentColor: T.accent },
      })
    }

    function Chip({ children, tone, dot }) {
      const color = tone === 'success' ? T.success : tone === 'warn' ? T.warn : tone === 'danger' ? T.danger : null
      return h('span', {
        className: 'sw-chip',
        style: color ? { color, background: 'transparent', border: '1px solid ' + (tone === 'danger' ? 'rgba(211,59,59,.4)' : tone === 'warn' ? 'rgba(176,120,0,.4)' : 'rgba(47,158,95,.4)') } : undefined,
      }, dot ? h('span', { className: 'sw-dot', style: { background: color || T.faint } }) : null, children)
    }

    function Stat({ label, value, sub, tone }) {
      const accent = tone === 'success' ? T.success : tone === 'warn' ? T.warn : null
      return h('div', {
        className: 'sw-card',
        style: { padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: T.faint } },
          accent ? h('span', { className: 'sw-dot', style: { background: accent } }) : null, label),
        h('div', { className: 'sw-num', style: { fontSize: 20, fontWeight: 600, letterSpacing: '-.01em', color: accent || T.text } }, value),
        h('div', { style: { fontSize: 11, color: T.faint, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, sub || ''),
      )
    }

    function Empty({ icon, title, hint, action }) {
      return h('div', {
        style: {
          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '34px 16px',
          border: '1px dashed ' + T.border, borderRadius: 12, color: T.faint, textAlign: 'center',
        },
      },
        h('div', { style: { width: 38, height: 38, borderRadius: 12, background: T.layer, display: 'grid', placeItems: 'center', marginBottom: 2 } }, h(Icon, { name: icon || 'box', size: 18 })),
        h('div', { style: { fontSize: 13, fontWeight: 500, color: T.dim } }, title),
        hint ? h('div', { style: { fontSize: 12, maxWidth: 420, lineHeight: 1.7 } }, hint) : null,
        action ? h('div', { style: { marginTop: 6 } }, action) : null,
      )
    }

    function Modal({ title, description, children, confirmLabel, kind, busy, onCancel, onConfirm, confirmDisabled }) {
      useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape' && !busy) onCancel() }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [busy, onCancel])
      return h('div', {
        role: 'presentation',
        onClick: (e) => { if (e.target === e.currentTarget && !busy) onCancel() },
        style: {
          position: 'fixed', inset: 0, zIndex: 3000, padding: 24, display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'rgba(8,9,11,.5)', backdropFilter: 'blur(3px)',
        },
      },
        h('div', {
          role: 'dialog', 'aria-modal': 'true', 'aria-label': title, className: 'sw-modal-in',
          style: {
            width: 460, maxWidth: '100%', maxHeight: '86vh', overflow: 'auto', borderRadius: 14, padding: '20px 20px 16px',
            background: T.overlay, color: T.text, border: '1px solid ' + T.borderStrong, boxShadow: '0 24px 64px rgba(0,0,0,.42)',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 10 } },
            h('div', {
              style: {
                width: 32, height: 32, flex: 'none', borderRadius: 10, display: 'grid', placeItems: 'center',
                background: kind === 'danger' ? 'rgba(211,59,59,.12)' : 'rgba(59,110,245,.12)',
                color: kind === 'danger' ? T.danger : T.accent,
              },
            }, h(Icon, { name: kind === 'danger' ? 'alert' : 'trash', size: 16 })),
            h('div', { style: { minWidth: 0 } },
              h('div', { style: { fontSize: 15, fontWeight: 600 } }, title),
              description ? h('div', { style: { fontSize: 12, color: T.faint, marginTop: 2 } }, description) : null),
          ),
          h('div', { style: { fontSize: 12.5, color: T.dim, lineHeight: 1.75 } }, children),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 } },
            h(Btn, { label: '取消', kind: 'quiet', onClick: onCancel, disabled: busy }),
            h(Btn, { label: busy ? '处理中…' : confirmLabel, kind: kind === 'danger' ? 'danger' : 'primary', onClick: onConfirm, disabled: busy || confirmDisabled }),
          ),
        ),
      )
    }

    function Toast({ text, tone }) {
      return h('div', {
        className: 'sw-toast',
        role: 'status',
        style: {
          position: 'fixed', right: 24, bottom: 24, zIndex: 3100, maxWidth: 440, padding: '10px 14px',
          borderRadius: 10, fontSize: 12.5, lineHeight: 1.6,
          background: T.overlay, color: T.text, border: '1px solid ' + T.borderStrong,
          borderLeft: '3px solid ' + (tone === 'danger' ? T.danger : tone === 'warn' ? T.warn : T.success),
          boxShadow: '0 12px 32px rgba(0,0,0,.32)',
        },
      }, text)
    }

    function SkeletonRows({ n }) {
      return h('div', { style: { padding: '4px 0' } },
        Array.from({ length: n || 5 }).map((_, i) => h('div', {
          key: i,
          style: { display: 'flex', alignItems: 'center', gap: 12, padding: '11px 14px' },
        },
          h('div', { className: 'sw-skel', style: { width: 15, height: 15, borderRadius: 4 } }),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { className: 'sw-skel', style: { height: 10, width: (46 + (i * 13) % 34) + '%' } }),
            h('div', { className: 'sw-skel', style: { height: 8, width: (24 + (i * 7) % 20) + '%', marginTop: 6 } })),
          h('div', { className: 'sw-skel', style: { width: 42, height: 10 } }),
        )),
      )
    }

    // ── report rows ─────────────────────────────────────────────────────────
    function FileRow({ item, checked, onToggle }) {
      const { dir, name } = splitPath(item.path)
      const ext = extOf(item.path)
      return h('div', {
        className: 'sw-row',
        'data-on': checked ? '1' : '0',
        onClick: () => onToggle(!checked),
        role: 'checkbox',
        'aria-checked': !!checked,
        tabIndex: 0,
        onKeyDown: (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); onToggle(!checked) } },
      },
        h('div', { style: { display: 'flex' }, onClick: (e) => e.stopPropagation() },
          h(Check, { checked, onChange: onToggle, label: '选择 ' + name })),
        h('div', { style: { minWidth: 0 } },
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 } },
            dir ? h('span', {
              className: 'sw-mono',
              title: item.path,
              style: { fontSize: 11, color: T.faint, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '42%', flex: '0 1 auto' },
            }, dir) : null,
            h('span', {
              className: 'sw-mono',
              style: { fontSize: 12.5, color: T.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: '0 1 auto', fontWeight: 500 },
            }, name),
            ext ? h('span', {
              style: { fontSize: 9.5, letterSpacing: '.04em', color: T.faint, border: '1px solid ' + T.border, borderRadius: 4, padding: '0 3px', lineHeight: '14px', flex: 'none' },
            }, ext.toUpperCase()) : null,
          ),
          h('div', {
            style: { fontSize: 11, color: T.faint, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
            title: (item.reasons || []).join(' · '),
          },
            (item.reasons || []).join(' · '),
            item.session && item.session.title ? h('span', { style: { opacity: .8 } }, '　来自「' + item.session.title + '」') : null,
          ),
        ),
        h('div', { className: 'sw-num', style: { fontSize: 12, color: T.dim, textAlign: 'right', whiteSpace: 'nowrap' } }, fmtBytes(item.size)),
        h('div', { className: 'sw-col-age', style: { textAlign: 'right' } },
          h('span', { className: 'sw-num', style: { fontSize: 11, color: T.faint } }, item.ageDays + ' 天')),
      )
    }

    function Section({ tone, title, hint, items, selected, onToggle, onSelectAll, action, emptyTitle, emptyHint, limit }) {
      const [showAll, setShowAll] = useState(false)
      const color = tone === 'safe' ? T.success : T.warn
      const total = items.reduce((s, it) => s + (it.size || 0), 0)
      const all = items.length > 0 && items.every((it) => selected.has(it.key))
      const some = items.some((it) => selected.has(it.key))
      const visible = showAll ? items : items.slice(0, limit || 200)
      const inputRef = useRef(null)
      useEffect(() => { if (inputRef.current) inputRef.current.indeterminate = some && !all }, [some, all])

      return h('section', { className: 'sw-card', style: { marginTop: 14, overflow: 'hidden' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px', background: T.layer, borderBottom: items.length ? '1px solid ' + T.border : 'none' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
            h('span', { style: { width: 8, height: 8, borderRadius: 3, background: color, flex: 'none' } }),
            h('div', { style: { fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap' } }, title),
            h('span', { className: 'sw-num', style: { fontSize: 11, color: T.faint } }, items.length + ' 项 · ' + fmtBytes(total)),
          ),
          h('div', { style: { flex: 1 } }),
          items.length ? h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: T.faint, cursor: 'pointer', marginRight: 4 } },
            h('input', {
              ref: inputRef, type: 'checkbox', checked: all, 'aria-label': '全选 ' + title,
              onChange: (e) => onSelectAll(items, e.target.checked),
              style: { width: 15, height: 15, margin: 0, accentColor: T.accent, cursor: 'pointer' },
            }),
            '全选',
          ) : null,
          action ? h(Btn, { label: action.label, kind: action.kind || 'primary', onClick: action.onClick, icon: action.icon ? h(Icon, { name: action.icon, size: 14 }) : null }) : null,
        ),
        items.length === 0
          ? h('div', { style: { padding: '4px 14px 14px' } }, h(Empty, { icon: tone === 'safe' ? 'check' : 'shield', title: emptyTitle, hint: emptyHint }))
          : h('div', null,
              visible.map((it) => h(FileRow, { key: it.key, item: it, checked: selected.has(it.key), onToggle: (on) => onToggle(it, on) })),
              items.length > visible.length
                ? h('button', {
                    type: 'button',
                    onClick: () => setShowAll(true),
                    style: {
                      width: '100%', height: 34, border: 0, borderTop: '1px solid ' + T.border, background: 'transparent',
                      color: T.dim, fontSize: 12, cursor: 'pointer',
                    },
                  }, '还有 ' + (items.length - visible.length) + ' 项 · 显示全部')
                : null,
            ),
        hint ? h('div', { style: { padding: '8px 14px', borderTop: '1px solid ' + T.border, fontSize: 11, color: T.faint } }, hint) : null,
      )
    }

    // ── panels ──────────────────────────────────────────────────────────────
    function ReportPanel(props) {
      const { report, status, error, selected, setSelected, onScan, onDelete, onExport, scanStartedAt } = props
      const items = (report && report.items) || []
      const [sortBy, setSortBy] = useState('size')
      const safe = useMemo(() => items.filter((it) => it.tier === 'safe'), [items])
      const unsure = useMemo(() => items.filter((it) => it.tier !== 'safe'), [items])

      const sorter = useCallback((list) => {
        const arr = list.slice()
        if (sortBy === 'age') arr.sort((a, b) => b.ageDays - a.ageDays || b.size - a.size)
        else if (sortBy === 'path') arr.sort((a, b) => String(a.path).localeCompare(String(b.path)))
        else arr.sort((a, b) => b.size - a.size || String(a.path).localeCompare(String(b.path)))
        return arr
      }, [sortBy])

      const toggle = (it, on) => setSelected((prev) => {
        const next = new Set(prev)
        if (on) next.add(it.key); else next.delete(it.key)
        return next
      })
      const selectAll = (list, on) => setSelected((prev) => {
        const next = new Set(prev)
        for (const it of list) { if (on) next.add(it.key); else next.delete(it.key) }
        return next
      })

      if (status === 'error') {
        return h('div', { className: 'sw-card', style: { padding: 18, marginTop: 14 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, color: T.danger, fontWeight: 600, fontSize: 13 } },
            h(Icon, { name: 'alert', size: 16 }), '扫描失败'),
          h('div', { style: { marginTop: 6, fontSize: 12, color: T.dim, lineHeight: 1.7, wordBreak: 'break-word' } }, error || '未知错误'),
          h('div', { style: { marginTop: 12 } }, h(Btn, { label: '重试', kind: 'primary', icon: h(Icon, { name: 'refresh', size: 14 }), onClick: onScan })),
        )
      }

      return h('div', null,
        h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 14 } },
          h(Chip, { dot: true, tone: status === 'refreshing' ? 'warn' : 'success' },
            status === 'refreshing'
              ? h('span', null, '扫描中 ', h(Timer, { start: scanStartedAt, running: true }))
              : report ? '已扫描 ' + (report.generatedAt ? fmtDateTime(report.generatedAt) : agoText(report.ageMs || 0)) : '尚未扫描'),
          report ? h(Chip, null, fmtNum(report.stats.sessions) + ' 个会话') : null,
          report ? h(Chip, null, fmtNum(report.stats.toolCalls) + ' 次工具调用') : null,
          report ? h(Chip, null, fmtNum(report.stats.events) + ' 条事件') : null,
          report && report.stats.errors ? h(Chip, { tone: 'warn' }, fmtNum(report.stats.errors) + ' 次失败') : null,
          report ? h(Chip, null, '耗时 ' + fmtDuration(report.durationMs)) : null,
          report && report.protected ? h(Chip, null, '保护中 ' + fmtNum(report.protected.recent + report.protected.live + report.protected.tracked)) : null,
          h('div', { style: { flex: 1 } }),
          items.length ? h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: T.faint } },
            '排序',
            h('select', {
              value: sortBy,
              onChange: (e) => setSortBy(e.target.value),
              style: {
                height: 26, borderRadius: 7, border: '1px solid ' + T.border, background: T.layer, color: T.text,
                fontSize: 11.5, padding: '0 6px', cursor: 'pointer',
              },
            },
              h('option', { value: 'size' }, '体积'),
              h('option', { value: 'age' }, '闲置'),
              h('option', { value: 'path' }, '路径'),
            )) : null,
        ),

        status === 'loading'
          ? h('div', { className: 'sw-card', style: { marginTop: 14, overflow: 'hidden' } },
              h('div', { style: { padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 10, borderBottom: '1px solid ' + T.border } },
                h('div', { className: 'sw-spin' }),
                h('div', { style: { fontSize: 12.5 } }, '正在读取会话日志…'),
                h('div', { style: { marginLeft: 'auto', fontSize: 11, color: T.faint } }, h(Timer, { start: scanStartedAt, running: true }))),
              h(SkeletonRows, { n: 6 }))
          : null,

        // With nothing to clean, two empty sections under a "很干净" card read
        // like the page is contradicting itself; show only the summary.
        report && items.length
          ? h('div', null,
              h(Section, {
                tone: 'safe', title: '无脑删',
                hint: '判定依据：位于 .scratch / tmp / __pycache__ / *.bak 等临时目录，或 dsh-spill 系统临时输出；产生后再没被任何工具当文件用过；最后活动早于 ' + report.weekDays + ' 天。',
                items: sorter(safe), selected, onToggle: toggle, onSelectAll: selectAll,
                emptyTitle: '没有可以无脑删的东西',
                emptyHint: '最近 ' + report.weekDays + ' 天没有产生过无引用的临时产物，或者都还在保护期内。',
                action: safe.length ? { label: '一键清理 ' + safe.length + ' 项', icon: 'broom', onClick: () => onDelete(safe) } : null,
              }),
              h(Section, {
                tone: 'unsure', title: '不确定',
                hint: '产生后被工具引用过、产生它的调用失败过（可能是半成品）、或体积超过 1 MB。选中后需要再次确认才会移入回收站。',
                items: sorter(unsure), selected, onToggle: toggle, onSelectAll: selectAll,
                emptyTitle: '没有需要你判断的条目',
                emptyHint: '有疑问的产物都会出现在这里，默认一个都不动。',
              }),
            )
          : null,

        report && !items.length && status !== 'loading'
          ? h('div', { style: { marginTop: 14 } }, h(Empty, {
              icon: report.unreadable && report.unreadable.length ? 'alert' : 'check',
              // "很干净" is a claim about every conversation. If some logs could
              // not be read at all, the honest headline is "found nothing", not
              // "nothing is there".
              title: report.unreadable && report.unreadable.length ? '没有找到可以清理的东西' : '很干净，没有发现对话垃圾',
              hint: '扫描了 ' + fmtNum(report.stats.sessions) + ' 个会话、' + fmtNum(report.stats.toolCalls) + ' 次工具调用，在 ' + report.weekDays + ' 天窗口里没有找到可清理的残留。'
                + (report.unreadable && report.unreadable.length
                  ? ' 但有 ' + fmtNum(report.unreadable.length) + ' 个会话的日志读不出来、已整体跳过：这些对话里有没有残留，这次无法判断。'
                  : ''),
            }))
          : null,

        report ? h('details', { style: { marginTop: 14, fontSize: 11.5, color: T.faint } },
          h('summary', { style: { cursor: 'pointer', userSelect: 'none', color: T.dim } }, '判定规则与安全边界'),
          h('div', { style: { marginTop: 6, lineHeight: 1.8 } },
            '· 扫描只读会话日志（tool/call、tool/result、job、title），不调用模型、不写任何文件。', h('br'),
            '· 判定时间 = max(最后一次被工具使用, 文件 mtime, 首次产生时间)，超过 ' + report.weekDays + ' 天才进入列表。', h('br'),
            '· 清理 = rename 进 ' + (report.trashRoot || 'DSH_HOME/plugin-data/dsh-sweeper/trash') + '，可整批恢复；永久删除只发生在你手动点「彻底删除」。', h('br'),
            '· 复核每个待删路径：绝对路径、无 ..、不在盘符根、不在 ~/.dsh 与 ~/.agents 内、realpath 未穿链接、是普通文件、大小与 mtime 与扫描一致。', h('br'),
            '· 保护中 ' + fmtNum(report.protected.recent) + '（一周内） · ' + fmtNum(report.protected.live) + '（活跃会话） · ' + fmtNum(report.protected.gone) + '（已消失） · ' + fmtNum(report.protected.unsafe || 0) + '（DSH 内部）',
            report.unreadable && report.unreadable.length ? h('div', { style: { color: T.warn, marginTop: 4 } }, '有 ' + report.unreadable.length + ' 个会话读不出来，已整体跳过' + (report.stats && report.stats.demoted ? '；本轮 ' + report.stats.demoted + ' 个原本能一键清理的文件已改为「需要你判断」' : '') + '。') : null,
          )) : null,
      )
    }

    function ModelPanel(props) {
      // The model can propose more files than fit on a card. Hiding the rest
      // behind a fixed slice made them unselectable and therefore uncleable.
      const [allExtra, setAllExtra] = useState(true)
      const { report, review, reviewing, error, errorUsage, onRun, onAnswer, reviewStartedAt, onGoTrash } = props
      const items = (report && report.items) || []
      const moved = (review && review.moved) || []
      const asks = (review && review.asks) || []
      const unknown = (review && review.unknown) || []
      const extra = (review && review.extra) || { sweep: [], optional: [], rejected: [], hints: 0 }
      const extraSel = props.extraSelected || new Set()
      const safeCount = items.filter((it) => it.tier === 'safe').length
      const reviewUse = (review && review.usage) || null
      const reviewIn = reviewUse ? reviewUse.inputTokens || 0 : 0
      const reviewOut = reviewUse ? reviewUse.outputTokens || 0 : 0
      const reviewUsage = reviewIn + reviewOut
      const errorSpent = errorUsage
        ? (Number(errorUsage.totalTokens) || (Number(errorUsage.inputTokens) || 0) + (Number(errorUsage.outputTokens) || 0))
        : 0

      const steps = [
        '把扫描出的候选整理成清单：路径、体积、多久没动过、之后有没有被再次引用。',
        '再附上临时目录里日志没提到的文件，让模型自己判断哪些也可以清。',
        '发给 DSH 当前配置的模型，让它逐条回答：删 / 留 / 要问你。',
        '回答按编号对回文件；对不上、文件已变、被 git 跟踪的建议一律作废。',
        '「可以无脑删」那档直接进回收站，其余只做提示，等你点。',
      ]

      return h('div', { style: { marginTop: 14 } },
        h('div', { className: 'sw-card', style: { padding: 16 } },
          h('div', { style: { display: 'flex', gap: 12, alignItems: 'flex-start' } },
            h('div', { style: { width: 36, height: 36, borderRadius: 11, background: 'rgba(59,110,245,.12)', color: T.accent, display: 'grid', placeItems: 'center', flex: 'none' } },
              h(Icon, { name: 'spark', size: 18 })),
            h('div', { style: { minWidth: 0 } },
              h('div', { style: { fontSize: 14, fontWeight: 600 } }, '让模型复核这份清单'),
              h('div', { style: { fontSize: 12, color: T.dim, marginTop: 3, lineHeight: 1.7 } },
                '模型只做选择题：它只能引用清单里的编号，看不到也操作不了其它文件，输出里不会执行任何命令。它的每一条建议都要再经过插件自己的安全校验。'),
            ),
          ),
          h('div', { style: { display: 'grid', gap: 6, margin: '14px 0 4px' } },
            steps.map((s, i) => h('div', { key: i, style: { display: 'flex', gap: 8, fontSize: 12, color: T.dim, lineHeight: 1.65 } },
              h('span', { className: 'sw-num', style: { width: 16, flex: 'none', color: T.faint } }, (i + 1) + '.'),
              h('span', null, s))),
            h('details', { style: { marginTop: 4 } },
              h('summary', { style: { fontSize: 11, color: T.faint, cursor: 'pointer' } }, '技术细节：模型看到什么、回答什么'),
              h('div', { style: { fontSize: 11, color: T.faint, lineHeight: 1.7, marginTop: 6 } },
                'A 段是最多 100 条候选，回答 D（删）/ K（留）/ Q（要问你）；B 段是清单外的临时文件，回答 A（可无脑清）/ S（可选）/ K（留）。发出去的是一段纯文本摘要，不含对话原文。'))),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 14, flexWrap: 'wrap' } },
            h(Btn, {
              kind: 'primary',
              icon: reviewing ? h('span', { className: 'sw-spin' }) : h(Icon, { name: 'spark', size: 14 }),
              label: reviewing ? h('span', null, '模型正在看… ', h(Timer, { start: reviewStartedAt, running: true })) : (review ? '再复核一次' : '让模型复核'),
              onClick: onRun,
              disabled: reviewing || !items.length,
            }),
            h('span', { style: { fontSize: 11, color: T.faint } },
              items.length ? '当前 ' + items.length + ' 条候选（其中无脑删 ' + safeCount + ' 条）' : '没有候选：先去「扫描结果」扫描一次'),
            h('div', { style: { flex: 1 } }),
            h('span', { style: { fontSize: 11, color: T.faint } }, '一次几千 token · 10–40 秒'),
          ),
        ),

        error ? h('div', {
          className: 'sw-card',
          style: { marginTop: 12, padding: '12px 14px', borderColor: 'rgba(211,59,59,.4)', background: 'rgba(211,59,59,.06)' },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, color: T.danger, fontSize: 12.5, fontWeight: 600 } },
            h(Icon, { name: 'alert', size: 15 }), '复核没有完成'),
          h('div', { style: { marginTop: 4, fontSize: 12, color: T.dim, lineHeight: 1.7, wordBreak: 'break-word' } }, error),
          errorSpent > 0 ? h('div', { style: { marginTop: 4, fontSize: 11.5, color: T.warn, lineHeight: 1.7 } },
            '本次已消耗 ' + fmtNum(errorSpent) + ' tokens（输入 ' + fmtNum(errorUsage.inputTokens || 0) + ' / 输出 ' + fmtNum(errorUsage.outputTokens || 0) + '）；即使复核没有完成，这部分也已经计费。') : null,
          h('div', { style: { marginTop: 4, fontSize: 11.5, color: T.faint } },
            // When an earlier attempt succeeded, its verdicts and moved-files
            // stats are still on screen below this card. Saying "no files moved"
            // alone reads as if those numbers belong to this failed attempt.
            review
              ? '这次尝试没有移动任何文件；下面显示的是上一次成功的复核结果。'
              : '此时不会有任何文件被移动。'),
        ) : null,

        review && review.scannedAt && report && report.scannedAt && review.scannedAt !== report.scannedAt ? h('div', {
          className: 'sw-card',
          style: { marginTop: 12, padding: '10px 14px', borderColor: 'rgba(196,120,20,.45)', background: 'rgba(196,120,20,.07)' },
        },
          h('div', { style: { fontSize: 12, color: T.warn, lineHeight: 1.7 } },
            '这份复核基于 ' + fmtClock(review.scannedAt) + ' 的扫描；之后在 ' + fmtClock(report.scannedAt)
              + ' 重新扫描过，当时「删」的判定可能已经不适用。按编号对不上的建议会被丢弃。'),
        ) : null,

        review ? h('div', null,
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 10, marginTop: 12 } },
            h(Stat, { label: '已移入回收站', value: fmtNum(moved.length) + ' 项', sub: fmtBytes(review.movedBytes || 0) + (review.batch ? ' · 批次 ' + review.batch.id : ''), tone: 'success' }),
            h(Stat, { label: '待你决定', value: fmtNum(asks.length) + ' 项', sub: asks.length ? '模型拿不准，逐条确认' : '没有需要确认的项目', tone: asks.length ? 'warn' : null }),
            h(Stat, { label: '模型', value: review.model && review.model.model ? review.model.model : '—', sub: (review.model && review.model.provider ? review.model.provider + ' · ' : '') + '耗时 ' + fmtDuration(review.ms) + (reviewUsage > 0 ? ' · 实际约 ' + fmtNum(reviewUsage) + ' tokens（输入 ' + fmtNum(reviewIn) + ' / 输出 ' + fmtNum(reviewOut) + '）' : '') + (review.attempts > 1 ? ' · 重试了 ' + (review.attempts - 1) + ' 次（多花一次调用）' : '') }),
            h(Stat, { label: '本次看过', value: fmtNum(review.reviewed) + ' 条', sub: review.skipped
              ? '报告共 ' + fmtNum(review.reviewed + review.skipped) + ' 条，只发送了前 ' + fmtNum(review.reviewed) + ' 条'
              : (extra.hints
                ? '另看 ' + fmtNum(extra.hints) + ' 个清单外文件' + (review.hintsCapped ? '（磁盘上还有更多没列）' : '')
                : '编号全部有效') }),
          ),

          review.failed && review.failed.length
            ? h('div', { className: 'sw-card', style: { marginTop: 12, padding: '12px 14px', borderColor: 'rgba(196,120,20,.45)', background: 'rgba(196,120,20,.07)' } },
                h('div', { style: { fontSize: 12.5, fontWeight: 600, color: T.warn } }, review.failed.length + ' 个文件没有移动'),
                h('div', { style: { fontSize: 12, color: T.dim, marginTop: 4, lineHeight: 1.7 } },
                  '自动清理只移走了一部分；这些文件还在原处（' + humanReason((review.failed[0] || {}).reason || '未知原因') + (review.failed.length > 1 ? ' 等' : '') + '），可以再试。'),
                review.failed.slice(0, 6).map((f, i) => h('div', { key: (f && f.path) || i, className: 'sw-mono', style: { fontSize: 11, color: T.faint, marginTop: 4, wordBreak: 'break-all' } }, (f && f.path) || String(f))),
                review.failed.length > 6 ? h('div', { style: { fontSize: 11, color: T.faint, marginTop: 4 } }, '… 其余 ' + (review.failed.length - 6) + ' 项') : null,
              )
            : null,

          review.hintsSkipped || review.hintsCapped
            ? h('div', { style: { fontSize: 11.5, color: T.faint, marginTop: 6 } },
                '清单外文件' + (review.hintsCapped ? '至少 ' : '共 ') + fmtNum(review.hintsTotal) + ' 个，只提交了前 ' + fmtNum(extra.hints) + ' 个'
                + (review.hintsCapped ? '；磁盘上还有更多没有列出来。' : '。'))
            : null,

          moved.length
            ? h('div', { className: 'sw-card', style: { marginTop: 12, padding: '12px 14px' } },
                h('div', { style: { fontSize: 12.5, fontWeight: 600, marginBottom: 6 } }, '已移入回收站的文件'),
                moved.slice(0, 8).map((k) => h('div', { key: k, className: 'sw-mono', style: { fontSize: 11, color: T.faint, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, k)),
                moved.length > 8 ? h('div', { style: { fontSize: 11, color: T.faint, marginTop: 2 } }, '… 其余 ' + (moved.length - 8) + ' 项') : null,
                h('div', { style: { marginTop: 8 } }, h(Btn, { label: '去回收站查看', kind: 'quiet', icon: h(Icon, { name: 'box', size: 14 }), onClick: props.onGoTrash })),
              )
            : null,

          asks.length
            ? h('div', { style: { marginTop: 12 } },
                h('div', { style: { fontSize: 12.5, fontWeight: 600, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 8 } },
                  h('span', { style: { width: 8, height: 8, borderRadius: 3, background: T.warn } }), '需要你决定'),
                asks.map((a) => h('div', { key: a.key, className: 'sw-card', style: { padding: '12px 14px', marginBottom: 8, background: 'transparent' } },
                  h('div', { style: { display: 'flex', gap: 12, alignItems: 'flex-start' } },
                    h('div', { style: { flex: 1, minWidth: 0 } },
                      h('div', { className: 'sw-mono', style: { fontSize: 11.5, wordBreak: 'break-all', color: T.text } }, a.path),
                      h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 } },
                        h(Chip, { tone: a.tier === 'safe' ? 'success' : 'warn' }, a.tier === 'safe' ? '无脑删档' : '不确定档'),
                        h('span', { className: 'sw-num', style: { fontSize: 11, color: T.faint } }, fmtBytes(a.size))),
                      h('div', { style: { fontSize: 12, color: T.dim, marginTop: 6, lineHeight: 1.65 } }, '模型问：' + (a.question || '这个还留着吗？')),
                    ),
                    h('div', { style: { display: 'flex', gap: 6, flex: 'none' } },
                      h(Btn, { label: '清理', kind: 'danger', onClick: () => onAnswer(a.key, true) }),
                      h(Btn, { label: '留着', kind: 'quiet', onClick: () => onAnswer(a.key, false) })),
                  ))))
            : null,

          (extra.sweep || []).length
            ? h('div', { className: 'sw-card', style: { marginTop: 12, padding: '12px 14px' } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('span', { style: { width: 8, height: 8, borderRadius: 3, background: T.success } }),
                  h('div', { style: { fontSize: 12.5, fontWeight: 600 } }, '模型建议 · 可无脑清理'),
                  h(Chip, null, fmtNum(extra.sweep.length) + ' 项 · ' + fmtBytes(extra.sweep.reduce((n, x) => n + (x.size || 0), 0))),
                  h('div', { style: { flex: 1 } }),
                  h(Btn, {
                    label: '清理这 ' + extra.sweep.length + ' 项',
                    kind: 'danger',
                    icon: h(Icon, { name: 'trash', size: 14 }),
                    onClick: () => props.onCleanExtra(extra.sweep.map((x) => x.key)),
                  })),
                h('div', { style: { fontSize: 11, color: T.faint, marginTop: 4 } }, '这些不在规则候选里，是模型根据清单外观察主动提议的；插件已复核过「文件仍在、没变、不是链接、没被 git 跟踪」。'),
                extra.sweep.slice(0, 6).map((x) => h('div', { key: x.key, style: { display: 'flex', gap: 10, marginTop: 6, fontSize: 11.5 } },
                  h('span', { className: 'sw-mono', style: { flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: T.dim } }, x.path),
                  h('span', { className: 'sw-num', style: { flex: 'none', color: T.faint } }, fmtBytes(x.size) + ' · ' + x.ageDays + ' 天'))),
                extra.sweep.length > 6 ? h('div', { style: { fontSize: 11, color: T.faint, marginTop: 4 } }, '… 其余 ' + (extra.sweep.length - 6) + ' 项') : null,
              )
            : null,

          (extra.optional || []).length
            ? h('div', { className: 'sw-card', style: { marginTop: 12, padding: '12px 14px' } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('span', { style: { width: 8, height: 8, borderRadius: 3, background: T.warn } }),
                  h('div', { style: { fontSize: 12.5, fontWeight: 600 } }, '模型建议 · 可选清理'),
                  h(Chip, null, fmtNum(extra.optional.length) + ' 项'),
                  h('div', { style: { flex: 1 } }),
                  h(Btn, {
                    label: extraSel.size ? '清理选中 ' + extraSel.size + ' 项' : '清理选中',
                    kind: 'quiet',
                    disabled: !extraSel.size,
                    onClick: () => props.onCleanExtra([...extraSel]),
                  })),
                h('div', { style: { fontSize: 11, color: T.faint, marginTop: 4 } }, '模型觉得像垃圾但拿不准，勾选后才会移进回收站。'),
                (allExtra ? extra.optional : extra.optional.slice(0, 40)).map((x) => h('label', {
                  key: x.key,
                  className: 'sw-row',
                  style: { gridTemplateColumns: '18px minmax(0,1fr) 70px 62px', padding: '7px 0 7px 2px' },
                },
                  h(Check, {
                    checked: extraSel.has(x.key),
                    onChange: () => props.onToggleExtra(x.key),
                    label: '选择 ' + x.path,
                  }),
                  h('span', { className: 'sw-mono', style: { fontSize: 11.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: T.dim } }, x.path),
                  h('span', { className: 'sw-num', style: { fontSize: 11, color: T.faint, textAlign: 'right' } }, fmtBytes(x.size)),
                  h('span', { className: 'sw-num', style: { fontSize: 11, color: T.faint, textAlign: 'right' } }, x.ageDays + ' 天'))),
                (extra.optional || []).length > 40 ? h('div', { style: { marginTop: 6 } },
                  h(Btn, {
                    label: allExtra ? '收起，只看前 40 项' : '显示全部 ' + fmtNum(extra.optional.length) + ' 项',
                    kind: 'quiet',
                    onClick: () => setAllExtra(!allExtra),
                  })) : null,
              )
            : null,

          (extra.rejected || []).length
            ? h('details', { style: { marginTop: 10, fontSize: 11, color: T.faint } },
                h('summary', { style: { cursor: 'pointer' } }, '另有 ' + extra.rejected.length + ' 条建议没通过安全校验，已丢弃'),
                extra.rejected.slice(0, 8).map((r, i) => h('div', { key: i, style: { marginTop: 3 } }, r.path + ' — ' + humanReason(r.reason))),
                extra.rejected.length > 8
                  ? h('div', { style: { marginTop: 4 } }, '… 其余 ' + (extra.rejected.length - 8) + ' 条同样已丢弃')
                  : null)
            : null,

          unknown.length
            ? h('div', { style: { marginTop: 10, fontSize: 11, color: T.faint } }, '模型给出 ' + unknown.length + ' 个不在清单里的编号，已全部忽略（fail-closed）。')
            : null,
          review.note ? h('div', { style: { marginTop: 10, fontSize: 11.5, color: T.faint } }, '模型备注：' + review.note) : null,
        ) : null,
      )
    }

    // Deep pass: per-conversation model review. One conversation knows what it
    // was doing; the page explains the cost before anything is sent, then shows
    // each conversation's answer as soon as it lands (four in flight at most).
    function DeepPanel(props) {
      const {
        plan, job, busy, error, consent, planning, retrying,
        onConsent, onPlan, onStart, onCancel,
        selected, onToggle, onSelectAll, onClean,
      } = props
      const running = !!(job && job.state === 'running')
      const sweep = (job && job.sweep) || []
      const optional = (job && job.optional) || []
      const rejected = (job && job.rejected) || []
      const rows = (job && job.sessions) || (plan && plan.sessions) || []
      const estimate = job ? job.totals.estTokens : (plan ? plan.totalEstTokens : 0)
      // Real usage arrives per model call once the pass runs; the estimate above
      // only knows the digest, so it cannot include tool turns.
      const usage = (job && job.totals && job.totals.tokens) || null
      const actualIn = usage ? usage.input || 0 : 0
      const actualOut = usage ? usage.output || 0 : 0
      const actualTokens = actualIn + actualOut
      const totalN = job ? job.totals.sessions : rows.length
      const finished = job ? job.totals.done + job.totals.failed : 0
      const pct = totalN ? Math.round((finished / totalN) * 100) : 0
      const statusOf = (s) => (s === 'done' ? '完成' : s === 'failed' ? '失败' : s === 'running' ? '分析中…' : s === 'cancelled' ? '已取消' : s === 'lost' ? '已中断' : s === 'queued' ? '排队中' : '待分析')
      const toneOf = (s) => (s === 'done' ? 'success' : s === 'failed' ? 'danger' : s === 'running' ? 'accent' : s === 'cancelled' || s === 'lost' ? 'warn' : 'neutral')
      // A lost pass never finishes its in-flight rows: the host forgot them when
      // it restarted. Leaving those rows as 分析中…/排队中 claims work that is
      // not happening.
      const dead = !!(job && job.state === 'lost')
      const rowStatus = (s) => (dead && (s === 'running' || s === 'queued') ? 'lost' : s)

      return h('div', null,
        h('div', { className: 'sw-card', style: { padding: '14px 16px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h(Icon, { name: 'spark', size: 16 }),
            h('div', { style: { fontSize: 13.5, fontWeight: 600 } }, '按对话深度清理'),
            h('div', { style: { flex: 1 } }),
            h(Btn, { label: planning ? '读取会话…' : '重新估算', kind: 'quiet', icon: h(Icon, { name: 'refresh', size: 13 }), onClick: () => onPlan(true), disabled: planning || running }),
          ),
          h('div', { style: { fontSize: 12, color: T.dim, marginTop: 8, lineHeight: 1.75 } },
            '规则扫描只看得见“文件在什么目录”，看不见“这段对话当时在干什么”，也看不见几百 MB 的产物——那种文件往往没有 write 调用留下路径。这里把闲置超过 ' + (job ? job.week : (plan ? plan.week : 7)) + ' 天的对话的工具执行流摘成说明，并且让模型在工作目录里自己查看：列目录、看大小、按大小找文件，最后给出它认为已无用的路径。',
          ),
          h('div', { style: { fontSize: 11.5, color: T.faint, marginTop: 6, lineHeight: 1.7 } },
            '只发送摘要：对话标题、工作目录、工具名与目标路径、开头提问与最后一次回答的节选。不发送原始对话记录，也不会写入任何会话日志。模型能用的工具只有三个，全是只读：列目录、看单个文件、按名称或大小找文件；不能执行命令、不能写、不能删。',
          ),
          h('div', { style: { fontSize: 11.5, color: T.faint, marginTop: 6, lineHeight: 1.7 } },
            '它自己找出来的文件一律进「需要你判断」那一档：规则扫描认定的临时目录才算「无脑删」，模型点名的文件要你勾一次，因为它猜错的代价可能是几个 GB。',
          ),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 10, fontSize: 11.5, color: T.dim } },
            h(Chip, { tone: 'neutral', dot: true }, '最多 ' + (job ? job.concurrency : (plan ? plan.concurrency : 4)) + ' 段对话同时分析'),
            h(Chip, { tone: 'neutral' }, '谁先返回就先显示'),
            h(Chip, { tone: 'neutral' }, '每段最多 6 轮工具调用'),
            h(Chip, { tone: 'warn' }, '会消耗 token'),
          ),
        ),

        plan && !plan.sessions.length && !job ? h(Empty, {
          icon: h(Icon, { name: 'box', size: 22 }),
          title: plan.before > 0 ? '这一页后面没有更多对话了' : '没有需要深度分析的对话',
          hint: (plan.before > 0
            ? '前面已经列出 ' + fmtNum(plan.before) + ' 段。回到最前面可以继续看它们，或点「重新估算」重读磁盘。'
            : (plan.skipped
            ? '超过 ' + plan.week + ' 天未使用的 ' + plan.skipped + ' 段对话里没有留下临时产物，所以不用花 token 去问模型。'
            : '超过 ' + plan.week + ' 天未使用、且仍然留有临时产物的对话才会出现在这里。')
            + (plan.more ? ' 另有 ' + plan.more + ' 段符合条件的对话没有列出（每批最多 ' + (plan.sessions.length || 24) + ' 段），可以用「看下一批」翻过去。' : '')
            + ' 可以点「重新估算」再读一次磁盘。'),
          action: plan.before > 0 ? h(Btn, {
            label: '回到最前面', kind: 'primary', icon: h(Icon, { name: 'refresh', size: 14 }),
            onClick: () => onPlan(true, 0),
          }) : null,
        }) : null,

        plan && plan.deniedFiles && (plan.deniedList || []).length
          ? h('div', { style: { marginTop: 12, fontSize: 11.5, color: T.dim, lineHeight: 1.7 } },
              '这些路径这次读不到（没有权限），它们没有被计入上面的清单：',
              h('span', { className: 'sw-mono' },
                plan.deniedList.slice(0, 4).join('、') + (plan.deniedFiles > Math.min(4, plan.deniedList.length) ? ' 等 ' + fmtNum(plan.deniedFiles) + ' 个' : '')))
          : null,

        rows.length ? h('div', { className: 'sw-card', style: { marginTop: 14, overflow: 'hidden' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px', background: T.layer, borderBottom: '1px solid ' + T.border } },
            h('div', { style: { fontSize: 13, fontWeight: 600 } }, job && job.state !== 'running' ? '本次分析' : '待分析对话'),
            h('span', { className: 'sw-num', style: { fontSize: 11, color: T.faint } },
              totalN + ' 段 · ' + (actualTokens > 0 ? '实际约 ' + fmtNum(actualTokens) + ' tokens（输入 ' + fmtNum(actualIn) + ' / 输出 ' + fmtNum(actualOut) + '）' : (job ? '本次约 ' : '预计约 ') + fmtNum(estimate) + ' tokens') + (job ? '' : (plan && plan.skipped ? ' · ' + plan.skipped + ' 段无临时产物已跳过' : '') + (plan && plan.unreadable ? ' · ' + plan.unreadable + ' 段日志读不出来' : '') + (plan && plan.more ? ' · 另有 ' + plan.more + ' 段没有列出' : '') + (plan && plan.before ? ' · 从第 ' + (plan.before + 1) + ' 段开始' : '') + (plan && plan.deniedFiles ? ' · ' + plan.deniedFiles + ' 个路径读不到' : ''))),
            h('div', { style: { flex: 1 } }),
            plan && plan.more > 0 ? h(Btn, {
              label: '看下一批', kind: 'quiet', disabled: planning || running,
              onClick: () => onPlan(true, (plan.before || 0) + (plan.sessions || []).length),
            }) : null,
            plan && plan.before > 0 ? h(Btn, {
              label: '回到最前面', kind: 'quiet', disabled: planning || running,
              onClick: () => onPlan(true, 0),
            }) : null,
            running ? h('span', { style: { fontSize: 11.5, color: T.accent } }, finished + ' / ' + totalN) : null,
          ),
          running ? h('div', { className: 'sw-progress' },
            h('div', { className: 'sw-progress-fill', style: { width: pct + '%' } })) : null,
          h('div', null, rows.map((s) => h('div', {
            key: s.id,
            style: { display: 'flex', alignItems: 'center', gap: 10, padding: '9px 14px', borderTop: '1px solid ' + T.border, fontSize: 12 },
          },
            h('div', { style: { minWidth: 0, flex: 1 } },
              h('div', { style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 500 } }, s.title || s.id),
              h('div', { className: 'sw-mono', style: { fontSize: 10.5, color: T.faint, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
                (s.cwd || '(未知目录)') + ' · 闲置 ' + s.ageDays + ' 天 · '
                  + (s.candidates ? fmtNum(s.candidates) + ' 个文件' : (s.tools ? '清单为空，模型会自己查看' : '0 个文件'))
                  + (s.tools && s.candidates ? ' · 模型可用工具查看' : '')
                  + (s.truncated ? ' · 日志过长，只读了前面一部分' : '')
                  + (s.hidden ? '（另有 ' + fmtNum(s.hidden) + ' 个没发送给模型）' : '')
                  + (s.dropped ? '（另有 ' + fmtNum(s.dropped) + ' 条更早的写入记录没纳入）' : '')
                  + (s.denied ? '（另有 ' + fmtNum(s.denied) + ' 个路径读不到，没有检查）' : '')),
            ),
            s.error ? h('div', { title: s.error, style: { fontSize: 10.5, color: T.danger, maxWidth: 220, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, s.error) : null,
            s.status === 'done' ? h('span', { className: 'sw-num', style: { fontSize: 11, color: T.faint } }, (s.ms ? (s.ms / 1000).toFixed(1) + 's' : '') + (s.calls ? ' · 工具 ' + s.calls + ' 次' : '') + (s.found ? ' · ' + s.found + ' 项' : '') + (s.cutShort ? ' · 到工具上限，结论可能不全' : '')) : null,
            h(Chip, { tone: toneOf(rowStatus(s.status)), dot: rowStatus(s.status) === 'running' }, statusOf(rowStatus(s.status))),
          ))),
        ) : null,

        !running && plan && plan.sessions.length ? h('div', {
          style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 14, padding: '11px 14px', border: '1px solid ' + T.border, borderRadius: 10, background: T.layer },
        },
          h(Check, { checked: consent, onChange: () => onConsent(!consent), label: '同意把摘要发给模型' }),
          h('div', { style: { fontSize: 11.5, color: T.dim, flex: 1, minWidth: 240 } },
            job && job.state === 'done'
              ? '重跑会在模型上再花一次 token；模型只回答编号，最终删什么仍由你勾选决定。'
              : '预计至少约 ' + fmtNum(estimate) + ' tokens（只按摘要字符估算；模型用工具多看几轮会更多，跑完显示实际用量）。模型只回答编号，最终删什么仍由你勾选决定。'),
          h(Btn, {
            label: job && job.state === 'done' ? '重新分析' : '开始分析', kind: 'primary', icon: h(Icon, { name: 'spark', size: 14 }),
            onClick: () => onStart(), disabled: !consent || busy,
          }),
        ) : null,

        running ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 14, padding: '11px 14px', border: '1px solid ' + T.border, borderRadius: 10, background: T.layer } },
          h('div', { style: { fontSize: 12, color: T.dim, flex: 1 } }, '正在逐段分析，结果会边返回边显示。已完成的对话可以立刻清理。'),
          h(Btn, { label: '停止', kind: 'quiet', onClick: onCancel }),
        ) : null,

        retrying && running ? h('div', {
          style: { marginTop: 10, padding: '9px 12px', borderRadius: 8, border: '1px solid ' + T.border, fontSize: 11.5, color: T.warn, lineHeight: 1.7 },
        }, '暂时连不上后台，正在自动重试… 已返回的进度先保留。') : null,

        error ? h('div', {
          style: {
            marginTop: 12, padding: '10px 12px', borderRadius: 8, border: '1px solid ' + T.borderStrong,
            background: T.layer, color: T.danger, fontSize: 12, display: 'flex', alignItems: 'center', gap: 10,
          },
        },
          h('div', { style: { flex: 1, lineHeight: 1.7 } }, error + '（此时不会有任何文件被移动）'),
          h(Btn, {
            label: plan && plan.sessions.length ? '重试分析' : '重新估算', kind: 'quiet',
            icon: h(Icon, { name: 'refresh', size: 13 }),
            onClick: () => (plan && plan.sessions.length ? onStart() : onPlan(true)),
            // Retrying sends the summaries to the model again, so it needs the
            // same consent as 开始分析. 重新估算 only reads local logs and does not.
            disabled: busy || (!!plan && plan.sessions.length > 0 && !consent),
          })) : null,

        job && job.state === 'failed' && !error ? h('div', {
          style: {
            marginTop: 12, padding: '10px 12px', borderRadius: 8, border: '1px solid ' + T.borderStrong,
            background: T.layer, color: T.danger, fontSize: 12, display: 'flex', alignItems: 'center', gap: 10,
          },
        },
          h('div', { style: { flex: 1, lineHeight: 1.7 } },
            '这次分析没有跑完：' + humanError(job.error || 'dsh-sweeper: the pass stopped') + '（此时不会有任何文件被移动）'),
          h(Btn, {
            label: '重新分析', kind: 'quiet', icon: h(Icon, { name: 'refresh', size: 13 }),
            onClick: () => onStart(), disabled: busy || !consent,
          })) : null,

        job && job.state === 'cancelled' && !sweep.length && !optional.length ? h('div', {
          style: { marginTop: 12, padding: '10px 12px', borderRadius: 8, border: '1px solid ' + T.border, fontSize: 12, color: T.dim },
        }, '已停止。这次没有得出任何结论，重新分析会再花一次 token。') : null,

        job && job.finishedAt ? h('div', { style: { marginTop: 10, fontSize: 11, color: T.faint } },
          '分析于 ' + fmtClock(job.finishedAt) + (job.totals && job.totals.ms ? ' · 用时 ' + fmtDuration(job.totals.ms) : '')
            + '；之后再扫描不会自动重跑，需要重新分析。') : null,

        job && job.finishedAt && job.baseline && job.scannedAt && job.scannedAt > job.baseline
          ? h('div', { style: { marginTop: 6, fontSize: 11, color: T.warn } },
            '这份结论基于 ' + fmtClock(job.baseline) + ' 的扫描；之后在 ' + fmtClock(job.scannedAt)
              + ' 重新扫描过，结论里的文件可能已经变了。')
          : null,

        job && job.state === 'done' && !sweep.length && !optional.length ? h('div', { style: { marginTop: 12, padding: '10px 12px', borderRadius: 8, border: '1px solid ' + T.border, fontSize: 12, color: T.dim } },
          emptySummary(job)) : null,

        sweep.length ? h(Section, {
          tone: 'safe', title: '模型认为可以无脑删', hint: '来自闲置对话的临时产物，模型给出了理由；勾选后移到回收站',
          items: sweep, selected, onToggle, onSelectAll,
          action: { label: '全部清理', kind: 'primary', onClick: () => onClean(sweep.map((it) => it.key)) },
        }) : null,

        optional.length ? h(Section, {
          tone: 'unsure', title: '模型认为可选清理', hint: '可能是临时产物，但模型给出了不确定的理由；请逐项确认',
          items: optional, selected, onToggle, onSelectAll,
        }) : null,

        rejected.length ? h('details', { style: { marginTop: 12, fontSize: 11.5, color: T.faint } },
          h('summary', { style: { cursor: 'pointer' } }, '模型提到但没通过校验的 ' + rejected.length + ' 项'),
          h('div', { style: { marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 } },
            rejected.slice(0, 50).map((r, i) => h('div', { key: i, className: 'sw-mono', style: { wordBreak: 'break-all' } }, r.path + ' — ' + humanReason(r.reason))),
            rejected.length > 50
              ? h('div', { style: { marginTop: 4 } }, '… 其余 ' + (rejected.length - 50) + ' 条没有列出')
              : null),
        ) : null,

        h('div', { style: { marginTop: 16, fontSize: 11, color: T.faint, lineHeight: 1.7 } },
          '校验规则：模型只能引用我们给出的编号；每个编号都要重新核对磁盘（文件仍在、大小没变、不是链接、不在 ~/.dsh 或 ~/.agents 内、git 不跟踪）。不满足的项不会显示，也不会被清理。'),
      )
    }

    // ── disk cleanup ────────────────────────────────────────────────────────
    const DISK_TIERS = [
      { id: 'safe', title: '随便删', hint: '临时文件、缓存、缩略图这类，删掉不影响使用。', tone: 'success' },
      { id: 'moderate', title: '适中', hint: '归档、老安装包、不确定用途的文件——用不到再删。', tone: 'warn' },
      { id: 'danger', title: '危险', hint: '文档、照片、源码很可能有你还要的东西，删除前请逐条确认。', tone: 'danger' },
    ]

    function diskName(p) {
      const s = String(p || '')
      const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'))
      return i >= 0 ? s.slice(i + 1) : s
    }

    function diskDir(p) {
      const s = String(p || '')
      const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'))
      return i > 0 ? s.slice(0, i) : ''
    }

    function DiskSection({ tier, items, selected, onToggle, onSelectAll, scanning }) {
      const meta = DISK_TIERS.find((t) => t.id === tier) || DISK_TIERS[1]
      const color = meta.tone === 'success' ? T.success : meta.tone === 'danger' ? T.danger : T.warn
      const total = items.reduce((s, it) => s + (it.size || 0), 0)
      const pickable = items.filter((it) => it.deletable)
      const all = pickable.length > 0 && pickable.every((it) => selected.has(it.key))
      const [expanded, setExpanded] = useState(false)
      const visible = expanded ? items : items.slice(0, 120)

      return h('section', { className: 'sw-card', style: { marginTop: 14, overflow: 'hidden' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px', background: T.layer, borderBottom: items.length ? '1px solid ' + T.border : 'none' } },
          h('span', { style: { width: 8, height: 8, borderRadius: 3, background: color, flex: 'none' } }),
          h('div', { style: { fontSize: 13, fontWeight: 600 } }, meta.title),
          // Folder rows are listed for information only ("node_modules is 0 B"
          // would be a lie): counting them in "N 项" made the header disagree
          // with the checkboxes underneath, which is what "全选只有 311 项"
          // looked like to a user.
          h('span', { className: 'sw-num', style: { fontSize: 11, color: T.faint } },
            pickable.length + ' 项'
            + (items.length > pickable.length ? ' · 另有 ' + (items.length - pickable.length) + ' 个文件夹' : '')
            + ' · ' + fmtBytes(total)),
          h('div', { style: { flex: 1 } }),
          pickable.length ? h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: T.faint, cursor: 'pointer' } },
            h('input', {
              type: 'checkbox', checked: all, 'aria-label': '全选 ' + meta.title,
              onChange: (e) => onSelectAll(pickable, e.target.checked),
              style: { width: 15, height: 15, margin: 0, accentColor: T.accent, cursor: 'pointer' },
            }), '全选') : null,
        ),
        h('div', { style: { padding: '8px 14px', fontSize: 11, color: T.faint, borderBottom: items.length ? '1px solid ' + T.border : 'none' } }, meta.hint),
        items.length === 0
          ? h('div', { style: { padding: '4px 14px 14px' } },
              h(Empty, {
                icon: tier === 'safe' ? 'check' : 'shield',
                title: scanning ? '正在扫描…' : (tier === 'danger' ? '没有发现这类文件' : '这一档是空的'),
                hint: scanning ? '规则先把文件分档，模型随后补说明。' : (tier === 'danger' ? '规则没有把任何文件判为危险，这通常是好消息。' : '换个目录、或往下多看几个子目录再试。'),
              }))
          : h('div', null,
              visible.map((it) => h('label', {
                key: it.key,
                style: {
                  display: 'flex', alignItems: 'flex-start', gap: 10, padding: '9px 14px',
                  borderTop: '1px solid ' + T.border, cursor: it.deletable ? 'pointer' : 'default',
                  opacity: it.deletable ? 1 : .72,
                },
              },
                h('input', {
                  type: 'checkbox', checked: selected.has(it.key), disabled: !it.deletable,
                  onChange: (e) => onToggle(it, e.target.checked),
                  style: { width: 15, height: 15, margin: '2px 0 0', accentColor: T.accent, cursor: it.deletable ? 'pointer' : 'default', flex: 'none' },
                }),
                h('div', { style: { minWidth: 0, flex: 1 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
                    h('span', { style: { fontSize: 12.5, fontWeight: 550, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, diskName(it.path)),
                    it.dir ? h('span', { style: { fontSize: 9.5, color: T.faint, border: '1px solid ' + T.border, borderRadius: 4, padding: '0 3px', flex: 'none' } }, '目录·仅展示') : null,
                    it.reviewed && it.tier !== it.ruleTier
                      ? h('span', { style: { fontSize: 9.5, color: T.accent, border: '1px solid ' + T.border, borderRadius: 4, padding: '0 3px', flex: 'none' } }, '模型改档')
                      : null,
                  ),
                  h('div', { className: 'sw-mono', style: { fontSize: 10.5, color: T.faint, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, diskDir(it.path)),
                  h('div', { style: { fontSize: 11.5, color: it.note ? T.dim : T.faint, marginTop: 4, lineHeight: 1.55 } },
                    it.note || humanReason(it.reason) || '暂无说明'),
                ),
                h('div', { style: { textAlign: 'right', flex: 'none' } },
                  h('div', { className: 'sw-num', style: { fontSize: 11.5, color: T.dim, whiteSpace: 'nowrap' } }, it.size == null ? '大小未统计' : fmtBytes(it.size)),
                  h('div', { className: 'sw-num', style: { fontSize: 10.5, color: T.faint, marginTop: 2 } }, typeof it.ageDays === 'number' ? it.ageDays + ' 天' : '时间未统计')),
              )),
              items.length > visible.length
                ? h('button', {
                    type: 'button', onClick: () => setExpanded(true),
                    style: { width: '100%', height: 34, border: 0, borderTop: '1px solid ' + T.border, background: 'transparent', color: T.dim, fontSize: 12, cursor: 'pointer' },
                  }, '还有 ' + (items.length - visible.length) + ' 项 · 显示全部')
                : null,
            ),
      )
    }

    function DiskPanel(props) {
      const { disk, err, busy, scanning, roots, onAddRoot, onRemoveRoot, onPick, picking, onScan, onMore, onReview, onCancel, selected, onToggle, onSelectAll, reviewing, onGoTrash } = props
      const [draft, setDraft] = useState('')
      const rows = (disk && disk.rows) || []
      const tiers = (disk && disk.tiers) || { safe: { count: 0, bytes: 0 }, moderate: { count: 0, bytes: 0 }, danger: { count: 0, bytes: 0 } }
      const job = (disk && disk.job) || null
      // The host's error strings are English. They are user-facing here, so
      // they go through the same table as every other message; an unmapped one
      // must not leak onto a Chinese page.
      const reviewError = job && job.errors && job.errors[0] ? humanReason(job.errors[0]) : ''
      const reviewSpent = disk && disk.review && disk.review.usage && Number(disk.review.usage.totalTokens) > 0
        ? Number(disk.review.usage.totalTokens) : 0
      const running = !!(job && job.state === 'running')
      const fileRows = rows.filter((r) => !r.dir)
      // A stopped or failed review leaves some files without a note. Offering
      // "让模型说明" again would re-read every finished file; offer the rest.
      const pendingRows = fileRows.filter((r) => !r.reviewed)
      // Any mix of noted and un-noted files offers "continue", whatever the
      // last review's state: a fresh "look further" batch lands next to rows
      // that already have notes, and re-reading those would bill them twice.
      const resume = pendingRows.length > 0 && pendingRows.length < fileRows.length
      const reviewCount = resume ? pendingRows.length : fileRows.length
      const estTokens = Math.round(reviewCount * 70)
      const MAX_DISK_ROOTS = 4
      const full = roots.length >= MAX_DISK_ROOTS
      const add = () => { const v = draft.trim(); if (!v || full) return; onAddRoot(v); setDraft('') }

      return h('div', null,
        h('div', { className: 'sw-card', style: { padding: '14px 16px' } },
          h('div', { style: { fontSize: 13, fontWeight: 600 } }, '清理哪些目录'),
          h('div', { style: { fontSize: 11.5, color: T.faint, marginTop: 4, lineHeight: 1.7 } },
            '默认看系统临时目录和「下载」。不会进入 C:\\Windows、Program Files、.dsh、.git，遇到链接直接跳过；最多 600 项、4 层深。'),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 } },
            roots.map((r) => h('span', {
              key: r, className: 'sw-mono',
              style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, padding: '4px 8px', border: '1px solid ' + T.border, borderRadius: 7, background: T.layer, maxWidth: '100%' },
            },
              h('span', { style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 420 } }, r),
              h('button', {
                type: 'button', 'aria-label': '移除 ' + r, onClick: () => onRemoveRoot(r),
                disabled: busy || running,
                style: { border: 0, background: 'transparent', color: T.faint, cursor: 'pointer', fontSize: 13, lineHeight: 1, padding: 0 },
              }, '×'),
            )),
            roots.length === 0 ? h('span', { style: { fontSize: 11.5, color: T.warn } }, '还没有目录，添加一个或点「用默认目录」。') : null,
          ),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' } },
            h('input', {
              value: draft, placeholder: 'C:\\Users\\me\\Desktop\\old-project',
              onChange: (e) => setDraft(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); add() } },
              className: 'sw-mono',
              style: { flex: 1, minWidth: 260, height: 32, padding: '0 10px', fontSize: 12, borderRadius: 8, border: '1px solid ' + T.border, background: T.layer, color: T.fg, outline: 'none' },
            }),
            h(Btn, { label: picking ? '请在系统窗口里选择…' : '选择文件夹…', kind: 'quiet', onClick: onPick, disabled: busy || running || full || picking }),
            h(Btn, { label: '添加', kind: 'quiet', onClick: add, disabled: busy || running || full }),
            h(Btn, { label: '用默认目录', kind: 'quiet', onClick: () => onScan(null), disabled: busy || running || scanning }),
            h(Btn, {
              label: scanning ? '正在走目录…' : (disk && disk.scannedAt ? '重新扫描' : '扫描这些目录'), kind: 'primary',
              icon: h(Icon, { name: 'refresh', size: 14 }),
              onClick: () => onScan(roots), disabled: busy || running || scanning || roots.length === 0,
            }),
          ),
          full ? h('div', { style: { marginTop: 8, fontSize: 11.5, color: T.warn, lineHeight: 1.7 } },
            '一次最多扫描 4 个目录，想加新的先移除一个。') : null,
          err ? h('div', { style: { marginTop: 10, fontSize: 12, color: T.danger, lineHeight: 1.7 } }, err) : null,
        ),

        disk && disk.warnings && disk.warnings.length
          ? h('div', { style: { marginTop: 10, fontSize: 11.5, color: T.warn, lineHeight: 1.7 } },
              // "等 5 个" read as the total (5) while only three were shown;
              // what the line has to say is how many are still hidden.
              '跳过的目录：' + disk.warnings.slice(0, 3).map((w) => (w && w.path
                ? w.path + '（' + humanReason(w.reason) + '）'
                : humanReason(w && w.reason ? w.reason : String(w))
                  + (w && typeof w.count === 'number' ? '（' + w.count + ' 个）' : ''))).join('；')
              + (disk.warnings.length > 3 ? '，还有 ' + (disk.warnings.length - 3) + ' 个没有列出' : ''))
          : null,

        disk && disk.scannedAt
          ? h('div', { style: { marginTop: 10, fontSize: 11, color: T.faint, lineHeight: 1.7 } },
              '移到回收站的文件还占着磁盘：清空回收站之后空间才会真正释放。',
              h('button', {
                type: 'button', onClick: onGoTrash,
                style: { marginLeft: 6, border: 0, background: 'transparent', color: T.accent, cursor: 'pointer', fontSize: 11, padding: 0 },
              }, '去回收站'))
          : null,

        disk && disk.scannedAt
          ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 10, marginTop: 14 } },
              DISK_TIERS.map((t) => h(Stat, {
                key: t.id, label: t.title, tone: t.tone,
                value: fmtNum((tiers[t.id] || {}).count || 0) + ' 项',
                sub: fmtBytes((tiers[t.id] || {}).bytes || 0) + (t.id === 'danger' ? ' · 请逐条确认' : ''),
              })))
          : null,

        disk && disk.scannedAt
          ? h('div', { className: 'sw-card', style: { marginTop: 12, padding: '12px 14px' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
                h('div', { style: { fontSize: 12.5, fontWeight: 600 } }, '让模型给每个文件写一句说明'),
                h('span', { className: 'sw-num', style: { fontSize: 11, color: T.faint } },
                  fileRows.length
                    ? fmtNum(reviewCount) + ' 个文件' + (resume ? '（' + fmtNum(fileRows.length - reviewCount) + ' 个已经有说明）' : '') + ' · 分 ' + Math.max(1, Math.ceil(reviewCount / 30)) + ' 批 · 预计约 ' + fmtNum(estTokens) + ' tokens'
                    : '这几行都是文件夹，没有可以让模型说明的文件（文件夹只列出来做个参考）'),
                h('div', { style: { flex: 1 } }),
                running ? h('span', { style: { fontSize: 11.5, color: T.accent } }, fmtNum(job.done) + ' / ' + fmtNum(job.total)) : null,
                running
                  ? h(Btn, { label: '停止', kind: 'quiet', onClick: onCancel })
                  : h(Btn, {
                      label: resume
                        ? '继续让模型说明（还剩 ' + fmtNum(reviewCount) + ' 个）'
                        : disk.review && disk.review.state === 'done' ? '重新让模型说明' : '让模型说明',
                      kind: 'primary', icon: h(Icon, { name: 'spark', size: 14 }),
                      onClick: () => onReview(resume), disabled: busy || !fileRows.length,
                    }),
              ),
              running ? h('div', { className: 'sw-progress', style: { marginTop: 8 } },
                h('div', { className: 'sw-progress-fill', style: { width: Math.max(4, Math.min(100, Math.round((job.done / Math.max(1, job.total)) * 100))) + '%' } })) : null,
              h('div', { style: { fontSize: 11, color: T.faint, marginTop: 8, lineHeight: 1.7 } },
                '模型只会读到文件路径、大小、修改时间，不会打开文件内容；它给出的「档位」最多把规则结果调一档，不能把危险文件直接说成随便删。'
                + (disk.review
                    ? (disk.review.state === 'done'
                        ? ' 这次用了 ' + fmtNum((disk.review.usage && disk.review.usage.totalTokens) || 0) + ' tokens，' + fmtNum(disk.review.reviewed) + ' 个文件有说明。'
                        : disk.review.state === 'cancelled'
                          ? ' 上次分析被停止，已经拿到的说明保留。' + (reviewSpent ? ' 本次已消耗 ' + fmtNum(reviewSpent) + ' tokens。' : '')
                          : ' 上次分析失败：' + (reviewError || '未知错误') + '。' + (reviewSpent ? ' 本次已消耗 ' + fmtNum(reviewSpent) + ' tokens。' : ''))
                    : '')),
              disk.review && disk.review.failed ? h('div', { style: { fontSize: 11, color: T.warn, marginTop: 4 } },
                disk.review.failed + ' 批没有拿到回答' + (reviewError ? '（' + reviewError + '）' : '') + '，这些条仍按规则分档。') : null,
            )
          : null,

        disk && disk.scannedAt && disk.deeper > 0
          ? h('div', { style: { marginTop: 10, fontSize: 11.5, color: T.faint, lineHeight: 1.7 } },
              '还有 ' + fmtNum(disk.deeper) + ' 个文件夹在第五层或更深，这一版没有往下看；'
              + '要清它们，把那个文件夹直接加进上面的列表。')
          : null,

        disk && disk.truncated
          ? h('div', { style: { marginTop: 10, fontSize: 11.5, color: T.warn, lineHeight: 1.7 } },
              h('div', null,
                '这一批到 600 项上限了' + (disk.seen ? '（累计看过 ' + fmtNum(disk.seen) + ' 项）' : '')
                + '，后面的文件还没列出来；可以继续往后看，或者换更小的目录。'),
              h('div', { style: { marginTop: 8 } },
                selected.size > 0
                  ? h('div', { style: { color: T.faint } },
                      '已经选了 ' + selected.size + ' 项：先把它们移到回收站或清除选择，再往后看，'
                      + '否则这一批的行会被换走，选好的项也跟着没了。')
                  : h(Btn, {
                      label: '继续看后面的文件（跳过已看过的）', kind: 'quiet',
                      icon: h(Icon, { name: 'refresh', size: 13 }),
                      onClick: () => onMore(roots), disabled: busy || running,
                    })))
          : null,

        disk && disk.scannedAt
          ? DISK_TIERS.map((t) => h(DiskSection, {
              key: t.id, tier: t.id,
              items: rows.filter((r) => r.tier === t.id),
              selected, onToggle, onSelectAll,
              scanning: running,
            }))
          : !disk || !disk.scannedAt
            ? h('div', { className: 'sw-card', style: { marginTop: 14 } }, h(Empty, {
                icon: 'disk', title: '还没有扫描过磁盘',
                hint: '选好目录后点「扫描这些目录」：规则先给每个文件分档，再决定要不要花 token 让模型补一句说明。',
              }))
            : null,
      )
    }

    function TrashPanel(props) {
      const { batches, root, busy, error, onRestore, onPurge, onPurgeAll, onRefresh } = props
      return h('div', { style: { marginTop: 14 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 } },
          h('div', { style: { fontSize: 12, color: T.faint, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, root || '回收站'),
          h('div', { style: { flex: 1 } }),
          batches.length ? h(Btn, { label: '全部彻底删除', kind: 'danger', icon: h(Icon, { name: 'trash', size: 14 }), onClick: onPurgeAll, disabled: busy }) : null,
          h(Btn, { label: '刷新', kind: 'quiet', icon: h(Icon, { name: 'refresh', size: 14 }), onClick: onRefresh, disabled: busy }),
        ),
        error
          ? h('div', { style: { padding: '12px 14px', borderRadius: 10, border: '1px solid ' + T.borderStrong, background: T.layer, fontSize: 12, display: 'flex', alignItems: 'center', gap: 10 } },
              h('div', { style: { flex: 1, color: T.danger, lineHeight: 1.7 } }, '回收站读不出来：' + error + '。文件没有被改动，问题解决后点「刷新」重试。'),
              h(Btn, { label: '重试', kind: 'quiet', icon: h(Icon, { name: 'refresh', size: 13 }), onClick: onRefresh, disabled: busy }))
          : batches.length === 0
          ? h(Empty, { icon: 'box', title: '回收站是空的', hint: '被你或模型清理掉的文件会先放在这里，可以整批恢复，也可以彻底删除。' })
          : batches.map((b) => h('div', { key: b.id, className: 'sw-card', style: { padding: '12px 14px', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 12 } },
              h('div', { style: { width: 32, height: 32, borderRadius: 10, background: T.layer2, display: 'grid', placeItems: 'center', color: T.dim, flex: 'none' } },
                h(Icon, { name: 'box', size: 16 })),
              h('div', { style: { flex: 1, minWidth: 0 } },
                h('div', { style: { fontSize: 12.5, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                  h('span', null, fmtDateTime(b.createdAt)),
                  h('span', { className: 'sw-mono', style: { fontSize: 11, color: T.faint } }, b.id),
                  b.note ? h(Chip, null, noteLabel(b.note)) : null,
                  b.damaged ? h(Chip, { tone: 'warn' }, '清单损坏') : null,
                  b.stranded ? h(Chip, { tone: 'warn' }, '没有记录') : null),
                h('div', { className: 'sw-num', style: { fontSize: 11, color: T.faint, marginTop: 2 } },
                  b.damaged
                    ? batchSize(b) + ' · 清单读不出来，只能整批删除'
                    : b.stranded
                      ? batchSize(b) + ' · 清单里没有记录这些文件的原位置，只能整批删除'
                      : fmtNum(b.count) + ' 个文件 · ' + fmtBytes(b.bytes))),
              h('div', { style: { display: 'flex', gap: 6, flex: 'none' } },
                h(Btn, {
                  label: '恢复',
                  icon: h(Icon, { name: 'restore', size: 14 }),
                  onClick: () => onRestore(b.id),
                  disabled: busy || !!b.damaged || !!b.stranded,
                  title: b.damaged || b.stranded ? '清单读不出来，无法确定每个文件的原位置' : undefined,
                }),
                h(Btn, { label: '彻底删除', kind: 'danger', onClick: () => onPurge(b), disabled: busy })),
            )),
      )
    }

    // ── page ────────────────────────────────────────────────────────────────
    function Page() {
      useStyles()
      const [status, setStatus] = useState('loading')
      const [report, setReport] = useState(null)
      const [error, setError] = useState(null)
      const [selected, setSelected] = useState(() => new Set())
      const trashSeq = useRef(0)
      const [extraSel, setExtraSel] = useState(() => new Set())
      const [tab, setTab] = useState('report')
      const [dialog, setDialog] = useState(null)
      const [busy, setBusy] = useState(false)
      const [toast, setToast] = useState(null)
      const [progress, setProgress] = useState(null)
      const [trash, setTrash] = useState({ batches: [], root: '' })
      const [trashErr, setTrashErr] = useState(null)
      const [review, setReview] = useState(null)
      const [reviewing, setReviewing] = useState(false)
      const [reviewErr, setReviewErr] = useState(null)
      const [reviewErrUsage, setReviewErrUsage] = useState(null)
      const [deepPlan, setDeepPlan] = useState(null)
      const [deepJob, setDeepJob] = useState(null)
      const [deepPlanning, setDeepPlanning] = useState(false)
      const [deepConsent, setDeepConsent] = useState(false)
      const [deepErr, setDeepErr] = useState(null)
      const [deepRetrying, setDeepRetrying] = useState(false)
      const [deepSel, setDeepSel] = useState(() => new Set())
      const [disk, setDisk] = useState(null)
      const [diskRoots, setDiskRoots] = useState([])
      const [diskPicking, setDiskPicking] = useState(false)
      const [diskErr, setDiskErr] = useState(null)
      // Keep a failed 1.5 s status poll apart from an action's error: a later
      // good poll should clear the transient connection message, but must not
      // hide a "scan/review failed" explanation the user still needs.
      const [diskPollErr, setDiskPollErr] = useState(null)
      const [diskBusy, setDiskBusy] = useState(false)
      const [diskScanning, setDiskScanning] = useState(false)
      const [diskSel, setDiskSel] = useState(() => new Set())
      const [diskAck, setDiskAck] = useState(false)
      // A pass belongs to the host, not to this page: leaving the settings
      // screen does not stop it. This is the one already running when the page
      // opened, so the panel can show its progress instead of a blank skeleton.
      const [bgScan, setBgScan] = useState(null)
      const scanStart = useRef(Date.now())
      const reviewStart = useRef(0)
      const loadSeq = useRef(0)
      const startingRef = useRef(false)

      const scanning = status === 'loading' || status === 'refreshing' || !!bgScan
      const scanFailed = status === 'error'

      const load = useCallback((force, keepReview) => {
        // Two quick clicks used to race: the slower response could land last and
        // replace a newer report with an older one. Only the newest request may
        // touch state; the others are still awaited by the server's coalescing.
        const seq = ++loadSeq.current
        scanStart.current = Date.now()
        setStatus((s) => (s === 'loading' ? 'loading' : 'refreshing'))
        setError(null)
        // /report blocks until the pass finishes, so ask for its progress in
        // parallel; without this a refresh triggered from the page would show
        // a bare skeleton for the whole ten seconds.
        getJSON('/status')
          .then((d) => {
            if (seq !== loadSeq.current || !d || !d.scanning) return
            scanStart.current = (d.job && d.job.startedAt) || Date.now()
            setBgScan(d.job || { pass: 1, done: 0, total: 0, startedAt: Date.now() })
          })
          .catch(() => {})
        getJSON('/report' + (force ? '?refresh=1' : ''))
          .then((data) => {
            if (seq !== loadSeq.current) return
            setReport(data)
            setSelected(new Set())
            setStatus('ready')
            // A scan snapshot invalidates the model's verdicts — but the refresh
            // right after a review, or after answering one of its questions,
            // must not wipe the verdicts the user is still reading.
            if (!keepReview) {
              setReview(null)
              setReviewErr(null)
              setReviewErrUsage(null)
            }
          })
          .catch((err) => {
            if (seq !== loadSeq.current) return
            setError(humanError(err))
            setStatus('error')
          })
      }, [])

      // Same shape as load(): two quick visits to the bin (or a restore that
      // finishes while the tab is being opened) must not let an older response
      // land last and overwrite a newer one.
      const loadTrash = useCallback(() => {
        const seq = ++trashSeq.current
        setTrashErr(null)
        getJSON('/trash')
          .then((d) => { if (seq === trashSeq.current) setTrash({ batches: d.batches || [], root: d.root || '' }) })
          .catch((err) => { if (seq === trashSeq.current) setTrashErr(humanError(err)) })
      }, [])

      const planningRef = useRef(false)

      const loadDeepPlan = useCallback((force, offset) => {
        if (planningRef.current) return
        planningRef.current = true
        setDeepPlanning(true)
        setDeepErr(null)
        const at = Math.max(0, Math.floor(Number(offset) || 0))
        const q = (force ? 'refresh=1' : '') + (at > 0 ? (force ? '&' : '') + 'offset=' + at : '')
        getJSON('/deep/plan' + (q ? '?' + q : ''))
          .then((d) => setDeepPlan(d))
          .catch((err) => setDeepErr(humanError(err)))
          .finally(() => { planningRef.current = false; setDeepPlanning(false) })
      }, [])

      // Choosing a page of candidates (看下一批 / 回到最前面 / 重新估算) is the
      // user leaving a finished pass' results. Without dropping that snapshot
      // the plan moved silently behind the old rows, and 重新分析 then ran a
      // batch the page had never shown.
      const browseDeepPlan = useCallback((force, offset) => {
        setDeepJob((j) => (j && j.state !== 'running' ? null : j))
        loadDeepPlan(force, offset)
      }, [loadDeepPlan])

      // Ask the host whether a pass is already in flight before asking for a
      // report: /report waits for the running scan, so calling it first would
      // look like "nothing happens" for the whole duration.
      const bgKey = bgScan ? bgScan.startedAt + ':' + bgScan.pass : ''
      useEffect(() => {
        let stop = false
        getJSON('/status')
          .then((d) => {
            if (stop) return
            if (d && d.scanning) {
              scanStart.current = (d.job && d.job.startedAt) || Date.now()
              setBgScan(d.job || { pass: 1, done: 0, total: 0, startedAt: Date.now() })
              setStatus('loading')
            } else {
              load(false)
            }
          })
          .catch(() => { if (!stop) load(false) })
        return () => { stop = true }
      }, [load])

      useEffect(() => { loadTrash() }, [loadTrash])

    // Reopening the settings page must show the deep pass the host still has,
    // not an empty tab: the results live on the host until something acts on
    // them, so a page reload is not a reason to lose them.
    useEffect(() => {
      let stop = false
      getJSON('/deep/status')
        .then((d) => { if (!stop && d && d.job) setDeepJob(d.job) })
        .catch(() => { /* the deep tab will plan from scratch */ })
      return () => { stop = true }
    }, [])

      // Follow the background pass until it settles, then read the report it
      // published. 900 ms is slow enough to be invisible, fast enough that the
      // counter moves while the user watches it.
      useEffect(() => {
        if (!bgScan) return
        let stop = false
        const tick = () => {
          getJSON('/status')
            .then((d) => {
              if (stop) return
              if (!d || !d.scanning) { setBgScan(null); load(false); return }
              setBgScan(d.job || null)
            })
            .catch(() => { /* keep the last known progress; the next tick retries */ })
        }
        const id = setInterval(tick, 900)
        return () => { stop = true; clearInterval(id) }
      }, [bgKey, load])
      useEffect(() => {
        if (!toast) return
        const id = setTimeout(() => setToast(null), 4200)
        return () => clearTimeout(id)
      }, [toast])

      // Deep pass: poll while a job is running so finished conversations paint
      // immediately instead of waiting for the slowest model call.
      //
      // The host forgets jobs when it restarts — which happens every time the
      // plugin is reloaded. The old code ignored `{ job: null }` and swallowed
      // every failed poll, so the panel sat on "分析中…" forever with a frozen
      // progress bar: a dead run that looked alive.
      useEffect(() => {
        if (!deepJob || deepJob.state !== 'running') return
        let stop = false
        let fails = 0
        const lose = (text) => {
          if (stop) return
          stop = true
          setDeepRetrying(false)
          setDeepJob((j) => (j ? { ...j, state: 'lost' } : j))
          setDeepErr(text)
        }
        const tick = () => {
          getJSON('/deep/status')
            .then((d) => {
              if (stop) return
              fails = 0
              setDeepRetrying(false)
              if (!d || !d.job) {
                lose('后台已经没有这次分析的记录了（DSH 可能重启过），返回的结果不会自己回来。')
                return
              }
              setDeepJob(d.job)
            })
            .catch(() => {
              if (stop) return
              fails += 1
              // A failed request only means this page could not reach the host.
              // It does not prove the job is gone: keep the last progress and
              // keep polling. A later `{ job: null }` is the authoritative lost.
              if (fails >= 3) setDeepRetrying(true)
            })
        }
        const id = setInterval(tick, 900)
        return () => { stop = true; clearInterval(id) }
      }, [deepJob && deepJob.state, deepJob && deepJob.id])

      // Rows can disappear between polls (cancelled, moved, vetted away). Drop
      // their keys from the selection so the sticky bar never counts ghosts.
      useEffect(() => {
        if (!deepJob) return
        setDeepSel((prev) => {
          if (!prev.size) return prev
          const live = new Set([].concat(deepJob.sweep || [], deepJob.optional || []).map((it) => it.key))
          let changed = false
          const next = new Set()
          for (const key of prev) { if (live.has(key)) next.add(key); else changed = true }
          return changed ? next : prev
        })
      }, [deepJob])

      const items = (report && report.items) || []
      const chosen = items.filter((it) => selected.has(it.key))
      const chosenBytes = chosen.reduce((s, it) => s + (it.size || 0), 0)
      const chosenUnsure = chosen.filter((it) => it.tier !== 'safe').length

      const askDelete = (list) => {
        const pick = Array.isArray(list) && list.length ? list : chosen
        if (!pick.length) return
        setDialog({
          kind: 'delete',
          keys: pick.map((it) => it.key),
          count: pick.length,
          bytes: pick.reduce((s, it) => s + (it.size || 0), 0),
          unsure: pick.filter((it) => it.tier !== 'safe').length,
        })
      }

      // The host forgets every path that really moved from its report AND from
      // a kept deep job (forgetPaths). Re-read /report alone leaves the deep tab
      // showing rows that are already in the recycle bin.
      const refreshDeepAfterMove = () => {
        if (!deepJob) return
        getJSON('/deep/status').then((d) => { if (d && d.job) setDeepJob(d.job) }).catch(() => {})
      }

      const doDelete = async () => {
        const d = dialog
        if (!d) return
        setBusy(true)
        watchProgress('move')
        try {
          const res = await post('/delete', {
            token: report && report.token,
            keys: d.keys,
            confirmed: true,
            acknowledge: d.unsure > 0,
          })
          setDialog(null)
          const moved = (res.batch && res.batch.count) || 0
          const failed = (res.failed || []).length
          const refused = (res.refused || []).length
          // A second tab can clean the same rows first. Those files are simply
          // gone from where the page thinks they are, and saying only "nothing
          // was moved" hides why — which is how a stale click looks frozen.
          const whyRefused = refused ? '，' + refused + ' 项已经不在原位（' + humanReason((res.refused[0] || {}).reason) + '）' : ''
          const whyFailed = failed ? '，' + failed + ' 个跳过（' + humanReason((res.failed[0] || {}).reason) + '）' : ''
          setToast({
            tone: moved ? (failed || refused ? 'warn' : 'success') : 'warn',
            text: moved
              ? '已移到回收站：' + moved + ' 个文件（' + fmtBytes((res.batch && res.batch.bytes) || 0) + '）' + whyFailed + whyRefused
              : '没有文件被移动' + whyFailed + whyRefused,
          })
          setSelected(new Set())
          load(!!refused)
          loadTrash()
          refreshDeepAfterMove()
        } catch (err) {
          setDialog(null)
          // Refreshed elsewhere: the honest move is to re-read the list rather
          // than leave the page showing rows that no longer exist.
          if (err.status === 409 && err.data && err.data.stale) {
            setToast({ tone: 'warn', text: '这份列表在别处刷新过了，正在重新扫描…' })
            load(true)
          } else {
            setToast({ tone: 'danger', text: '清理失败：' + humanError(err) })
          }
        } finally { setBusy(false) }
      }

      const doRestore = async (id) => {
        setBusy(true)
        try {
          const res = await post('/restore', { batchId: id })
          // Disk batches left the disk list when they were quarantined: the
          // files are back on disk, but the list only knows after a rescan.
          const restoredBatch = (trash.batches || []).find((b) => b.id === id)
          const diskBatch = !!(restoredBatch && restoredBatch.note === 'disk cleanup')
          setToast({
            tone: res.failed && res.failed.length ? 'warn' : 'success',
            text: '已恢复 ' + res.restored + ' 个文件'
              + (res.failed && res.failed.length ? '，' + res.failed.length + ' 个失败（' + humanReason(res.failed[0].reason) + '）' : '')
              + (diskBatch ? '；磁盘页要重新扫描才会看到它们' : ''),
          })
          loadTrash()
          setStatus('refreshing')
          scanStart.current = Date.now()
          load(true)
        } catch (err) {
          setToast({ tone: 'danger', text: '恢复失败：' + humanError(err) })
        } finally { setBusy(false) }
      }

      // Poll what the host is doing while a move or a purge runs. The number is
      // the point: 600 files can take seconds, and a silent dialog reads as frozen.
      const watchProgress = (kind) => {
        setProgress({ kind: kind || 'move', total: 0, done: 0, failed: 0 })
        let misses = 0
        const started = Date.now()
        const id = setInterval(async () => {
          try {
            const r = await getJSON('/progress')
            const p = r && r.progress
            if (p) { misses = 0; setProgress(p) } else if (++misses >= 6) { clearInterval(id); setProgress(null); return }
            if ((p && p.finished) || Date.now() - started > 900000) {
              clearInterval(id)
              setProgress(null)
            }
          } catch {
            clearInterval(id)
            setProgress(null)
          }
        }, 300)
      }

      const doPurgeAll = async () => {
        setBusy(true)
        watchProgress('purge')
        try {
          const res = await post('/purge', { all: true, confirmed: true })
          setDialog(null)
          const bad = (res.failed || []).length
          const part = res.partial || []
          if (bad || part.length) {
            // A batch that lost only some of its files is neither deleted nor
            // failed: saying "N 个批次没删掉" would hide the files already gone,
            // and a green "已彻底删除" would hide the ones still in the trash.
            const left = part.reduce((n, p) => n + ((p && p.remaining) || 0), 0)
            const whyPart = humanError(new Error(((part[0] || {}).reason) || '未知原因'))
            const whyBad = humanError(new Error(((res.failed[0] || {}).reason) || '未知原因'))
            setToast({
              tone: 'warn',
              text: '已彻底删除 ' + res.batches + ' 个批次'
                + (part.length ? '，另有 ' + part.length + ' 个批次只删掉了一部分（这几个批次还有 ' + fmtNum(left) + ' 个文件留在回收站里：' + whyPart + '）' : '')
                + (bad ? '，' + bad + ' 个批次没删掉（' + whyBad + '）' : '')
                + '。这次一共删掉了 ' + fmtNum(res.count) + ' 个文件。',
            })
          } else {
            setToast({ tone: 'success', text: '已彻底删除 ' + res.batches + ' 个批次（' + fmtNum(res.count) + ' 个文件 · ' + fmtBytes(res.bytes) + '），无法恢复。' })
          }
          loadTrash()
          // The host forgets purged paths in its published report too (the
          // deep results are re-read just below). Without asking for a new
          // report this tab kept offering files that were permanently deleted.
          load(false)
          if (deepJob) {
            getJSON('/deep/status').then((d) => { if (d && d.job) setDeepJob(d.job) }).catch(() => {})
          }
        } catch (err) {
          setToast({ tone: 'danger', text: '删除失败：' + humanError(err) })
        } finally { setBusy(false) }
      }

      const doPurge = async () => {
        const d = dialog
        if (!d) return
        setBusy(true)
        watchProgress('purge')
        try {
          const res = await post('/purge', { batchId: d.batchId, confirmed: true })
          setDialog(null)
          if (res && res.partial) {
            // Some files could not be removed. They are still in the trash and
            // still restorable; report what went and what stayed instead of a
            // green "已彻底删除该批次" or a red "删除失败" that hides both.
            const why = humanError(new Error(((res.failed && res.failed[0]) || {}).reason || '未知原因'))
            setToast({ tone: 'warn', text: '已彻底删除 ' + fmtNum(res.count) + ' 个文件，还有 ' + fmtNum(res.remaining) + ' 个留在回收站里没删掉（' + why + '）。关掉占用文件的程序后再试一次。' })
          } else {
            setToast({ tone: 'success', text: '已彻底删除该批次，无法恢复。' })
          }
          loadTrash()
          // The host already dropped the purged paths from its report; ask
          // for the new one instead of keeping the old rows on 扫描结果.
          load(false)
          // The host dropped those paths from any deep results it still held;
          // without this the rows stay on screen and only fail on click.
          if (deepJob) {
            getJSON('/deep/status').then((d) => { if (d && d.job) setDeepJob(d.job) }).catch(() => {})
          }
        } catch (err) {
          // The batch can vanish between the click and the request (another
          // tab purged it, or the folder was removed by hand). Leaving the
          // dialog open with the same dead batch is a trap; close it and
          // refresh the list so the page matches the disk.
          if (err.status === 404) {
            setDialog(null)
            setToast({ tone: 'warn', text: '这一批已经不在回收站里了，正在刷新。' })
            loadTrash()
            // Another tab purged it: the host has already dropped those files
            // from the report and any kept deep pass. A toast promising a
            // refresh is not enough if only the trash list is re-read.
            load(false)
            refreshDeepAfterMove()
          } else {
            setToast({ tone: 'danger', text: '删除失败：' + humanError(err) })
          }
        } finally { setBusy(false) }
      }

      // Moving files from 磁盘清理, 模型建议 or 深度清理 changes more than the
      // trash list. The host forgets those paths in the published report and
      // in any deep pass it still keeps, so every other tab must be re-read
      // too; refreshing only /trash left their old rows on screen and clicking
      // them failed with "文件已经不在那个位置了". Cleaning from the review
      // tab keeps its verdicts (they only exist here); the other tabs clear the
      // review because its rows were taken from the report this refresh drops.
      const refreshAfterMove = (keepReview) => {
        load(false, keepReview === true)
        refreshDeepAfterMove()
      }

      const runReview = async () => {
        if (!report || reviewing) return
        setReviewing(true)
        setReviewErr(null)
        setReviewErrUsage(null)
        reviewStart.current = Date.now()
        try {
          const res = await post('/review', { token: report.token })
          // Remember which scan the verdicts belong to: a later rescan makes
          // some of them point at files that no longer exist.
          setReview(res)
          setExtraSel(new Set())
          const skipped = (res.failed || []).length
          setToast({
            tone: skipped ? 'warn' : 'success',
            text: '模型判定完成：自动清理 ' + (res.moved || []).length + ' 项'
              + (skipped ? '，' + skipped + ' 个跳过（' + humanReason(((res.failed || [])[0] || {}).reason || '未知原因') + (skipped > 1 ? ' 等' : '') + '）' : '')
              + '，待确认 ' + (res.asks || []).length + ' 项',
          })
          load(false, true)
          loadTrash()
          refreshDeepAfterMove()
        } catch (err) {
          // The token is bound to the report this page holds. When another
          // view refreshed it mid-review the model's answer is void; resending
          // the same token would fail forever, so scan again and say why.
          if (err.status === 409 && err.data && err.data.stale) {
            setToast({ tone: 'warn', text: '模型读完时这份列表已在别处刷新过（结果已作废，没有动文件），正在重新扫描…' })
            load(true)
            return
          }
          setReviewErr(humanError(err))
          setReviewErrUsage((err && err.data && err.data.usage) || null)
        } finally {
          setReviewing(false)
        }
      }

      const answerAsk = async (key, clean) => {
        if (!clean) { setReview((r) => (r ? { ...r, asks: (r.asks || []).filter((a) => a.key !== key) } : r)); return }
        setBusy(true)
        try {
          const res = await post('/delete', { token: report && report.token, keys: [key], confirmed: true, acknowledge: true })
          // A 200 does not mean the file moved: quarantine can skip a file
          // that vanished (another tab, the user) and another tab may have
          // already answered this question. Removing it and adding its size
          // to the moved stat without checking the answer is a false success.
          if (!(res.moved || []).includes(key)) {
            const why = ((res.failed || [])[0] || {}).reason || ((res.refused || [])[0] || {}).reason || ''
            setToast({ tone: 'warn', text: '没有文件被移动' + (why ? '：' + humanReason(why) : '') })
            return
          }
          setReview((r) => {
            if (!r) return r
            const asked = (r.asks || []).find((a) => a.key === key)
            return {
              ...r,
              asks: (r.asks || []).filter((a) => a.key !== key),
              moved: (r.moved || []).concat([key]),
              movedBytes: (r.movedBytes || 0) + (Number.isFinite(res.movedBytes) ? res.movedBytes : ((asked && asked.size) || 0)),
            }
          })
          setToast({ tone: 'success', text: '已移到回收站，可在「回收站」里恢复。' })
          // The answered file left the report like any other moved file, but
          // this is not a stale scan: the other questions and the moved stats
          // exist only in the page, and the host keeps no copy to bring back.
          load(false, true)
          loadTrash()
          refreshDeepAfterMove()
        } catch (err) {
          if (err.status === 409 && err.data && err.data.stale) {
            setToast({ tone: 'warn', text: '这份列表在别处刷新过了，正在重新扫描…' })
            load(true)
          } else {
            setToast({ tone: 'danger', text: '清理失败：' + humanError(err) })
          }
        } finally { setBusy(false) }
      }

      const toggleExtra = (key) => {
        setExtraSel((prev) => {
          const next = new Set(prev)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
      }

      // Every other bulk delete asks first. Model proposals are the least
      // predictable input on this page, so they get the same confirmation.
      const askCleanExtra = (keys) => {
        const list = (keys || []).filter(Boolean)
        if (!list.length) return
        const extra = (review && review.extra) || {}
        const byKey = new Map((extra.sweep || []).concat(extra.optional || []).map((x) => [x.key, x]))
        setDialog({
          kind: 'extra', keys: list,
          bytes: list.reduce((n, k) => n + ((byKey.get(k) || {}).size || 0), 0),
        })
      }

      const cleanExtra = async (keys) => {
        const list = (keys || []).filter(Boolean)
        if (!list.length || !report) return
        setBusy(true)
        try {
          const res = await post('/delete', { token: report.token, keys: list, confirmed: true, extra: true, acknowledge: true })
          const gone = new Set(res.moved || [])
          setReview((r) => {
            if (!r || !r.extra) return r
            return {
              ...r,
              extra: {
                ...r.extra,
                sweep: (r.extra.sweep || []).filter((x) => !gone.has(x.key)),
                optional: (r.extra.optional || []).filter((x) => !gone.has(x.key)),
              },
            }
          })
          setExtraSel((prev) => new Set([...prev].filter((k) => !gone.has(k))))
          const n = (res.batch && res.batch.count) || 0
          setToast({
            tone: n ? 'success' : 'warn',
            text: n
              ? '已移到回收站：' + n + ' 个文件' + (res.failed && res.failed.length
                ? '，' + res.failed.length + ' 个跳过（' + humanReason(res.failed[0].reason) + (res.failed.length > 1 ? ' 等' : '') + '）'
                : '')
              : (res.failed && res.failed.length
                ? '没有文件被移动：' + humanReason(res.failed[0].reason)
                : '没有文件被移动'),
          })
          loadTrash()
          if (gone.size > 0) refreshAfterMove(true)
        } catch (err) {
          if (err.status === 409 && err.data && err.data.stale) {
            setToast({ tone: 'warn', text: '这份列表在别处刷新过了，正在重新扫描…' })
            load(true)
          } else {
            setToast({ tone: 'danger', text: '清理失败：' + humanError(err) })
          }
        } finally { setBusy(false) }
      }

      const startDeep = async () => {
        if (startingRef.current) return
        // Every retry path goes through here: no consent, no sending summaries.
        if (!deepConsent) return
        if (!report || (deepJob && deepJob.state === 'running')) return
        startingRef.current = true
        setDeepErr(null)
        setDeepRetrying(false)
        setDeepSel(new Set())
        try {
          // Start whatever batch the page is showing, not always the first one.
          const res = await post('/deep/start', { token: report.token, consent: true, offset: (deepPlan && deepPlan.before) || 0 })
          if (!res.jobId) {
            setToast({ tone: 'warn', text: res.reason ? humanReason(res.reason) : '没有需要分析的对话' })
            return
          }
          setDeepJob({
            id: res.jobId, state: 'running', week: report.weekDays, concurrency: res.concurrency,
            totals: { sessions: res.sessions, done: 0, failed: 0, estTokens: res.estTokens, candidates: 0 },
            sessions: [], sweep: [], optional: [], rejected: [],
          })
          const d = await getJSON('/deep/status')
          if (d && d.job) setDeepJob(d.job)
        } catch (err) {
          // The token is bound to the report this page is holding. If another
          // tab (or a rescan) published a newer report, every retry with the old
          // token fails the same way — so rescan instead of leaving a dead card
          // with a button that cannot work.
          if (err.status === 409 && err.data && err.data.stale) {
            setToast({ tone: 'warn', text: '这份列表在别处刷新过了，正在重新扫描…' })
            load(true)
            loadDeepPlan(true)
          } else {
            setDeepErr(humanError(err))
          }
        } finally {
          startingRef.current = false
        }
      }

      const loadDiskRoots = useCallback(async () => {
        try {
          const d = await getJSON('/disk/roots')
          if (d && Array.isArray(d.roots)) setDiskRoots(d.roots.map((r) => (typeof r === 'string' ? r : r.path)))
        } catch (err) { setDiskErr(humanError(err)) }
      }, [])

      const loadDisk = useCallback(async () => {
        try {
          const d = await getJSON('/disk/status')
          if (d) { setDisk(d); setDiskPollErr(null) }
        } catch (err) { setDiskPollErr(humanError(err)) }
      }, [])

      // Another tab (or a rescan) rotated the disk token while this page was
      // still showing the old list. That 409 is not an error to park in the
      // error line: clear the pending selection/dialog and re-read the host's
      // current status, which already includes the new scan and token.
      const reloadDiskAfterStale = async () => {
        setDiskErr(null)
        setDiskPollErr(null)
        setDiskAck(false)
        setDiskSel(new Set())
        setDialog(null)
        setToast({ tone: 'warn', text: '这份磁盘列表在别处刷新过了，已重新载入最新列表。' })
        await Promise.all([loadDisk(), loadDiskRoots()])
      }

      // "选择文件夹…" asks the HOST to open an OS dialog on its own display and
      // hand the path back — the browser never knows a picked folder's path.
      const pickDiskRoot = async () => {
        if (diskPicking) return
        setDiskPicking(true); setDiskErr(null); setDiskPollErr(null)
        try {
          const d = await post('/disk/pick', {})
          if (d && d.path) setDiskRoots((list) => [...new Set([...list, d.path])])
        } catch (err) { setDiskErr(humanError(err)) } finally { setDiskPicking(false) }
      }

      const scanDisk = async (rootsArg, more) => {
        // "用默认目录" passes null. Falling back to the chips meant an empty
        // page answered "先添加至少一个目录" to the one button that already
        // knew where to look.
        let list = Array.isArray(rootsArg) && rootsArg.length ? rootsArg : diskRoots
        if (rootsArg === null) {
          try {
            const d = await getJSON('/disk/roots')
            list = (d && Array.isArray(d.roots) ? d.roots : []).map((r) => (typeof r === 'string' ? r : r.path))
          } catch (err) { setDiskErr(humanError(err)); return }
        }
        if (!list.length) { setDiskErr('先添加至少一个目录'); return }
        // "继续看后面的文件" only means the same folders. If the chips were edited
        // since the last scan, the host starts over from the folders instead:
        // ask the rescan question rather than silently replace rows and notes.
        const shownRoots = (disk && Array.isArray(disk.roots) ? disk.roots : []).map((r) => (typeof r === 'string' ? r : r.path))
        if (more && shownRoots.join('|') !== list.join('|')) { askDiskScan(list); return }
        setDiskBusy(true); setDiskScanning(true); setDiskErr(null); setDiskPollErr(null); setDiskAck(false)
        try {
          const d = await post('/disk/scan', more ? { roots: list, more: true } : { roots: list })
          // The host rebuilds the list for a "look further" pass and answers
          // with no review summary, which used to wipe the "this cost 2,580
          // tokens" line even though every row kept its note. The summary is
          // about files still on the page, so keep it and recount them.
          setDisk((prev) => (more && prev && prev.review
            ? { ...d, review: { ...prev.review, reviewed: ((d && d.rows) || []).filter((r) => r.reviewed).length } }
            : d))
          setDiskSel(new Set())
          if (d && Array.isArray(d.roots)) setDiskRoots(d.roots.map((r) => (typeof r === 'string' ? r : r.path)))
        } catch (err) { setDiskErr(humanError(err)) } finally { setDiskBusy(false); setDiskScanning(false) }
      }

      // "重新扫描" starts over from the folders. Everything already listed and
      // every note the model was paid for disappear with it, so ask first once
      // there is something to lose.
      const askDiskScan = (rootsArg) => {
        const rows = (disk && disk.rows) || []
        const notes = rows.filter((r) => r.note).length
        if (disk && disk.scannedAt && (rows.length || notes)) {
          setDialog({ kind: 'diskRescan', roots: rootsArg, rows: rows.length, notes })
          return
        }
        scanDisk(rootsArg)
      }

      const reviewDisk = async (onlyNew) => {
        if (!disk) return
        setDiskBusy(true); setDiskErr(null); setDiskPollErr(null)
        try {
          const r = await post('/disk/review', { token: disk.token, resume: onlyNew === true })
          setDisk((d) => ({ ...(d || disk), job: r.job }))
        } catch (err) {
          if (err.status === 409 && err.data && err.data.stale) await reloadDiskAfterStale()
          else setDiskErr(humanError(err))
        } finally { setDiskBusy(false) }
      }

      const cancelDisk = async () => {
        try { await post('/disk/cancel', { jobId: disk && disk.job && disk.job.id }) } catch (err) { setDiskErr(humanError(err)) }
      }

      const toggleDisk = (item, on) => setDiskSel((prev) => {
        const next = new Set(prev)
        if (on) next.add(item.key); else next.delete(item.key)
        return next
      })

      const selectDiskTier = (items, on) => setDiskSel((prev) => {
        const next = new Set(prev)
        for (const it of items) { if (on) next.add(it.key); else next.delete(it.key) }
        return next
      })

      const askDiskClean = () => {
        const rows = (disk && disk.rows) || []
        const picked = rows.filter((r) => diskSel.has(r.key))
        if (!picked.length) return
        setDiskAck(false)
        setDialog({
          kind: 'disk',
          keys: picked.map((r) => r.key),
          count: picked.length,
          bytes: picked.reduce((s, r) => s + (r.size || 0), 0),
          danger: picked.filter((r) => r.tier === 'danger').length,
        })
      }

      const doDiskClean = async () => {
        if (!dialog || dialog.kind !== 'disk' || !disk) return
        // The tiers are not frozen while the dialog is open: a review that was
        // still running when it opened can mark one of the chosen rows
        // dangerous. The host checks the rows as they are now, so the dialog
        // has to as well — the count taken in askDiskClean let the confirm
        // through with no box ticked and answered 400 "confirm that
        // explicitly", with no way to do so.
        const liveDanger = (disk.rows || []).filter((r) => (dialog.keys || []).includes(r.key) && r.tier === 'danger').length
        if (liveDanger > 0 && !diskAck) return
        setBusy(true)
        try {
          const body = { token: disk.token, keys: dialog.keys, confirmed: true }
          if (liveDanger > 0) body.acknowledge = true
          watchProgress()
          const res = await post('/disk/delete', body)
          const moved = (res.moved || []).length
          const refusedRows = (res.refused || []).filter((r) => r && typeof r === 'object')
          const failedRows = (res.failed || []).filter((r) => r && typeof r === 'object')
          // A move can fail after the checks pass (a file locked by another
          // program, a folder without permission). Counting only the refusals
          // would say "5 moved" while two selected files silently stayed put.
          // Files the host proved gone are not "skipped": they are no longer
          // on disk at all. Telling them apart keeps the page from implying a
          // safety guard refused a file that simply does not exist any more.
          // A second window can move the same file first. The host then has no
          // row for it and refuses with "not in the current disk list" — the
          // row on this page describes a file the host no longer tracks, so it
          // belongs to the same "already gone" group as res.gone.
          const goneKeys = new Set((res.gone || []).map((g) => (typeof g === 'string' ? g : g && (g.key || g.path))).filter(Boolean))
          const staleKeys = refusedRows.filter((r) => r.reason === 'not in the current disk list').map((r) => r.key)
          const staleSet = new Set(staleKeys)
          // A move that really failed carries its own reason ("the file is still
          // open by another program"). Reading the first refusal blindly picked
          // the "gone" entry instead, and dropping the failure line whenever
          // something had vanished made a locked file disappear from the notice.
          const vanishedRefused = refusedRows.filter((r) => goneKeys.has(r.key) || staleSet.has(r.key) || r.reason === 'the file is gone')
          const stillHere = refusedRows.filter((r) => !vanishedRefused.includes(r))
          const vanished = goneKeys.size + staleSet.size
          const left = stillHere.length + failedRows.length
          const firstWhy = (stillHere[0] || failedRows[0] || {}).reason
          const whyStep = left > 0
            ? '，' + left + ' 个没移动（' + humanReason(firstWhy) + (left > 1 ? ' 等' : '') + '）'
            : ''
          const whyGone = vanished
            ? (moved ? '，另有 ' + vanished + ' 个已经不在了' : vanished + ' 个文件已经不在磁盘上了，已从列表里移除')
            : ''
          setToast({
            tone: left > 0 ? 'warn' : (moved || vanished ? 'success' : 'warn'),
            text: (moved ? '已移到回收站：' + moved + ' 个文件' : '没有文件被移动') + whyStep + whyGone,
          })
          // The host's /disk/delete answers with the moved keys as strings (a
          // manifest entry's `key`); the replay used to answer with objects.
          // Reading only `.key` left `gone` holding one undefined, so a file
          // that had just been moved to the trash stayed on screen until a
          // rescan, and clicking it again said "not in the current disk list".
          const gone = new Set((res.moved || []).map((m) => (typeof m === 'string' ? m : m && m.key)))
          // The host dropped rows whose file it just proved gone; the page has
          // to drop the same keys or it keeps offering a dead file.
          for (const k of goneKeys) gone.add(k)
          for (const k of staleKeys) gone.add(k)
          // The host already recomputed the three counts after the move; keeping
          // the old ones makes the list shorter while the numbers above still
          // count the deleted file until the next scan.
          setDisk((d) => (d ? {
            ...d,
            rows: d.rows.filter((r) => !gone.has(r.key)),
            tiers: res.tiers || d.tiers,
            // The host recounted the notes on the rows that remain; the card
            // would otherwise keep saying "8 files have a note" after three of
            // them left for the trash.
            review: res.review || d.review,
          } : d))
          setDiskSel(new Set())
          setDialog(null)
          loadTrash()
          if (moved > 0) refreshAfterMove(false)
        } catch (err) {
          if (err.status === 409 && err.data && err.data.stale) {
            await reloadDiskAfterStale()
          } else {
            setToast({ tone: 'danger', text: '移到回收站失败：' + humanError(err) })
          }
        } finally { setBusy(false) }
      }

      useEffect(() => { loadDiskRoots(); loadDisk() }, [loadDiskRoots, loadDisk])
      useEffect(() => {
        const running = !!(disk && disk.job && disk.job.state === 'running')
        if (!running) return undefined
        const timer = setInterval(() => { loadDisk() }, 1500)
        return () => clearInterval(timer)
      }, [disk && disk.job && disk.job.state, loadDisk])
      // A running review polls /disk/status, and the review itself or another
      // tab can move a row away. Drop keys that no longer have a row, so the
      // selection strip cannot keep showing "已选 1 项 · 0 B" with nothing
      // ticked and a 移到回收站 button that would silently do nothing.
      useEffect(() => {
        if (!disk) return
        setDiskSel((prev) => {
          if (!prev.size) return prev
          const live = new Set((disk.rows || []).map((r) => r.key))
          let changed = false
          const next = new Set()
          for (const key of prev) { if (live.has(key)) next.add(key); else changed = true }
          return changed ? next : prev
        })
      }, [disk])

      const cancelDeep = async () => {
        if (!deepJob || deepJob.state !== 'running') return
        try {
          await post('/deep/cancel', { jobId: deepJob.id })
          setToast({ tone: 'warn', text: '已停止深度分析，已经返回的结果仍会保留。' })
          const d = await getJSON('/deep/status')
          if (d && d.job) setDeepJob(d.job)
        } catch (err) {
          setDeepErr(humanError(err))
        }
      }

      const toggleDeep = (item, on) => {
        setDeepSel((prev) => {
          const next = new Set(prev)
          if (on) next.add(item.key)
          else next.delete(item.key)
          return next
        })
      }

      const selectDeep = (list, on) => {
        setDeepSel((prev) => {
          const next = new Set(prev)
          for (const it of list) { if (on) next.add(it.key); else next.delete(it.key) }
          return next
        })
      }

      const askDeepClean = (keys) => {
        const list = (keys || [...deepSel]).filter(Boolean)
        if (!list.length) return
        const known = new Map([].concat((deepJob && deepJob.sweep) || [], (deepJob && deepJob.optional) || []).map((it) => [it.key, it]))
        const picked = list.map((k) => known.get(k)).filter(Boolean)
        // The list can move under a stale selection (another tab cleaned, a
        // rescan replaced the job). Opening "move 0 files?" is a dead end, so
        // say what happened instead.
        if (!picked.length) {
          setToast({ tone: 'warn', text: '这些条目已经不在当前结果里了，正在重新估算。' })
          loadDeepPlan(true)
          setDeepSel(new Set())
          return
        }
        setDialog({
          kind: 'deepDelete',
          keys: list,
          count: picked.length,
          bytes: picked.reduce((n, it) => n + (it.size || 0), 0),
          unsure: picked.filter((it) => it.tier !== 'safe').length,
        })
      }

      const doDeepClean = async () => {
        const d = dialog
        if (!d) return
        setBusy(true)
        try {
          const res = await post('/delete', {
            token: report && report.token, keys: d.keys, confirmed: true, deep: true, acknowledge: true,
          })
          if (res.deep) setDeepJob(res.deep)
          // Only the paths that really moved leave the list. A failed re-check
          // (file still open, changed since the scan) leaves the row on disk,
          // so keep it ticked for the retry instead of clearing the whole batch.
          const gone = new Set(res.moved || [])
          setDeepSel((prev) => new Set([...prev].filter((k) => !gone.has(k))))
          setDialog(null)
          const moved = (res.batch && res.batch.count) || 0
          const failed = (res.failed || []).length
          const refused = (res.refused || []).length
          const whyFailed = failed
            ? '，' + failed + ' 个跳过（' + humanReason((res.failed[0] || {}).reason) + (failed > 1 ? ' 等' : '') + '）'
            : ''
          const whyRefused = refused ? '，' + refused + ' 项已经不在当前结果里了' : ''
          setToast({
            tone: moved && !failed && !refused ? 'success' : 'warn',
            text: moved
              ? '已移到回收站：' + moved + ' 个文件（' + fmtBytes((res.batch && res.batch.bytes) || 0) + '）' + whyFailed + whyRefused
              : '没有文件被移动' + whyFailed + whyRefused,
          })
          loadTrash()
          if (moved > 0) refreshAfterMove(false)
        } catch (err) {
          setDialog(null)
          if (err.status === 409 && err.data && err.data.stale) {
            setToast({ tone: 'warn', text: '这份列表在别处刷新过了，正在重新扫描…' })
            load(true)
          } else {
            setToast({ tone: 'danger', text: '清理失败：' + humanError(err) })
          }
        } finally { setBusy(false) }
      }

      const exportJSON = () => {
        try {
          const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
          const a = document.createElement('a')
          a.href = URL.createObjectURL(blob)
          a.download = 'dsh-sweeper-report-' + new Date().toISOString().slice(0, 10) + '.json'
          a.click()
          setTimeout(() => URL.revokeObjectURL(a.href), 5000)
          setToast({ tone: 'success', text: '报告已导出。' })
        } catch (e) { setToast({ tone: 'danger', text: '导出失败：' + humanError(e) }) }
      }

      const deepAll = [].concat((deepJob && deepJob.sweep) || [], (deepJob && deepJob.optional) || [])
      const deepChosen = deepAll.filter((it) => deepSel.has(it.key))
      const counts = {
        report: items.length,
        review: review ? review.asks.length : null,
        // Before a run the useful number is how many conversations are waiting;
        // afterwards it is how many candidates the model found.
        deep: deepJob ? deepAll.length : (deepPlan ? (deepPlan.sessions || []).length : null),
        trash: trash.batches.length,
      }

      // Not dialog.danger: a row's tier can change while the dialog sits open
      // (a review batch marks a moderate file dangerous). The host checks the
      // live rows, so the dialog has to read them too.
      const chosenDangerNow = dialog && dialog.kind === 'disk' && disk
        ? (dialog.keys || []).filter((k) => (disk.rows || []).some((r) => r.key === k && r.tier === 'danger')).length
        : 0

      const tabs = [
        { id: 'report', label: '扫描结果', count: counts.report },
        { id: 'review', label: '模型复核', count: counts.review },
        { id: 'deep', label: '深度清理', count: counts.deep },
        { id: 'trash', label: '回收站', count: counts.trash },
        { id: 'disk', label: '磁盘清理', count: disk && disk.rows ? disk.rows.filter((r) => r.deletable).length : 0 },
      ]

      return h('div', { className: 'sw-root', style: { padding: '16px 18px 96px', maxWidth: 1000 } },
        // header
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          h('div', {
            style: {
              width: 40, height: 40, borderRadius: 12, display: 'grid', placeItems: 'center', flex: 'none',
              background: 'linear-gradient(160deg, rgba(59,110,245,.18), rgba(59,110,245,.05))',
              border: '1px solid ' + T.border, color: T.accent,
            },
          }, h(Icon, { name: 'broom', size: 20 })),
          h('div', { style: { minWidth: 0 } },
            h('div', { style: { fontSize: 17, fontWeight: 650, letterSpacing: '-.01em' } }, '清理对话垃圾'),
            h('div', { style: { fontSize: 11.5, color: T.faint, marginTop: 1 } },
              '扫描工具执行流留下的文件 · 模型按对话判断 · 清理进回收站，随时撤销')),
          h('div', { style: { flex: 1 } }),
          h(Btn, {
            label: scanning ? '扫描中…' : '重新扫描',
            icon: h(Icon, { name: 'refresh', size: 14 }),
            onClick: () => load(true),
            disabled: scanning,
          }),
          report ? h(Btn, { label: '导出', icon: h(Icon, { name: 'download', size: 14 }), onClick: exportJSON, disabled: scanning }) : null,
          h('a', {
            href: REPO_URL, target: '_blank', rel: 'noreferrer noopener',
            title: '到 GitHub 给这个插件点个 star',
            style: {
              display: 'inline-flex', alignItems: 'center', gap: 6, height: 30, padding: '0 11px',
              borderRadius: 8, border: '1px solid ' + T.border, color: T.text, textDecoration: 'none',
              fontSize: 12.5, whiteSpace: 'nowrap',
            },
          }, h('span', { style: { color: T.warn } }, '★'), '点个 star'),
        ),

        // progress of a running move/purge
        progress ? h('div', {
          role: 'status',
          style: { marginTop: 12, padding: '8px 12px', borderRadius: 10, border: '1px solid ' + T.border, background: T.layer, display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 },
        },
          h('div', { style: { flex: 1 } },
            progress.kind === 'purge' ? '正在彻底删除…' : '正在移到回收站…',
            ' ', h('b', { className: 'sw-num' }, String(progress.done || 0)), ' / ', h('span', { className: 'sw-num' }, String(progress.total || 0)),
            progress.failed ? h('span', { style: { color: T.warn, marginLeft: 6 } }, progress.kind === 'purge' ? '（' + progress.failed + ' 个没删掉）' : '（跳过 ' + progress.failed + ' 个）') : null),
          progress.total ? h('div', { style: { width: 140, height: 5, borderRadius: 3, background: T.layer2, overflow: 'hidden' } },
            h('div', { style: { width: Math.min(100, Math.round(((progress.done || 0) / Math.max(1, progress.total)) * 100)) + '%', height: '100%', background: T.accent, transition: 'width .2s' } })) : null,
        ) : null,

        // stats
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 10, marginTop: 16 } },
          h(Stat, {
            label: '无脑删', tone: 'success',
            value: report ? fmtNum(report.tiers.safe.count) + ' 项' : '—',
            sub: report ? fmtBytes(report.tiers.safe.bytes) + ' · 可直接清理' : (scanFailed ? '扫描失败' : '等待扫描'),
          }),
          h(Stat, {
            label: '需要确认', tone: 'warn',
            value: report ? fmtNum(report.tiers.unsure.count) + ' 项' : '—',
            sub: report ? fmtBytes(report.tiers.unsure.bytes) + ' · 逐项勾选' : (scanFailed ? '扫描失败' : '等待扫描'),
          }),
          h(Stat, {
            label: '受保护',
            value: report ? fmtNum(report.protected.recent + report.protected.live + report.protected.tracked + (report.protected.unsafe || 0)) : '—',
            sub: report ? report.weekDays + ' 天内用过 / 活跃会话 / git 跟踪' : (scanFailed ? '扫描失败' : '等待扫描'),
          }),
          h(Stat, {
            label: '回收站',
            value: trashErr ? '—' : trash.batches.length ? fmtNum(trash.batches.reduce((s, b) => s + b.count, 0)) + ' 个文件' : '空',
            sub: trashErr ? '读取失败，点「回收站」重试' : trash.batches.length ? fmtBytes(trash.batches.reduce((s, b) => s + b.bytes, 0)) + ' · ' + trash.batches.length + ' 个批次' : '没有待恢复的内容',
          }),
        ),

        // tabs
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 16, flexWrap: 'wrap' } },
          h('div', { className: 'sw-tabbar', role: 'tablist' },
            tabs.map((t) => h('button', {
              key: t.id,
              type: 'button',
              role: 'tab',
              'aria-selected': tab === t.id,
              className: 'sw-tab',
              'data-on': tab === t.id ? '1' : '0',
              onClick: () => {
                setTab(t.id)
                if (t.id === 'trash') loadTrash()
                if (t.id === 'deep' && !deepPlan && !deepPlanning) loadDeepPlan(false)
              },
            }, t.label + (t.count ? '  ' + t.count : '')))),
          h('div', { style: { flex: 1 } }),
          report && report.truncated ? h('span', { style: { fontSize: 11, color: T.warn } }, '结果超过 2000 条，只列出最大的部分') : null,
        ),

        bgScan ? h('div', { className: 'sw-card', style: { marginTop: 12, padding: '12px 14px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
            h('div', { className: 'sw-spin' }),
            h('div', { style: { fontSize: 12.5, fontWeight: 600 } }, '正在扫描'),
            h('span', { className: 'sw-num', style: { fontSize: 11.5, color: T.dim } },
              passLabel(bgScan.pass) + ' · ' + (bgScan.total
                ? fmtNum(bgScan.done || 0) + ' / ' + fmtNum(bgScan.total) + ' 个会话'
                : '正在读取会话列表')),
            h('div', { style: { flex: 1 } }),
            h('span', { className: 'sw-num', style: { fontSize: 11, color: T.faint } },
              h(Timer, { start: scanStart.current, running: true }))),
          h('div', { className: 'sw-progress', style: { marginTop: 8 } },
            h('div', {
              className: 'sw-progress-fill',
              style: { width: Math.max(4, Math.min(100, bgScan.total ? Math.round((bgScan.done / bgScan.total) * 100) : 6)) + '%' },
            })),
          h('div', { style: { fontSize: 11, color: T.faint, marginTop: 6 } },
            '可以离开这个页面，扫描会在后台继续；回来时接着显示进度，不会从头再来。'),
        ) : null,

        // The report panel owns the detailed error card, but a user on any other
        // tab used to see only "等待扫描" in the header — as if the pass had not
        // started yet. Name the failure wherever they are, with the same retry.
        scanFailed && tab !== 'report' ? h('div', { className: 'sw-card', style: { marginTop: 12, padding: '14px 16px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, color: T.danger, fontWeight: 600, fontSize: 13 } },
            h(Icon, { name: 'alert', size: 16 }), '扫描失败'),
          h('div', { style: { marginTop: 6, fontSize: 12, color: T.dim, lineHeight: 1.7, wordBreak: 'break-word' } },
            (error || '未知错误') + '（没有文件被移动）'),
          h('div', { style: { marginTop: 12 } },
            h(Btn, { label: '重试扫描', kind: 'primary', icon: h(Icon, { name: 'refresh', size: 14 }), onClick: () => load(true), disabled: scanning })),
        ) : null,

        tab === 'report' ? h(ReportPanel, {
          // The banner above already explains a running pass; letting the panel
          // show its own "reading logs" skeleton too reads like two scans.
          report, status: bgScan ? 'ready' : status, error, selected, setSelected,
          onScan: () => load(true),
          onDelete: askDelete,
          onExport: exportJSON,
          scanStartedAt: scanStart.current,
        }) : null,

        tab === 'review' ? h(ModelPanel, {
          report, review, reviewing, error: reviewErr, errorUsage: reviewErrUsage, reviewStartedAt: reviewStart.current,
          extraSelected: extraSel, onToggleExtra: toggleExtra, onCleanExtra: askCleanExtra,
          onRun: runReview,
          onAnswer: answerAsk,
          onGoTrash: () => { setTab('trash'); loadTrash() },
        }) : null,

        tab === 'deep' ? h(DeepPanel, {
          plan: deepPlan, job: deepJob, busy, error: deepErr, consent: deepConsent, planning: deepPlanning, retrying: deepRetrying,
          onConsent: setDeepConsent, onPlan: browseDeepPlan, onStart: startDeep, onCancel: cancelDeep,
          selected: deepSel, onToggle: toggleDeep, onSelectAll: selectDeep, onClean: askDeepClean,
        }) : null,

        tab === 'disk' ? h(DiskPanel, {
          disk, err: diskErr || diskPollErr, busy: busy || diskBusy, scanning: diskScanning, roots: diskRoots,
          onPick: pickDiskRoot, picking: diskPicking,
          onAddRoot: (p) => setDiskRoots((list) => [...new Set([...list, p])]),
          onRemoveRoot: (p) => setDiskRoots((list) => list.filter((x) => x !== p)),
          onScan: askDiskScan, onMore: (list) => scanDisk(list, true), onReview: reviewDisk, onCancel: cancelDisk,
          onGoTrash: () => { setTab('trash'); loadTrash() },
          selected: diskSel, onToggle: toggleDisk, onSelectAll: selectDiskTier,
          reviewing: !!(disk && disk.job && disk.job.state === 'running'),
        }) : null,
        tab === 'trash' ? h(TrashPanel, {
          batches: trash.batches, root: trash.root, busy, error: trashErr,
          onRestore: doRestore,
          onPurge: (b) => setDialog({ kind: 'purge', batchId: b.id, count: b.count, countCapped: !!b.countCapped, bytes: b.bytes, bytesCapped: !!b.bytesCapped, damaged: !!b.damaged }),
          onPurgeAll: () => setDialog({
            kind: 'purgeAll',
            batches: trash.batches.length,
            count: trash.batches.reduce((n, b) => n + (b.count || 0), 0),
            bytes: trash.batches.reduce((n, b) => n + (b.bytes || 0), 0),
          }),
          onRefresh: loadTrash,
        }) : null,

        h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
            marginTop: 18, fontSize: 11.5, color: T.faint,
          },
        },
          h('span', null, '如果它帮你省了一点清理的时间，'),
          h('a', { href: REPO_URL, target: '_blank', rel: 'noreferrer noopener', style: { color: T.accent, textDecoration: 'none' } }, '给作者点个 star 支持一下'),
          h('span', { style: { opacity: .5 } }, '·'),
          h('a', { href: ISSUE_URL, target: '_blank', rel: 'noreferrer noopener', style: { color: T.accent, textDecoration: 'none' } }, '反馈问题或建议'),
        ),

        // selection bar
        tab === 'report' && chosen.length ? h('div', {
          style: {
            position: 'sticky', bottom: 14, marginTop: 16, padding: '10px 12px 10px 16px', borderRadius: 12,
            border: '1px solid ' + T.borderStrong, background: T.overlay,
            display: 'flex', alignItems: 'center', gap: 10, boxShadow: '0 14px 34px rgba(0,0,0,.3)',
          },
        },
          h('div', { style: { fontSize: 12.5 } },
            '已选 ', h('b', { className: 'sw-num' }, String(chosen.length)), ' 项 · ', h('span', { className: 'sw-num' }, fmtBytes(chosenBytes)),
            chosenUnsure ? h('span', { style: { color: T.warn } }, '（含 ' + chosenUnsure + ' 项待确认）') : null),
          h('div', { style: { flex: 1 } }),
          h(Btn, { label: '取消选择', kind: 'quiet', onClick: () => setSelected(new Set()) }),
          h(Btn, { label: '移到回收站', kind: 'primary', icon: h(Icon, { name: 'trash', size: 14 }), onClick: () => askDelete(), disabled: busy }),
        ) : null,

        tab === 'deep' && deepChosen.length ? h('div', {
          style: {
            position: 'sticky', bottom: 14, marginTop: 16, padding: '10px 12px 10px 16px', borderRadius: 12,
            border: '1px solid ' + T.borderStrong, background: T.overlay,
            display: 'flex', alignItems: 'center', gap: 10, boxShadow: '0 14px 34px rgba(0,0,0,.3)',
          },
        },
          h('div', { style: { fontSize: 12.5 } },
            '已选 ', h('b', { className: 'sw-num' }, String(deepChosen.length)), ' 项 · ', h('span', { className: 'sw-num' }, fmtBytes(deepChosen.reduce((n, it) => n + (it.size || 0), 0)))),
          h('div', { style: { flex: 1 } }),
          h(Btn, { label: '取消选择', kind: 'quiet', onClick: () => setDeepSel(new Set()) }),
          h(Btn, { label: '移到回收站', kind: 'primary', icon: h(Icon, { name: 'trash', size: 14 }), onClick: () => askDeepClean(), disabled: busy }),
        ) : null,

        tab === 'disk' && disk && diskSel.size ? h('div', {
          style: { position: 'sticky', bottom: 12, display: 'flex', alignItems: 'center', gap: 12, marginTop: 14, padding: '10px 14px', border: '1px solid ' + T.border, borderRadius: 10, background: T.layer, flexWrap: 'wrap' },
        },
          h('div', { style: { fontSize: 12 } },
            '已选 ', h('b', { className: 'sw-num' }, String(diskSel.size)), ' 项 · ',
            h('span', { className: 'sw-num' }, fmtBytes(disk.rows.filter((r) => diskSel.has(r.key)).reduce((n, r) => n + (r.size || 0), 0))),
            disk.rows.some((r) => diskSel.has(r.key) && r.tier === 'danger')
              ? h('span', { style: { color: T.danger, marginLeft: 8 } }, '含 ' + disk.rows.filter((r) => diskSel.has(r.key) && r.tier === 'danger').length + ' 项危险文件')
              : null),
          h('div', { style: { flex: 1 } }),
          h(Btn, { label: '清除选择', kind: 'quiet', onClick: () => setDiskSel(new Set()), disabled: busy }),
          h(Btn, { label: '移到回收站', kind: 'primary', icon: h(Icon, { name: 'trash', size: 14 }), onClick: askDiskClean, disabled: busy }),
        ) : null,

        toast ? h(Toast, { text: typeof toast === 'string' ? toast : toast.text, tone: toast.tone }) : null,

        dialog && dialog.kind === 'delete' ? h(Modal, {
          title: '把 ' + dialog.count + ' 个文件移到回收站？',
          description: fmtBytes(dialog.bytes) + (dialog.unsure ? ' · 其中 ' + dialog.unsure + ' 项属于「不确定」' : ''),
          confirmLabel: '移到回收站',
          kind: 'primary',
          busy,
          onCancel: () => { if (!busy) setDialog(null) },
          onConfirm: doDelete,
        },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: T.faint, marginBottom: 8 } },
            h(Icon, { name: 'shield', size: 14 }),
            '不是永久删除：文件会被移进插件的回收站，随时可以整批恢复。'),
          h('div', { className: 'sw-mono', style: { fontSize: 11, color: T.faint, wordBreak: 'break-all', background: T.layer, border: '1px solid ' + T.border, borderRadius: 8, padding: '8px 10px' } },
            (report && report.trashRoot) || 'DSH_HOME/plugin-data/dsh-sweeper/trash'),
          dialog.unsure ? h('div', { style: { color: T.warn, marginTop: 8, fontSize: 12 } },
            '注意：选中的 ' + dialog.unsure + ' 项被引用过，或产生它的调用失败过，可能是你还要用的半成品。') : null,
        ) : null,

        dialog && dialog.kind === 'deepDelete' ? h(Modal, {
          title: '把 ' + dialog.count + ' 个文件移到回收站？',
          description: fmtBytes(dialog.bytes) + ' · 模型从闲置对话里挑出来的' + (dialog.unsure ? '（含 ' + dialog.unsure + ' 项可选清理）' : ''),
          confirmLabel: '移到回收站',
          kind: 'primary',
          busy,
          onCancel: () => { if (!busy) setDialog(null) },
          onConfirm: doDeepClean,
        },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: T.faint, marginBottom: 8 } },
            h(Icon, { name: 'shield', size: 14 }),
            '不是永久删除：文件会被移进插件的回收站，随时可以整批恢复。'),
          h('div', { style: { fontSize: 11.5, color: T.faint, lineHeight: 1.7 } },
            '这一步只使用模型给出的结论；文件是否仍然存在、大小是否没变、是否被 git 跟踪，都在点按钮这一刻重新核对过。'),
        ) : null,

        dialog && dialog.kind === 'extra' ? h(Modal, {
          title: '清理模型建议的文件？',
          description: '共 ' + fmtNum((dialog.keys || []).length) + ' 个文件 · ' + fmtBytes(dialog.bytes || 0),
          confirmLabel: '移到回收站',
          busy,
          onCancel: () => { if (!busy) setDialog(null) },
          onConfirm: () => { const keys = dialog.keys; setDialog(null); cleanExtra(keys) },
        },
          '这些文件不在规则清单里，是模型主动提议、插件逐条复核过的（仍然存在、没变、不是链接、没被 git 跟踪）。它们会被移进回收站，之后可以整批恢复。',
        ) : null,

        dialog && dialog.kind === 'disk' ? h(Modal, {
          title: '把 ' + dialog.count + ' 个文件移到回收站？',
          description: fmtBytes(dialog.bytes) + (chosenDangerNow ? ' · 其中 ' + chosenDangerNow + ' 项被标为危险' : ''),
          confirmLabel: '移到回收站',
          kind: 'primary',
          busy,
          onCancel: () => { if (!busy) setDialog(null) },
          onConfirm: doDiskClean,
          // A dangerous row needs the box ticked; a button that silently does
          // nothing is worse than a disabled one, which says what is missing.
          confirmDisabled: chosenDangerNow > 0 && !diskAck,
        },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: T.faint, marginBottom: 8 } },
            h(Icon, { name: 'shield', size: 14 }),
            '不是永久删除：文件会被移进插件的回收站，随时可以整批恢复。'),
          chosenDangerNow > 0 ? h('div', { style: { marginTop: 4, padding: '10px 12px', border: '1px solid ' + T.danger, borderRadius: 8, background: T.layer } },
            h('div', { style: { fontSize: 12, color: T.danger, fontWeight: 600 } }, '这次选中的文件里有 ' + chosenDangerNow + ' 项被判为危险'),
            h('div', { style: { fontSize: 11.5, color: T.dim, marginTop: 4, lineHeight: 1.7 } }, '危险档通常是文档、照片或源码，很可能还有用。确认后再继续。'),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 12, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox', checked: diskAck, onChange: (e) => setDiskAck(e.target.checked),
                style: { width: 15, height: 15, margin: 0, accentColor: T.danger, cursor: 'pointer' },
              }),
              '我确认这些文件可以移除（仍然可以整批恢复）')) : null,
        ) : null,

        dialog && dialog.kind === 'diskRescan' ? h(Modal, {
          title: '重新扫描会丢掉这一批？',
          description: '当前看过 ' + dialog.rows + ' 个文件' + (dialog.notes ? '，其中 ' + dialog.notes + ' 个有模型说明' : ''),
          confirmLabel: '重新扫描', kind: 'primary', busy,
          onCancel: () => { if (!busy) setDialog(null) },
          onConfirm: () => { const r = dialog.roots; setDialog(null); scanDisk(r) },
        }, '已看过的文件和模型的说明会被清空，再从目录重新走一遍。') : null,

        dialog && dialog.kind === 'purgeAll' ? h(Modal, {
          title: '彻底删除回收站里的全部批次？',
          description: fmtNum(dialog.batches) + ' 个批次 · ' + fmtNum(dialog.count) + ' 个文件 · ' + fmtBytes(dialog.bytes),
          confirmLabel: '全部彻底删除',
          kind: 'danger',
          busy,
          onCancel: () => { if (!busy) setDialog(null) },
          onConfirm: doPurgeAll,
        }, '回收站里的每一个批次都会被从磁盘上真正删除，无法恢复。想保留的先恢复，再删。') : null,

        dialog && dialog.kind === 'purge' ? h(Modal, {
          title: '彻底删除这个批次？',
          description: batchSize(dialog),
          confirmLabel: '永久删除',
          kind: 'danger',
          busy,
          onCancel: () => { if (!busy) setDialog(null) },
          onConfirm: doPurge,
        },
          dialog.damaged
            ? '这一批的清单读不出来，没法再放回原来的位置，只能整批删除。删除后无法恢复。'
            : '这一批文件会从磁盘上真正删除，无法恢复。如果只是暂时不用，建议关掉这个窗口，让它们继续留在回收站里。',
        ) : null,
      )
    }

    // ── error boundary: never leave the settings page blank ─────────────────
    class Boundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error) { return { error } }
      render() {
        if (!this.state.error) return this.props.children
        return h('div', { className: 'sw-root', style: { padding: 20, color: T.danger, fontSize: 13 } },
          h('div', { style: { fontWeight: 600, marginBottom: 6 } }, '页面渲染出错'),
          h('div', { className: 'sw-mono', style: { fontSize: 11, color: T.faint, whiteSpace: 'pre-wrap' } }, String(this.state.error && this.state.error.message || this.state.error)),
          h('div', { style: { marginTop: 10 } }, h(Btn, { label: '重新加载', onClick: () => location.reload() })),
        )
      }
    }

    function BroomIcon(props) {
      const s = (props && props.size) || 16
      return h('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M14.2 3.2l6.6 6.6-2.6 2.6-6.6-6.6 2.6-2.6z', stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round' }),
        h('path', { d: 'M11.2 13.4l-6.4 6.4a1.5 1.5 0 002.1 2.1l6.4-6.4', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' }),
        h('path', { d: 'M9.4 17.2l-1.5 1.5M12.4 20.2l-1.5 1.5', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' }))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-sweeper',
          order: 35,
          label: () => '清理对话垃圾',
        }, () => h(Boundary, null, h(Page))))

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'dsh-sweeper',
        }, BroomIcon))
      },
    }
  },
})
