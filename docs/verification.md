# 验证记录

这份文档记录「模型给出的候选，真的会出现在设置页上」这件事是怎么验证的，以及**哪些部分是自动化的、哪一部分需要人在桌前点**。

## 一条必须说清楚的分界

| 验证方式 | 覆盖什么 | 不覆盖什么 |
| --- | --- | --- |
| 宿主内自测（`selftest.json` 触发） | 真实会话日志 → 真实模型调用 → 真实校验 → 真实 JSON | 界面渲染 |
| 真浏览器回放（`test/browser`） | 用**同一份 `client.js`** 渲染上面抓到的真实 JSON | Electron 窗口里的点击 |
| 桌面对点（computer use） | 真实窗口里点一遍 | —— **本次未能完成**（执行期间桌面一直处于锁屏） |

所以下面这些截图与数字，证明的是「服务端产物正确」+「同一份前端代码能把它正确画出来」，不等于「有人在 Electron 里亲手点过」。最后一步留给有解锁桌面的人。

## 证据

### 深度清理：真实模型判定落到页面

![深度清理页签](deep-tab-real.png)

- 会话：`PI 本地化与 OpenFuture 二次开发`，目录 `D:\OpenFuture`，闲置 10 天，5 个文件
- 模型：`opencode-go / deepseek-v4.1-flash`，12.8 秒，估算约 1,002 tokens
- 结果：5 项全部判为「可以无脑删」，每条都带模型自己写的理由（例如「39 字节的一次性探针脚本，摘要无保留需求」）
- 页面底部一行是小字校验规则：编号要重新对磁盘、大小/mtime 变了、是链接、在 `~/.dsh`/`~/.agents` 里、被 git 跟踪的，一律不显示也不会被清理

### 模型复核：真实判定 + 反问

![模型复核页签](review-tab-real.png)

- 同一份真实响应里，5 条自动进回收站、1 条模型反问「这个 8KB 的 UI 测试脚本还要留着复跑吗？」，另有清单外文件 8 项「可无脑清理」、57 项「可选清理」

### 逐条返回：谁先返回先显示

`test/browser` 的合成模式让第 2、3、1 段对话按 4/2/3 的轮询顺序完成：

| 轮询 | 状态 |
| --- | --- |
| 第 2 次 | 第 2 段 `done`，其它 `queued` |
| 第 3 次 | 第 3 段 `done` |
| 第 4 次 | 第 1 段 `done` |

页面不是「最后一起刷」，而是每段完成就单独更新那一行。

## 复现

```bash
# 1) 服务端：宿主机内跑一遍（会真实调用模型，consent 必须显式）
echo '{"go":true,"deep":true,"sessions":1,"concurrency":1}' > "$HOME/.dsh/plugin-data/dsh-sweeper/selftest.json"
# 然后停用再启用插件；结果写到同一目录的 selftest-out.json

# 2) 页面：用上面抓到的真实响应回放
REAL=1 PORT=8745 node test/browser/server.mjs
chrome --headless=new --window-size=1180,1500 --virtual-time-budget=16000 \
  --screenshot=out.png "http://127.0.0.1:8745/?stop=12000"
```

`test/browser/check.mjs` 是其中一条的自动化版本：复核结束后那次报告刷新落地之后，判定卡片必须还在屏幕上（v1.2.5 曾丢掉过，见 `方案.md` §16.3）。

## 期间被真实数据抓出来的 19 个 bug

1. `deep` 从未声明 → 首次发布报告就 500
2. 自测路由带 query 找不到
3. `mergeDeep` 没聚合 `rejected` → `concat` of undefined
4. `deepVet` 把数字当候选数组 → 行永远停在 `queued`，且被 `catch {}` 静默吞掉
5. 候选路径用了归一化后的小写 key → 页面显示 `d:\openfuture\...`
6. 老会话日志头没有 `cwd` → 列表显示「未知目录」
7. 复核结果刚渲染就被刷新清空
8. `模型问：undefined`
9. 点「停止」只改状态，token 照烧
10. `normKey` 不归一化尾斜杠 → `isInside` 边界判断可被绕过
11. `maxSessions` 的裁剪被写回规划缓存 → 测试跑完后页面「只剩 1 段对话」持续一分钟
12. 模型读报告期间重扫 → 判定仍按旧列表执行（现在直接 409，什么都不动）
13. 客户端中途断开 → `readBody` 的 Promise 永远不 settle
14. 一段日志打不开 → 整份深度计划 500（现在只跳过那一段并计数）
15. 被取消那轮迟到的 `onResult` 用旧行覆盖新一轮 → `mergeDeep` 现在只认当前 job
16. `restore` 与 `purge` 同批次并发 → 一个在搬、一个在删；现在第二个调用拿 409
17. `manifest.json` 直接覆写 → 中途被杀留下撕裂文件，整个批次从列表里消失；现在 `tmp` + `rename`，损坏的批次反而会显式标出来
18. `purge` 对已经不存在的批次也返回成功 → 现在回 404，页面如实说「这批已经不在了」
19. `describeSession` 打开的读句柄从不关闭 → 每次预估都漏一个文件句柄；现在 `try/finally` 关闭，并有离线断言

前 8 个都只在「真实日志 + 真实模型 + 真渲染」这条路上才现形；11–16 来自自己给自己找茬的并发测试与宿主内自测。

### 20–21. 错误路径（第 13 轮）

第 13 轮把每条请求都按失败重跑了一遍：`FAIL=report|deep|trash|start` 让回放服务返回 500/502/503，再逐屏截图。

- **20 · 半句英文**：`humanReason()` 只替换命中的片段，于是
  `the model provider is not reachable right now` 变成
  `the 连不上模型服务… is not reachable right now`。改成整句映射（`REASONS` 里每条都是
  「这句话是什么意思」，命中就整句换成中文；带参数的用小函数拿捕获组）。
  宿主包装的 `model call failed:` 前缀单独剥掉，翻译完再把中文前缀接回去。
- **21 · 不存在的空回收站**：`loadTrash()` 的 `.catch(() => {})` 把失败吞了，
  `/trash` 500 时页面显示「回收站是空的」，而统计卡还写「空 · 没有待恢复的内容」。
  现在错误会进 `trashErr`：面板给红色错误卡 + 「重试」，统计卡显示 `—` 并提示读取失败。
  同一轮里「开始分析」失败时列表还挂着「排队中」，一并改为「待分析」，
  错误卡右侧补「重试分析」。

- **22 · 顶层错误没走翻译**：`load()` 的 `.catch` 直接用 `err.message`，扫描失败时卡片上仍是
  `scan failed while reading the session logs`；改成 `humanError(err)` 后与其它错误一致。

- **23 · 并发 `/report` 换 token**：`/report` 在扫描进行中拿到的是「已发布的视图」，再喂给 `publish()` 恒判为新报告，
  于是每个并发请求都换一次 token、页面手里的 token 立刻作废；现在 `run()` 一直持有 promise 到发布为止，`/report` 直接返回它的结果。
- **24 · 空报告自相矛盾**：没有任何候选时，页面同时显示「很干净，没有发现对话垃圾」和两个「0 项」栏目；
  现在没有候选就只显示那张汇总卡，回放检查里有三条断言盯着（去掉修复会失败）。

- **25 · 恢复之后文件还挂在候选里**：`/restore` 只清空报告缓存，深度/复核页签里那些刚恢复的路径仍然可勾选，
  再点一次「清理」就把用户刚恢复的文件又丢进回收站——恢复看起来像没生效。现在恢复成功后会按路径把
  这些 key 从深度结果、模型提议和行数据里一并移除，并为 `forgetRestored()` 加了四条断言（去掉修复会失败）。

- **26 · 扫描途中磁盘变动，发布的是变动前的列表**：扫描要十几秒，这期间用户可能点「清理」或「恢复」。
  `/delete`、`/restore`、模型提议的自动清理都会移动文件，但当时正在跑的那一轮扫的是变动之前的磁盘，
  扫完照样发布——页面上于是出现一批已经被移走的文件，再点清理只会得到一串「不在了」。
  现在磁盘一动就把 `state.epoch` 加一，`run()` 扫完比对它，不一致就再扫一遍（最多三轮）；
  自测用 `"mutateDuringScan": true` 在第 400ms 制造一次变动，`scanPasses` 从 1 变 2、最终列表里没有幽灵项。

- **27 · 另一个标签页的勾选点了没反应**：两个标签页共用同一份报告和同一个 token。A 页清理后，B 页仍显示旧行；
  B 页再点清理，服务端逐条回 `refused`，而提示只说「没有文件被移动」——不解释原因，看起来像卡住了。
  现在 `refused` 的数量和原因都会进提示（`gone` 译成「文件已经不在那个位置了」），token 过期时返回
  `409 {stale:true}`，页面直接自刷新而不是留着已经失效的行。自测里 `"staleToken": true` 是只读校验：
  `{"status":409,"stale":true}`，一个文件都没动。

- **28 · 损坏的批次反而删不掉**：清单文件读不出来时，`purge()` 把「读不到清单」当成「这个批次不存在」，
  于是先 `rm -rf` 删掉文件、再回 `404 that batch is already gone`——用户看到的是「删除失败」，磁盘却已经空了。
  现在 `existed` 只由 `stat` 决定，清单坏了就数目录里的文件当 `count`；`rm` 因文件被占用而失败时返回
  `409 BATCH_IN_USE`（「批次里有文件正被别的程序占用」），不再把系统错误原文抛给用户。

- **29 · 模型复核清理之后，深度页签还在列出那些文件**：`/delete` 与 `/restore` 都做了 `deepPlanAt = 0`，
  唯独 `/review` 的 `extraAuto` 分支只调了 `noteDiskChanged()`（它当时只重置报告时间）。于是模型刚清掉的文件，
  60 秒内仍会出现在「深度清理」的待分析列表里，用户点下去只会得到一连串 `refused`。
  现在 `noteDiskChanged()` 自己负责让计划失效，三个分支共用一处；并且 `/deep/plan` 的响应带上
  `cached` / `plannedAt`，自测步骤 `planStale` 可以直接断言「变动之后计划被重算」。
  反向验证：把这一行去掉再跑，`{"invalidated": false, "cached": true}`；恢复后 `{"invalidated": true, "cached": false}`。

- **30 · 回放用的假接口和真接口悄悄分叉**：`test/browser/server.mjs` 里的 REPORT/SWEEP 是手写的。
  真响应多出 `item.ageDays`、`stats.candidates` 这类字段，假数据没有也照样渲染成功——截图漂亮，
  但那一栏从来没被真正渲染过一次，属于「假绿」。现在把 fixtures 拆到 `test/browser/fixtures.mjs`，
  用宿主自测带出来的真实响应（`captureReport` → `test/browser/sample.json`）做契约测试：
  页面读到的每个字段都必须在 fixtures 里存在。反向验证：从 ITEM 里删掉 `ageDays`，
  测试立刻报 `[ageDays]`；恢复后通过。

- **31 · 回收站里有英文批次标签**：服务端会写五种 `note`（`scan` / `model review` / `model proposal` /
  `deep review` / `manual selection`），而 `NOTE_LABELS` 只覆盖了三种——模型建议与手动清理的批次
  在回收站里显示原始英文。现在补齐，并让 `test/contract.mjs` 扫描 `lib/index.js` 里的所有 note 字面量，
  任何一个没有中文标签就报错；回放服务也加了第三种批次，`test/browser/check.mjs` 断言页面上
  出现「模型建议」且不出现 `model proposal`。

- **32 · 永久删除弹窗里漏出 Markdown**：文案写成 `**无法恢复**`，React 原样渲染成两个星号夹着
  全屏最重要的一句话。改掉，并让浏览器回放断言弹窗文本里不出现 `**`（反向验证：把星号加回去，
  断言立刻 FAIL）。
- **33 · 「把 0 个文件移到回收站？」**：深度清理的选中集合可以比结果活得久（另一个标签页清理过、
  或重新估算过），`askDeepClean()` 于是弹出一个数量为 0 的确认框，点下去请求什么也搬不动。
  现在先判断「这些 key 里还有几个在结果里」，一个都没有就直接说明并重新估算。
- **34 · 批次消失后弹窗还挂着**：点「彻底删除」之前那一批可能已经被另一个标签页删掉（或目录被人
  手动移走），`/purge` 回 404，旧实现只弹「删除失败」，弹窗仍指向一个不存在的批次，再点还是失败。
  现在 404 时关闭弹窗、刷新回收站并说明「这一批已经不在回收站里了」。

- **35 · 重启后深度分析永远「分析中…」**：DSH 重启（每次重载插件都算）后宿主不再记得那个 job，
  `/deep/status` 老实回 `{ job: null }`，而客户端只写了 `if (d.job) setDeepJob(d.job)`——null 被丢掉，
  轮询失败的 `.catch(() => {})` 也吞掉一切。结果是进度条冻在原地、页面永远「分析中…」：一次已经
  死掉的运行看起来还活着。现在连续三次轮询失败、或后台明确说没有这个 job，就把状态标成「已中断」，
  说明原因（DSH 可能重启过）并给出「重新估算 / 重试分析」。
  回放验证：`LOST=1` 的服务让 `/deep/status` 回 `{ job: null }`，断言页面出现「后台已经没有这次
  分析的记录」且不再显示「分析中…」；把守卫改回 `if (false)` 则断言 FAIL。

- **36 · 失败提示半中半英**：`humanReason()` 只覆盖了部分服务端文案。一次「文件在扫描后被改过」的失败
  在页面上显示成 `清理失败：changed size since the scan`——最需要说清楚的那一屏，混着英文。
  统计后发现 45 条服务端消息里有 **28 条没有中文映射**（含 `copy was incomplete; put back`、
  `tracked by git`、`no model route: …`、`sessionPersistence service is not available` 等）。
  全部补齐，并新增 `test/messages.mjs`：从 `lib/client.js` 里按括号配对取出 `REASONS` 表，
  再把 `lib/*.js` 里所有 `fail(...)` / `throw new Error(...)` / `reason: '...'` 的文案逐条喂进去，
  没有命中任何一条就失败。反向验证：删掉 `copy was incomplete` 那条，测试立刻报
  `✗ unmapped: copy was incomplete; put back`。CI 里也加上了这一步。

- **37 · 模型复核只看了前 100 条，页面却说「看过 N 条」**：`review()` 有 `MAX_ITEMS = 100`，超出的候选
  根本不发送，`skipped` 只在没有清单外文件时才作为副文案出现，而且写的是「N 条未提交」——看起来像
  网络问题。用户会以为整份报告都被模型过了一遍。现在结尾卡片的副文案固定为
  「报告共 19 条，只发送了前 7 条」，压缩的回放断言会验证这句话（`test/browser/check.mjs`）。
- **38 · 深度清理每段对话只发前 40 个候选**：`candidatesOf()` 用 `slice(0, MAX_CANDIDATES)` 截断，
  被截掉的部分既不告诉用户也不告诉模型。现在候选数组带上不可枚举的 `hidden` 计数，
  `planDeep` 写进会话行、`planView` 写进 totals，页面行显示「5 个文件（另有 12 个没发送给模型）」，
  digest 里也告诉模型「清单只列了前 40 个；这段对话还有 N 个临时文件没有列出来」。
  两处都做了反向验证：把 `hidden` 从 fixtures 里去掉、把 `skipped` 改回 0，两条断言立刻变红。

- **39 · 很长的对话只读了开头，却当成读完了**：`readAll()` 读到 20 万条事件就停（`if (off > limit) return events`），
  返回值和正常读完没有任何区别。于是摘要里的「最近一次回答」「最近工具调用」实际来自对话的开头，
  `lastTime` 也跟着偏老——一段还在用的对话可能被算成「闲置很久」。现在 `readAll()` 返回
  `{ events, truncated }`，`describeSession` 记到 `info.truncated`，digest 里明确写
  「这段对话的事件超过 N 条，下面只覆盖了最早的部分；它最近在做什么没有被读到」，
  会话行带 `truncated`，页面显示「日志过长，只读了前面一部分」。测试用假的读句柄验证截断标记，
  并确认短日志不会被标成截断。
- **40 · 分不清哪段对话是闲置的时候照发不误**：`planDeep()` 用 `sessions.list()` 拿「正在运行」的会话集合，
  但整段是 `try { … } catch { /* best effort */ }`——服务缺失或抛错时集合为空，**正在跑的对话也会被
  当成闲置**发给模型，既花 token 又与「只分析一周没用的对话」的承诺相悖。现在服务缺失或列不出来
  直接抛错：「读不到正在运行的对话列表，分不清哪段是闲置的，这次先不动」，页面走中文映射、不移动任何文件。

- **41 · 在 Linux/macOS 上「不许动 DSH 自己的文件」这条保护是空的**：`lib/trash.js` 里有一个局部
  `norm = (p) => p.replace(/\//g,'\\').toLowerCase()`，把路径统一改成 Windows 形状再比较。Windows 上看不出
  问题，但在 POSIX 上 `normKey()` 认不出反斜杠开头的绝对路径（`isAbsPath` 返回 false → `normKey` 返回
  null），`isInside()` 于是恒为 false——`DSH_HOME` 与 `~/.agents` 里的文件在 `rejectionReason()` 里
  根本不会被拒绝。现在删掉这个局部函数，统一用 `lib/paths.js` 的平台感知 `normKey()`，
  `protectedRoots()` 也走同一个函数；`test/trash.mjs` 增加两条断言（`DSH_HOME` 内必拒、`~/.agents`
  内必拒），这两条在旧代码的 Linux CI 上会红。
- **42 · 损坏批次的文件计数会顺着符号链接走**：`countFiles()` 用 `stat()`（跟随链接）递归，
  批次目录里若有一个指向外部大目录的链接，计数会跑进那个目录里。改成 `lstat()`，跳过符号链接、
  只数普通文件与目录——损坏批次列表里显示的数字与「彻底删除」时真正删掉的一致。

- **43 · worktree 里被 git 跟踪的文件会被当成可删**：`findRepo()` 只认「`.git` 是目录」，而
  `git worktree` 与 submodule 的 `.git` 是一个**文件**。于是那些目录被判定为「不是仓库」，
  `gitTracked()` 返回 `norepo`，扫描把目录里被跟踪的源码当成未跟踪候选——用户正是用 worktree 在跑
  AI 改代码的场景。现在只要 `statSync(dir/.git)` 能拿到东西就算仓库根（文件或目录都行），
  `git -C <worktree> ls-files` 本来就能正常工作。新增 `test/scan.mjs` 四条断言（tracked / untracked /
  norepo / worktree），反向验证：把 `isDirectory()` 加回去，worktree 那条立刻报 `result=norepo`。

- **44 · 在 Linux/macOS 上「之后还被用过」永远数不到，脚本用完仍会被当成闲置**：`lib/scan.js`
  把日志里出现的相对路径（如 `node .scratch/probe.mjs`）与绝对路径清单做后缀匹配时，用的是
  `t.raw.replace(/\//g,'\\').split('\\')`——先把分隔符统一成反斜杠、再 `join('\\')`、
  再 `.toLowerCase()`。Windows 上正好等于 `last2(normKey(...))`；POSIX 上后缀表里的键是
  `deep/probe.mjs`，而这里算出的是 `deep\\probe.mjs`，`suffix.get(s2)` 永远 miss。后果不只是
  「被引用 N 次」偏小：**强引用（use）也走同一条匹配**，于是在 macOS/Linux 上，一个脚本即使当天
  被用相对路径执行过，`uses` 仍是 0、`lastUse` 停在生产时间——过了 7 天就会被判成「无脑删」。
  现在抽出平台感知的 `relKey()`（与 `last2()` 同形：Windows 拼反斜杠并折大小写，POSIX 拼 `/`
  且保留大小写），`test/scan.mjs` 增加四条断言（相对路径映射、混合分隔符、裸文件名不算引用、
  Windows 折大小写 / POSIX 保留大小写），`scripts/preflight.mjs` 也把「硬编码反斜杠 split/join」
  这条规则从测试文件扩展到 `lib/`（新增 `LIB_FILES` 扫描，反向验证：往 `lib/deep.js` 塞一行
  `.split('\\').join('/')`，守卫立刻报 `no-assumed-separator` 并以 1 退出）。

- **45 · 坏的批次号报成 500，页面让用户「重试」一件永远不可能成功的事**：`lib/trash.js` 里
  `restore()` / `purge()` 对非法 id 抛的是裸 `Error('bad batch id')`，没有 `status`；路由的兜底
  `sendJSON(res, (err && err.status) || 500, …)` 于是回 **500**。客户端把它当服务故障，显示
  「服务返回 500，请重试」——可是这个请求再重试一百次也一样。同一类还有 `nothing selected`、
  `too many items in one batch`。现在 `trash.js` 用一个 `badRequest()` 把这三条带上 `status: 400`
  （`deep.js` 里两条「读不到会话服务」改成 `503`，因为它确实是暂时不可用），客户端 `REASONS`
  补 `bad batch id` →「这个批次号不对，页面可能过期了，点「回收站」刷新一下」。
  `test/trash.mjs` 加三条断言（restore/purge 坏 id、quarantine 空数组都必须是 400），
  反向验证：把 `{ status: 400 }` 换成 `{}`，三条立刻红；`test/deep.mjs` 的 fail-closed 断言
  同步检查 `503`。`test/messages.mjs` 也把 `badRequest('…')` 纳入扫描，映射覆盖仍为 45/45。

- **46 · 候选永远只有 KB 级：模型只能对清单说「是/否」，看不见清单外的几百 MB**。这不是模型的
  问题，是喂给它的东西决定的：旧版把「像临时产物的文件」列成清单交给模型，而一个 900 MB 的
  checkpoint 往往**根本没有 write 调用留下路径**（它是 `curl`、`git clone`、训练脚本自己写的），
  所以它压根不在清单里，模型再聪明也只能对清单作答。修法是把「判断」换成一个**有界工具循环**：
  模型先 `list_dir` 看工作目录、再 `find_files(minBytes=10 MB)` 按大小找、必要时下钻，然后才给
  结论（`lib/agent.js` 驱动循环，`lib/fs-tools.js` 提供三个只读工具，`lib/deep-agent.js` 是提示词与
  解析）。每段最多 6 轮 / 18 次调用，工具全部在插件进程内实现、没有 shell、realpath 校验不许越出
  该对话的工作目录。模型给出的绝对路径要过服务端复核；**它自己找出来的文件一律进「需要你判断」**，
  规则扫描认定的临时目录才算「无脑删」——猜错一次可能是几个 GB，值一下勾选。
  实测（`D:\\OpenFuture` 那段闲置 10 天的对话）：4 轮 / 6 次工具调用 / 21s，13 项候选，其中
  `182.3 MB .scratch/realdb-copy.sqlite`、`70.5 MB .scratch/beir/trec-covid.zip`、
  `61.3 MB .android-sdk/platform.zip`、`57.1 MB .android-sdk/build-tools.zip` 全部是规则扫描看不见的。
  `test/agent.mjs` 20 条断言覆盖工具边界与分层规则（反向验证：把 `discovered` 从 `unsure` 判据里
  去掉，`a discovered file is never in the one-click tier` 立刻红）。

- **47 · 扫描「绑在页面上」：切走就以为白跑，回来又从头开始**。`/report` 要等整轮扫描结束才返回，
  而页面只有这一个入口，所以离开设置页再回来时，看到的是一个新的加载状态，进度条回到零；用户无从
  知道后台其实一直在跑。修法是把进度变成宿主的状态：`lib/scan.js` 每读一段会话就回调
  `onProgress({pass, done, total})`，`lib/index.js` 把它记在 `state.scanJob` 上并由新的
  `GET /status` 暴露，`lib/client.js` 挂载时先问 `/status`，有扫描在跑就显示横幅（第几遍、已读几段、
  计时），每 900 ms 跟进一次，结束后再读报告。验证方式是回放服务的 `?scanning=1`：
  `test/browser/check.mjs` 断言横幅、`第 2/2 遍 · 31 / 46 个会话` 与「不会从头再来」三句都在，
  反向验证是去掉挂载时的那次 `/status` 请求——三条断言立刻红。
- **48 · 「没有候选」被当成「没事可做」**。模型复核在 `lib/review.js` 开头写着 `if (!items.length) return`，
  于是扫描结果为 0 条、但清单外还有几十个可疑文件时（本机就出现过 `items 0 / hints 160`），复核直接
  返回空结果、连模型都没调，页面显示「看过 0 条」，用户以为模型看过了。同一处还有第二个缺口：清单外
  文件有 80 个上限，被截掉的数量从不报告。修法是让早退条件变成「候选和清单外文件都为空」，提示词按段
  拼接（只有 B 段时明确告诉模型只回答 B 段），返回值补 `hintsTotal` / `hintsSkipped`，结果卡片多一行
  「清单外文件共 N 个，只提交了前 M 个」。`test/review.mjs` 用假 LLM 覆盖三种情况（都为空不调模型、
  只有清单外文件仍调模型、两个上限都被截断且数字正确），反向验证是把早退条件改回 `if (!items.length)`
  ——`a hints-only report still calls the model` 立刻红。

- **49 · 复核自动清理之后，缓存没有作废**。`/review` 在 `autoDelete` 下会把「无脑删」那一档直接移进
  回收站，但这条分支没有调用 `noteDiskChanged()`——扫描 epoch 没变、已发布报告的时间没变、深度清理的
  60 秒预演缓存也没清。后果是：用户刚复核完，切到「深度清理」还能看到那些已经进了回收站的文件，点下去
  只会得到一串 `refused`；如果此时正好有一轮扫描在跑，它发布出来的列表也仍然包含这些文件。
  修法是在搬完之后补一次失效调用（和 `/delete`、模型提议两条路径一致）。这类漏调用已经出现过两次，
  所以新增 `test/bookkeeping.mjs` 做结构性守卫：`lib/index.js` 里每一个 `quarantine(` 调用，到下一个
  `quarantine(` 之前必须出现 `noteDiskChanged()`；`restore(` 后必须出现 `forgetRestored(`。
  反向验证：去掉这一行，守卫立刻在「move at line 533」上报红。

- **50 · 移动失败时页面显示裸 errno**。`lib/trash.js` 在 `quarantine` 与 `restore` 的失败分支写
  `reason: (err && err.code) || String(err)`，而客户端只翻译英文句子，于是回收站里点「恢复」遇到
  权限/占用/磁盘满时，提示是 `恢复失败：EPERM`。修法是给 `errno` 一张句子表（`MOVE_ERRORS`：ENOENT /
  EACCES / EPERM / EBUSY / ENOSPC / EISDIR / ENOTDIR / ENAMETOOLONG），在服务端就把代码翻成句子；客户端
  再补六条中文映射，并对未列出的全大写代码兜底成「系统拒绝了这次操作（CODE）」。测试：`test/messages.mjs`
  直接 `import { MOVE_ERRORS }` 逐条要求有中文映射（反向验证：删掉 EPERM 那条即红）；`test/trash.mjs`
  断言 `moveReason({code:'EPERM'})` 得到句子、未知代码仍报原名、普通 Error 保留 message。

- **51 · 工具预算用完却没答案，页面显示「完成 0 项」**。`lib/agent.js` 的循环跑满
  `maxTurns` 就退出，`finished` 一直是 false，但 `deep-agent` 把它丢掉了，`deep.js` 拿
  `parseVerdict(结果文本)` 得到空结论——于是这一行和「模型看过、确实没有垃圾」长得一模一样。
  修法：循环把 `exhausted`（`turns` / `calls`）与 `finished` 一起返回；`auditWithTools` 透传；
  `runDeep` 遇到「没 finished 且一条判定都没有」时抛错，走既有的单提示词兜底（仍然给用户结果），
  有判定但被截断时在行上标 `cutShort`。页面在这类行尾部显示「· 到工具上限，结论可能不全」。
  测试：`test/agent.mjs` 用假 LLM 造三种情况（跑到轮数上限、工具调用被预算拒绝、正常作答），断言
  `finished`/`exhausted`/`turns`；反向验证去掉 `exhausted='turns'` 那行立刻红。回放层在
  `test/browser/fixtures.mjs` 给一行加 `cutShort`，`check.mjs` 断言页面出现该提示。
  另外发现回放服务的 `SCAN_STICKY` 是全局的：`?scanning=1` 之后的每个 dump 都被当成「正在扫描」，
  后面所有断言都在看错误的页面状态。加了 `?scanning=0` 供检查脚本复位。

- **52 · 分不清哪些对话在跑，也照样出候选**。`lib/scan.js` 把「取正在运行的会话」
  包在 `try { … } catch { /* best effort */ }` 里：`sessions` 服务缺失、`list()` 抛错、
  甚至返回的不是数组，`liveIds` 都是空集，于是**正在运行的对话写过的文件失去活体保护**，
  只要够七天就会进「无脑删」。这与 `planDeep` 的 fail-closed 不是一套标准。
  修法：抽出 `liveSessionIds(ctx)` 并 `await`，服务缺失或列不出来就抛 503
  （「…so whether a conversation is still running cannot be told」），扫不动就不出报告；
  同时 `idOf` 接受裸字符串、接受 Set/Promise 等可迭代返回（原来 `['session-a']` 这种
  返回会被静默丢成空集，同样是 fail-open）。
  测试：`test/scan.mjs` 新增 5 条（缺服务 503、list 抛错 503、字符串/id/header 三种形状、
  async list 被 await），反向验证把 `catch` 改回「吞掉」即红。
  顺带发现**文案契约测试本身有盲区**：`test/messages.mjs` 只抓 `throw new Error('…')`，
  而带状态码的错误写成 `throw Object.assign(new Error('…'), { status })`——恰好是用户最容易
  撞见的那类 503/400。改成抓任意 `new Error('…')` 后从 48 条涨到 56 条，并补上 `route not found:`。

- **53 · 扫描失败，只有「扫描结果」那一页知道**。错误卡片写在 `ReportPanel` 里，而面板只在
  `tab === 'report'` 时挂载；用户在「深度清理」或「回收站」页时，头部三张统计卡写的是
  「等待扫描」，除此以外什么都没有——一次已经失败的扫描，看起来像一次还没开始的扫描。
  修法：页面级 `scanFailed`（`status === 'error'`）时统计卡副文案改「扫描失败」，并在
  `tab !== 'report'` 时于页签下方渲染同一张错误卡（含「重试扫描」），文案标明「没有文件被移动」；
  报告页保留原有的详细卡片，避免重复。
  测试：回放检查新增一台 `FAIL=report` 的服务，用 `?mode=tab&tab=deep` 取 DOM，断言出现
  「扫描失败」「重试扫描」且不再出现「等待扫描」。反向验证：还原成只在报告页渲染 → 三条断言全红。

- **54 · 日志读到一半失败，被当成「这段对话是空的」**。`lib/deep.js` 的 `readAll` 把
  `handle.read` 的异常 `catch` 成 `{ events, truncated: events.length > 0 }`：如果**第一页**
  就读不出来，`events` 为空、`truncated` 为 false，`describeSession` 接着 `if (!events.length) return null`——
  计划里这段对话直接消失，既不进 `unreadable`，也不进候选，用户只会觉得「它没东西可清」。
  修法：失败时返回 `failed: true`；`describeSession` 在 `failed && events.length === 0` 时抛
  `SWEEPER_UNREADABLE`，由 `planDeep` 计入 `unreadable`，页面显示「N 段日志读不出来」；
  读到一部分后失败仍按 `truncated` 处理（摘要会说明只覆盖了前面）。
  测试：`test/deep.mjs` 新增三条（首屏失败 → `SWEEPER_UNREADABLE`、`readAll` 标记 `failed`、
  读满一页后失败 → `truncated`）；改前三条全红。

- **55 · 超过 24 段闲置对话时，第 25 段起直接消失**。`lib/deep.js` 的 `planDeep` 在循环里
  `if (sessions.length >= limit) break`：上限内先到的先留，且是在**排序之前**截断，
  页面显示「16 段」时无从判断这是全部还是被截过的前 16 段。修法：先收集、按候选数/隐藏数/
  闲置天数排序，再 `slice(0, limit)`，返回值加 `more`，`planView` 透出，页面写「另有 N 段
  没有列出」，空状态也说明每轮有上限、下轮「重新估算」会轮到它们。
  测试：`test/deep.mjs` 用 26 段假会话（3 段有候选、23 段只有工作目录）断言 `24 + more 2`、
  候选多的排前面、`totalEstTokens` 只算保留下来的行；把 `more` 改回 0 立刻变红。

- **56 · 读不到的路径被当成「不存在」**。`lib/deep.js` 的 `candidatesOf` 里 `statSync` 失败一律
  `return`：文件被删掉（ENOENT）确实该忽略，但权限/占用（EACCES/EPERM）的路径**还在盘上**，
  这一趟判断不了它，页面却只给一个更短的清单，用户无从知道「有东西没被看」。
  修法：`stat` 可注入；第二次 stat 仍失败且代码是 `EACCES`/`EPERM` 时计入 `denied`，
  挂在返回数组上（非枚举），`planDeep` 汇总 `deniedFiles` 并给每行 `denied`，`planView` 透出，
  页面写「另有 N 个路径读不到，没有检查」。
  测试：`test/deep.mjs` 用注入 stat（EACCES/ENOENT 各一条）断言 `denied === 1` 且只剩可读的那条；
  回放 fixtures 给 `session-1e39c0aa` 加 `denied: 1`、`/deep/plan` 加 `deniedFiles: 3`，
  `check.mjs` 断言出现「另有 1 个路径读不到，没有检查」。

- **57 · 工具遍历被上限截断，却说「没找到」**。`lib/fs-tools.js` 的 `find_files` 有 `MAX_WALK = 400`
  的遍历预算，超过就悄悄 `return`：模型拿到的是「no file matched」或一份普通清单，
  它没有理由再往下找——于是「这棵树里没有大文件」成了一个凭空的结论。
  修法：走到上限时置 `capped`，输出末尾追加「walked only the first 400 entries (cap);
  narrow the path or lower depth to see the rest」，零命中时改说「capped before any match」。
  测试：`test/agent.mjs` 造 500 个文件、`depth: 1`、`minBytes: 1 MB` 断言出现该句；
  去掉提示即变红。

- **58 · 列表少了几行，却不说少了什么**。`lib/fs-tools.js` 的 `list_dir` 对每个条目
  `try { lstatSync } catch { continue }`，遇到符号链接也直接 `continue`：一个满是链接的目录
  会显示成空的，一个读不到的文件会显示成不存在。模型据此得出的「这目录里没有东西」是错的。
  修法：两个工具都数 `links` 与 `unreadable`，输出末尾写「… N 个链接未跟随」「… N 个条目读不出来」；
  `makeFsTools` 接受可注入的 `lstat`，让测试能在「所有文件都可读」的机器上触发失败分支。
  测试：`test/agent.mjs` 建 junction 断言两条提示都存在，再用抛 `EACCES` 的 `lstat` 断言
  「1 个条目读不出来」；把两条提示去掉立刻 4 条变红。

- **59 · 读不出来的日志，没有影响「无脑删」档**。`lib/scan.js` 已经把打不开的会话记进 `unreadable`，
  页面也写着「已整体跳过（fail-closed）」——但 `tier` 照旧计算：一段日志读不出来，它可能用过任何文件，
  这些文件仍然可以直接一键清理。文案承诺的 fail-closed 与行为不一致，方向也正好相反。
  修法：新增 `guardUnreadable(items, unreadableCount)`，只要 `unreadable.length > 0` 就把所有 `safe`
  降为 `unsure`，理由写「有 N 段会话日志读不出来，无法确认它们有没有用过这个文件」，`stats.demoted`
  记数量，页面在提示里写明降级了多少条。
  测试：`test/scan.mjs` 断言「全都读得到时不变」「有洞时 safe 降级且带原因」「unsure 原样不动」；
  把 `it.tier = 'unsure'` 去掉立刻变红。

- **60 · 读不进去的目录被说成「条目」**。`lib/fs-tools.js` 的 `find_files` 在 `readdirSync` 失败时
  `unreadable += 1`，输出统一写「N 个条目读不出来」：模型会去核对一个并不存在的文件路径，
  而真正没打开的是一个目录。修法：分开计数 `unreadableDirs`，输出「N 个目录读不出来」；
  `makeFsTools` 再接受可注入的 `readdir`，让这条分支在测试里可触发。
  测试：`test/agent.mjs` 注入对 `locked/` 抛 `EACCES` 的 `readdir`，断言出现「1 个目录读不出来」
  且不出现「条目读不出来」；把措辞改回 entry 立刻变红。

## 61. `find_files` 吃光预算却没说是缓存目录干的

`lib/fs-tools.js` 的 `SKIP` 只挡了 `node_modules` 等少数目录，`.pnpm-store`/`.gradle`/`.m2`/`.cargo`/`.turbo`
这些包管理器缓存照样被遍历；400 条预算常常在第 3 层就耗尽，模型看到的是「没有匹配」或一份被截断的清单，
而它并不知道自己是在缓存里打转。

修法：`SKIP` 扩到 21 项，walk 里单独计数 `skippedDirs`，结果末尾写「N 个缓存或构建目录没有搜」，与
`links` / `unreadableDirs` / `entries` 三条提示并列。

测试：`test/agent.mjs` 在临时目录造 `node_modules/dep.bin` 与 `.gradle/cache.bin`，断言两者不出现在结果里、
且出现「2 个缓存或构建目录没有搜」；把 `'.gradle'` 从 `SKIP` 删掉立刻变红。

## 62. 清理大目录是 O(n²) 的写放大

`quarantine` 每搬一个文件就 `writeManifest` 一次（整份 JSON 落盘 + rename），注释说这是为了崩溃不丢映射。
400 个文件实测 2.36 s；1,200 个 8.4 s；按此推算 5,000 个（`MAX_BATCH`）要写约 3 GB、耗时两分钟以上。

修法：搬一个文件只 `appendFile` 一行到 `journal.jsonl`（O(1)），批次结束再写一次完整
`manifest.json` 并删掉 journal；`listBatches` / `restore` 读清单为空时回落到 journal，
所以「崩在折叠之前」的批次仍然可见、可恢复。

实测（同一台机器、1,200 个 256 B 文件）：改前 8,417 ms，改后 3,882 ms；400 个 2,358 → 1,372 ms。

测试：`test/trash.mjs` 断言完成后的批次没有 journal、清单条目齐全；手工造一个「清单为空 + journal 有一条」
的批次，断言 `listBatches` 数得到它、`restore` 能还原字节。去掉 `entriesOf` 的 journal 回落，两条立刻变红。

## 63. 清单外文件被截断到 160 个，却当成全部

`collectHints` 走到 `HINT_LIMIT = 160` 就 `break`，`roots` 也只取前 40 个；返回的数组与「刚好 160 个」
完全同形。页面据此写「清单外文件共 160 个」，提示词也说「B 段是清单外文件」——用户和模型都以为磁盘上就这些。

修法：`collectHints` 在命中上限（或 `roots > 40`）时给返回数组挂一个不可枚举的 `truncated: true`；
`scan` 透出 `hintsTruncated`；`review` 在 B 段标题后追加「清单外文件很多，这里只列了前 N 个；磁盘上还有更多
没有列出来」，并在响应里带 `hintsCapped`；页面写「清单外文件至少 N 个……只提交了前 M 个；磁盘上还有更多没有列出来」。

测试：`test/scan.mjs` 造 165 个 40 天前的文件断言 `length === 160 && truncated === true`，另一个目录断言
`truncated !== true`；`test/review.mjs` 断言 `hintsCapped` 与提示词里的「还有更多没有列出来」；回放检查断言页面
出现「磁盘上还有更多没有列出来」。把 `truncated` 的赋值删掉，前两条立刻变红。

## 64. 回收站清单损坏时，每次刷新都递归数整棵树

`countFiles` 对损坏批次做无限递归统计，而 `/trash` 每次轮询都会调用它。一个装了 3 万个文件的损坏批次，
会让回收站页每次刷新都走一遍磁盘；用户看到的是页面卡顿，而不是「批次很大」。

修法：`countFiles(dir, cap = 2000)` 改成有预算的迭代遍历，数到上限即返回 `{ count, capped: true }`；
`listBatches` 透出 `countCapped`，页面写「至少 2,000 个文件」；`purge` 仍用同一函数（只要数字，不要精确）。

测试：`test/trash.mjs` 造 6 个文件，`countFiles(dir, 4)` 得 `{count:4, capped:true}`、`countFiles(dir,10)` 得
`{count:6, capped:false}`；回放检查断言页面出现「至少 2,000 个文件」。删掉上限判断，第一条立刻变红。

## 65. 提示词说了「清单不完整」，页面却永远显示「共 N 个」

上一轮给 `review()` 加了 `hintsCapped`，客户端据此显示「清单外文件至少 N 个……磁盘上还有更多没有列出来」。
但 `/review` 路由是手工拼响应对象的白名单，`hintsCapped` 没被加进去——真实运行时页面拿到 `undefined`，
永远走「共 N 个」那条分支，只有回放夹具里能看见新文案。

修法：响应里补 `hintsCapped: out.hintsCapped === true`。

防线：新增 `test/route-fields.mjs`，从 `lib/client.js` 正则抽出所有 `review.<field>`，再在 `lib/index.js`
的 `/review` 200 响应字面量里逐条查找（接受 `field:` 或简写 `field,` / `field }`）。删掉任何一条会立刻报
`the review response never sends: <field>`；本轮它先红后绿，正是发现这个 bug 的方式。

## 66. 最后一屏（永久删除）把下限写成了总数

`countFiles` 对损坏批次最多数 2,000 个文件并返回 `capped: true`，回收站列表据此写「至少 2,000 个文件」。
但点「彻底删除」后，弹窗用的是 `dialog.count` 裸值：没带 `countCapped`，也没过 `fmtNum`——实际有 40,000 个文件时，
永久删除前的最后一屏写着「2000 个文件」。

修法：`onPurge` 传 `countCapped`；弹窗描述改 `(capped ? '至少 ' : '') + fmtNum(count) + ' 个文件 · ' + fmtBytes(bytes)`，
和列表同一口径。SSR 用例 `purgeDamaged`（回收站列表留空，只渲染弹窗）断言「至少 2,000 个文件」「清单读不出来」，
去掉前缀立刻 `missing text: /至少 2,000 个文件/`。

## 67. 损坏批次的体积只算第一层，出现「200 个文件 · 0 B」

`listBatches` 的损坏分支里，`count` 走递归的 `countFiles`，`bytes` 却是 `readdir(dir).filter(isFile)` 后逐个 `stat` 相加。
批次里只要有子目录，体积就只剩第一层的普通文件——典型情况是 0 B，而列表与删除弹窗都把它当成真实体积展示。

修法：`countFiles` 在计数同一遍遍历里累加 `st.size`，返回 `{ count, bytes, capped }`；损坏分支直接用这三个值，
并透出 `bytesCapped`。客户端 `batchSize(b)` 统一渲染：计数或体积到上限时都写「至少」。

防线：`test/trash.mjs` 造一个「顶层 500 B + 子目录 1000 B + 撕裂清单」的批次，断言 `bytes === 1500`；
把 `bytes += st.size` 改回 0 立刻变红。SSR 用例 `purgeDamaged` 同时断言弹窗里「至少 2,000 个文件」「至少 500 KB」。

## 68. 深度分析：报告过期后，「重试分析」永远按不动

`/deep/start` 用 `report.token` 绑定「这份列表」。另一个标签页重扫、或者页面自己刷新过报告之后，
这个 token 就作废，服务端回 409 `{stale:true}`。`startDeep` 的 catch 只是 `setDeepErr(humanError(err))`：
错误卡上的「重试分析」按钮把**同一个旧 token** 再发一次，于是永远 409——用户看到的是「列表过期，扫描再来一次」，
但页面上没有任何操作能让它再扫一次，只能整页刷新。

修法：`startDeep` 捕获 `409 + stale` 时改为 `setToast('这份列表在别处刷新过了，正在重新扫描…')` + `load(true)` + `loadDeepPlan(true)`，
重扫会换新 token，用户再点一次「开始分析」就能过。

防线：回放服务对 `/report` 与 `/deep/start` 计数（`/__log`），`?startStale=1` 让第一次 `/deep/start` 返回 409；
`check.mjs` 先读计数、跑一遍 `mode=deepStale`、再读计数，断言「只尝试了一次 start」且「report 至少多了两次」。
把这段分支改成 `if (false)` 立刻变红。

## 69. 模型复核读到一半，列表在别处被刷新——「让模型复核」永远失败

`/review` 也和 `/deep/start` 一样用 `report.token` 绑定列表。另一个标签页重扫、或页面自己刷新过之后，
服务端回 `409 {stale:true}`「报告在模型读的时候变了，什么都没动」。`runReview` 的 catch 只写了错误卡，
卡片上的「让模型复核」按钮于是把同一个旧 token 再发一次，永远 409——用户花掉的模型调用也白花了。

修法：与第 67 条同一处理——捕获 `409 + stale` 时提示「模型读完时这份列表已在别处刷新过（结果已作废，没有动文件），正在重新扫描…」
并 `load(true)`，让页面先拿到新 token。

防线：回放服务记住文档请求上的 `?reviewStale=1` 并让第一次 `/review` 回 409，同时把 `/review` 计入 `/__log`；
`check.mjs` 比较前后计数，要求「复核只尝试一次」且「报告至少多扫两次」。把这段分支改成 `if (false)` 立刻红。

## 70. 「没有文件被移动」后面跟着一句英文

清理时如果条目已经在别处被处理掉，服务端回的 refusal 是 `not in the current report` /
`not in the current deep results` / `not in the current model proposals`。这些字符串写成三元表达式
（`reason: deepPick ? '…' : '…'`），而 `test/messages.mjs` 只匹配 `reason: '…'` 的字面量形式，
于是它们从未被要求翻译——toast 变成「没有文件被移动，1 项已经不在原位（not in the current report）」。

修法：给 `REASONS` 补四条中文映射；`test/messages.mjs` 的 reason 扫描改为「取该行第一个 `reason:` 之后的所有字面量」，
既覆盖三元表达式，又不会把同一行左边的路径占位符 `(missing id)` 当成消息。删掉任一条映射即红。

## 71. 模型把输出预算花在思考上，复核只报「空回答」

真机自测里 `/review` 回 502：`finish.reason.kind = max-tokens`、1275 个 reasoning-delta、`text-delta` 为 0。
`parseVerdict` 于是抛 `model returned an empty answer`——用户看到「模型复核失败」，但真正发生的是模型没来得及输出，
而不是插件坏了；而且没有任何重试。

修法：`review()` 在「输出为空且 finish 是 max-tokens」时重试一次，`maxTokens` 从 4000 提到 8000；
两次都空则回 `the model used its whole output budget on reasoning and never answered; lower the reasoning effort or try again`，
页面显示「模型把输出预算全花在思考上了，没来得及给结论；把推理等级调低一点，或再试一次」。

防线：`test/review.mjs` 用假 LLM 覆盖两条（第一次只思考不给文本 → 第二次成功；两次都空 → 错误里带 output budget），
把重试数组改成 `[MAX_TOKENS]` 即红。

## 72. 同一个磁盘扫两遍，也会让另一个标签页的列表作废

`publish()` 只要拿到新的 report 对象就换 token。另一个标签页点「重新扫描」、即使磁盘上一个字都没变，
也会让这边的每次点击都撞 `409 {stale:true}` 然后被迫重扫。

修法：`lib/same.js` 的 `sameReport(a, b)` 比较两份报告的形状（key/size/tier/kind/failed 多重集，
再加 unreadable 数量与 truncated 标志）；`publish()` 在相同时保留 token、模型提议与深度结果，只更新 `publishedAt`。

防线：`test/same.mjs` 八条断言（顺序无关、长大了的、降级的、新增、消失、多一段坏日志、截断、缺报告）；
真机自测新增 `token-stable` 步骤，两次强制刷新后 `same: true`。


## 73. 自动重试多花的那一次调用，页面上看不见

`lib/review.js` 在「模型把预算花在思考上」时会用更大的 `maxTokens` 再试一次（bug 71 的修法）。重试成功后，页面只显示「耗时 48s」，用户不知道这次复核花了两倍的钱；失败了才报错，成功了反而没有任何痕迹。

**修法**：`review()` 返回 `attempts`；`/review` 的 200 响应透出；客户端在「模型」那张卡的副文案后追加 `· 重试了 1 次（多花一次调用）`。

**验证**：`test/review.mjs` 断言重试场景 `out.attempts === 2`；`test/route-fields.mjs` 从 `lib/client.js` 抽出 `review.attempts` 并核对响应确实带该字段（删掉路由里那一行立刻 `FAIL - the review response never sends: attempts`）；回放 `?mode=review` 的夹具 `attempts: 2`，断言页面出现「重试了 1 次（多花一次调用）」。

## 74. 深度清理判「无脑删」时，只看这个会话有没有用过

`vetDeepResult` 决定 `tier` 的依据只有三样：模型把它放进 sweep、路径像临时产物、不超过 5MB。它没有查**别的会话**是否还在用这个文件——A 对话上周生成的 `probe.mjs`，B 对话每天都拿来跑，只要 A 自己没再用，就会进「一键清理」。

**修法**：扫描时把「每个被真正用过的产物 + 次数 + 最近一次使用距今几天」收进 `useLedger()`，作为 `report.uses` 留在服务端；`deepVet` 把它传给 `vetDeepResult`，命中且 `uses > 0` 的条目强制降到「需要你判断」，理由写「另一个会话在 N 天前还用过它（共 M 次）」。`publish()` 把这个账本从页面响应里剥掉（`const { uses, ...view } = report`），不给每次轮询增加几百条内部数据。

**验证**：`test/scan.mjs` 断言账本记录次数与天数、未用文件不入账；`test/deep.mjs` 用 `globalUses` 断言 safe 被降级并带那句理由，把 `if (safe && elsewhere...)` 改成 `if (false)` 立刻两条红；`test/route-fields.mjs` 保证客户端读的字段都在响应里。

## 75. 日志读不出来时，规则扫描会降级，深度清理不会

bug 59 给规则扫描加了 `guardUnreadable`：只要本轮有会话日志打不开，所有「无脑删」降到「需要你判断」。但深度清理的 `vetDeepResult` 完全没接这个信号——一段读不出来的日志可能用过任何文件，深度清理却照样把它们放进「一键清理」。

**修法**：`deepVet` 把 `report.unreadable.length` 传给 `vetDeepResult`；命中时 safe 降级并写「有 N 段会话日志读不出来，无法确认它们有没有用过这个文件」。

**验证**：`test/deep.mjs` 断言 `unreadable: 2` 时 safe→unsure 且带这句理由；把 `if (safe && blind > 0)` 改成 `if (false)` 立刻两条红，恢复即绿。

## 76. 开跑前写的 token 预估，跑完还是那个数

深度清理面板在开始前写「预计约 1,082 tokens」。这个数字由摘要字符估算而来，只覆盖**一次**模型调用；v1.4 之后每段对话会走工具循环，一段可能调用四到六次，真实花费是预估的好几倍。跑完页面却仍显示「本次约 1,082 tokens」，看起来像账单。

**修法**：`lib/agent.js` 把每次模型调用返回的 `usage` 累加进 `summary.usage`；`auditWithTools` 透传；`lib/deep.js` 的单提示词回落也收集 `usage`；`runDeep` 写进行、`deepView.totals.tokens` 求和；页面在有真实用量时改显示「实际约 10,200 tokens（输入 9,000 / 输出 1,200）」，开跑前那句话改成「预计至少约 …（只按摘要字符估算；模型用工具多看几轮会更多，跑完显示实际用量）」。

**验证**：`test/agent.mjs` 的假 LLM 每次调用都发一个 `usage` 块，断言单次与多次累加（把 `addUsage` 去掉两条立刻红）；`test/browser/check.mjs` 在「分析完成」的页面上断言那句实际用量（把 `actualTokens` 改成 0 立刻红）；回放夹具与 SSR 种子都带上 `tokens`。


## 77. 模型复核的 token 说明至今仍是估算

上一轮（bug 76）让深度清理显示真实用量，但「模型复核」页签的说明还是「会花几千 token / 10–40 秒」，结果卡片也只有耗时。复核重试一次时会花两倍调用，用户无从判断。

**修法**：`lib/review.js` 的流式循环收集 `usage`，并把它累加在**所有尝试**上（`usageTotal`），而不是最后一次覆盖；`/review` 响应加 `usage`；结果卡片的「模型」一格在耗时后面追加「实际约 10,700 tokens（输入 8,000 / 输出 2,700）」。

**验证**：`test/review.mjs` 断言单次 4,000/120、重试两次累加 8,000/120（把 `usageTotal` 那三行去掉立刻红）；`test/browser/check.mjs` 在回放页断言那句实际用量（把 `reviewUsage` 置 0 立刻红）；`test/route-fields.mjs` 自动要求 `review.usage` 出现在响应里。
## 78. 扫描横幅把遍数写死成「N/2」

一条扫描最多会跑三遍：扫描进行中如果在别处删了或恢复了文件，`run()` 发现 epoch 变了就再扫一遍。横幅却写「第 N/2 遍」，第三遍会显示「第 3/2 遍」——分母来自早先只有两遍的实现，比真实上限还小。

**修法**：`lib/client.js` 增加 `passLabel(pass)`，输出「第 N 遍」，N > 1 时附「盘上有变动，重新扫一遍」；回放服务的 `?pass=N` 必须在静态分支之前读（页面自己的 `/status` 不带 query）。

**验证**：`check.mjs` 断言「第 2 遍（…）」存在、全页不出现「/2 遍」，并单独 dump 第三遍；把 `passLabel` 改回带 `/2` 后三条 FAIL，恢复后全绿。SSR 增加 `scanningThirdPass` 种子。
## 79. 「下一轮会轮到它们」是一句空头承诺

深度清理的计划按「候选数 → 隐藏数 → 闲置天数」排序，然后切前 24 段。排序是确定的，所以每次点「重新估算」列出的还是同样 24 段——被截掉的对话永远轮不到，页面却写着「下一轮会轮到它们」。用户没有任何办法去分析排在后面的对话。

**修法**：`planDeep` 接受 `offset`，返回 `{ sessions, before, total, more }`；`/deep/plan?offset=N` 只在 offset 为 0 时用缓存；`/deep/start` 接受 `offset`，分析的就是页面上这一批；客户端在列表头部给「看下一批 / 回到最前面」，并在计数里写「另有 N 段没有列出 · 从第 N+1 段开始」。

**验证**：`test/deep.mjs` 造 26 段对话，断言首页 24 + `more 2`、第二页 `before 24` 且 2 段、越界 offset 返回空页而不是报错；把 `slice(offset, offset+limit)` 改回 `slice(0, limit)` 后四条断言全红。SSR 增加 `deepMore` 种子（before 24 / more 5），断言「看下一批」「回到最前面」都能渲染。
## 80. 模型一参与，「无脑删」就永远空着

v1.4 改成工具循环后，模型按**路径**回答，而不是按清单编号。`vetDeepResult` 只查 `i1..iN` 表，查不到就当成「模型自己挖出来的文件」，标 `discovered: true`；而「可一键清理」的条件里有 `discovered !== true`。于是同一条 `.scratch` 脚本，模型点名它就一定落到「需要你判断」——页面上「无脑删」永远是 0 项，一键清理形同虚设。

**修法**：额外的 `byPath` 表（`key → 候选`）。模型回答的路径归一化后若命中清单，就沿用那条候选（保留扫描器判定的 `kind`/`size`/`discovered`），只有真正清单外的路径才新建 `discovered` 条目。

**验证**：`test/deep.mjs` 造一个 `.scratch/listed.mjs` 候选，`parsed.sweep` 用它的绝对路径回答，断言 `tier === "safe" && discovered === false`；同一批里清单外的 `fresh.mjs` 仍必须 `tier === "unsure" && discovered === true`。把 `byPath.get` 短路掉，第一条立刻红。
## 81. 分析完第二页，第一页被顶掉了

`/deep/plan` 只缓存第一页（offset 0），但 `/deep/start` 在 `offset > 0` 时也无条件写 `deepPlan = plan`。于是分析完第 25–48 段，切回页签（不带 `?refresh` 的 `/deep/plan` 命中缓存）看到的是第 25 段起的行，表头还写着「待分析对话」——分页按钮的「从第 25 段开始」和表头对不上，用户会以为第一批已经没了。

**修法**：`/deep/start` 只在 `startOffset === 0` 时写缓存。结构守卫（`test/bookkeeping.mjs`）要求 `lib/index.js` 里恰好两处写 `deepPlan = plan`，且分别受 `offset === 0` 与 `startOffset === 0` 保护。

**验证**：宿主自测 `planCache` —— 先 `GET /deep/plan?refresh=1`，再 `POST /deep/start {offset:24, only:[不存在的会话]}`（`only` 过滤为空，不发模型调用），再 `GET /deep/plan` 走缓存，断言 `before === 0`。把守卫去掉，第一步断言 `afterBefore === 24`。
## 82. 翻过最后一页，页面说「没有需要深度分析的对话」

分页的空状态只有一种文案。当 `offset` 越过分页末尾时 `sessions` 为空，`before > 0`，但页面显示的是「没有需要深度分析的对话」——正看着的 24 段候选像是凭空消失了；而「回到最前面」按钮画在 `rows.length` 分支里，空页时根本不存在。

**修法**：空状态区分两种：`before > 0` 时标题改成「这一页后面没有更多对话了」，说明前面已有多少段，`Empty` 组件新增 `action` 槽放「回到最前面」（`onPlan(true, 0)`）。

**验证**：SSR 种子 `deepEmptyPage`（`sessions: []`、`before: 24`、`total: 31`）断言两句文案与按钮都在；把标题改回固定字符串即 `FAIL deepEmptyPage`。
## 83. 一小时前打开的计划，被当成现在的计划去跑

`/deep/start` 在 `offset = 0` 且没要求刷新时直接用 `deepPlan`，既不看 `deepPlanAt` 的年龄，也不看 `noteDiskChanged()` 的作废——页签开着一小时后点「开始分析」，跑的是当时的排序与预估；在别的标签页清理过之后，这一批行也已经不在了。

**修法**：`const planFresh = !!deepPlan && deepPlanAt > 0 && Date.now() - deepPlanAt < cacheMs`；不新鲜或显式 `refresh` 时重新 `planDeep`，响应带 `replanned` 与 `plannedAt` 便于观察。

**验证**：`test/bookkeeping.mjs` 要求 `lib/index.js` 的启动路径里有这一行（删掉即 `starting a pass re-plans once the cached plan is stale or invalidated`）；宿主自测 `planAge` 步骤先建计划、再 `__sweeperNoteChanged()`、再以空筛选启动，断言 `replanned: true`。
## 84. 彻底删除之后，候选还在页面上

`/purge` 只删回收站目录并回一个计数：没有 `noteDiskChanged()`，也没有把被删路径从深度结果、模型提议、报告里摘掉。于是批次已不可恢复，深度页签仍列着那些行，点「清理」只会得到一串 `refused`（the file is gone）。

**修法**：`trash.purge()` 从清单里带回 `paths`；路由在成功删除后调用 `noteDiskChanged()`、`forgetRestored(deep, deepJob, paths)` 与 `forgetRestored(state.extra, null, paths)`，并按 `normKey` 从报告里 `dropKeys`；客户端删完若还有深度结果就重新取一次 `/deep/status`。

**验证**：`test/trash.mjs` 断言 `purge` 返回的 `paths` 含被删文件；`test/bookkeeping.mjs` 要求 `/purge` 路由体内出现 `noteDiskChanged()`（删掉即 `a purge invalidates the report and the deep plan` 报红）。
## 85. 在一个页签清理，另一个页签还在列同一文件

`/delete` 只从发起它的那一份清单里摘 key，`forgetRestored()` 只在 `/restore` 与 `/purge` 里调。从扫描页清掉的文件，深度页签与模型提议仍列着，点下去只会得到 `refused`（the file is gone）。

**修法**：`lib/index.js` 新增 `forgetPaths(paths)`（按路径同时清 deep 行、`state.extra` 与报告 key），`/delete` 与 `/review` 的两处自动清理都改用它。

**验证**：`test/bookkeeping.mjs` 要求 `/delete` 路由体内出现 `forgetPaths(`，且 `/review` 路由体内至少两次。删掉前两处 → `2 check(s) failed`，恢复即绿。
## 86. 重开设置页，深度结果消失了

深度结果只存在客户端 state 里：关掉设置页（或刷新窗口）再打开，面板回到「还没有分析」，而宿主其实还留着那一整轮（`/deep/status` 有 job）。更糟的是，任何一次让报告变化的重新扫描（另一个页签清理、新文件出现）都会在 `publish()` 里把 `deepJob`/`deep` 清空——模型已经给出的结论被静默丢掉，页面上的行此后一点就只剩 `refused`。

**修法**：`publish()` 只作废「计划」（`deepPlan`/`deepPlanAt`，它的计数来自 plan 时的 stat），不再清空模型结论；行在被执行时仍会按磁盘重新校验。客户端在挂载时读一次 `/deep/status`，宿主还有 job 就接着显示。

**验证**：`test/bookkeeping.mjs` 要求 `publish()` 内没有 `deepJob = null`；回放页新增 `?keepJob=1`（宿主仍持有完成的一轮），断言重开后页面出现「本次分析」与对话标题；宿主自测新增 `deep-survives-rescan`：跑完一轮后强制重扫，`/deep/status` 仍返回同一个 job（实测 `kept: true, rows: 1`）。

## 87. 没分析完的对话，被一句「没有建议删除任何文件」盖过去了

深度分析里某段对话的模型调用失败（配额、超时、工具轮次用尽），或用户中途点了「停止」让后面的对话停在排队中，这些行都没有结论。可只要这一轮下来 `sweep` 与 `optional` 都是空的，页面就统一显示「模型看完了 N 段对话，没有建议删除任何文件」——其中 `N` 只统计成功的行，失败与排队的对话被这句话一起划进了「看过了」。

**修法**：`lib/client.js` 新增 `emptySummary(job)`，按 `totals.sessions / done / failed` 分开表述：全部走完才是「看完了 N 段，没有建议删除」；有失败就说「N 段没能分析」，有没轮到的就说「N 段没轮到分析」，并提示这些对话没有结论、可以重试。

**验证**：SSR 新增 `deepPartial` 种子（3 段：2 段成功、1 段失败、`sweep/optional` 皆空），断言出现「1 段没能分析」且**不出现**「没有建议删除任何文件」（用 `^(?![\s\S]*…)` 做否定断言）。把 `emptySummary` 换回旧文案 → `FAIL deepPartial`、`PROBLEMS: 1`；换回即 `ALL STATES OK`。

## 88. 深度结果不说「什么时候跑完的」，用时还会一直涨

`deepView` 里的 `ms` 是 `Date.now() - job.startedAt`：任务结束后每次轮询都重算一遍，于是“用时”永远不会停，页面也拿不到“分析于几点”。用户隔了半天回到设置页，看到的是上一次的结论，却无法判断它是不是几分钟前刚跑的。

现在任务结束时记一次 `job.finishedAt`（正常结束与失败两条路径都记），`ms` 改为 `finishedAt - startedAt`；页面在结果上方写「分析于 18:05，用时 49.3 s；之后再扫描不会自动重跑，需要重新分析」。

- 结构断言（`test/bookkeeping.mjs`）：两条结束路径都写入 `finishedAt`，`deepView` 用 `finishedAt` 推 `ms`
- 渲染断言（`test/harness.js` 的 `deepDone`）：页面含 `分析于 HH:MM` 与 `用时 1.0 s`
- 反向验证：删掉结束处那行 `job.finishedAt = ...` → 结构断言变红
- 真机（宿主自测 `selftest.json`）：`{"state":"done","finishedAt":1796724383806,"ms":49270, ...}`，即 49.3 秒，之后两次轮询不变

## 89. 分析之后又扫描过，旧结论仍当作当前结果

深度分析的结论是基于某一次扫描的清单做的。用户跑完分析、改动文件、再点一次「重新扫描」之后，页面仍然把那份结论当作当前状态展示：行在、数字在、选中的键指向的是旧清单里的位置——没有任何地方说明「这份结论是在上一次扫描时算的」。

现在 `deep/start` 在 job 上记下 `baseline`（当次 `report.scannedAt`），`deepView` 同时送出 `baseline` 与当前 `scannedAt`；页面只在两者不同、且任务已结束时，在结果上方加一行提示：

> 这份结论基于 14:02 的扫描；之后在 15:10 重新扫描过，结论里的文件可能已经变了。

- 结构断言（`test/bookkeeping.mjs`）：job 记录 `baseline` 取自报告扫描时间；`deepView` 送出 `baseline` 与 `scannedAt`；提示只在 `scannedAt > baseline` 时出现
- 渲染断言（`test/harness.js`）：`deepDone`（baseline 早于 scannedAt）必须出现该提示；`deepNoRescan`（两者相同）必须不出现
- 反向验证：把条件改成 `false` → `FAIL deepDone`；恢复 → `ALL STATES OK`

## 90. 有一半的渲染断言其实什么都没断言

`test/harness.js` 的用例约定是 `[name, seed, { expect: [...] }]`，但有些用例写成了 `[name, seed, [re, re]]`。运行器只读 `checks.expect`，于是这些用例的 `expect` 是 `undefined`，**一条断言都没跑**，却照样打印 `PASS`——包括「分析于 HH:MM」「用时 1.0 s」这类之前以为覆盖了的文案。

修法：运行器同时接受两种形状

```js
const expect = Array.isArray(checks) ? checks : ((checks && checks.expect) || [])
```

修完后 `deepDone` / `deepNoRescan` 立刻变红（`用时 1.0 s` 与种子里的 22 秒对不上，`分析于` 因为种子没给 `finishedAt` 根本没渲染），说明它们此前确实是空转；按真实种子改正后才变绿。这类「绿灯但没检查」的测试比没有测试更危险，因为它在报告里看上去是合格的。

## 91. 整次分析失败时，页面一个字都不说

`runDeep` 的失败会把原因写进 `job.error`（`lib/index.js:800`），但客户端从来没读过它。于是整个任务在模型层挂掉（401、超时、没配置模型）时，页面只显示「本次分析」和一个空列表——和「跑完了、什么都没找到」长得一模一样；如果连行都没有，则连错误框都不会出现（那个 `error` 是客户端自己的请求错误）。

现在任务级失败渲染为：

> 这次分析没有跑完：模型返回 401…（此时不会有任何文件被移动）　[重新分析]

取消且零结果时也会说明「已停止。这次没有得出任何结论，重新分析会再花一次 token」，不再是一片空白。

- 渲染断言：`deepFailed`（`state:'failed'`、`error:'dsh-sweeper: model call failed: 401 unauthorized'`、`sessions:[]`）必须出现「这次分析没有跑完」「401 unauthorized」「重新分析」；`deepCancelledEmpty`（cancelled、无行、无结果）必须出现「已停止」
- 反向验证：把条件改成 `job && false && …` → `FAIL deepFailed`；恢复 → `ALL STATES OK`

## 92. 复核结论没有记「基于哪次扫描」

`lib/client.js` 原本没有地方能判断「这份复核是对着哪份清单算的」。补上提示后测试始终是红的，顺着查下去发现根因在服务端：`lib/scan.js` 的 report 只有 `generatedAt`，**从来没有 `scannedAt`**；`lib/index.js:228` 读到的 `state.report.scannedAt` 恒为 0，所以「复核基于 14:02 的扫描、之后 15:10 重新扫描过」这类提示在真机上一辈子不会出现。

修法：

- `lib/scan.js` 的 report 增加 `scannedAt: now`（与 `generatedAt` 同值；后者是页面画图用的，前者是给复核/深度做基线的）
- `/review` 的响应也带 `scannedAt`（这次复核针对的那次扫描），客户端直接用它和当前 `report.scannedAt` 比较——不靠客户端在收到响应时自己补，避免复核期间刚好重扫时把旧判定标成新的
- 客户端在两者不等时渲染提示，重扫后旧判定不再被当成现状
- `test/harness.js` 自带一份 `report` 对象（不是 fixtures 的 `REPORT`），原来没有 `scannedAt`，种子算出 `NaN`；补上后 useState 种子才真正生效
- `test/contract.mjs` 增加断言：fixture 的 `REPORT.scannedAt` 必须是正数

验证：`reviewStale` PASS（出现「这份复核基于」「重新扫描过」）、`reviewFresh` PASS（不应出现）；反向把条件改成 `false && …` → `FAIL reviewStale`，恢复 → `ALL STATES OK`。

上一轮（91）的深度基线提示 `job.baseline` 也读同一个字段，之前一直是 0，这次一并修好。

### 93. A pass the host forgot left its rows saying 分析中…

- 现象：插件重载或 DSH 重启后，之前正在跑的深度分析在页面上仍显示「分析中…」「排队中」，进度条没了、行状态却永远不变——看起来还在干活。
- 修法：`lib/client.js` 在 `job.state === 'lost'` 时用 `rowStatus()` 把 `running`/`queued` 统一显示成「已中断」，不再声称仍在分析。
- 验证：`test/harness.js` 的 `deepLost` 种子使用真实 job 行（`running`/`queued`），断言出现「已中断」且不出现「分析中…」「排队中」；把 `dead` 改成 `false` 立刻红。
- 回放：`test/browser/server.mjs` 的 `LOST=1` 改为「第一次 `/deep/status` 返回带运行中行的 job，之后返回 `null`」，复现重载序列；`check.mjs` 在该模式下断言行变「已中断」，原先三项「已完成分析」的断言改为只在非 LOST 模式运行（那三项在 LOST 下必然误报，掩盖真实回归）。

### 94. A finished pass borrowed the next page's counters

- 现象：一次深度分析跑完后点「看下一批」，列表里的行还是上一次的结果，表头却多出「另有 5 段没有列出 · 从第 25 段开始」，读起来像这次分析是从第 25 段开始的。
- 修法：`lib/client.js` 只在没有任务时渲染计划的分页计数（`job ? '' : …`），让行和标题描述同一个对象。
- 验证：`test/harness.js` 新增 `deepDonePaged`（已完成的 job + 第 2 页 plan），断言出现「本次分析」、不出现「从第 25 段开始」「段无临时产物已跳过」；把 `job ? ''` 改成 `false ? ''` 立刻红。

### 95. A failed re-review sat above the previous run's numbers

- 现象：已经成功复核过一次后再点「再复核一次」，这次失败时错误卡只说「此时不会有任何文件被移动」，而下面仍是上一次的判定与「已移入回收站 N 项」。两组信息放在一起，像是这次失败也移动了文件，或者那些统计属于这次尝试。
- 修法：`lib/client.js` 的错误卡在已有上一次结果时改说「这次尝试没有移动任何文件；下面显示的是上一次成功的复核结果。」
- 验证：`test/harness.js` 新增 `reviewErrStale`（`review` + `reviewErr`），断言出现「上一次成功的复核结果」「这次尝试没有移动任何文件」；`reviewErr`（没有旧结果）断言不出现该句；把 `review ?` 改成 `false ?` 立刻 `FAIL reviewErrStale`。

### 96. A cleanup where every file had changed looked like a server bug

- 现象：扫描之后文件被改过（或被别的程序挪走），点「清理」时每个文件都在复核阶段失败：页面弹红色「请重试」，既不说是哪些文件，也不说为什么——而重试永远会得到同样的结果。
- 原因：`lib/trash.js` 的 `quarantine()` 在「一个都没能移动」时 `throw new Error('nothing could be moved: …')`，这个错误没有 `status`，路由按 500 处理；逐文件的原因被丢掉，空批次目录虽然删了，用户也看不到发生了什么。
- 修法：改成正常返回 `{ batch: null, moved: [], movedPaths: [], failed }`，让 `/delete` 把每个文件的原因交给页面（「没有文件被移动」+ 原因），空批次目录仍然不留下。
- 验证：`test/trash.mjs` 用一个记录尺寸与实际不符的文件调 `quarantine`，断言 `batch === null`、`failed[0].reason` 含 `changed size`、文件仍在原处、没有多出空批次；把返回值改回 `throw` 立刻抛错。

### 97. Restoring a batch with no record deleted its files

- 现象：回收站里可能出现「清单是空的、但里面有文件」的批次（崩溃发生在移动文件之后、写清单记录之前）。点「恢复」时，代码按空清单处理：没有任何文件被“恢复”，随后又把整个批次目录删掉——文件就此消失，页面却显示「恢复 0 个文件」。
- 修法：`lib/trash.js` 的 `restore()` 在清单与 journal 都没有记录、而目录里确实有文件时抛 409「这批文件没有原位置记录，只能彻底删除」；`listBatches()` 对这类批次按实际文件数/字节报告并标 `stranded: true`；`lib/client.js` 对 stranded 批次禁用「恢复」，显示「没有记录 · 只能整批删除」。
- 验证：`test/trash.mjs` 手工造一个 entries 为空的批次 + 一个文件，断言列表 count/bytes 正确、`stranded === true`、`restore()` 抛 409、文件仍在、`purge()` 能删除；把守卫改成 `if (false)` 后 `restore refuses` 立刻红。`test/harness.js` 新增 `trashStranded` 断言页面出现「没有记录」「只能整批删除」。

### 98. "很干净" over conversations it could not read

- 现象：一次扫描里如果有会话日志读不出来（被别的进程占着、文件损坏），这些会话会被整体跳过，原本能一键清理的条目也会降级；但当最终没有条目时，页面仍显示「很干净，没有发现对话垃圾」，并把「扫描了 N 个会话」当成结论——等于对没看过的对话下了结论。
- 修法：`lib/client.js` 的空状态在 `report.unreadable` 非空时改为「没有找到可以清理的东西」，并补一句「有 N 个会话的日志读不出来、已整体跳过：这些对话里有没有残留，这次无法判断」，图标从对勾改为警告。
- 验证：`test/harness.js` 新增 `emptyUnreadable`（items 为空 + `unreadable` 两个），断言不出现「很干净」、出现「2 个会话的日志读不出来」；把标题改回固定文案立刻 `FAIL emptyUnreadable`；原有 `empty` 断言不受影响。

### 99. "N 个路径读不到" with no way to see which

- 现象：深度清理的计划头部会写「N 个路径读不到」，但页面从不说明是哪几个。这些路径仍然在磁盘上、只是这次读不到（EACCES/EPERM），用户既无法判断影响，也无法自己去处理。
- 修法：`lib/deep.js` 的 `candidatesOf()` 把被拒的路径留在非枚举的 `deniedKeys` 上，`planDeep()` 汇总为 `deniedList`（最多 12 条）；`lib/index.js` 的 plan 视图透出 `deniedList`；`lib/client.js` 在计划卡片下直接列出前几个路径，并注明「没有被计入上面的清单」。
- 验证：`test/deep.mjs` 注入一个抛 `EACCES` 的 `stat`，断言 `deniedFiles === 1` 且 `deniedList` 含该路径；去掉 `deniedList` 立刻红。`test/harness.js` 新增 `deepDenied` 断言页面出现「没有权限」与路径文本。

### 100. Model proposals moved files without asking

- 现象：页面上其它批量删除（扫描结果「一键清理」、深度清理）都先弹确认框，唯独「模型建议 · 可选清理」里点「清理选中 N 项」会直接把文件移进回收站。这是页面上最不可预测的输入，却少了一道确认。
- 修法：`lib/client.js` 新增 `askCleanExtra()`，把选中的 key 与合计体积放进 `dialog`（`kind:'extra'`），确认后走原来的 `cleanExtra()`；卡片里的两个按钮都改走这条路径。顺带把跳过原因写进 toast（原来只说「N 个跳过」，现在带上第一条原因）。
- 验证：`test/browser/page.html` 新增 `mode=extra`（打开复核页 → 点「让模型复核」→ 勾两项 → 点「清理选中」），`test/browser/check.mjs` 断言出现「清理模型建议的文件？」；把 `onCleanExtra` 改回 `cleanExtra` 立刻红。回放服务加 `EXTRA=1` 以返回两条模型建议。

### 101. Model suggestions past the 40th could never be cleaned

- 现象：「模型建议 · 可选清理」固定只渲染前 40 条，其余只写一句「只显示前 40 项」。模型一次提议 57 条时，后 17 条在页面上不存在，既看不到也选不中——它们在插件里永远清不掉，除非重新跑一次模型。
- 修法：`lib/client.js` 默认渲染全部建议，超过 40 条时给一个「收起，只看前 40 项 / 显示全部 N 项」的切换；不再有渲染不到的行。
- 验证：`test/harness.js` 新增 `extraMany`（57 条建议），断言第 57 条 `m56.mjs` 出现在页面且出现「收起，只看前 40 项」；把渲染改回 `slice(0, 40)` 立刻红。

### 102. Disk cleanup tab (v1.7)

- 新增 `lib/disk.js`（枚举、分档、模型说明、限流）、`/disk/roots|scan|status|review|cancel|delete` 六个路由、`DiskPanel` 与 `disk` 图标。
- 只读：扫描只做 `readdir`/`lstat`；删除走 `quarantine()`，与其它清理共用同一个回收站与恢复流程。
- 安全：`realpath` 校验、拒绝盘符根/`.dsh`/`~/.agents`/Windows 系统目录、跳过链接、模型最多挪一档、危险档需二次勾选、删除前重验大小与 mtime。
- 验证：`test/disk.mjs` 30 条断言（规则、clamp、解析、遍历上限、链接、保护根）；`test/browser/check.mjs` 4 条浏览器断言（三档并排、每行说明、危险档说明、危险提示语）；`test/harness.js` 有 `diskEmpty/diskScan/diskReviewing/diskDialog` 四个种子；`messages`、`contract`、`route-fields` 全部覆盖新文案与字段。
- 反向：把 `clampTier` 的「最多挪一档」去掉，`test/disk.mjs` 的 clamp 断言立即红；把 `disk.js` 的 `reviewed` 说明去掉，浏览器检查的「每行说明」立刻红。

### 103. Disk rows fell back to English, and so did skipped folders

- 现象（v1.7.0 发布后自查）：磁盘页每一行在模型还没给说明时显示的是规则里的英文原句，例如 `unknown type, ask before removing`；「跳过的目录」一行更直接，`D:\gone: not found`、`C:\Windows: a Windows system folder` 整段英文混在中文页面里。磁盘模块是唯一没进 `test/messages.mjs` 契约的模块，所以这套文案漂移没人拦。
- 修法：`lib/disk.js` 的 `warnings` 改成 `{ path, reason }`，不再在服务端拼字符串；`lib/client.js` 的行内说明与「跳过的目录」统一走 `humanReason()`，并给 15 条磁盘文案补了中文映射（缓存目录、项目依赖、压缩包、旧安装包、大文件、类型不明、整盘根目录、DSH 目录、系统目录、目录不存在等）；`test/messages.mjs` 的扫描文件列表加入 `disk`。
- 验证：把 `unknown type, ask before removing` 的映射删掉，`test/messages.mjs` 立刻报 `unmapped`，浏览器断言 `a file the model has not described falls back to Chinese, not English` 也立刻红；恢复后 83/83 映射、浏览器四条磁盘断言全过。回放页新增一行没被模型说明的 `blob.bin` 与一个不存在的目录 `D:\gone`。

### 104. A fifth folder was dropped without a word

- 现象（v1.7.1 发布后自查）：磁盘页可以点「添加」加任意多个目录，但 `/disk/scan` 写的是 `body.roots.map(String).slice(0, 4)`——第 5 个目录从来没被扫过，页面也不说，结果显示得像全都看过了。它违反的是这个插件最基本的约定：允许的范围内做了什么、没做什么，页面上都要看得见。
- 修法：`lib/disk.js` 导出 `MAX_ROOTS = 4` 与 `splitRoots(roots) → { take, extra }`；`/disk/scan` 不再静默切片，多出来的目录以 `{ path, reason: 'only the first four folders are scanned' }` 进 `warnings`，页面在「跳过的目录」里逐条写明。客户端列表满 4 个时「添加」按钮禁用并提示「一次最多扫描 4 个目录，想加新的先移除一个。」
- 验证：`test/disk.mjs` 新增 `splitRoots` 断言（5 个进 → 4 个扫、1 个报出）；回放页 roots 改为 4 个、warnings 加 `E:\extra`，`test/browser/check.mjs` 两条新断言（上限提示、「E:\extra（一次最多扫描 4 个目录，这个没有扫）」）。反向：把回放页的那条 warning 删掉，第五条断言立刻红；恢复后全过。

### 105. Stopping a disk review claimed batches were lost

- 现象（v1.7.3 发布后自查）：在磁盘页点「停止」，进行中的那批被记成失败，页面随后出现「N 批没有拿到回答，这些条仍按规则分档」，存下来的原因写的是 `model call timed out after 120s`——用户主动停止被说成超时和失败，两句话都不真。
- 根因：`lib/disk.js` 的 `askBatch` 把所有 abort 都当成自己的超时；`reviewRows` 把任何异常都算进 `failed`，从不看 `opts.signal`。
- 修法：`askBatch` 区分「外部要求停止」（`model call cancelled`）与自身 120 秒超时；`reviewRows` 在 signal 已 abort 时直接收工，不计数、不记错误；宿主 abort 时若把流安静结束，这一批也不算已完成（不 `applyNotes`、不触发 `onBatch`），避免把没拿到说明的行标成 reviewed。
- 验证：`test/disk.mjs` 新增三条断言（停止不计失败、停止报 cancelled 而不是 timed out、安静结束的流不产生批也不标记 reviewed）；反向：删掉 `reviewRows` 里两处 guard 各让一条断言变红。Node 14 没有全局 `AbortController`，测试内自带最小 polyfill，宿主里仍是真实实现。

### 106. A folder that filled the list exactly was called truncated

- 现象（v1.7.4 发布后自查）：磁盘扫描的上限是 600 项，但 `scanRoots` 把「列了 600 项」直接当成「还有更多」，于是页面在文件正好 600 个时也说「目录里的文件超过 600 个，这里只列出了前 600 项」。一个都没漏，却说有东西被藏起来了。
- 根因：`truncated: rows.length >= maxEntries` 分不清「填满最后一个名额」和「因为名额用完而留下文件」。
- 修法：遍历改成带标记的外层循环，只有当真的还有没处理的条目（同一目录里剩下的文件，或队列里还有目录）时才置 `truncated`；填满正好最后一项不再算截断。
- 验证：`test/disk.mjs` 新增两条断言——2 个文件、上限 2 → 完整；加到第 3 个、上限 2 → 截断。反向：把返回值改回 `rows.length >= maxEntries`，第一条断言立刻红；恢复后 42 条断言全过。

### 107. A file deleted mid-review came back on the page

- 现象（v1.7.5 发布后自查）：模型还在逐条看的时候，用户可以直接勾选并「移到回收站」——这是允许的，安全档本来就先给用户看。但那一批文件进了回收站之后，只要后面还有一批复核结果落地，`/disk/review` 的 `onBatch` 就把开始时不变的整份快照重新赋给 `state.disk.rows`，页面上已经移走的文件又出现一遍；再选它去删，只能得到「文件已经不在那个位置了」。列表和磁盘对不上，正是这个页签最不该出的错。
- 根因：`reviewRows` 一直往回调里传开始时的 `out` 快照，从不问调用方「这些行还在吗」。
- 修法：`reviewRows` 新增可选 `alive: () => string[]`，每批落地与最终返回都只保留仍然在列表里的 key；`/disk/review` 传 `alive: () => state.disk.rows.map((r) => r.key)`。删除路由本身不变，行被移走就像以前一样从 `state.disk.rows` 里去掉。
- 验证：`test/disk.mjs` 用 31 行造两批，第一批落地后删掉 `k5`，断言第二批不再包含它、最终 `rows.length === 30`；反向：去掉两处过滤，两条断言立刻红（`last` 里又出现 `k0…k30`），恢复后 44 条断言全过。

### 108. The disk tab offered DSH's own session files as cleanup candidates

- 现象（v1.7.6 发布后自查）：磁盘页让你选目录扫描，默认是临时目录和「下载」。但把一个包含 `~/.dsh` 的目录（或直接选 `~/.dsh`）加进来时，`scanRoots` 只按扩展名/大小分档，于是 `sessions/*.jsonl`、附件、插件状态都成了候选——本地模型还会逐条给它们写「可以删」的说明，白花 token；真去勾选，`/disk/delete` 又只回一句英文 `inside DSH state` 拒绝。页面的承诺是「绝不碰对话记忆」，却在候选里把它们列了出来。
- 根因：`lib/trash.js` 的删除前复核会挡住 DSH 数据，但 `lib/disk.js` 的扫描完全不认识 DSH_HOME、`~/.agents` 和插件自己的回收站。
- 修法：`scanRoots` 增加 `stateRoots()` / `insideState()`（`dshHome()`、`~/.agents`、`trashRoot()`）；被选中的根目录在 DSH 数据里就整条跳过并写 `warnings`（`DSH state, never cleaned`）；走到子目录时同样跳过，父目录里其它文件照常列出。客户端 `REASONS` 增加 `/DSH state/i` 的中文映射（顺带覆盖删除复核的 `inside DSH state`）。
- 验证：`test/disk.mjs` 用 `DSH_HOME` 指向临时目录，造 `home/sessions/session.jsonl` 与同级 `loose.tmp`：直接选 `home` → 0 候选且有说明；选上级目录 → 不含 `session.jsonl`、仍含 `loose.tmp`。反向：去掉两处 `insideState` 跳过，第一条立即红（`session.jsonl` 出现在候选里）；恢复后全部通过。

### 109. Folders were shown as "0 B, 0 days old" in the disk tab

- 现象（v1.7.7 发布后自查）：磁盘页会把 `node_modules`、`__pycache__`、缩略图缓存这类**只展示、不可删**的文件夹也列进候选。`lib/disk.js` 造这些行时写的是 `size: 0, mtime: 0`，页面又用 `fmtBytes(it.size || 0)` 和 `it.ageDays + ' 天'` 直接显示，于是 `node_modules` 变成「0 B · 0 天」——看起来像个空文件夹，诱导用户觉得删了也没损失。
- 根因两层：扫描端没有给文件夹真实时间（也没说体积未知）；服务端 `ageDays: r.mtime ? … : null` 之前是 `(r.mtime || now)`，`0` 被当成「现在」，把「未知」洗成了「今天」。
- 修法：文件夹行改为 `size: null` + 真实 `lstat` 的 mtime（不递归求和，扫描仍是一次目录读取）；`lib/index.js` 只有 mtime 为真数才算 `ageDays`；客户端把 `null` 显示成「大小未统计 / 时间未统计」，不再用 0 冒充。
- 验证：`test/disk.mjs` 造 `proj/node_modules/pkg/index.js`，断言文件夹行 `size === null` 且 `mtime > 0`；浏览器回放加一行 `size: null, dir: true` 的 `node_modules` 夹具，断言页面出现「大小未统计」且不再是 `0 B`。反向：把 `size: null` 改回 `0`、客户端改回 `fmtBytes(it.size || 0)`，两条离线断言与那条浏览器断言同时变红；恢复后全绿。

### 110. A file moved across drives came back with today's date

- 现象：`lib/trash.js` 的 `moveFile` 先 `rename`，失败时回退 `copyFile`+`unlink`。Windows 的 `CopyFileW` 会顺带保留 mtime，所以本机看不出来；Linux 的 `copyFile` 只复制内容，跨挂载点（磁盘清理只读挂载、系统盘/数据盘分开）移进回收站的文件**再恢复就变成“今天修改”**。对按时间判断“能不能删”的文件和相册、源码树，这是真损失。
- 修法：复制前 `stat` 源文件，复制后 `utimes(dest, st.atime, st.mtime)`（尽力而为，文件系统不允许就只丢时间戳，不丢内容），之后才 `unlink` 源。`moveFile` 导出并接受 `{ renameImpl }`，测试可注入 `EXDEV` 走复制分支。
- 验证（CI 上的红/绿，因为本机 Windows 复制会保留 mtime，反向验证不会红）：探针分支 `probe/no-utimes`（导出 + 测试齐全，只去掉 `utimes`）在 `ci.yml` 的 ubuntu-latest 上 node 14/20/22 全红，日志里唯一失败是 `✗ a copy move keeps the modification time [1796994342838.5435]`（时间戳成了当前时刻），同跑的「字节一致」「源文件已删除」是绿的——说明红的原因正是时间戳；本分支加上 `utimes` 后同样三条测试在 ubuntu 上转绿。
- 反向复核（本机）：`test/trash.mjs` 在 Windows 上无论有无 `utimes` 都绿，故不把它当作红/绿证据，只作为回归护栏。

### 111. Overlapping folders listed (and counted) the same file twice

- 现象：磁盘清理最多能加 4 个目录，`splitRoots` 只按原字符串比较、`scanRoots` 每个根各走一遍，于是 `E:\` + `E:\Downloads`（或同一个目录写两遍 `E:\Downloads` / `e:\downloads\`）会把父子目录里的同一个文件列两遍：页面上出现两条一模一样、key 相同的候选，该文件被模型看两遍（白花 token），「可以释放」的总量按两倍算，删的时候还会因为 key 重复互相顶掉。
- 修法：`splitRoots` 用 `normKey` 去重（保留第一次出现的顺序，重复项不再占 4 个名额）；`scanRoots` 返回前按 `normKey(path)` 去重行、按 `path|reason` 去重警告。
- 验证：`test/disk.mjs` 造 `overlap/inner/big.bin`（9000 字节），`splitRoots([parent, parent+sep])` 断言只剩 1 个；`scanRoots([parent, child])` 断言该文件只出现 1 次、字节合计 9000。反向：去掉去重后三条断言同时变红，字节合计变成 18000。
### 112. "Not passed the checks" lists still spelled their reasons in English

- 现象：深度清理页的「模型提到但没通过校验的 N 项」和复核页的「另有 N 条建议没通过安全校验，已丢弃」两处，直接把服务端 `reason` 原句拼进页面，于是中文界面里出现 `D:\OpenFuture\.scratch\app.ts — tracked by git`；同样绕过的还有两条 toast：「没有文件被移动：the file changed after the scan」和 `res.reason`（没有闲置对话时服务端的 `no idle conversation still owns files`）。
- 根因：`lib/client.js` 的 `REASONS` 表里这些句子早有中文映射，`humanReason()` 也一直存在，但这四个地方直接用了 `r.reason` / `res.reason`，没经过它——和 v1.7.1 修的磁盘页是同一类漏洞（表在、入口没走）。
- 修法：四处（两处列表、两处 toast）都改为 `humanReason(...)`；`REASONS` 里没有的句子仍原样显示，不吞掉未知消息。
- 验证：`test/harness.js` 的 `review` 与 `deepRun` 状态本来就带 `rejected: [{ path: '…', reason: 'tracked by git' }]` 夹具；补上断言「页面出现『被 git 跟踪』且不出现 `tracked by git`」——修复前 `PROBLEMS: 2`（两条都是 `missing text` / 命中英文原句），修复后 `ALL STATES OK`。反向：把两处 `humanReason` 去掉，两条断言重新变红；恢复后全绿。浏览器回放 `check.mjs` 与整套离线测试同轮全绿。
### 113. "Failed the checks" list showed every refusal twice

- 现象：深度清理页折叠着的「模型提到但没通过校验的 N 项」，同一条原因会出现两次（`D:\proj\.scratch\a.ts — tracked by git` 紧跟着一模一样的一行），N 也按两倍算——两个被挡下的文件写成「4 项」。挡下的原因越常见（git 跟踪、不在工作目录）越容易撞上。
- 根因：每批校验完，拒绝项同时写进两处——会话行 `row.rejected`（刷新页面后从这里重建列表）和 `job.rejectedAll`（运行中的累计量）。`deepView()` 又发布两者之并：`((deep && deep.rejected) || []).concat(job.rejectedAll || [])`，同一批条目于是被记两遍。
- 修法：`lib/deep.js` 新增 `uniqueRejected(list)`——按 `path + reason` 去重、保留首次出现顺序；同一路径不同原因算两次不同的拒绝，仍然保留。`deepView()` 发布前用它合并两处来源。
- 验证：`test/deep.mjs` 造两条拒绝、各记两遍（模拟会话行 + 累计量），断言合并后剩 2 条且顺序不变；同一路径两种原因断言保留 2 条；`undefined` / 空数组返回空。反向：把 `uniqueRejected` 改成原样返回，第一条断言立即红（输出 4 条：同一文件出现两遍），恢复后 `deep pass OK`。同轮离线全套、`harness.js`（ALL STATES OK）与 `check.mjs` 全绿。
- 补记（v1.7.13）：v1.7.12 发布后宿主自测在 deep 状态这一步报 `uniqueRejected is not defined`——`lib/index.js` 的 `deepView()` 调用了它，但真正的 import 行是 `import { planDeep, runDeep, vetDeepResult, forgetRestored } from './deep.js'`，补丁只改了一个并不存在的单名 import，静默没生效。离线测试只 import `deep.js`，所以全套全绿也抓不到；宿主自测 8 秒内抓到。修法：把 `uniqueRejected` 加进真实 import 行，并在 `test/deep.mjs` 加静态断言（读 `lib/index.js` 源码，要求该名字出现在 `from './deep.js'` 的 import 里），反向（从 import 里删掉）立即红。教训：改 import 时必须对**确切**的 import 行先 assert 再替换，不能先 assert 不相干的另一行。

### 114. The three counts kept counting a file that had just been moved

- 现象：在磁盘清理页选一个文件「移到回收站」，列表里的行消失、提示也出来了，但上方的「随便删 2 项」不会变成 1 项——数字和体积还按删除前的清单算，直到重新扫描或整页刷新，才会显示正确值。
- 根因：`/disk/delete` 在宿主里移动完文件后重算了三档计数并随响应返回（`lib/index.js` 的 `tiers: diskTierCounts(state.disk.rows)`），但客户端只把响应当作「哪些行该消失」：`setDisk((d) => ({ ...d, rows: d.rows.filter((r) => !gone.has(r.key)) }))`，丢弃了 `tiers`；而页面上的三档统计正是读 `disk.tiers`（`lib/client.js` 的 `Stat` 那段）。列表与统计因此来自两个不同时刻。
- 修法：`lib/client.js` 的 `doDiskClean` 在过滤行时一并写入 `tiers: res.tiers || d.tiers`。回放服务器 `test/browser/server.mjs` 的 `/disk/delete` 也改成与宿主一致的形状（`moved` 里是带 `key` 的对象，不是字符串），否则回放页永远删不掉行，测试也就看不到真实状态。
- 验证：`test/browser/check.mjs` 新增一段 DevTools 协议驱动的真实点击：选中第一行 → 点「移到回收站」→ 确认弹窗 → 等提示出现，然后读回页面文字，断言「随便删」从 `2 项` 变成 `1 项`、被移走的文件名不再出现。该段只在 `WebSocket` 与 `fetch` 都可用时运行（本机用内置 Node v24.21.0），Node 14/20 上打印 SKIP 并继续其余断言。反向：先跑未修版本，最后一条断言红（`expected 1, got 2`），其余 19 条绿；改完后 20 条全绿。
- 备注：这次同时确认了 Node 版本差异——系统 PATH 的 node 是 v14.21.3（无 `fetch`/`WebSocket`），内置运行时目录里是 v24.21.0，交互测试必须用后者跑。

### 115. "1 个被跳过" did not say why it was skipped

- 现象：在磁盘清理页选中几个文件移到回收站，若其中一部分因为「扫描之后文件变了」「文件已经不在了」被跳过，提示只写「已移到回收站：4 个文件，1 个被跳过」——没有任何原因。用户分不清这是插件的安全保护还是坏了；而完全失败时（一个都没移动）反而是会写原因的，两条路径说法不一致。
- 根因：`lib/client.js` 的 `doDiskClean` 只在 `moved === 0` 分支拼了 `humanReason(res.refused[0].reason)`；部分成功分支只拼了数量。
- 修法：抽出 `whyRefused`，两个分支共用：「N 个被跳过（<中文原因>）」；多于一个时在原因后加「等」。语气也改成 `warn`，与「有东西没做成」一致。
- 验证：回放服务器新增 `DISK_STATE=refuse` 模式（`test/browser/server.mjs`），`/disk/delete` 返回「移动 1 个 + 跳过 1 个（the file changed after the scan）」。`test/browser/check.mjs` 起第二个回放服务器（PORT+7）并走一遍真实点击，断言提示里既有「已移到回收站：1 个文件」也有「1 个被跳过（扫描之后这个文件变了…」。反向：未修版本该断言红，实际文案是「已移到回收站：1 个文件，1 个被跳过」；修完 22 条全绿。

### 116. A failed disk review printed the host's English error

- 现象：点「让模型说明」，宿主没有模型服务（或调用超时、模型网关报错）时，卡片写「上次分析失败：the host llm service is not available」——半句英文；而「N 批没有拿到回答」那一行干脆只有数量，没有任何原因。
- 根因：`lib/client.js` 的失败分支直接拼 `job.errors[0]`，没有走 `humanReason`（REASONS 表里其实早就有这句话的中文）；部分失败那一行只拼了 `disk.review.failed`。
- 修法：在页签里取一次 `reviewError = humanReason(job.errors[0])`，失败分支用它（空时回退「未知错误」），部分失败分支拼成「N 批没有拿到回答（原因），这些条仍按规则分档」。
- 验证：回放服务器新增 `DISK_STATE=reviewFailed`（`/disk/status` 返回 `review.state='failed'`、`job.errors=['the host llm service is not available']`）。`test/browser/check.mjs` 起一个专用回放服务器断言：页面出现「上次分析失败：宿主没有提供模型服务」、「3 批没有拿到回答（宿主没有提供模型服务」，且页面里不再出现英文原句。反向：撤掉修复后，三条断言全部变红。

## 磁盘：超过 600 项时能继续往后看

- 触发：真实 `%TEMP%` 只读扫描一次就返回 600 项、`truncated: true`（`safe 312 项/125032082 B`、`moderate 135 项/194263179 B`、`danger 153 项/94846420 B`，801 ms）。页面当时的提示只有「换更小的目录再扫」，600 项之后的文件没有入口——对装满临时文件的机器来说，这就是「还不能清理」。
- 修法：`/disk/scan` 接受 `more: true`（同一个目录列表才生效），`scanRoots(roots, { ignore })` 在遍历时跳过 `normKey` 命中的项，忽略后仍按 `maxEntries` 填满这一批；宿主把已列出的 key 记进 `state.disk.seen`，视图回 `seen` 计数。页面在 `truncated` 时给「继续看后面的文件（跳过已看过的）」按钮，点击时把 `more: true` 发回去。
- 验证：`test/disk.mjs` 新增「下一批列出第一批没有的文件」「没有剩余时不再标记截断」；回放服务器新增 `DISK_MORE=1`（首批 `truncated: true`、`seen: 4`，`more` 请求返回 `next-1.tmp`/`next-2.log`）；`test/browser/check.mjs` 用 CDP 点这个按钮，断言出现「这一批到 600 项上限了（累计看过 4 项）」「继续看后面的文件」，点完后 `next-1.tmp` 出现且上限提示消失。反向：去掉 `ignore` 过滤后，单元测试与回放断言都变红。

## 磁盘：最大的先列、文件夹不计数、失败后只补没说明的

- 触发（三处，同一轮体检）：① 600 行按遍历顺序排，70 MB 的安装包会被一堆 4 KB 日志埋掉；② 三档标题的「N 项」把「目录·仅展示」也算进去，标题告诉你能清 312 项，全选却只有 311 项；③ 复核被停止或某批失败后，再点「让模型说明」会把已有说明的文件全部重读一遍，按 70 tokens/项 再花一次钱。
- 修法：`scanRoots` 返回前按 `size` 降序排（`null` 落底）；`tierCounts` 跳过 `row.dir`；`/disk/review` 接受 `resume: true`，用 `unreviewedRows` 只发没有说明的文件，页面在 `review.state !== 'done'` 且还有未说明文件时把按钮换成「继续让模型说明（还剩 N 个）」，并写明「M 个已经有说明」。
- 验证：`test/disk.mjs` 新增「folders are not counted as selectable files」「only files without a note are asked again」「the list is biggest-first」（真实目录 5/12/40 KB 三个文件）；回放服务器新增 `RESUME=1`（`review.state: cancelled`、`total 6`、`reviewed 5`），`test/browser/check.mjs` 断言页面出现「继续让模型说明（还剩 1 个）」「5 个已经有说明」。反向：把 `resume` 分支去掉后浏览器断言变红；把 `tierCounts` 的 `row.dir` 跳过去掉后单元测试变红。
- 结果（2026-12-12，v1.7.16 未发布工作区）：`test/disk.mjs` 全绿（含更新后的「counts add up over selectable files」）；`test/messages.mjs` 89/89；`test/browser/check.mjs` 全 PASS（含新增两条）；`scripts/preflight.mjs` 通过（9 lib + 9 test）。

## 磁盘：继续看不会把上一批挤出列表

- 触发（自测里撞到的真问题）：「继续看后面的文件」用新一批**替换** `state.disk.rows`，而页面还写着「累计看过 N 项」。上一批里没删的文件从此既不在列表里，也不会再被后面的批次列出来；用户只能整体重扫。
- 修法：`lib/disk.js` 新增 `appendRows(existing, fresh)`（按 `key` 去重、按体积降序）；`/disk/scan` 在 `more: true` 时把新一批并入已有列表；`/disk/delete` 之后把 `state.disk.review.reviewed` 重算为现存行里已有说明的数量；客户端的「继续让模型说明」不再要求 `disk.review` 存在，只要「有说明的 < 全部文件」就出现，避免「一批已说明 + 一批新加入」时把旧的再读一遍。
- 验证：真实宿主自测里，3 个文件的目录再发一次 `more: true`，`moreKept = 3`、无重复、`moreOk = true`；`test/disk.mjs` 新增「a later batch is added, not swapped in」「adding the same file twice keeps one row and its note」。反向：把 `appendRows` 换回 `mapped` 后，自测的 `moreOk` 变 false（`moreKept` 只剩 0）。

## 磁盘：宿主内端到端（扫描 → 模型说明 → 回收站 → 恢复）

- 目的：用户说「貌似还不能清理」。回放与单元测试都绕过了真实宿主，所以把整条链写进自测：`runDiskReviewSelfTest` 在 `joinTmp('dsh-sweeper-e2e-review')` 建 5 个 48 KB、40 天前的文件（`.tmp/.log/.zip/.jpg/.txt`），走 `/disk/scan` → `/disk/review`（202）→ 每 1.5 s 轮询 `/disk/status` → 删除 1 个（批次 `mxk…`）→ `/restore`。
- 结果（2026-12-12，v1.7.16 未发布工作区，`selftest-out.json`）：`disk-e2e-review`：entries 5、`reviewed 5/5`、`failed 0`、`tokens 724`、1.9 s、`notes 5`（例：「safe | Temp 下 40 天前的 .tmp 临时文件，可安全删除。」）、`moved 1`、`left 0`、`back 1`、`ok true`；`disk-e2e-cap`：510 个 8 KB 文件「列 510 / 移 510 / 剩 0」；`disk-e2e`：3 个文件「移 3 / 恢复 3」。整轮 `error: None`，108 s。
- 顺带修掉的自测缺陷：`/restore` 返回的 `restored` 是数字不是数组（`.length` 得 undefined 导致 `ok:false`）；`more` 扫描换新 token 后仍用旧 token 删除会 409（改成用返回的最新列表 token）。
- 反向：删掉 `appendRows` 或 `reviewed` 重算后，对应断言在自测/单测里变红。

## 磁盘：没移动的文件要计数，说明数要跟着列表走

- 触发：一次移动里既有成功也有失败（文件被别的程序占着、权限不够）。页面只数了「被跳过」的拒绝项，`quarantine` 返回的 `failed` 被丢掉，于是「10 个里移了 7 个」写成「已移到回收站：7 个文件」，另外三个没有任何交代；删掉三个有说明的文件后，卡片仍写着旧的文件数。
- 修法：`lib/index.js` 的两条返回路径都带上 `review`（宿主已按剩下的行重算过 `reviewed`）；`lib/client.js` 把 `refused + failed` 合并成「N 个没移动（原因…）」，并用 `res.review` 更新卡片里的说明数。
- 验证：`test/browser/server.mjs` 新增 `DISK_STATE=partialMove`（搬 1 个成功、1 个锁住失败）；`test/browser/check.mjs` 断言提示里出现「已移到回收站：1 个文件，1 个没移动（还有程序在用这个文件，关掉它再试）」。反向：不合并 `failed` 时该断言红（提示里只有「1 个文件」）。

## 磁盘：三档标题按文件计数，文件夹单独说

- 触发：分档标题写「N 项」而下面只有 M 个勾选框（`node_modules`、缓存目录只展示不删）。用户看到「312 项」而全选是 311，第一反应是插件算错了。
- 修法：`DiskSection` 统计 `pickable`（`deletable` 的）作为「N 项」，文件夹另写「另有 N 个文件夹」。
- 验证：回放的磁盘固定装置里 `moderate` 档有一个 `dir: true` 的行；`test/browser/check.mjs` 断言页面出现「另有 1 个文件夹」，并保留「the safe count follows the list」等原有数字断言。

## 磁盘：跳过的目录说「还有几个」，第一次打开有说明

- 触发（两处）：① 「跳过的目录」只列前三项，后面拼「等 5 个」——5 是总数不是隐藏数，读者会以为一共 5 个、三个已列；② 第一次打开磁盘页、还没扫描时既不显示三档、也不显示「还没有扫描过磁盘」的提示（`disk` 对象已存在但 `scannedAt` 为空），页面只有一排目录输入框。
- 修法：`lib/client.js` 改成「，还有 N 个没有列出」（N = 总数 − 3）；空态条件改成 `!disk || !disk.scannedAt`。
- 验证：回放新增 `?warn=1`（5 条警告）与 `?fresh=1`（`rows: []`、`scannedAt: null`）；`test/browser/check.mjs` 断言「还有 2 个没有列出」「还没有扫描过磁盘」。反向：改回「等 N 个」或旧空态条件后对应断言红。

## 磁盘：恢复磁盘批次后说明要重新扫描

- 触发：从回收站恢复一个磁盘批次，文件回到了磁盘，但磁盘页的列表还停留在删除后的状态；提示只说「已恢复 N 个文件」，用户会去列表里找，找不到。
- 修法：`doRestore` 按批次的 `note === 'disk cleanup'` 判断来源，恢复提示后补「；磁盘页要重新扫描才会看到它们」。
- 验证：回放的回收站批次带 `note`（含「磁盘清理」的批次）；`test/browser/check.mjs` 的恢复流程断言该后缀出现在磁盘批次上、普通批次不加。反向：去掉后缀后断言红。

## 回放工具：Chrome 输出按字节拼完再解码

- 触发：`dumpDom` 把 stdout 的每个分块直接拼成字符串，多字节汉字被管道切在两块之间时变成 `�`；断言「继续让模型说明（还剩 1 个）」偶尔失败，同一页面手工 dump 却正常。
- 修法：收集 `Buffer` 分块，`close` 时 `Buffer.concat(...).toString('utf8')`（stderr 同样处理）。
- 验证：连跑 `test/browser/check.mjs` 3 次，78 条全绿；修复前同样场景约一半失败。

## 磁盘：移走之后，文件要真的从列表里消失

- 触发：真实宿主里点「移到回收站」，提示说成功，文件也确实进了回收站，但磁盘列表里那一行还在；再点它一次，回答「这个文件已经不见了」。原因：`quarantine()` 的返回值 `moved` 是**键字符串数组**（`manifest.entries.map(e => e.key)`），回收站删除、深度清理都直接 `new Set(result.moved)`；只有磁盘删除这条路径写成了 `result.moved.map(m => m.key)`，于是 `moved` 变成只含一个 `undefined` 的集合，宿主自己的 `state.disk.rows` 一行都没删掉，`/disk/status` 继续把已移走的文件列出来。回放用对象形状（`[{key}]`）掩盖了这一点。
- 修法：`lib/index.js` 的磁盘删除改用 `new Set(result.moved || [])`；`lib/client.js` 同时接受字符串和对象，避免以后再被形状差异骗过。
- 验证（真实宿主 + 回放）：
  - 自测新增 `stale` 断言：删掉一个有说明的文件后立刻 `GET /disk/status`，该 key 必须不在 `rows` 里；把修复改回 `.map(m => m.key)` 后 `stale: 1`、`ok: false`（`disk-e2e-review` 红），恢复修复后 `stale: 0`、`ok: true`，整轮 `error: None`。
  - 回放固定装置改成与宿主一致：`moved` 返回键字符串；`test/browser/check.mjs` 的「the moved file leaves the list」在旧的 `.key` 读法下红、修复后绿（78 条全过）。

## 磁盘：重载插件之后，扫描结果和模型说明还在

- 触发：磁盘页扫完 600 行、模型逐条说明过之后，插件一重载（宿主重启、装新版）就全没了；再扫一次是 600 行、再让模型看一遍是又一次账单。
- 修法：新增 `lib/disk-state.js`（`encodeDiskState`/`decodeDiskState`/`saveDiskState`/`loadDiskState`，行数上限 2000、已看上限 20000），`lib/index.js` 在扫描、删除、模型每批、结束处保存，启动时并回状态；写盘先写 `.tmp` 再改名。
- 验证：
  - `test/disk-state.mjs` 20 项（往返、坏 JSON、缺字段行、未知档、上限、真实保存与覆盖）。
  - 真实宿主两次重载：第一次 `diskAtLoad.saved: false`（首跑），跑完写出 1136 字节的 `disk-state.json`；第二次重载 `diskAtLoad { rows: 3, scannedAt: 1797156732106, saved: true }`，`error: None`。

## 磁盘：危险档没勾确认时，确认按钮不能是「点了没反应」

- 触发：选中的文件里有危险档时，确认框要求勾选「我确认这些文件可以移除」，但「移到回收站」按钮一直可点；`doDiskClean` 在未勾选时直接 `return`，用户看到的是按钮点了完全没反应——没有任何提示说明还差一步。
- 修法：`Modal` 增加 `confirmDisabled`，磁盘确认框传 `dialog.danger > 0 && !diskAck`，按钮变灰且不可点。
- 验证：回放新增 `DISK_STATE=danger`（返回真实形状的 `moved: keys`）；`test/browser/check.mjs` 用 DevTools 协议勾「全选 危险」、打开确认框，断言按钮 `disabled === true`，勾选后 `disabled === false`，再确认后提示「已移到回收站：1 个文件」并消失。反向：把 `confirmDisabled` 改回 `false`，「cannot be confirmed」那条变红。

## 磁盘：第四层以下的文件夹不能在页面上凭空消失

- 触发：扫描只有 4 层，第 5 层及更深的文件既不列出、也不说明；页面上只看到「扫完了，就这些」，用户以为那里没有东西。真实 `%TEMP%` 里 `app/cache/v2/blob/x.dat` 这种结构很常见。
- 修法：`scanRoots` 数出「到了深度上限、没有继续往下走」的文件夹个数（`deeper`），随扫描结果返回；`/disk/status` 带上它，页面写「还有 N 个文件夹在第五层或更深，这一版没有往下看；要清它们，把那个文件夹直接加进上面的列表。」
- 验证：`test/disk.mjs` 的固定装置本来就在第 5 层埋了 `buried.log`，新增断言 `deeper >= 1`；把计数那行删掉后该断言红（`[0]`），恢复后绿（69 项全过）。回放固定装置 `deeper: 2`，`test/browser/check.mjs` 断言这句中文出现且数字正确；全量回放与跨平台守卫（10 个测试 + 11 个 lib）均通过。

## 磁盘：把目录全删光之后，「用默认目录」不能反过来要目录

- 触发：在磁盘页把四个目录逐个移除，只剩一句「还没有目录，添加一个或点『用默认目录』」；点「用默认目录」，回答却是「先添加至少一个目录」——同一个页面既说可以拿默认值，又要求先填一个。
- 原因：`scanDisk(null)` 把 null 当成「用当前列表」，而当前列表正是空的。
- 修法：`rootsArg === null` 时先 `GET /disk/roots` 向宿主取默认目录再扫描；返回的目录同时回填到页面的目录条上。
- 验证：回放新增 `DISK_EMPTY=1`（`/disk/status` 未扫描、`/disk/roots` 给默认目录）；`test/browser/check.mjs` 打开磁盘页 → 逐个点「移除」清空 → 断言出现「还没有目录」→ 点「用默认目录」→ 断言没有「先添加至少一个目录」、目录条重新出现、列表真的扫出来。把 `rootsArg === null` 分支关掉后这三条同时变红，恢复后全绿。

## 磁盘：模型把答案写成列表/粗体时，说明不能丢

- 触发：提示词要求每行 `#编号 S|M|D 说明`，但模型常写成 `- #7 D：…`、`**#8** S …`、`## 9 M …`、`#10、S …`。解析器只认裸 `#7 D …`，其余整行丢弃——那一行是付过钱的说明，页面上只会变成「N 条没有说明」。
- 修法：解析前去掉强调符（`**`/`__`/反引号）和行首的列表/标题装饰（`-`、`*`、`>`、`•`、`#`），编号与会话字母之间允许 `、`、`)`、全角括号；仍然要求有说明文字，`#12 S` 这种仍然丢弃。
- 验证：`test/disk.mjs` 新增七条断言（项目符号、粗体编号、`##` 标题、`、` 分隔、`# 11` 空格、无说明仍丢弃、散文里的数字不当答案）。改前这七条红六条；改后全绿，回放与 messages 仍全绿。

## 磁盘：「继续看后面的文件」之后，token 账单不能凭空消失

- 触发：模型说明完第一批，页面写着「这次用了 2,580 tokens，N 个文件有说明」；点「继续看后面的文件」，宿主重建列表时把 `review` 摘要置空，这一行就没了——说明还在每一行上，用户却看不到自己花过多少。
- 修法：`lib/client.js` 的 `scanDisk` 在 `more` 分支保留上一份 `review`，并按合并后的行重新数 `reviewed`；重新扫描（非 more）仍然清空。
- 验证：回放的「继续看」回答改为 `review: null`（照宿主行为）；`check.mjs` 在点之前断言屏幕上有「这次用了 2,580 tokens」，点完之后再断言这一行还在。改前这条红、改后全绿，其余回放与 `test/disk.mjs` 不受影响。

## 磁盘：「继续看」拼出 640 项之后，「全选」移不动

- 触发：目录里 640 个文件；第一遍 600 项、点「继续看」补到 640 项；全选 → 「移到回收站」被判「一次最多处理 600 个文件」——插件拒绝移动它自己刚拼出来的列表。
- 原因：`/disk/delete` 用扫描上限 `MAX_ENTRIES`（600）当单次移动上限；分批查询让页面上的行数超过单次扫描上限。
- 修法：把删除上限改为移动层自己的 `MAX_BATCH`（5000，回收站每批的上限）；`lib/client.js` 的兜底文案同步为 5000；`test/disk.mjs` 增加一条关系断言 `MAX_MOVE_BATCH > MAX_ENTRIES`（旧值 600 > 600 为假）。
- 验证（真宿主，2026-12-13T16:04:43Z，ms 158746，error None）：新增自测 `disk-e2e-more`——建 640 个文件 → 第一遍 600 项 `truncated: true` → `more: true` 补到 640 项、重复 0、`truncated: false` → 一次删除 640 个：`moved: 640`、`left: 0`。同一轮里原有 `disk-e2e`（3 个文件删除并恢复）、`disk-e2e-cap`（510 个）、`disk-e2e-review`（真模型 5 条说明、1280 tokens）全部通过。

## 深度清理：被丢弃的建议只列前 8 条，不说还有几条

- 触发：模型一次给了 12 条没通过安全校验的建议；页面折叠区写「另有 12 条建议没通过安全校验，已丢弃」，展开却只列 8 行，剩下 4 条无声消失。
- 原因：`extra.rejected.slice(0, 8)` 没有余数提示（旁边的 `extra.sweep` 早就有「… 其余 N 项」）。
- 修法：`lib/client.js` 在 8 行之后补「… 其余 N 条同样已丢弃」。
- 验证（无头回放，`EXTRA=1` 固定装置改为 12 条被丢弃建议）：新增断言「其余 4 条同样已丢弃」。改之前该断言红（`FAIL the rejected list tells the user how many it is not showing`），改之后全绿；`node test/messages.mjs` 91/91、`scripts/preflight.mjs` 通过。

## 深度清理：目录全删光后「用默认目录」

（见前一轮：`DISK_EMPTY=1` 回放，先红后绿。）

## 深度清理：没通过校验的清单只列 50 条

- 触发：模型一次提到 60 个没通过校验的文件；折叠区标题写「模型提到但没通过校验的 60 项」，展开只有 50 行，其余 10 条无声消失。
- 修法：`lib/client.js` 在 50 行之后补「… 其余 N 条没有列出」。
- 验证（无头回放，新增 `REJ=1` 固定装置：60 条被丢弃建议）：断言「其余 10 条没有列出」；改前红（`FAIL the validation fold says how many rows it hides`），改后全绿。

## 磁盘清理：重新扫描清空前先说清楚

- 触发：列表里已有 600 项、模型也写了说明（花过 token），点「重新扫描」会直接从目录重来，旧列表和说明无声消失；「用默认目录」同样。
- 修法：`lib/client.js` 新增 `askDiskScan`：已有扫描结果时先弹确认框，写明「当前看过 N 个文件，其中 M 个有模型说明」，确认后才重新扫描；`/disk/scan` 本身不变。
- 验证（CDP 回放，`DISK_MORE=1` 页面）：点磁盘面板的「重新扫描」后断言出现「已看过的文件和模型的说明会被清空」。把 `onScan` 临时换回 `scanDisk` 反向验证，该断言红（`FAIL a rescan warns that it clears the list and the paid-for notes`），换回后全绿。

## 磁盘清理：以「.」开头的目录被跳过，但页面不说

- 触发：扫描一个放着 `.venv/`（20 KB 以上文件）的目录；`.venv` 不展开（避免把整个工具链当垃圾），但「跳过的目录」一栏什么都没有，列表看起来是完整的。
- 修法：`lib/disk.js` 统计被跳过的隐藏目录，扫完追加一条 `{ reason: 'skipped hidden folders', count: N }`；`lib/client.js` 允许无 `path` 的警告并映射成「跳过了隐藏目录（以「.」开头，没有展开）（N 个）」；`lib/disk-state.js` 持久化时保留这类无路径警告（之前按 `path` 过滤会整条丢掉）。
- 验证：`test/disk.mjs` 新增「隐藏目录不展开」「并且页面被告知跳过了几个」两条，改前第二条红（`[[]]`），改后 `disk OK`；`test/disk-state.mjs` 新增无路径警告的存取往返（22 checks）；`test/messages.mjs` 92/92 映射；CDP 回放 `tab regression check OK`；`scripts/preflight.mjs` 通过。

## 磁盘清理：两个窗口同时点「开始扫描」

- 触发：大目录一次扫描要一两秒；两个设置页窗口（或旧标签页）各点一次，两次遍历并发跑，后结束的那次把前一次的列表、「已看过」集合和 token 一起覆盖。失败的一方页面上的 token 已过期，勾选删除只会得到「这份列表在别处刷新过了」。
- 修法：`lib/disk.js` 新增 `beginScan(state)`/`endScan(state)`，扫描路由在 `scanDiskRoots` 前后加锁，第二次请求直接 409「a disk scan is already running」，页面映射成「正在扫描，等这一轮走完再试」。
- 验证：`test/disk.mjs` 三条断言（能开始、第二次被拒、结束后能再开始）。反向验证：把 `if (d.scanning) return false` 改成恒假 → 第二条红（`✗ a second scan is refused while the first is running`），恢复后 `disk OK`；messages 93/93；CDP 回放、preflight、contract、route-fields 全绿。

### 磁盘：从报告页删掉的文件不再留在磁盘列表里

报告页和深度页删除走的是同一个回收站，但只清了报告/建议列表。磁盘页因此还列着已经在回收站里的文件，点删除才会被拒绝（“the file is gone”），在用户看来就是“清不掉”。

- 单元测试：`test/disk.mjs` 两条——`dropRowsByPath` 只丢掉被删的两条中的一条，空路径列表不改变列表。实现前导入不存在，测试直接红。
- `forgetPaths` 在清完报告和深度列表后清 `state.disk.rows`（按 `normKey` 比对），同时把 `review.reviewed` 重算为剩余行里已说明的数量，变化时落盘。
- 回放：原有 79 条断言全过；`node test/messages.mjs`、`node scripts/preflight.mjs` 通过。

### 磁盘：小文件不再无声无息地消失

小于 4 KB 的文件不单独列出（清理它们没有意义，一次删除成千上万个反而危险），但之前连数量都不说：一个塞满碎文件的临时目录扫完之后看起来“没有可清理的东西”。

- 单元测试：`test/disk.mjs` 同一目录放一个 1 字节文件和一个 5 KB 文件，断言列表只有大文件、并且警告里有 `skipped small files: 1`。实现前是 `✗ ... [[]]`。
- 页面把这条原因译成“跳过了小于 4 KB 的小文件（太碎，没有逐个列出）”，和其它计数型警告一起显示。
- 回放、契约、route-fields、preflight 全绿。

### 插件在宿主重启的窗口里不再自己制造一次致命错误

2026-12-12 18:48 和 19:00（本地时间）宿主进程两次以 `DesktopHostFatalError: cannot create effect on inactive context` 退出，所有插件随之消失。栈全部落在宿主侧：`installOperationDiagnostics (dsh-desktop-host/lib/index.js:308)` → `ctx.on(...)` → cordis `Fiber.effect` 抛 `INACTIVE_EFFECT`；紧挨着的操作日志是 `include:sweeper` 连续 enable/disable（触发宿主重启）。也就是说这不是插件代码抛的错，而是宿主启动时在已失效的 context 上注册监听。

插件侧仍有同形状的位置：`ctx.inject(['webServer'], cb)` 的回调可能在卸载之后才到，`inner.effect(...)` 同样会抛 `INACTIVE_EFFECT`，在桌面宿主里同样致命。改法：`lib/index.js` 新增导出 `safeEffect(inner, fn, label)`——`inner.fiber.uid === null` 时直接不创建；创建时吞掉 `INACTIVE_EFFECT`（按 code 或 message），其它错误照常抛出；路由只在 effect 真正建好后写进 `state.routes`。

- 新增 `test/inject.mjs`（7 条）：活动 context 正常创建且保留 label；已 dispose 的 fiber 一次都不调用 `effect`；`INACTIVE_EFFECT` 与纯 message 形态都被吞；`EADDRINUSE` 照抛；没有 `fiber` 的旧宿主行为不变。
- 接入 CI（语法检查 + 测试串联）与 `package.json` 的 `inject` 脚本。
- 全量本地验证：`node test/inject.mjs`、`scripts/preflight.mjs`（10 test + 11 lib）、`test/messages.mjs` 94/94、`test/route-fields.mjs`、`test/disk-state.mjs`（22）、`test/disk.mjs` 全绿。
- 反向验证：把 `safeEffect` 的 `fiber.uid === null` 判断删掉，第二条立刻红（`✗ disposed fiber creates nothing`）；把 catch 里的判断改成恒假，第三、四条红。
- 未解决：宿主那处 `installOperationDiagnostics` 在当前安装（`@deepseek-ai/dsh-desktop 0.2.2-rc.5`，app.asar 2026-11-18）里仍是裸 `ctx.on`，需要官方新版才能真修；插件侧只能保证自己不再添一把火。

### 磁盘：已经不存在的文件点删除后不再留在列表里

两个窗口同时开着磁盘页时，A 把文件移进回收站，B 的那一行还在：点删除，宿主拒绝得没错（“the file is gone”），但行留在原地，点几次都一样；系统临时清理器移走文件也一样。之前的「报告页删除同步」只覆盖本进程内的删除，覆盖不到这两种情况。

- 新增 `dropRowsByKeys(rows, keys)`（`lib/disk.js`），按 key 丢掉已经被证明不存在的行；`test/disk.mjs` 两条（只丢命中项、空列表不动），实现前导入即红。
- `/disk/delete` 收集 `vanished`（lstat 失败的那些），把行丢掉、重算 `review.reviewed`、落盘；响应新增 `gone: [...]`，提前返回（全被拒）和正常返回都带。
- 页面把 `gone` 并进要移除的集合，并把提示从「N 个没移动」改成「N 个文件已经不在磁盘上了，已从列表里移除」——安全拒绝和文件本来就不在了，是两件事。
- 回放：`DISK_STATE=vanished` 新 fixture（`refused` + `gone` 同 key），三条断言（文案点名“已经不在了”、行不必重扫就消失、档位计数跟随宿主重算）；全量回放通过（含新增 3 条）。
- 反向验证（宿主）：把 `forgetGoneRows` 里的 `dropRowsByKeys` 去掉，三条单测立刻红（行还在、计数没重算、未知 key 也变成“改动过”）；恢复后 `disk OK`。页面侧由回放三条断言正向覆盖。

### 磁盘：另一个窗口先删时，这一页也不会再列出那个文件

上一节修的是宿主能证明“文件不在了”（`res.gone`）。还有一条路：两个窗口都开着磁盘页，A 先删，B 再点同一个文件——宿主此时已经没有这一行，于是拒绝成「not in the current disk list」。B 的页面把这条按“安全拒绝”显示，行也留着，直到重扫。

- 页面把 `refused` 里原因为 `not in the current disk list` 的 key 归入“已经不在了”，与 `res.gone` 合并计数；提示沿用「N 个文件已经不在磁盘上了，已从列表里移除」，行随之消失。
- 回放：`DISK_STATE=staleList` 新 fixture（只回 `refused`、`gone` 为空），两条断言（点名“已经不在了”、行消失）。
- 反向验证：去掉客户端对 `staleKeys` 的合并 → 两条断言红（提示退化成「1 个没移动」、行还在）。

### 回放测试不再把 Chrome 配置目录留在仓库里

`test/browser/check.mjs` 每开一个无头页面就建一个 `.chrome-*` 配置目录，之前从不删除。被中断的运行（超时、Ctrl+C、磁盘写满）会把目录留下，一次约 11 MB；这个仓库的 `test/browser` 因此累积到 **40 GB**，并直接触发过一次 `ENOSPC`（2026-12-14 17:34 的回放失败：`chrome\browser\process_singleton_win.cc:286] Lock file can not be created: 磁盘空间不足`）。

- 每个配置目录登记进 `profiles`，`openPage().close()` 现在**等 Chrome 退出后**再删（Windows 上进程没退时目录仍被锁）；`dumpDom` 在 `close` 事件里删。
- 进程退出时统一 `SIGKILL` 子进程并删目录；启动时回收 2 小时前遗留的 `.chrome-*`（只认这一前缀，不碰别的文件）。
- 验证：跑完整回放后 `ls -d test/browser/.chrome-*` 为 0；改动前同样一次运行会留下几十上百个目录。清理前 `df` 显示 D: 剩 192 KB，清理后 41 GB。

### 扫描结果里 8.3 短路径的文件不再被误判成「穿过链接」（issue #111）

报告：`%TEMP%\dsh-spill-*\session-*\*.txt` 的 28 个候选，一键清理永远提示没有文件被移动；离线逐条调 `rejectionReason()`，全部返回 `path crosses a link or junction`。原因是路径来自 `%TEMP%` 的 8.3 短名（`C:\Users\<user>~1\...`），而 `fs/promises` 的 `realpath` 会把短名展开成长名，和原文比较必然不相等；`realpathSync` 则不展开。本机 Node 14 与 24 均复现：`realpathSync('C:\Users\…\DSH~1')` 保留短名，`await realpath(...)` 返回 `.dsh`。

- `lib/trash.js`：删掉 `realpath(raw) !== raw` 的字符串比较，改为 `crossesLink()`——从根开始逐级 `lstat`，任何一级是符号链接/联接点才拒绝；文件本身用 `lstat` 判断（链接→同一条拒绝原因，其余非普通文件→`not a regular file`）。短名不是链接，所以不再误杀；穿过联接点仍然拒绝。`realpath` 导入随之移除。
- `test/trash.mjs` 新增三条：普通文件通过；穿过 junction 的文件仍拒绝；Windows 上取 `note.txt` 的 8.3 短名（PowerShell `FileSystemObject.ShortPath`），断言通过。
- 反向验证：把 `lib/trash.js` 换回 1.8.0 版本跑同一测试，第三条红（`reason=path crosses a link or junction short=…\DS8AEE~1\linktest\real\note.txt`）；换回新代码 `trash OK`。
- 全量：`test/trash.mjs`、`test/scan.mjs`、`test/disk.mjs`、`test/disk-state.mjs`、`test/messages.mjs`、`test/contract.mjs`、`test/route-fields.mjs`、`scripts/preflight.mjs` 全绿。

## 磁盘页「选择文件夹…」用系统对话框挑目录（2026-12-15）

- 需求：把磁盘页的路径输入加一个安装程序式的「选择文件夹」按钮，而不是让用户手打路径。浏览器出于安全拿不到所选文件夹的绝对路径，所以对话框由宿主弹出，路径通过 `/plugins/dsh-sweeper/disk/pick` 返回。
- `lib/pick.js`：优先宿主自带的 `directoryPicker` 原生能力（`kind: 'native'`）；没有就自己起子进程——Windows 用 PowerShell `FolderBrowserDialog`（结果以 base64(UTF-8) 输出，中文文件夹名不会在 GBK 控制台里变乱码），macOS 用 `osascript choose folder`，Linux 用 `zenity`，找不到再退 `kdialog`。超时 120 秒、SIGKILL 杀掉，取消与失败分开返回。非本机浏览器（`x-forwarded-for` 或 socket 对端不是回环地址）在启动子进程前直接 409 拒绝，避免弹出一个对方看不到的模态框。`DSH_SWEEPER_NO_NATIVE_DIALOG=1` 可关闭，供无界面宿主使用。
- `test/pick.mjs`（新增，20 条）：base64 中文路径解码、CANCELED、三种平台的命令形态、回环/局域网判定、成功/取消/超时/找不到程序/zenity 退 kdialog/不支持的系统/禁用开关。全部用假的 `exec`，不会在开发机上真的弹框。
- 浏览器回放（`test/browser/check.mjs`，Node 24）：空目录页点「选择文件夹…」，mock 的 `/disk/pick` 返回 `C:\Users\me\Desktop\picked-folder`，断言该路径随后出现在目录列表里。`test/messages.mjs` 101/101 映射（新增 method not allowed、远端页面等 7 条）。
- 路由字段、契约、注入、磁盘、回收站、preflight 全绿。

## 回收站一键全删与移动进度（2026-12-15）

- 需求（m17628）：「回收站加一个一键全部彻底删除」+「删除时可以加个进度条或者优化删除速度」。
- `lib/trash.js`：`MOVE_GROUP = 8`；`quarantine` 改为每组 8 个并发校验+搬移，并在每组后按原序写清单与 journal，新增 `meta.onProgress({done,total,failed})`；`purge` 返回 `bytes`；新增 `purgeAll()` 逐批 `purge`、汇总 `{batches,count,bytes,paths,failed,missing}`，单批失败不中断。
- `lib/index.js`：`/delete` 与 `/disk/delete` 包进度回调，`/purge` 支持 `{all:true}`（清空路径相关的 forgetRestored/dropKeys），新增 `GET /progress`。
- `lib/client.js`：`watchProgress()` 300ms 轮询 `/progress`、完成即清；页头下方进度条写「正在移到回收站… / 正在彻底删除… done / total（跳过 N 个）」；回收站标题栏「全部彻底删除」按钮 + 确认框。
- 测试：`test/trash.mjs` 新增 8 条（分组移动、最后一条进度到达总数、消失文件报错且不阻塞同组、purgeAll 清空/路径/字节/空回收站幂等）；`test/browser/check.mjs` 新增 7 条（按钮、确认框文案、运行中进度与跳过计数），新增 `mode=purgeAll`/`mode=progress` 与 mock `/purge`、`/progress`。
- 反向验证：删掉 `reportProgress()` 调用 → trash 测试 2 条红；删掉回收站标题栏按钮 → 浏览器回放 3 条红；恢复后全绿。
- 全量：trash/disk/deep/disk-state/messages/contract/route-fields/preflight 与浏览器回放全部通过。

## 单批彻底删除也有真实进度（2026-12-16）

- 现象：回收站里对单个批次点「彻底删除」，页头进度条一直停在 `0 / 0`，直到整批删完。`/purge` 的 `{all:true}` 分支会 `progress.begin('purge', 0)` 并回调 tick，单批分支却直接 `await purge(body.batchId)`；`lib/trash.js` 的 `purge(id)` 也没有 `meta.onProgress`，内部只有一次 `rm(dir, {recursive:true,force:true})`。
- `lib/trash.js`：新增 `PURGE_GROUP = 32` 与 `purgeableName()`（清单项必须是批内平面文件名，含 `..`、`/`、`\\` 的不逐个删）；`purge(id, meta = {})` 有清单时按 32 个一组 `rm(join(dir, e.rel), { force:true })` 并发删除，每组后 `meta.onProgress({done,total,failed:0})`，最后再 `rm(dir, {recursive:true,force:true})` 清掉清单、journal 与损坏批次的残留；文件被占用仍是 409 `BATCH_IN_USE`。损坏/无清单的批次没有可走的列表，`rm` 完报告一次 `count / count`。
- `lib/index.js`：单批分支改为 `progress.begin('purge', 0)` → `purge(body.batchId, { onProgress: (p) => progress.tick(p) })` → `finally progress.end()`，与 `{all:true}` 分支同一套报告。
- 测试：`test/trash.mjs` 新增 3 条（40 个文件一次 `purge` 带 `onProgress`：至少 2 次报告且第一次 `0 < done < total`、`total === 40`；最后一次 `done === total`；批次事后确实不在回收站）。`test/bookkeeping.mjs` 新增 3 条结构检查：单批分支要 `progress.begin('purge', 0)`、把 tick 传给 `purge`、并 `progress.end()`。
- 反向验证：先写红——修复前 `node test/trash.mjs` 两条新断言 ✗（`seen=[]`）；修好后撤掉循环里的 `report(...)` 调用 → 同两条 ✗，恢复后 `trash OK`。把 `/purge` 单批分支改回旧的一行 `const gone = await purge(body.batchId)` → bookkeeping 三条新检查里两条 ✗（`purgeTickAt = -1`；随后把“opens”那条也加上 `purgeTickAt > purgeAt` 的守卫），恢复后三条 ✓。全量 `node test/trash.mjs`、`node test/bookkeeping.mjs` 通过。
- 走偏后回退的记录：一度在 `lib/client.js` 的 `watchProgress` 里按 `startedAt < 点击时刻` 过滤上次的 `finished:true` 报告，并把 `stopWatching` 放在请求 finally 里清进度。真浏览器里没问题，但无头回放用 `--virtual-time-budget` 虚拟时钟，页面的 `Date.now()` 远大于 mock 的真实时间，guard 把所有进度都当成旧的过滤掉；而 mock 的 POST 立即返回，`finally` 一清就让“正在运行”的进度条消失。最终判定该 guard 不是必需的（首次轮询在 300 ms 后，届时新操作早已 `progress.begin`），把客户端改动与 `STALE_PROGRESS` 回放场景全部回退，只保留服务端修复；最终浏览器回放 111 条 PASS、0 FAIL。
- 全量：`scripts/preflight.mjs`、`scripts/selfcheck.mjs`、paths / scan / same / deep / trash / messages / market-listing / review / bookkeeping / route-fields / disk-state / inject / pick / disk / agent / screenshots / contract 全部通过；`test/harness.js` ALL STATES OK；Node 24 无头 Chrome 回放 `test/browser/check.mjs` 111 PASS / 0 FAIL。

## 选中的文件已被别处删掉时，行会离开列表（2026-12-16）

- 现象：在磁盘页勾了几行，文件在别处先被删了（另一个窗口、命令行、系统清理），再点「移到回收站」——页面仍留着那些行，下次再选又只得到「文件已经不在那个位置了」。`lib/index.js` 的 `/disk/delete` 从 v1.8 起就声明了 `const vanished = []` 却从未往里 push：`rejectionReason()` 对不存在的路径返回 `gone`，响应里 `gone: []`，`forgetGoneRows(state, vanished)` 从不执行；客户端只认 `the file is gone` 这种写法。回放服务器（`test/browser/server.mjs` 的 `DISK_STATE=vanished`）写的是理想响应 `gone: keys`，所以回放一直绿。
- `lib/index.js` 的 `/disk/delete`：`rejectionReason` 得到 `gone` 或 `the file is gone`、或 `lstatSync` 发现文件已经不在时，`vanished.push(key)` 并记 `refused.push({ key, reason: 'the file is gone' })`；路由末尾原有的 `forgetGoneRows(state, vanished)` 与 `queueDiskSave()` 随即生效，响应里的 `gone` 带上这行 key，`tiers` 也重新计数。
- 测试：宿主自测 `runDiskSelfTest` 新增 `disk-e2e-vanished` 步骤（建 `v1.log`、`v2.log` → `/disk/scan` → 从磁盘上删掉 `v1.log` → `/disk/delete` 两行 → 断言 `moved=1`、`gone=1`、`goneKeys=true`、`reason='the file is gone'`、`rowsAfter=0`，最后恢复 survivor 并清掉临时目录）；`test/bookkeeping.mjs` 新增 3 条结构检查（`vanished.push(key)`、`forgetGoneRows(state, vanished)`、`gone: vanished`）。
- 红 → 绿：修前 `node test/bookkeeping.mjs` 报 `✗ a disk row proved gone is recorded in vanished`；修前宿主自测 `{"step":"disk-e2e-vanished","moved":1,"gone":0,"goneKeys":false,"reason":"gone","ok":false}`。修后 bookkeeping `OK`；宿主自测 `{"moved":1,"gone":1,"goneKeys":true,"reason":"the file is gone","rowsAfter":0,"ok":true}`，同一次里的 cap / more / review / disk-e2e 仍全绿（scan 131 items，error None）。
- 全量：`scripts/selfcheck.mjs`、`scripts/preflight.mjs`、17 个 node 测试（含 disk-state 22 条、bookkeeping）全部 exit 0；无头 Chrome 回放 `test/browser/check.mjs` 全部 PASS。

## 一批文件只删掉一部分时不再当成整批失败（2026-12-17）

- 现象：回收站里点「彻底删除」或「全部彻底删除」，同组里只要有一个文件被别的程序占用（或那个位置变成了文件夹），`rm(force)` 就抛错，`Promise.all` 让整组以及整个批次 reject，`purge()` 走 `throw busy()` 回 409 `BATCH_IN_USE`。可前面几组已经真删掉了：清单还留着它们，页面只弹「删除失败：还有程序在用这个文件…」，或者整批里别的好批次都被删了、这一批删了一半却报成完全没动。`purgeAll` 也把这种批次算进 `failed`，页面还显示「已彻底删除 N 个批次」。
- `lib/trash.js`：`purge()` 每组改 `Promise.allSettled`，成功的记入 `removed/removedCount/removedBytes/removedPaths`，失败的按 `moveReason` 记 `failed:[{path,reason}]`（`ERR_FS_EISDIR` 加中文原因）；每组结束 `report(done,total,failed)`。一组都没删掉仍 `throw busy()`；删掉一部分但还有剩余时只把成功条目从清单里划掉（`writeManifest`）并留在回收站，返回 `{partial:true,count,bytes,paths,remaining,remainingBytes,failed}`；全删掉才 `rm` 批次目录并返回 `purged:true`。`purgeAll()` 结果加 `partial:[{batchId,removed,remaining,reason}]`，`batches/count/bytes/paths` 只算真正删掉的。
- `lib/client.js`：单批部分成功 → 黄色提示「已彻底删除 7 个文件，还有 2 个留在回收站里没删掉（还有程序在用这个文件，关掉它再试）。关掉占用文件的程序后再试一次。」；全部成功才发旧的绿色「已彻底删除该批次」。全部清空 → 分别写「已彻底删除 N 个批次」「另有 M 个批次只删掉了一部分（这几个批次还有 K 个文件留在回收站里：…）」「F 个批次没删掉（…）」「这次一共删掉了 X 个文件」。进度条对彻底删除写「N 个没删掉」，移动仍写「跳过 N 个」。
- 单测（`test/trash.mjs` 新增 3 条）：40 个文件的批次把 entries[0]、entries[35] 换成含 `child.txt` 的目录（`rm` 不带 `recursive` 对它报 `ERR_FS_EISDIR`，模拟占用）→ `purge` 返回 `partial:true,count:38,remaining:2,remainingBytes:32,failed.length:2,failed[0].reason:'the file inside the batch was replaced by a folder'`，路径 38 条不含被挡的，进度最后 `done:40,total:40,failed:2` 且首个报告 `failed>0`，`listBatches` 仍含该批（count 2）；解除阻挡后再 `purge(id)` → `purged:true,count:2` 且列表为空。1 个文件被挡 → 仍 reject 409 `BATCH_IN_USE` 并留在回收站。`purgeAll`（普通 2 文件批 + 3 文件混合批 1 个被挡 + 普通 1 文件批）→ `partial` 1 条（removed 2、remaining 1、reason 为被挡原因）、`batches:2`、`failed:[]`、`count:5`，路径不含被挡的；解除后 `purgeAll()` → `partial:[]`、`batches:1,count:1`，回收站清空。
- 红 → 绿：对未修的 `trash.js`（以及只改文档后的版本）跑三条新单测，第一条用例在 `purge()` 处抛 `Error: a file in that batch is still open by another program`（409）红；修后 `node test/trash.mjs` OK。
- 回放（`test/browser/server.mjs` 加 `PURGE_PARTIAL=single|all` 应答；`test/browser/check.mjs` 加独立块起 PORT+14 / PORT+15 两台回放服务器，用 CDP 打开回收站页、点「彻底删除」→「永久删除」/「全部彻底删除」→「全部彻底删除」，轮询页面的 toast）：修前（旧 `client.js`）跑 → 3 条红：「files that could not be removed are named as not removed, not as skipped」（旧文案「跳过 1 个」）、「a partly purged batch says how many went, how many stayed and why」（空）、「emptying the trash reports a partly removed batch apart from whole ones and failures」（空）。修后重跑 → `tab regression check OK`，118 条 PASS、0 FAIL。日志：`D:\harness清理\.tmp\browser-partial-red.log`、`browser-partial-green.log`。
- 全量：`scripts/preflight.mjs` 通过（10 test + 11 lib）；`test/messages.mjs` 97/97；全部 node 单测（paths/scan/same/deep/trash/messages/market-listing/review/bookkeeping/route-fields/disk-state/inject/pick/disk/agent/screenshots/contract/market-listing）与 Node 24 无头 Chrome 回放一次通过；宿主自测 13 步全绿后发 helper release v1.9.2（patch），重载后 `disk-e2e-*` 全 ok。

## 磁盘页的移动有真正的进度，失败提示也不再装成成功（2026-12-17）

- 现象一：磁盘页勾几百个文件点「移到回收站」后，页头的进度条停在「正在移到回收站… 0 / 0」（或显示上一步留下的旧报告、或干脆没有），大目录移动的几秒钟里看不出死活。原因：`/disk/delete` 是唯一没开进度报告的移动路由——`/delete`（`lib/index.js:595–600`）和 `/purge` 的两个分支都有 `progress.begin('move'/'purge', …)`、把 `onProgress: (p) => progress.tick(p)` 传进 `quarantine()`、`finally { progress.end() }`，而 `/disk/delete` 只有 `const result = await quarantine(picked, { note: 'disk cleanup' })`；`quarantine()`（`lib/trash.js`）本来就接受 `meta.onProgress`，页面也已经在 `doDiskClean()` 里调用 `watchProgress()` 每 300 ms 读 `/progress`。
- 现象二：移动被宿主拒绝（例如磁盘列表过期 409）时，弹出来的是绿色提示「磁盘列表已经过期（可能重新扫描过），重新扫描再看」，既没有「失败」二字，颜色也和成功一样。原因：`lib/client.js` 的 `doDiskClean` catch 里写了 `setToast({ tone: 'bad', text: humanError(err) })`；`Toast` 只认 `'warn'` 和 `'danger'`，其余一律按成功绿（`#2f9e5f`）画，且文案没加前缀。整个文件只有这一处 `tone: 'bad'`。
- 修复：`lib/index.js` 的 `/disk/delete` 在 `quarantine()` 前 `progress.begin('move', picked.length)`，调用处加 `onProgress: (p) => progress.tick(p)`，`try/finally` 里 `progress.end()`。`lib/client.js` 该 catch 改为 `setToast({ tone: 'danger', text: '移到回收站失败：' + humanError(err) })`。
- 测试（先红后绿）：宿主自测 `runDiskSelfTest` 新增 `disk-e2e-progress`：160 个 16 KB `p<i>.log` → `/disk/scan` → 不等待地发出 `/disk/delete`（返回的 promise 挂起），每 1 ms `GET /progress` 采样直到响应返回，断言 `sawMove`（`kind==='move' && total===160`）、`sawPartial`（`0<done<total`）、`sawDone`（`done===160`）与 `moved=160,left=0`。修前（只加载新自测、路由未改）重载宿主跑 `{"diskE2E":true,"deep":false}`：`{"step":"disk-e2e-progress","entries":160,"listed":160,"samples":0,"moved":160,"left":0,"sawMove":false,"sawPartial":false,"sawDone":false,"ok":false}`（`samples:0`：整个移动期间 `/progress` 一直是 `null`），同时 `node test/bookkeeping.mjs` 报 4 条 ✗（`a disk move reports how many files it has moved so far`、`a disk move opens a progress report with the picked count`、`a disk move closes its progress report when it settles`、`a failed disk move is toasted as a failure in red`）。修后重载跑同一条触发：`{"entries":160,"listed":160,"samples":437,"moved":160,"left":0,"sawMove":true,"sawPartial":true,"sawDone":true,"ok":true}`，`error: None`；同一次里 cap（510/510 剩 0）、more（640 剩 0）、vanished、review（5 条中文说明，723 tokens，5.7 s）、disk-e2e（3 进 3 回）全 ok，scan 136 项。`first` 采样仍是上一步留下的 `{kind:'move',done:1,total:1,finished:true}`，`last` 是 `{done:160,total:160,finished:true}`——旧报告真的会留在那里被页面读到。
- `test/bookkeeping.mjs` 新增 6 条：`quarantine(picked, { note: 'disk cleanup'` 那一行带 `onProgress`、它之前有 `progress.begin('move', picked.length)`、之后 8 行内有 `progress.end()`、`setToast({ tone: 'bad', text: humanError(err) })` 不再出现、`setToast({ tone: 'danger', text: '移到回收站失败：' + humanError(err) })` 出现。`test/browser/server.mjs` 新增 `DISK_STATE=slowMove`（`/disk/delete` 挂起 2.5 秒；期间 `/progress` 回 `{kind:'move',total:1,done:0,finished:false}`，落地后回一次 `finished:true` 报告）与 `DISK_STATE=deleteFails`（409 过期错误）；`test/browser/check.mjs` 新增 5 条 CDP 断言（strip 显示「正在移到回收站… 0 / 1」、完成后被「已移到回收站：1 个文件」toast 取代、读到 finished 后 strip 清掉、失败 toast 文案为「移到回收站失败：磁盘列表已经过期（可能重新扫描过），重新扫描再看」、计算出的边框色等于 danger 探针色且不等于 success 绿）。换回 HEAD 的 `lib/client.js` 重跑回放：前三条仍 PASS，失败提示两条 FAIL（`a refused move is toasted with "failed" in front and the reason: no toast`，旧客户端在整个轮询期都没出现带「移到回收站失败」的提示）；恢复修好的 client 后重跑 123 PASS / 0 FAIL，注意到 danger 实测 `rgb(248, 81, 73)`、success 探针 `rgb(63, 185, 80)`。
- 全量：`node scripts/selfcheck.mjs`、`scripts/preflight.mjs`（10 test + 11 lib）、19 个 `test/*.mjs`（含 messages 97/97、bookkeeping、route-fields、contract）全部 exit 0；Node 24 无头 Chrome `test/browser/check.mjs` 123 PASS / 0 FAIL。日志：`D:\harness清理\.tmp\browser-move.log`、`D:\harness清理\.tmp\browser-move-red.log`。

## 回收站「恢复」成功后不再报「batches is not defined」（2026-12-17）

- 现象：回收站页签里任一完好批次点「恢复」：文件其实已经放回原位（宿主 `/restore` 返回 200），页面却弹红色「恢复失败：batches is not defined」，回收站列表和计数原样不动、恢复按钮还在，第二次点只会对着已经消失的批次报错；磁盘批次的「磁盘页要重新扫描才会看到它们」提示也永远看不到。
- 原因：`lib/client.js:1724` 的 `doRestore` 在拿到响应后要查这一批是不是磁盘批：`const restoredBatch = (batches || []).find((b) => b.id === id)`。`batches` 只是 `TrashPanel` 的 props 解构（`lib/client.js:1396`），`Page` 作用域里只有 `trash.batches`。这行由 v1.8.0 的 `fb68fc8` 引入；已有回放只测过回收站列表文案、彻底删除、彻底删除进度和移动进度，从没点过「恢复」。
- 修复：改为 `(trash.batches || []).find((b) => b.id === id)`。恢复失败提示、`restored/failed/restoredPaths` 的处理、成功后的 `loadTrash()` 与 `load(true)` 都不变。旧代码是在 `await post('/restore')` 之后才抛错，所以「报错但文件已经回来了」正是它危险的地方。
- 回放（先红后绿）：`test/browser/server.mjs` 加 `DISK_BATCH=1` 夹具（`/trash` 多一条 `note: 'disk cleanup'` 的 3 文件批次 `mreplay5-eeeeee`）与 `POST /restore`（校验 `batchId`、记入 `RESTORED`，之后 `/trash` 不再返回该批，按批回 `restored` 数）。`test/browser/check.mjs` 新增独立块（Node 24、PORT+18）：用 CDP 打开 `?mode=tab&tab=trash`，点该批的「恢复」，读 `.sw-toast` 和刷新后的卡片列表，断言 4 条——按钮存在、toast 为「已恢复 3 个文件；磁盘页要重新扫描才会看到它们」、没有「恢复失败」或 `batches is not defined`、恢复的批次从列表消失。未修时（HEAD 的 `lib/client.js`）跑：3 条 FAIL，toast 实为「恢复失败：batches is not defined」，列表仍含 `mreplay5-eeeeee`，退出码 1；只改这一行后重跑：127 条 PASS、0 FAIL、`tab regression check OK`。
- 全量：`scripts/preflight.mjs`（10 test + 11 lib）、`node test/messages.mjs`（97/97）、`scripts/selfcheck.mjs`、19 个 `test/*.mjs`（含 disk-state 22、trash、disk、bookkeeping、contract、route-fields）全部 exit 0；`test/browser/check.mjs` 127 PASS / 0 FAIL。没有改路由或消息形状，无新增 REASONS。

## 磁盘扫描：正好在某个文件夹的最后一项撞到 600 上限时，不再谎称「已经看完了」（2026-12-17）

- 现象：目录树里文件超过 600 项，第 600 项刚好是当前文件夹的最后一个条目（例如 `a_sub/` 后面排着 `b0..b598.log`，`b598.log` 是这一层最后一项），而 `a_sub` 这样的子文件夹还在待走队列里：扫描停在上限，`/disk/scan` 却返回 `truncated: false`。页面于是不显示「还有更多」卡片，也不给「继续看后面的文件（跳过已看过的）」按钮，`a_sub` 里的文件静默不在列表里——用户看到的是一个自称完整的 600 项列表。README 承诺的「目录里的文件超过 600 个时，页面不会停在那里」在这个边界上不成立。
- 原因：`lib/disk.js` 的 `scanRoots` 把 `truncated = true` 只写在 `for` 循环里的守卫 `if (rows.length >= maxEntries) { truncated = ...; break outer }`；当第 600 行是在这一层 `names` 的最后一个下标 `i = names.length - 1` 推入时，下一轮 `for` 不再进入，外层 `while (pending.length && rows.length < maxEntries)` 因行数已满自然退出，守卫一次都没跑到，`pending` 里的子文件夹（或整个还没开始的根目录）就被静默丢掉。
- 修复：外层循环结束后补一条 `if (!truncated && rows.length >= maxEntries && pending.length > 0) truncated = true`。正好填满且没有任何排队目录/根目录时仍为 `false`（不破坏 v1.7.5 的「fits exactly is complete」）；只是到达上限就保守地说「还有更多」，再点「继续看」时若真的没有新文件，第二遍自然回到 `truncated: false`。
- 测试（先红后绿）：`test/disk.mjs` 的 walk 块新增 2 条。夹具 `edge/a_sub/inside.log` + `edge/b0.log..b2.log`（各 5000 字节），`scanRoots([edge], { maxEntries: 3 })`。修前：`✗ a cap reached on the folder last entry still says more is waiting in subfolders [{"rows":["...\\edge\\b0.log","...\\edge\\b1.log","...\\edge\\b2.log"],"truncated":false}]`，`1 disk assertion(s) failed`，退出码 1；加修复后 `✓`，且 `scanRoots([edge], { maxEntries: 3, ignore: b0..b2 })` 得到 `rows=[a_sub/inside.log]`、`truncated:false`（`✓ looking further reaches the subfolder that was still waiting`），原有 `respects maxEntries`、`a folder that fits exactly is complete`、`one file past the limit still counts as truncated` 全绿，`disk OK`。
- 全量：`node test/disk.mjs` exit 0；`scripts/preflight.mjs` 通过（10 test + 11 lib）；`node test/messages.mjs` 97/97；`scripts/selfcheck.mjs` `self-check OK`；19 个 `test/*.mjs` 全部 exit 0。只改 `lib/disk.js`（1 行行为）与 `test/disk.mjs`，客户端、路由与消息形状未动。

## 重载后「继续看后面的文件」不再从头重扫，未评审行的规则原因不再丢（2026-12-17）

- 现象：扫描一个大目录撞到 600 上限后重载插件（或重启宿主），页面还记得列表和「还有更多」，但点「继续看后面的文件（跳过已看过的）」后拿回来的还是同一批开头的 600 个文件（`token` 换了、`seen` 回到 600），模型已经写好的说明和「已看过哪些」一并清空；目录里第 600 个之后的文件永远走不到。
- 原因：`lib/disk-state.js` 的 `encodeDiskState` 把目录存成字符串数组，`decodeDiskState` 原样返回字符串；而宿主内存里 `state.disk.roots` 是 `{ path }` 对象数组（`lib/index.js:1122`）。`/disk/scan` 判断「这是同一批目录的继续」用的是 `roots.join('|') === (state.disk.roots || []).map((r) => r.path).join('|')`（`lib/index.js:1095`）：重载后右边变成空串，`more` 永远为 `false`，于是走「从头扫描」分支——`state.disk.seen` 被清空重来、`state.disk.rows` 被第一批覆盖、`review` 置空。同一处还有保真问题：`cleanRow` 的白名单没带 `reason`，重载后未评审行在页面上从规则原因（`lib/client.js:1213` 的 `humanReason(it.reason)`）退化成「暂无说明」。
- 修复：`decodeDiskState` 把目录还原成 `{ path }` 对象，和运行时一致（磁盘格式仍是字符串数组，向后兼容）；`cleanRow` 保留规则给的 `reason`（非字符串归一为 `''`）。
- 测试（先红后绿）：`test/disk-state.mjs` 新增 2 条、改 1 条。修前 `node test/disk-state.mjs` 红：`AssertionError [ERR_ASSERTION]: roundtrip keeps seen keys and roots in the {path} shape the routes keep live`（exit 1）；只修目录形状后再跑，红在 `roundtrip keeps the rule reason shown before a model note exists`（exit 1）；两处都修后 `disk-state OK (24 checks)`，直接复现：`roots [{"path":"..."}]`、`route compare equal: true`、`row.reason "temporary or backup file by extension"`。
- 全量：`scripts/preflight.mjs` OK（10 test + 11 lib）、`node test/messages.mjs` 97/97、`scripts/selfcheck.mjs` `self-check OK`、19 个 `test/*.mjs` 全部 exit 0。只改 `lib/disk-state.js` 与 `test/disk-state.mjs`（另 README 一句），路由、客户端与消息形状未动。

## 磁盘页：已经消失的文件不再吞掉同一批里移动失败的说明（2026-12-17）

- 现象：磁盘页一次选了几个文件点「移到回收站」，其中一个已经被别的程序删掉（宿主回在 `gone` 里），另一个通过检查后仍被占用、没有移动（宿主回在 `failed` 里）。提示却写「已移到回收站：1 个文件，另有 1 个已经不在了」——被占用的那个文件和原因只字未提，看上去像除了消失的都成功了。
- 原因：`lib/client.js` 的 `doDiskClean` 先算 `skipped = refused + failed`、`vanished = gone + staleKeys`，再用 `skipped - vanished > 0` 决定要不要写「N 个没移动（原因）」；拼提示时却是 `… + whyGone + (whyGone ? '' : whyStep)`，只要这次有文件已经消失，`whyStep` 整句就被丢掉。另外 `firstWhy = ((res.refused || [])[0] || (res.failed || [])[0] || {}).reason` 直接拿第一个拒绝条目：已消失的文件本身也在 `refused` 里（原因是 `the file is gone`，或者 stale 列表的 `not in the current disk list`），排在前面时会把「文件已经不在那个位置了」安在真正移动失败的文件上。tone 里用了 Toast 不认识的 `'ok'`（落到默认的绿色）。
- 修复：把 `refused` 拆成已消失的（key 在 `res.gone`、属于 stale 列表、或原因就是 `the file is gone`）与仍在磁盘上的 `stillHere`；`left = stillHere.length + failedRows.length` 才是没移动的文件数，「N 个没移动（原因）」的原因只从 `stillHere` 或 `failed` 里取（`failed` 的 `path` 不是 key，不参与消失判定）。文案改为「已移到回收站：M 个文件」+ `whyStep` + `whyGone` 两段并列；`tone` 在 `left > 0` 时为 `warn`，否则有移动/有消失为 `success`。行过滤改用规范化后的 `goneKeys`（对象或字符串都接受）。
- 回放（先红后绿 + 反向验证）：`test/browser/server.mjs` 新增 `DISK_STATE=mixedMove`（`/disk/delete` 返回 `moved: [msi9f2.tmp]`、`gone: [thumbs.db]`、`refused: [thumbs.db 原因 the file is gone]`、`failed: [old-installer.exe 原因 the file is still open by another program]`）；`test/browser/check.mjs` 新增独立块（Node 24、PORT+13）：勾前两行 → 移到回收站 → 确认，断言 toast 同时写出「1 个没移动（还有程序在用这个文件」与「另有 1 个已经不在了」、不是用「文件已经不在」解释失败、移走的行和消失的行都离开列表。HEAD 旧客户端（只加了测试与 mock）跑：**131 PASS / 1 FAIL**，红在 `with a gone file and a locked file the locked one is still named: 已移到回收站：1 个文件，另有 1 个已经不在了`，exit 1。只把 `lib/client.js` 换成修复版重跑：**132 PASS / 0 FAIL**，exit 0；反向验证把 `lib/client.js` 换回 HEAD 再跑：又是同一条 FAIL、exit 1，恢复修复版。
- 全量：`scripts/preflight.mjs` OK（10 test + 11 lib）、`node test/messages.mjs` 97/97、`scripts/selfcheck.mjs` `self-check OK`、19 个 `test/*.mjs` 全部 exit 0。只改 `lib/client.js`（客户端提示与色调）、两个回放文件、README 与本文档；路由、服务端与消息契约未动。

## 磁盘页移走的文件，也从扫描报告、复核建议和深清清单里消失（2026-12-17）

- 现象：同一个临时文件既可以出现在磁盘清理页，也可能被扫描报告列为可清候选、被模型写成复核建议或进入深度清理清单。从磁盘页把它移到回收站后，扫描结果 / 模型复核 / 深度清理页仍留着那一行，再点只会失败并说「文件已经不在那个位置了」。
- 原因：`/delete`（`lib/index.js`）搬走文件后会调用 `forgetPaths`，它通过 `forgetRestored` 清掉 `state.deep`/`state.deepJob`，通过 `dropKeys` 从 `state.extra`（sweep/optional）和 `state.report.items` 里删掉对应 key 并重算三档数量；而 `/disk/delete` 在 `quarantine` 之后只调了 `noteDiskChanged()` 并过滤 `state.disk.rows`，从没调用 `forgetPaths`。
- 修复：`/disk/delete` 在 `quarantine` 成功后加 `forgetPaths(result.movedPaths || [])`。`movedPaths` 只包含真正移动成功的文件，被拒绝、移动失败和已经消失的不在其中，所以不会误删别的行。
- 测试（先红后绿）：`test/bookkeeping.mjs` 新增结构断言——`/disk/delete` 的处理体里必须出现 `forgetPaths(result.movedPaths || [])`，且不能再出现 `forgetPaths(picked`（那会把被拒绝的文件也忘掉）。在改产品代码前跑 `node test/bookkeeping.mjs` → **1 failed**，exit 1（断言输出 `[1226]`）；加上修复后 `bookkeeping OK`，exit 0。
- 宿主实测：真插件自测新增步骤 `disk-e2e-other-tabs`（`runDiskSelfTest(call, out, ctx)` 拿到 `ctx.__sweeperState`）：在独立临时目录写 12,288 B 的 `shared.tmp` 并把 mtime 设到 40 天前，真实 `POST /disk/scan` 列出它；克隆 `state.report.items` 里一条 safe 候选成同一 key 的行，同时写进 `state.report.items`、`state.byKey`、`state.extra.sweep`、`state.extra.byKey`；真实 `POST /disk/delete` 后断言 `moved === 1` 且三处都不再有该 key，随后 `POST /restore` 恢复、finally 清掉残留注入行并删临时目录。2026-12-17 重载 1.9.7 插件后跑出的结果：`{"step":"disk-e2e-other-tabs","ran":true,"listed":1,"seeded":true,"moved":1,"reportLeft":false,"byKeyLeft":false,"extraLeft":false,"ok":true}`，整轮 selftest `error None`；其余磁盘步骤同样通过：scan 137 项（safe 12 / 442,462 B，unsure 125 / 510,336 B，62.4 s）、cap 510 moved / left 0、more 640（firstPass 600，dup 0，left 0）、vanished ok、progress 160（373 samples）、review 5 notes / 717 tokens、e2e 3 moved / 3 restored、deep start sweep 1 / optional 0 / rejected 0。
- 全量：`scripts/preflight.mjs` OK（10 test + 11 lib）、`node test/messages.mjs` 97/97、`scripts/selfcheck.mjs` `self-check OK`、19 个 `test/*.mjs` 全部 exit 0、`test/browser/check.mjs`（Node 24）132 条 PASS 全部通过、exit 0。只改 `lib/index.js`（路由补一次 `forgetPaths` + 自测新步骤）、`test/bookkeeping.mjs`、README 与本文档；客户端、消息表与版本未动。

## 重载后，「还有 N 个文件夹在第五层或更深」的提醒不再消失（2026-12-18）

- 现象：扫描一个含深层目录的文件夹时，页面会写「还有 N 个文件夹在第五层或更深，这一版没有往下看」（`lib/client.js:1356`，按 `disk.deeper > 0` 显示）。重载插件或重启宿主后，列表、模型说明、「跳过的目录」和「还有更多」都还在，唯独这句提示没了（`GET /disk/status` 的 `deeper` 变成 `0`），看起来像这次扫描已经把整棵树都看完了。
- 原因：`lib/disk-state.js` 的 `encodeDiskState` 写出的 JSON 有 `roots / rows / seen / warnings / truncated / scannedAt / token / review`，漏了 `deeper`；`decodeDiskState` 重新编码时自然也没有它，`lib/index.js:168` 的 `{ ...state.disk, ...saved }` 于是保留初始值 `deeper: 0`（`lib/index.js:148`）。
- 修复：`encodeDiskState` 保存 `deeper`（有限正数才保留，非数字或负数归一为 0）。
- 测试（先红后绿）：`test/disk-state.mjs` 的 roundtrip 状态加 `deeper: 7` 并断言回来仍是 7；另加「缺省 / 非数字 → 0」两条。修产品前 `node test/disk-state.mjs` → `AssertionError [ERR_ASSERTION]: roundtrip keeps the number of folders that were too deep to look into`，exit 1；修复后 `disk-state OK (27 checks)`，直接复现 `deeper after roundtrip = 7`。
- 全量：`scripts/preflight.mjs` OK（10 test + 11 lib）、`node test/messages.mjs` 97/97、`scripts/selfcheck.mjs` `self-check OK`、19 个 `test/*.mjs` 全部 exit 0、`test/browser/check.mjs`（Node 24）通过、exit 0。只改 `lib/disk-state.js`、`test/disk-state.mjs`、README 与本文档。

## journal-only 批次彻底删除时回报真实的文件数、体积和路径（2026-12-18）

- 现象：一次移动到一半崩溃的批次，`manifest.json` 的 `entries` 是 `[]`，全部记录在 `journal.jsonl`。`listBatches()` 通过 `entriesOf()` 读 journal，列表能看到 N 个文件、也能恢复；但 `purge(id)` 只读 `manifest.entries`，照样删掉整个批次目录，返回 `{purged:true,count:0,bytes:0,paths:[]}`。`/purge` 因为 `paths.length === 0` 不调 `noteDiskChanged` / `forgetRestored` / `dropKeys`，于是磁盘页、报告、深度清理里仍然列着这些刚被永久删除、已无法恢复的文件。`/purge {all:true}` 也把这个批次算成成功，却只贡献 0 个文件、0 B。
- 原因：`lib/trash.js:501-512` 只用 `manifest.entries` 统计 count/bytes/paths；`:523` 的 `listed` 同样来自 `manifest.entries`，journal-only 时为空 → 没有分组进度回调，也不会走 `count > 0` 的收尾上报。
- 修复：`lib/trash.js` 的 `purge()` 用 `entriesOf(dir, manifest)`（与 `listBatches` / `restore` 同一来源）作为条目表；`count/bytes/paths` 与 `listed` 都基于它；部分删除的分支写回 `manifest.entries = entries.filter(e => !removed.has(e))`，不会把 journal-only 批次剩余的条目漏掉。
- 测试（先红后绿）：`test/trash.mjs` 新增 journal-only 批次（`manifest.entries = []`，journal 3 行，三个文件 10/11/12 字节）：`listBatches` 看到 3 个 / 33 B；`purge(half, { onProgress })` 修前返回 `{purged:true,count:0,bytes:0,paths:[]}`、seen 为空（3 条断言红，exit 1）；修后 `purged:true,count:3,bytes:33,paths.length === 3`，进度到 3。反向验证：只把 `lib/trash.js` 还原到 HEAD 再跑同一测试又红；恢复修复版后 `trash OK`。
- 全量：`scripts/preflight.mjs` OK（10 test + 11 lib）、`node test/messages.mjs` 97/97、`scripts/selfcheck.mjs` `self-check OK`、18 个 `test/*.mjs` 全部 exit 0、`test/browser/check.mjs`（Node 24）exit 0。只改 `lib/trash.js`、`test/trash.mjs`、README 与本文档。

## 复核还在跑时被改判危险的文件，确认框当场补上勾选框（2026-12-18）

- 现象：磁盘扫描后复核还在分批进行时，用户选中一个「适中」文件点「移到回收站」，弹窗显示没有危险项、确认按钮可点。下一批复核把该文件改成「危险」后，弹窗仍按打开时的快照显示（没有勾选框），点确认 → 宿主 400「the selection includes files marked dangerous; confirm that explicitly」→ 页面 toast「移到回收站失败：选中的文件里有「危险」档，需要单独勾选确认」，但弹窗不关、也没有任何勾选框可勾，只能取消重开。
- 原因：`lib/client.js` 的 `askDiskClean` 在打开时把 `danger: picked.filter(r => r.tier === 'danger').length` 冻进 `dialog`；渲染（描述文案、`confirmDisabled`、危险警告块）与 `doDiskClean`（guard 与 `acknowledge`）都只读这个旧值。页面在 `disk.job.state === 'running'` 时每 1500ms 轮询 `/disk/status` 并 `setDisk`，复用行会按 `r.key` 继承 `tier` 新值，但弹窗没有跟着看新档位；宿主 `lib/index.js` 的 `/disk/delete` 用的是当前 `state.disk.rows`。
- 修复：`lib/client.js` 的 `doDiskClean` 改为实时从 `disk.rows` 计算选中项里的 danger 数（guard 与 `acknowledge` 都用它）；Page 渲染前算 `chosenDangerNow`，弹窗的描述文案、`confirmDisabled` 与危险警告/勾选框都改读它。宿主无需改动。
- 测试（先红后绿）：`test/browser/server.mjs` 新增 `DISK_STATE=upgradedDanger`：初始复核 running（页面轮询 `/disk/status`），`?upgrade=1` 后把 `old-installer.exe` 行从 moderate 改为 danger 并重算三档计数，`/disk/delete` 对该 key 在 `acknowledge !== true` 时回 400 同文案。`test/browser/check.mjs` 新增 CDP 流程（端口 PORT+19）：选该行 → 点「移到回收站」→ 断言弹窗无危险提示、confirm 可用 → fetch `?upgrade=1` → 等轮询后断言弹窗出现「项被判为危险」+ 勾选框 + confirm disabled → 勾选 → confirm 可用 → 点击 → toast「已移到回收站：1 个文件」且行消失。先对旧 `lib/client.js` 跑（新断言处 `FAIL a row that turns dangerous while the dialog is open brings up the box and disables confirm: null`，exit 1），恢复修复后 `test/browser/check.mjs`（Node 24）exit 0、138 条 PASS。
- 反向验证：把 `lib/client.js` 还原到 HEAD（其余测试文件保留）再跑，上述关键断言 FAIL、exit 1；恢复后 138 条 PASS、exit 0。
- 全量：`scripts/preflight.mjs` OK（10 test + 11 lib）、`node test/messages.mjs` 97/97、`scripts/selfcheck.mjs` self-check OK、19 个 `test/*.mjs` 全部 exit 0、`test/browser/check.mjs`（Node 24）exit 0。只改 `lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、README 与本文档。


## 改过目录后再点「继续看后面的文件」，先问一句再重新扫描（2026-12-18）

- 现象：扫描因 600 项上限停下后，用户改过目录列表（比如移除一个目录 chip）再点「继续看后面的文件（跳过已看过的）」：宿主按「同一批目录」判断不成立（`lib/index.js:1095` 把请求 roots 与 `state.disk.roots` 比较），直接做了一次全新扫描——旧行整批被换掉、`review` 变 null、`token` 换新；但页面仍按「继续看」分支合并（`lib/client.js` `scanDisk` 的 `more && prev && prev.review`），把之前那次的复核摘要（花了多少 token）贴在了一份它从没读过的新列表上，而且没有出现「重新扫描会丢掉这一批？」的确认。
- 修复：`lib/client.js` 的 `scanDisk` 在拿到目录列表后先比对它与 `disk.roots`（按序 `join('|')`，兼容 `{ path }` 对象和字符串）：当 `more === true` 但目录不一致时，改走 `askDiskScan(list)` → 弹「重新扫描会丢掉这一批？」→ 确认后走普通重新扫描（宿主 more 不成立 → 全新扫描）。未改目录的「继续看」完全照旧。
- 测试（先红后绿）：`test/browser/server.mjs` 的 `DISK_MORE=1` 分支现在只在请求的 `roots` 与当前 `diskView().roots` 一致时才返回第二页 `MORE_ROWS`，否则按宿主行为返回全新 `diskView()`（7 行）。`test/browser/check.mjs` 在 DISK_MORE 块新增 CDP 流程（同一 PORT+9 服务器另开一页）：等「600 项上限」→ 点第一个目录 chip 的移除按钮（`aria-label` 以「移除 」开头）→ 点「继续看后面的文件」→ 断言出现「已看过的文件和模型的说明会被清空」确认框且页面没有 next-1.tmp（没有未经确认就走新目录）→ 点确认「重新扫描」→ 断言列表回到第一页的 msi9f2.tmp 且没有 next-1.tmp（第二页不与新列表混在一起）。
- 反向验证：只把 `lib/client.js` 还原到 HEAD（保留新 mock/check）再跑，`FAIL edited folders plus look further asks the rescan question instead of replacing the list silently` 与 `FAIL the rescan question can be confirmed`（144 PASS / exit 1）；恢复修复版后 146 PASS、exit 0。
- 全量：`scripts/preflight.mjs` OK（10 test + 11 lib）、`node test/messages.mjs` 97/97、`scripts/selfcheck.mjs` `self-check OK`、19 个 `test/*.mjs` 全部 exit 0、`test/browser/check.mjs`（Node 24）146 PASS exit 0。只改 `lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、README 与本文档。

## 扫描只列出文件夹行时，复核按钮不再可点、文案不再说「0 个文件」（2026-12-18）

- 现象：磁盘清理扫到的只有文件夹行时（`lib/disk.js:341-355` 只把 `node_modules` 和 `CACHE_DIRS` 里的目录列为 `dir: true` 的行，普通子目录只是继续入栈），复核卡片仍显示「0 个文件 · 分 1 批 · 预计约 0 tokens」，「让模型说明」按钮可点；点了以后 POST `/disk/review`，宿主 `lib/index.js:1144-1145` 的 `if (!filesOnly.length) throw fail(409, 'nothing scanned yet')` 被前端映射成 `lib/client.js:198` 的「还没有扫描过磁盘，先选目录扫描」——可磁盘明明刚扫过。
- 原因：`lib/client.js:1339` 的 `disabled: busy || !rows.length` 用的是包含目录行的 `rows`；`lib/client.js:1329` 的 `reviewCount` / `estTokens`（1247-1249 行）却按 `fileRows`（1240 行 `rows.filter((r) => !r.dir)`）计算，于是只有 1 个目录行、0 个文件时显示 0 个文件 / 0 tokens，按钮却不禁用。
- 修复：`disabled` 改看 `fileRows.length`；`fileRows.length === 0` 时，把「N 个文件 · 分 N 批 · 预计约 N tokens」换成「这几行都是文件夹，没有可以让模型说明的文件（文件夹只列出来做个参考）」。宿主路由未改。
- 测试（先红后绿）：`test/browser/server.mjs` 新增 `DISK_STATE=dirsOnly`（`/disk/status` 只回 `DISK_ROWS[5]` 的 node_modules 目录行，三档计数全 0，review / job 为 null；`/disk/review` 回 409 `nothing scanned yet`）。`test/browser/check.mjs` 新块用 PORT+20 打开页面，等 node_modules 出现，读复核卡片 `{ text, disabled }`，断言按钮 disabled、卡片文字含「文件夹」且不含「0 个文件」，并确认点不动后不会出现「还没有扫描过磁盘」的 toast。修产品前运行 → 2 条 FAIL（`a scan with only a folder row leaves the review button disabled: {"text":"……0 个文件 · 分 1 批 · 预计约 0 tokens……","disabled":false}`），exit 1。
- 反向验证：只 `git checkout -- lib/client.js`（保留新 mock / check）→ 同 2 条 FAIL，exit 1；恢复修复版后 149 条 PASS、exit 0。
- 全量：`scripts/preflight.mjs` OK（10 test + 11 lib）、`node test/messages.mjs` 97/97、`scripts/selfcheck.mjs` self-check OK、19 个 `test/*.mjs` 全部 exit 0、`test/browser/check.mjs`（Node 24）149 PASS exit 0。只改 `lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、README 与本文档。

## 彻底删除批次后「扫描结果」仍挂着已删文件（2026-12-18）

- 现象：在「回收站」里对某个批次点「彻底删除」或点「全部彻底删除」，toast 已说「已彻底删除该批次，无法恢复。」／「已彻底删除 2 个批次（…），无法恢复。」，但切回「扫描结果」页签，刚被永久删掉的 `launch-p4b.ps1`、`probe.sh`（全清时还有 `graph-restore.ts`）仍然列在「无脑删」/「不确定」里；点它会得到「这个文件已经不在了」之类的失败，模型复核卡片也仍按旧清单显示。重载插件或刷新页面后才恢复干净。
- 原因：宿主 `/purge` 已经正确处理——`lib/index.js` 清空分支（`all.paths`）与单批分支（`purged`）都调用 `noteDiskChanged()`（失效 deep 计划）、`forgetRestored(deep, deepJob, paths)`、`forgetRestored(state.extra, null, paths)` 和 `dropKeys(...)`（从 `state.report.items` 划掉这些路径并重算 tiers/stats），随后 `/report` 返回的报告里已经没有它们。但客户端 `lib/client.js` 的 `doPurgeAll` 与 `doPurge` 成功后只调用了 `loadTrash()`（以及 `if (deepJob)` 时重取 `/deep/status`），从未调用 `load(false)` 重新取 `/report`。`report` 是页面 state 里的旧快照，`load()` 原本只在首次挂载、恢复成功（`load(true)` + `status='refreshing'`）与后台扫描结束时调用；切页签只 `setTab`，不再取数。
- 修复（`lib/client.js`）：`doPurgeAll` 与 `doPurge` 的成功分支在 `loadTrash()` 之后调用 `load(false)`：重新 `GET /report` 替换 `report`、清空勾选（`setSelected(new Set())`）和旧的复核结果（`!keepReview` 时 `setReview(null)/setReviewErr(null)`，因为清单已经变了）。部分失败（`failed`/`partial`）也照样刷新：宿主已经删掉了成功的那部分，新报告只去掉真正删掉的路径；失败留在回收站里的行会继续显示。`/purge` 的 404 分支行为不变。
- 测试（先红后绿）：`test/browser/server.mjs` 新增 `PURGE_REPORT=1` 的回放建模——`/purge` 成功后把删掉的文件从 `REPORT.items` 中划掉并重算 `tiers`/`stats.candidates`（全清删三项并移走三个批次，单批 `mreplay1-aaaaaa` 删掉两项 `safe` 保留 `unsure` 的 `graph-restore.ts`），`/report` 返回剩余项，`/trash` 隐藏已清批次；`/__log` 的 `SEEN.report` 统计 `/report` 调用次数。`test/browser/check.mjs` 新增 CDP 回放块（Node 24；端口 `PORT+22` 单批、`PORT+23` 全清）：打开 `?mode=tab&tab=trash`，点卡片内「彻底删除」→ 对话框「永久删除」→ 等 toast「已彻底删除该批次，无法恢复。」；断言 `/report` 调用数增加（`1 → 2`），切到「扫描结果」后页面不含 `launch-p4b.ps1`/`probe.sh` 且仍含 `graph-restore.ts`。全清流程：点「全部彻底删除」→ 对话框「全部彻底删除」→ toast「已彻底删除 2 个批次（5 个文件 · 11 KB），无法恢复。」→ `/report` 调用增加 → 切到「扫描结果」显示「很干净，没有发现对话垃圾」且三个文件名都不再出现。未改客户端前跑（`node test/browser/check.mjs`，Node 24）为红：`FAIL the page asks the host for a fresh report after purging a batch: /report 1 → 1`、`FAIL a purged batch no longer shows its files on the report tab: launch-p4b.ps1`、`FAIL the page asks the host for a fresh report after emptying the trash: /report 1 → 1`、`FAIL the refreshed report says there is nothing left to clean`、`FAIL no purged file is still offered on the report tab: launch-p4b.ps1`，exit 1。修复后同一命令 `tab regression check OK`，exit 0（含新增断言与原有全部回放断言）。
- 反向验证：仅 `git checkout -- lib/client.js`（保留新 mock 与 check），再跑同一命令，上述 5 条新断言全部 FAIL（`/report 1 → 1`、旧报告仍列已删文件、空清单文案不出现），exit 1；恢复修复版后 PASS（文件哈希与修改前一致）。该次反向运行另遇到 2 条无关的恢复页既有回放断言因页面加载慢而超时（前一红一绿两次运行中均 PASS），不属于本改动。
- 全量：`node scripts/preflight.mjs` OK（10 test + 11 lib）；`node test/messages.mjs` 97/97；`node scripts/selfcheck.mjs` self-check OK；19 个 `test/*.mjs` 全部 exit 0；`test/browser/check.mjs`（Node 24）exit 0。只改 `lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、README 与本文档（不改宿主路由；宿主行为由 `test/browser/check.mjs` 建模与 `lib/index.js` 既有测试/自测覆盖）。

## 已完成的一轮深度分析挡住了「看下一批」取回的下一页（2026-12-18）

- 现象：深度分析跑完后页面停在「本次分析」（两行 P4b mock launch / ICCV figure export）。点「看下一批」：请求 `/deep/plan?refresh=1&offset=3` 成功返回第二页候选，但列表纹丝不动，标题仍是「本次分析」、行仍是上一批；点「回到最前面」「重新估算」同样只在后台换掉计划。此时接着点「重新分析」，`startDeep` 发送 `offset: deepPlan.before`，跑的是被悄悄换过、页面从没显示过的那一页。
- 原因：`lib/client.js` `DeepPanel` 的 `rows = (job && job.sessions) || (plan && plan.sessions) || []`、`totalN = job ? job.totals.sessions : rows.length` 都以 job 优先；「看下一批」「回到最前面」（1013-1020 行）和「重新估算」（965 行）却只看 `plan.more/before`，点击直接调 `onPlan = loadDeepPlan`，只 setDeepPlan、不清已完成的 deepJob。之前 #86 只把计数行在 job 时隐藏（`job ? '' : …`），按钮还在。
- 修复：`lib/client.js` 在 `loadDeepPlan` 旁新增 `browseDeepPlan = useCallback((force, offset) => { setDeepJob((j) => (j && j.state !== 'running' ? null : j)); loadDeepPlan(force, offset) }, [loadDeepPlan])`，DeepPanel 的 `onPlan` 改传它。正在跑的任务不丢（按钮此时本就禁用）；切到深度页签时自动预取计划仍走 `loadDeepPlan(false)`，所以重开页签仍会显示宿主保留的已完成结果。
- 测试（先红后绿）：`test/browser/server.mjs` 新增 `DEEP_PAGED=1`：`/deep/plan` 支持 `offset`（0 返回首页 3 段 `more:6`；>0 返回第二页 1 段 `Second page artwork`、`before=offset`、`more:0`）；`SEEN` 增加 `plan` 计数。`test/browser/check.mjs` 新块（PORT+24，`KEEP_JOB=1 DEEP_PAGED=1`）：等「本次分析」与 P4b mock launch → 点「看下一批」→ 出现 Second page artwork、不再出现「本次分析」/P4b mock launch、`/__log.plan` 增长、标题变「待分析对话」且按钮「开始分析」不再「重新分析」→ 点「回到最前面」→ 回到第一页候选（v02a UI smoke）且仍是「待分析对话」；另开一页让宿主保留的结果再次显示，点「重新估算」→ `/__log.plan` 增长、页面变成「待分析对话」+ v02a UI smoke、不再有「本次分析」「重新分析」。
- `test/bookkeeping.mjs` 增加 4 条结构断言：`browseDeepPlan` 存在、只丢掉非 running 的 job、仍调用 `loadDeepPlan(force, offset)`、DeepPanel 的 `onPlan` 指向 `browseDeepPlan`。
- 红（未改客户端）：没有 `tab regression check OK`，`FAIL 看下一批 shows the candidates on the next page`、`FAIL 看下一批 takes the finished pass off screen instead of hiding the new page behind it`、`FAIL the next page reads as an unanalysed batch ready to start`、`FAIL 回到最前面 shows the first page of candidates, not the old pass`、`FAIL 重新估算 shows the refreshed preview instead of keeping the old results over it`，共 167 PASS / 5 FAIL，exit 1。
- 顺手修了这条既有回放测试的等待条件：`test/browser/check.mjs` 恢复块以前等到「整页文本含 磁盘清理 和 恢复」就点击，但「扫描结果」页脚本来就有「随时可以整批恢复」，切页签还没完成就提前断言 → 偶发 `no restore button` / 没有 toast（本轮两次红跑各出现一次，修后稳定）。现在等到真的出现含「磁盘清理」的 `.sw-card` 及其「恢复」按钮再点。这是测试等待条件的修复，不改产品代码；该次红跑除这 2 条外另有上述 5 条，恢复补丁后同一命令 171 PASS / 0 FAIL、`tab regression check OK`、exit 0（含 bookkeeping 断言调整后重跑）。
- 反向验证：把 `lib/client.js` 还原到 HEAD（保留新 mock/check/bookkeeping），上述 5 条 FAIL、exit 1；`git apply` 恢复补丁后同一命令 171 PASS / 0 FAIL、`tab regression check OK`、exit 0。（注：PowerShell 5.1 的 `git diff > x.patch` 会写 UTF-16，git apply 不认；需转成 UTF-8 无 BOM 再应用。）
- 全量：`node scripts/preflight.mjs` OK（10 test + 11 lib）；`node test/messages.mjs` 97/97；`node scripts/selfcheck.mjs` self-check OK；19 个 `test/*.mjs` 全部 exit 0；`test/browser/check.mjs`（Node 24）171 PASS / exit 0。工作区只改 `lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、`test/bookkeeping.mjs`、`README.md`、`docs/verification.md`。

## 一次只移走一部分时，失败的移动不再从清单里被划掉（2026-12-19）

- 现象：模型复核「自动清理」、深度清理的自动删除、或者手工勾选移动里只要有一个文件没移成（例如它刚被别的程序改过大小：`changed size since the scan`），那个**还留在磁盘上**的文件会从清单里消失：扫描报告里没有它、深度建议里没有它、之后也不能再对它重试；报告上的计数跟着变小，好像它已经处理掉了。
- 原因：`lib/index.js` 的 `/delete`（原 602-603 行）用 `forgetPaths(picked.map((it) => it.path))` 按「想删的」划账，`/review` 的自动清理（原 669-670 行 `plan.auto`、682-683 行 `state.extra.sweep`）也一样；但 `quarantine()`（`lib/trash.js:279-376`）只把真正成功移动的文件放进 `moved`/`movedPaths`，失败的留在原处（`failed:[{path,reason}]`）。`forgetPaths` 会同时从 `state.deep`、`state.deepJob`、`state.extra`、`state.report.items` 和磁盘清单里划掉这些路径。`/disk/delete` 一直是对的（只传 `result.movedPaths || []`）。另外 extra 自动清理在 `forgetPaths` 之后才统计 `state.extra.sweep` 已空，导致「自动清理字节数」显示 0。
- 修复（`lib/index.js`）：`/delete` 与 `/review` 的两处自动清理都改为 `forgetPaths(result.movedPaths || [])`（只划掉真正移进回收站的文件）；extra 自动清理先保留 `queued = state.extra.sweep` 再计算 `movedBytes`。失败的文件留在报告 / 复核建议 / 深度建议里，可以再点一次。
- 测试（先红后绿）：
  - `test/bookkeeping.mjs` 新增 5 条结构断言：`/delete` 路由体包含 `forgetPaths(result.movedPaths || [])` 且不包含 `forgetPaths(picked`；`/review` 路由体至少两处 `forgetPaths(result.movedPaths || [])`，且没有 `forgetPaths(plan.auto` / `forgetPaths(state.extra.sweep`。修复前运行该文件 → 5 条 FAIL（`bookkeeping-exit=1`）。
  - `test/trash.mjs` 新增「部分成功」用例：同一批里放一个正常文件和一个已被改大 1 字节的过期文件，调用 `quarantine`，断言 `moved=[goodKey]`、`movedPaths=[goodPath]`、`failed=[{path: stalePath, reason: 'changed size since the scan'}]`、失败文件还在磁盘上；再 `restore(batch.id)` 确认成功那个被恢复并清理批次（避免残留「坏批次」影响后续用例）。此用例锁定 `quarantine` 的契约，exit 0。
  - 宿主自测新步骤 `partial-move-keeps-failed`（`lib/index.js` `runDiskSelfTest`，放在 `disk-e2e-other-tabs` 之后）：在 `joinTmp('dsh-sweeper-e2e-partial')` 下真造 `good.tmp` / `stale.tmp`（12,288 B，utimes 设成 40 天前），把两行真实地塞进 `state.report.items`、`state.byKey` 与 `state.extra.sweep`（额外键 `stale`），把 `stale.tmp` 改大 1 字节，然后真调用 `/delete {token, keys:[good, stale], confirmed:true}`。断言 `moved===1`、`failed===1`、`failed[0].reason==='changed size since the scan'`、`goodGone===true`、`staleKept===true`（报告与 byKey 里都还在）、`staleInExtra===true`（额外清理建议里也还在）、`/restore` 恢复到 `restored===1`、`goodBack===true`；finally 只移除种子行并删自己的临时目录。
  - 宿主红跑（已加步骤、未改路由）：重载两次后 `selftest-out.json` at `2026-12-18T16:25:53.678Z`，`partial-move-keeps-failed` 为 `{"moved":1,"failed":1,"reason":"changed size since the scan","goodGone":true,"staleKept":false,"staleInExtra":false,"restored":1,"goodBack":true,"ok":false}` → 失败文件被错误从报告里划掉。修后重载（00:33 Z 触发）`selftest-out.json` at `2026-12-18T16:33:33.114Z`，ms 399709，error `null` → `{"ran":true,"seeded":true,"status":200,"moved":1,"failed":1,"reason":"changed size since the scan","goodGone":true,"staleKept":true,"staleInExtra":true,"restored":1,"goodBack":true,"ok":true}`，同次 `disk-e2e` 等原有步骤仍全绿。
- 全量：`node test/bookkeeping.mjs` OK、`node test/trash.mjs` exit 0，18 个 `test/*.mjs`（除截图工具）全部 exit 0；`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`；`node test/messages.mjs` → 97/97；`scripts/selfcheck.mjs` 未改扫描逻辑（发版前照例跑）；`test/browser/check.mjs`（Node 24）本轮未改客户端界面、发版前照例跑。只改 `lib/index.js`、`test/bookkeeping.mjs`、`test/trash.mjs`、`README.md`、`docs/verification.md`。

## 深度分析失败后，错误卡上的「重试分析」也要先勾同意（2026-12-19）

- 现象：一次 `/deep/start` 失败（mock `FAIL_ONCE=start` 模拟宿主的 `model call failed: provider returned 502`）后，深度页错误卡显示「模型调用失败：模型服务返回 502，稍后再试（此时不会有任何文件被移动）」和「重试分析」。这时取消勾选「同意把摘要发给模型」：主按钮「开始分析」变灰，但错误卡上的「重试分析」仍然可点——点下去就会把对话摘要再次发给模型，和用户刚撤掉的同意相反。
- 原因：`lib/client.js` 错误卡的重试按钮是 `disabled: busy`，没有看 `consent`；`startDeep()` 也不检查 `deepConsent`，请求体恒为 `{ token, consent: true, offset }`。同页「重新分析」按钮（`disabled: busy || !consent`）和主按钮是对的。
- 修复（`lib/client.js`）：错误卡按钮改为 `disabled: busy || (!!plan && plan.sessions.length > 0 && !consent)`（`重新估算` 只读本地日志，不需要同意）；`startDeep` 开头加 `if (!deepConsent) return` 兜底，所有重试路径都经过它。
- 测试（先红后绿）：`test/browser/server.mjs` 新增 `FAIL_ONCE=start`（模块级 `FAIL_ONCE` 集合，`boom()` 命中后删除该名字，下一次请求恢复正常）；`test/browser/check.mjs` 在 PORT+25 起一个 `FAIL_ONCE=start` 的回放服务：打开深度页签 → 未勾选时「开始分析」disabled → 勾选 → 点击 → 等错误卡「重试分析」出现且文案含「模型服务返回 502」，`/__log` 的 `start` 仍为 0 → 取消勾选 → 断言「重试分析」disabled（未修时是 `enabled`）→ 重新勾选 → 点击重试 → `SEEN.start` 从 0 变 1，错误卡换成「本次分析」。
- 红（未改客户端）：`FAIL un-ticking consent disables 重试分析 on the error card: {"consent":false,"retry":"enabled"}`，exit 1。该次还出现 4 条与本次改动无关的失败：3 条既有「重新估算」块的偶发时序（本轮最后一次绿跑里它们 PASS）+ 1 条新断言本身写错（用 `innerText` 找 checkbox 的 aria-label「同意把摘要发给模型」，而 aria-label 不在 innerText 里；改为 `querySelector` 后通过）。
- 反向验证：`git checkout -- lib/client.js`（保留 mock / check / bookkeeping），再跑同一命令：只剩 1 条 `FAIL un-ticking consent disables 重试分析 on the error card: {"consent":false,"retry":"enabled"}`，exit 1；恢复修复版（SHA-256 与测试前一致）后 `test/browser/check.mjs` 183 PASS / 0 FAIL / `tab regression check OK` / exit 0。
- 结构断言：`test/bookkeeping.mjs` 新增 4 条——`startDeep` 中存在 `if (!deepConsent) return`、错误卡按钮的 disabled 表达式（原有「重试/重新估算按钮存在」两条一并保留）；`node test/bookkeeping.mjs` → `bookkeeping OK`。
## 普通清理的进度条第一帧曾写「正在彻底删除」（2026-12-19）

- 现象：在「扫描结果」页点「一键清理 2 项」→ 确认框「把 2 个文件移到回收站？」→ 点「移到回收站」。这是可恢复的移动，但确认框刚关掉时页头下方的进度条写的是「正在彻底删除… 0 / 0」，等宿主第一次回报 `/progress` 才改口成「正在移到回收站…」。回放断言读到了这一帧：`正在彻底删除… 0 / 0`。
- 原因：`lib/client.js` 的 `doDelete()` 在发 `POST /delete` 前调用了 `watchProgress('purge')`，而宿主 `/delete` 发布的是 `kind: 'move'`（`progress.begin('move', picked.length)`）；`watchProgress(kind)` 的初始量是 `{ kind: kind || 'move', total: 0, done: 0, failed: 0 }`，渲染时 `kind === 'purge'` 就写「正在彻底删除…」，没等宿主回话。`doPurge` / `doPurgeAll` 用 `'purge'` 是对的，所以只改 `doDelete` 这一处。
- 修复（`lib/client.js`）：`doDelete()` 开头改为 `watchProgress('move')`。现在从第一帧起就是「正在移到回收站…」，失败项也走「跳过」的措辞。
- 回放测试（`test/browser/server.mjs` + `test/browser/check.mjs`）：mock 新增 `SLOW_DELETE=1`，只把 `POST /delete` 拖住 1200 ms（按环境变量，默认不变），这样进度条的**第一帧**（宿主还没回 `/progress`）能被读到。`check.mjs` 新块（`PORT+26`）走真实界面：报告页等「一键清理」→ 点击 → 断言确认框含「移到回收站」→ 点弹窗里的「移到回收站」→ 在 `/delete` 还挂着时读 `[role=status]` 的 `innerText` → 断言 `/正在移到回收站/` 且不含「彻底删除」→ 等 `.sw-toast` 含「已移到回收站」。
- 红（未改客户端，Node 24）：`FAIL moving to the recycle bin is shown as moving, not as deleting: 正在彻底删除… 0 / 0`、`FAIL the strip never says 彻底删除 while a restorable move runs: 正在彻底删除… 0 / 0`，exit 1。本次还发现旧的回放等待条件会抢跑：`报告刷新后重扫结果` 断言在 purge-report 块偶发红（`the refreshed report says there is nothing left to clean`、`a purged batch no longer shows its files on the report tab: launch-p4b.ps1`）——循环看到旧 DOM 里的文件名就 break 了。已把两处等待改成只认新报告的状态（单批：出现 `graph-restore.ts` 且 `launch-p4b.ps1` 消失；全清：出现「很干净」），随后三次跑都稳定。
- 反向验证：`git checkout -- lib/client.js`（保留 mock / check / bookkeeping）再跑 `test/browser/check.mjs`（Node 24）→ 只剩上面 2 条 `FAIL`，187 PASS，exit 1；`node test/bookkeeping.mjs` 也变红（2 条新断言）。恢复修复版后浏览器回放全绿（含 `tab regression check OK`），bookkeeping OK。
- 结构断言（`test/bookkeeping.mjs` 追加 4 条）：`doDelete` 的前 12 行里有 `watchProgress('move')` 且不再有 `watchProgress('purge')`；`doPurgeAll` / `doPurge` 仍用 `watchProgress('purge')`（永久删除不得被改成移动的措辞）。
- 全量：`node scripts/preflight.mjs` OK；`node test/messages.mjs` 97/97；`node scripts/selfcheck.mjs` OK；全部 `test/*.mjs` exit 0；`test/browser/check.mjs`（Node 24）0 FAIL。只改 `lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、`test/bookkeeping.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮报告（客户端文案改动不改宿主步骤；`selftest-out.json` 的 `error: null` + 各步 ok 作回归）。

## 回收站里点掉一条「待你决定」的问题，其余问题不再跟着消失（2026-12-19）

- 现象：模型复核的「需要你决定」里同时有几条问题（模型拿不准的文件逐条反问你）。在第一条上点「清理」，文件确实进了回收站，但**整份模型复核从页面上消失**：另一条还在等你决定的问题、本次看过多少文件 / 模型用量、「已移入回收站 N 项」的统计、右侧的「本次模型复核」标签全都没了；想回答剩下那条只能重新跑一次复核（又花一次模型调用）。点「留着」不会这样，只有「清理」这条路径会。
- 原因：`lib/client.js` 的 `answerAsk(key, clean)` 成功后调 `load(false)` 刷新报告，而 `load(force, keepReview)` 的回调里有 `if (!keepReview) { setReview(null); setReviewErr(null) }`——没传 `true` 就把整份复核清空（同文件 `runReview` 自己用的是 `load(false, true)`）。宿主的 `/review` 不保存模型判定，响应里只有 `asks` / `moved` / 统计等当时的结果，页面内存是这份复核的唯一副本；刷新后丢掉的问题无法从宿主再取回。另外 `answerAsk` 只把已答的 key 加进 `moved`，没有把它的体积加进 `movedBytes`；统计卡片的「已自动清理」标题也把这种手工一条条答清的文件算了进去，说法不准。
- 修复（`lib/client.js`）：`answerAsk` 成功回调用函数式 `setReview(r => …)`：从 `asks` 去掉已答的那条、`moved` 追加 key、`movedBytes` 累加 `asked.size`（保留 usage、其余统计与 extra）；随后调 `load(false, true)`——报告从宿主重新取，复核结果保留。统计卡片标题「已自动清理」改为「已移入回收站的文件」（自动清理与手工答清的都在这里）。README「模型复核」简介补一句：清掉一条后，其余问题和已移入回收站的统计仍留在页面上。
- 回放测试（先红后绿）：`test/browser/server.mjs` 新增 `ASK_KEEP=1` 回放模式。报告候选里两行带「文件被占用 / 程序正在写」疑问：真实的 `D:\OpenFuture\.scratch\graph-restore.ts`（unsure）与合成的 `D:\OpenFuture\.scratch\late-cache.json`（unsure，640 B）；`/review` 的 `asks` 把这些 unsure 行各返回一条（带 `question`），usage `{inputTokens:8000, outputTokens:2700, totalTokens:10700}`；`/delete` 只移走请求 `keys` 里的现存候选（计入 `PURGED`，返回 `moved`、`movedBytes`、`tiers`、`items`），`/report` 过滤掉已移走的。`test/browser/check.mjs` 新块（`PORT+27`）走真实界面：点「让模型复核」→ 等看到「需要你决定」与 `late-cache.json` → 断言 `模型问：` 卡片有 2 张 → 点含 `graph-restore.ts` 那张的「清理」→ 等 toast「已移到回收站」→ 等 `/report` 刷新落地 → 断言页面仍写「需要你决定」和 `late-cache.json`、剩余问题卡只有 1 张且不再含 `graph-restore.ts`、含「待你决定 1 项」、含「已移入回收站 1 项 1.7 KB」。
- 红（未改产品代码，Node 24 跑 `test/browser/check.mjs`）：恰好 4 条新 FAIL、exit 1——`the remaining question survives the refresh that follows the move`、`only the answered question leaves the ask list: 0 left`、`the review still counts the one question left open: missing`、`the moved stat counts the answered file and adds its size: missing`。
- 绿与反向：修复后 `test/browser/check.mjs`（Node 24）199 PASS / 0 FAIL / `tab regression check OK` / exit 0。首次绿跑时既有的 paged-plan 回放块出现 7 条偶发 FAIL（卡片已画但「看下一批 / 重新估算」按钮在 disabled 期间就被点到），把 `check.mjs` 里两处点击改成最多 60×100 ms 等按钮出现且 `!disabled` 再点，之后多次跑都稳定（见下一轮记录时仍是 199 项）。反向验证：`git diff --output=..\.tmp\askkeep_client.patch -- lib/client.js`（2887 B）后 `git checkout -- lib/client.js`（保留 mock / check / bookkeeping）→ 195 PASS，只剩上面同样 4 条 FAIL、exit 1；`git apply ..\.tmp\askkeep_client.patch` 恢复后 199 PASS / 0 FAIL。
- 结构断言：`test/bookkeeping.mjs` 追加 5 条——`answerAsk` 仍是唯一处理函数；函数体（到下一个 `toggleExtra` 之前）包含 `load(false, true)`、不包含裸 `load(false)`、`movedBytes` 累加 `asked.size`；客户端全文有「已移入回收站的文件」且没有「已自动清理」这一不实标题。`node test/bookkeeping.mjs` → `bookkeeping OK`、exit 0。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`；`node test/messages.mjs` → 97/97；`node scripts/selfcheck.mjs` → self-check OK；19 个 `test/*.mjs`（含 bookkeeping、trash、disk-state、route-fields）全部 exit 0。只改 `lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、`test/bookkeeping.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（本次是纯客户端修复/文案，不改宿主路由；`selftest-out.json` 的 `error: null` 与各步 ok 作回归）。

## 磁盘页勾选的文件在刷新中消失后，选择条仍挂着「已选 1 项 · 0 B」（2026-12-19）

- 现象：磁盘清理页勾选一个文件后，底部出现「已选 1 项 · 70.0 MB」和「移到回收站 / 清除选择」。复核还在跑时页面每 1.5 秒拉一次 `/disk/status`；如果这一行被复核/另一个标签页移走了，下一次刷新后列表里已经没有这个文件、也没有任何勾选框，但底部选择条仍写着「已选 1 项 · 0 B」。此时点「移到回收站」什么都不会发生（`askDiskClean` 取 `rows.filter(diskSel.has)` 得到空数组后静默 return，连提示都没有），用户只会以为按钮坏了。深度清理页早有随 `deepJob` 变化修剪 `deepSel` 的 effect（`lib/client.js:1658-1670`），磁盘页却漏了同样的逻辑。
- 原因：`diskSel` 只在用户点勾选时增减，以及扫描/移动成功后整体清空。轮询返回的新 `disk.rows` 交给 `setDisk` 后，没有任何地方按当前 `rows` 修剪 `diskSel`。服务端在复核或别的标签页移动文件后不再返回该行，于是 selection 里留下幽灵 key，统计条按交集求和为 0 B。
- 修复（`lib/client.js`）：紧接轮询 effect 之后新增一个 `useEffect(..., [disk])`：当 `diskSel` 非空时以 `disk.rows` 的 `key` 建 `live` 集合，仅保留仍存在的 key；没有变化时返回原 Set（不触发额外渲染）。行为与 `deepSel` 的修剪保持一致；`askDiskClean` / 后端校验不变。
- 回放测试（先红后绿）：`test/browser/server.mjs` 新增 `DISK_STATE=pruneSel` 与模块变量 `DISK_PRUNED`。该模式下 `/disk/status` 返回 `state:'running'` 的 job，页面因此持续每 1.5 秒轮询；请求带 `?prune=1` 后 `DISK_PRUNED=true`，之后的状态里 `rows` 去掉 `disk:c:\users\me\appdata\local\temp\msi9f2.tmp`，`tiers.safe` 同步减去 1 项 / 73,400,320 B。`test/browser/check.mjs` 新块 `PORT+28`：打开 `?mode=disk&stop=6000` → 等正文含 `msi9f2` → 点第一个无 `aria-label` 的复选框（该临时文件）→ 断言出现「已选 1 项」（实际为「已选 1 项 · 70.0 MB」）→ 在页面里 `fetch('/plugins/dsh-sweeper/disk/status?prune=1')` → 等下一次轮询后 `msi9f2` 从正文消失 → 断言正文不再含「已选 」、未勾选行数为 0、不存在「清除选择」按钮。
- 红（未改 `lib/client.js`，Node 24 跑 `test/browser/check.mjs`）：新增 6 条断言里前 4 条通过，最后 2 条 FAIL、`2 check(s) failed`、exit 1——`a selection whose row vanished in a refresh is dropped instead of showing 已选 1 项 · 0 B: 已选 1 项 · 0 B` 与 `no selection control outlives the row it pointed at: {"checked":0,"clear":true}`。
- 绿与反向：修复后 `test/browser/check.mjs`（Node 24）**205 PASS / 0 FAIL** / `tab regression check OK` / exit 0。反向验证 `git checkout -- lib/client.js`（保留 mock 与 check）→ 203 PASS、同样 2 条 FAIL、exit 1；恢复修复后重跑仍为 205 PASS / 0 FAIL。
- 全量：`scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`；`test/messages.mjs` → 97/97；`scripts/selfcheck.mjs` → self-check OK；19 个 `test/*.mjs` 全部 exit 0（含 bookkeeping、disk-state 27 checks、trash、route-fields）。本次改动文件：`lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（纯客户端修复，不改宿主路由；以 `selftest-out.json` 的 `error: null` 与各步 ok 作回归）。

## 深度清理移走的文件，扫描结果页不再继续提供（2026-12-20）

- 现象：在深度清理页对模型挑出的文件点「全部清理」→ 确认 → 提示「已移到回收站：3 个文件（1.7 KB）」，但切到「扫描结果」仍列着 `launch-p4b.ps1`、`probe.sh` 这些刚移走的文件；再点清理只会报文件已经不在了。同源遗漏：磁盘清理页移到回收站（v1.9.8 已让宿主从报告/复核建议/深清清单忘掉路径，但页面不重新取报告）、模型复核页清理「模型建议」的文件（只过滤了页内的建议列表）。只有回收站批量/单批彻底删除后重取报告是 v1.9.14 修的，而三处把文件移到回收站的路径都只调用了 `loadTrash()`。
- 原因：宿主 `/delete`（含 `deep` / `extra` 分支）和 `/disk/delete` 成功后都会调用 `forgetPaths(result.movedPaths)`，从已发布的报告和保留的深度分析结果中删掉这些路径；但客户端 `lib/client.js` 的 `doDeepClean` 仅用响应的 `res.deep` 更新深度面板、`doDiskClean` 只更新 `disk.rows`、`cleanExtra` 只过滤 `review.extra`，都没有重新 `GET /report`，也没有在已有 `deepJob` 时重取 `/deep/status`，其它页签停留在旧快照。
- 修复（`lib/client.js`）：新增 `refreshAfterMove(keepReview)`：调用 `load(false, keepReview === true)` 重取报告，并在已有 `deepJob` 时 `GET /deep/status` 后用 `setDeepJob(d.job)` 更新（与回收站彻底删除后的刷新一致）。`doDeepClean` 在 `n > 0` 时调用 `refreshAfterMove(false)`；`doDiskClean` 在 `moved > 0` 时调用 `refreshAfterMove(false)`；`cleanExtra` 在 `gone.size > 0` 时调用 `refreshAfterMove(true)`（模型建议的结果只存在页面内存，保留 `review` 并沿用已有的局部过滤）。只移动 0 个文件时不触发刷新，避免无谓请求；`doPurgeAll` / `doPurge` 的刷新逻辑不动。
- 回放测试（先红后绿）：`test/browser/server.mjs` 新增 `DEEP_CLEAN=1`：`keptJob()` 的 `sweep`/`optional` 过滤掉 `PURGED` 中已移动的路径；`POST /delete` 且 `body.deep === true` 时只移动请求 keys 中仍在保留深清结果里的项、计入 `PURGED`，响应 `batch` / `moved` / `movedBytes` / `tiers` / `items` 与更新后的 `deep: keptJob()`；`/report` 已有按 `PURGED` 过滤。`test/browser/check.mjs` 新块 `PORT+29`（`KEEP_JOB=1 DEEP_CLEAN=1`）：打开 `?mode=tab&tab=deep&keepJob=1&stop=6000` → 等「本次分析」与「全部清理」→ 点「全部清理」→ 等确认框含「移到回收站」→ 点确认 → 等 toast「已移到回收站」→ 轮询 `__log` 断言 `/report` 计数增加 → 点「扫描结果」标签 → 断言仍列着未移动的 `graph-restore.ts`，且不再出现 `launch-p4b.ps1` / `probe.sh`。
- 红（未改 `lib/client.js`，Node 24 跑 `test/browser/check.mjs`）：恰好 2 条新 FAIL、exit 1——`the page re-reads the host report after a deep clean: /report 1 → 1` 与 `no file moved by the deep clean is still offered on the report tab: launch-p4b.ps1, probe.sh`。
- 绿与反向：修复后 `test/browser/check.mjs`（Node 24）**214 PASS / 0 FAIL** / `tab regression check OK` / exit 0。反向：`git checkout -- lib/client.js`（保留 mock 与 check）→ 212 PASS、同样 2 条 FAIL、exit 1；恢复 UTF-8 无 BOM 补丁后重跑 214 PASS / 0 FAIL。
- 结构断言：`test/bookkeeping.mjs` 追加 10 条——唯一 `refreshAfterMove` 辅助函数含 `load(false, keepReview === true)` 与 `/deep/status` → `setDeepJob(d.job)`；`cleanExtra` 在 `gone.size > 0` 调 `refreshAfterMove(true)`；`doDiskClean` 在 `moved > 0` 调 `refreshAfterMove(false)`；`doDeepClean` 在 `n > 0` 调 `refreshAfterMove(false)`。

## 回收站批次只剩半份日志时，恢复会删掉没有记录的文件（2026-12-20）

- 现象：一次搬多个文件，搬到一半崩溃时可能 journal 已经记了几条、后面的 payload 却还没写进记录：`manifest.entries` 是空的，`journal.jsonl` 只有 `0001-recorded.txt`，同目录还躺着没有原位置记录的 `0002-unrecorded.txt`。以前 `listBatches()` 算出的 `count: 1`、`bytes: 8`、`stranded: false`，页面照常给出「恢复」；`restore()` 把记录过的 `0001` 搬回原处，然后对整个批次目录 `rm -rf`，没记录的那份也随之永久消失（没有 manifest/journal 可找回）。单测复现时拒绝恢复之后，读 `0001` 直接 ENOENT，因为它已经被搬走、`0002` 也没了。
- 原因（`lib/trash.js`）：`entriesOf()` 在 `manifest.entries` 为空时从 journal 读记录，但列表的 `if (!count)` 只在 `count === 0` 时才调用 `strayNames(dir)` 找无记录文件；`restore()` 也只在 `manifest.entries.length === 0` 时才看 strays。于是「有记录 + 有没记录」的半份批次被当作正常批次，stranded 为 false，恢复只搬走认识的条目后把整批删除。`strayNames(dir)` 原本把所有不是 manifest/journal 的文件都叫 stray，也必须先排除已知条目。
- 修复（`lib/trash.js`）：`strayNames(dir, entries = [])` 新增 `recorded = new Set(entries.map(e => e && e.rel).filter(Boolean))`，只返回 `!recorded.has(n)` 的多余文件（仍然跳过 `manifest.json`、`manifest.json.tmp`、`journal.jsonl`）。`listBatches()` 无论 `count` 是否为 0 都用 `strayNames(dir, entries)` 检查：有 stray 就逐个 `lstat`（目录递归 `countFiles`）把它们计入 `count/bytes` 并把 `stranded = true`。`restore()` 改为 `if ((await strayNames(dir, manifest.entries)).length) throw ... 'this batch has no record of where its files came from; purge it to discard them'`（409，文案不变）。于是部分记录的批次显示「没有记录」，`lib/client.js` 已有的 `b.stranded` 禁用恢复按钮并只允许整批彻底删除；整批 purge 仍然按设计删掉目录里的全部 payload。
- 单测（先红后绿，`test/trash.mjs`）：在 orphan 块后新增夹具——`manifest.json` 的 `entries: []`，`journal.jsonl` 记一条 `{orig: recordedOrig, rel: '0001-recorded.txt', size: 8, ...}`，`0001-recorded.txt` 内容 `recorded`，以及无记录的 `0002-unrecorded.txt`。6 条断言：列表 `count === 2` 且 `stranded === true`；`restore(partialId)` 抛 409；拒绝后两份 payload 都还在；`recordedOrig` 没被创建；`purge(partialId)` 仍能清掉。未修时 `node test/trash.mjs` 前 3 条 ✗（`count:1, bytes:8, stranded:false` 等）+ 随后 `Error: ENOENT ... 0001-recorded.txt`，exit 1；修后 `trash OK`、exit 0。反向：把修好的 `lib/trash.js` 拷到 `..\.tmp\trash.fixed.js` 后 `git checkout -- lib/trash.js`（保留测试）→ 同样 3 ✗ + ENOENT、exit 1；拷回修好的文件 → `trash OK`、exit 0。
- 回归：只改 `lib/trash.js` 时 `test/bookkeeping.mjs` 的旧结构断言把 `movedBytes` 的写法写死，改 `answerAsk` 后更新为「累加宿主返回的 `res.movedBytes`（`Number.isFinite` 时）」，并追加 2 条：`answerAsk` 在把 key 记进 `moved` 之前必须检查 `(res.moved || []).includes(key)`，没有移动时须有 `tone: 'warn'` 和「没有文件被移动」的提示。最终 `node test/bookkeeping.mjs` → `bookkeeping OK`、exit 0。

## 复核「待你决定」里点清理，文件其实没动过却说「已移到回收站」（2026-12-20）

- 现象：在模型复核的「需要你决定」里，对某条不确定文件点「清理」。如果它已经在别处被清理过（另一个标签页、你手动删了、或你已经还原了），宿主 `/delete` 返回 200 但 `moved: []`、`failed: [{path, reason: 'gone'}]`；页面却弹出绿色的「已移到回收站，可在『回收站』里恢复。」，把这条问题从「需要你决定」删掉，并把「已移入回收站 1 项 1.7 KB」「待你决定 1 项」一起改成了假数字。文件从没进回收站，问题也不能再答（少了一条待决项）。
- 原因（`lib/client.js` 的 `answerAsk(key, clean)`）：`await post('/delete', {...})` 的返回值被整个丢掉。代码默认请求成功就一定移动了 key：无条件 `setReview` 去掉这条 ask、`moved.concat([key])`、`movedBytes + asked.size`，弹成功 toast 并 `load(false, true)` / `loadTrash()`。宿主对「条目不存在（refused）」「存在但文件已消失（failed reason gone）」都返回 200，只有 `res.moved` 才代表真的移动了。
- 修复（`lib/client.js`）：收到响应后先判 `if (!(res.moved || []).includes(key))`，取 `res.failed[0].reason` 或 `res.refused[0].reason`，用 `setToast({ tone: 'warn', text: '没有文件被移动' + (why ? '：' + humanReason(why) : '') })` 后直接返回：不删 ask、不增 `moved`/`movedBytes`、不说成功、不重取报告（宿主这份报告里该文件还在，问题和状态保持真实）。只有确实移动了才执行原来的 `setReview(...)`；`movedBytes` 优先累加宿主算好的 `res.movedBytes`（`Number.isFinite` 时），否则退回 `asked.size`；成功 toast、`load(false, true)`、`loadTrash()` 留在成功分支。
- 回放测试（先红后绿）：`test/browser/server.mjs` 在 `ASK_KEEP=1` 的 `/delete` 分支里加 `ASK_GONE=1`：在改 `PURGED` 之前直接 200 返回 `{batch:null, moved:[], movedBytes:0, failed: keys.map(key => ({path: 该条 path, reason:'gone'})), refused:[], tiers: askTiers(live), items: live.length}`，`/report` 的状态不变（该条仍显示）。`test/browser/check.mjs` 新块 `PORT+30`（`ASK_KEEP=1 ASK_GONE=1`，`?mode=tab&tab=review&stop=9000`）：等「让模型复核」→ 点 → 等「需要你决定」和 `late-cache.json` → 断言 2 张「模型问：」卡 → 点含 `graph-restore.ts` 那张卡的「清理」→ 等 `.sw-toast` 出现「已移到回收站」或「没有文件被移动」→ 断言 toast 含「没有文件被移动」且不含「已移到回收站」→ 等 500 ms → 断言仍 2 张 ask（含 `graph-restore.ts`）、含「待你决定 2 项」、不含「已移入回收站 1 项」。
- 红（未改 `lib/client.js`，Node 24 跑 `test/browser/check.mjs`）：5 条新 FAIL、exit 1——`a review cleanup that moved nothing says so: 已移到回收站，可在「回收站」里恢复。`、`and does not claim the gone file moved to the trash: 已移到回收站，可在「回收站」里恢复。`、`the question whose file was already gone stays on screen: 1 left`、`the review still counts both questions open after the failed cleanup: 待你决定 1 项 …`、`the failed cleanup is not counted in the moved stat: 已移入回收站 1 项 1.7 KB 待你决定 1 项 …`。
- 绿、反向与复跑：修复后 `test/browser/check.mjs`（Node 24）**222 PASS / 0 FAIL** / `tab regression check OK` / exit 0。反向：把修好的 `lib/client.js` 拷到 `..\.tmp\client.answerask.fixed.js`，`git checkout -- lib/client.js`（保留 mock/check/bookkeeping）→ 同一批 5 条 FAIL、exit 1；拷回修复版后复跑，第一次遇到上一轮 ASK_KEEP 块在页面水合（SSR 文本已出现但 React 还没挂上 click handler）前 `button.click()` 变成空操作，导致 9 条后续断言 FAIL；该块与本次新块在点「让模型复核」前各加 `await wait(500)` 等水合完成，再跑 **222 PASS / 0 FAIL**、exit 0。修复后未再改产品代码。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，19 个 `test/*.mjs` 全部 exit 0（含改过的 `bookkeeping`、`trash`，以及 `disk-state`、`route-fields`）。本轮改动文件：`lib/trash.js`、`lib/client.js`、`test/trash.mjs`、`test/bookkeeping.mjs`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮修复在 `/restore` 与 `/delete` 的客户端响应处理上，不新增宿主路由）。

## 真实宿主的 409 丢掉 `stale` 字段，页面不会自动重扫（2026-12-21）

- 现象：页面承诺在列表过期（另一个标签页重扫、磁盘页刷新、模型复核途中报告被重扫）时提示一句并自己重扫。真实宿主却只返回 `{"error":"…"}`，客户端 `lib/client.js` 在 `/delete`、`/restore`、`/purge`、磁盘页请求和 `/review` 的回调里都检查 `err.status === 409 && err.data && err.data.stale`，所以这条分支从未在真实宿主触发：用户只看到红色失败卡，清单仍是旧的，模型复核过期还可能留下一屏已作废的结果。
- 原因一（`lib/index.js` `handle()` 的 catch）：`fail(409, message, { stale: true })` 确实把 `stale` 挂在 Error 上（`/delete`、`/restore`、`/purge` 等共用 `requireToken`，磁盘路由也这样抛），但统一出口写死了 `{ error: ... }`，把所有附加字段丢掉，真实响应没有 `stale`。
- 原因二（`lib/index.js` `/review`）：模型返回后检查 `state.token !== tokenAt` 时直接 `sendJSON(res, 409, { error: ... })`，同样没有 `stale: true`；而 `test/browser/server.mjs:521` 的 mock 却手工加了 `stale: true`，`test/browser/check.mjs:291-297` 因此一直对着真实宿主不会发出的响应形状通过。
- 修复：`handle()` 的 catch 先放 `error`，再复制 `err` 的自有可枚举字段（`status` 除外）进响应体，`stale: true` 终于到达客户端；`/review` 的过期响应显式 `{ error, stale: true }`。这不是把其它 409 都当过期：`a review is already running` 之类的拒绝仍不带 `stale`，客户端照旧显示普通错误。
- 路由级回归测试（先红后绿）：新增 `test/routes.mjs`，用假的 `webServer` 和假 `llm` 真正驱动 `apply(ctx)` 注册的处理器：先向 `/delete` 发旧 token（`state.report` 已发布、`state.token` 是新 token），再启动 `/review`（真实 `review()` 等模型流时测试把 token 换成新值，然后放行模型返回 `K i1`）。修前 `node test/routes.mjs` exit 1，7 条中 2 条红：`stale token response carries stale:true {"error":"this list is out of date because the report was refreshed elsewhere; scanning again"}`、`in-flight review stale response carries stale:true {"error":"the report changed while the model was reading it; nothing was moved — rescan and try again"}`；普通错误文案与「复核在跑/结束后清标志」5 条 ok。修后 `routes OK`、exit 0。
- 反向验证：把修好的 `lib/index.js` 拷到 `..\.tmp\index.fixed.js`，`git checkout -- lib/index.js`（保留 `test/routes.mjs`）→ 同样 2 条 FAIL、exit 1；拷回修好的文件再跑 `routes OK`、exit 0。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，20 个 `test/*.mjs` 全部 exit 0；Node 24 跑 `test/browser/check.mjs` → **222 PASS / 0 FAIL**、`tab regression check OK`、exit 0。本轮改动文件：`lib/index.js`、`test/routes.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录；尤其 `stale-token` 步骤现在会实际读到 `stale: true`，是对统一错误出口修复的真实运行佐证。

## 重扫之后仍显示的模型建议一点「清理」就说「不在当前模型建议里」（2026-12-21）

- 现象：模型复核除了给规则清单里的文件评档，还会在「模型建议」里列出它在清单外发现并复核通过的新候选（例如 `.tmp` 里的旧临时文件），每条有「清理」按钮。此后另开标签页重扫、磁盘页刷新或点了重新扫描，报告变了：页面保留旧复核并在上面提示它基于旧的扫描，模型建议的行和「清理」按钮也还在。点「清理」，宿主返回 200 但 `moved: []`、`refused: [{ reason: 'not in the current model proposals' }]`，文件没有被移动；那些仍摆在页面上的建议全部作废，只能重新让模型看一遍。
- 原因（`lib/index.js` 的 `publish()` / `vetProposals()`）：`/report` 重扫后发现报告与上次不同（`!sameReport`）就换 `state.token`。在同一个分支里虽然按注释保留了深度清理的结果（只把 `deepPlan` 置空），却把 `state.extra` 重置为空的 `{ sweep: [], optional: [], rejected: [], byKey: new Map() }`。页面手里的旧复核仍是那份 `state.extra` 产生的；`/delete` 的 `extraPick` 从 `state.extra.byKey` 查 key，自然查不到。另有一个同源的小洞：`vetProposals()` 往 `state.extra.sweep/optional` 放条目时没有带上 `h.mtime`，而 `lib/trash.js` 的 `quarantine()` 只在 `item.mtime != null` 时才做「modified since the scan」的修改时间复核；保留更多建议之后，这个已过期的字段会让修改时间检查失效（大小仍在复核）。
- 修复（`lib/index.js`）：`!same` 分支只换 token 并作废 `deepPlan/deepPlanAt`（它的计数是计划时 `stat()` 的结果），不再清空 `state.extra`。模型复核的建议和深度清理结果一样属于磁盘事实，不是某一份报告；页面仍显示它们时，点下去必须还能处理。保留不等于放开：`checkProposal()` 已在产出时确认过路径、普通文件、非链接、大小和 git 状态，真正移动时 `quarantine()` 还会逐条复核文件存在、不是受保护根、普通文件、`size` 与 `mtime`（相差超过 1000 ms 就拒绝并保留原文件）；mtime 校验所需的 `mtime: h.mtime` 现在也随验证过的建议一起保存。
- 路由级回归（`test/routes.mjs`，先红后绿）：为会真实移动一个文件的这段测试把 `DSH_HOME` 指向临时目录、假 `sessions/sessionPersistence` 返回空清单，新增 GET helper 走真正注册的 `/plugins/dsh-sweeper/report?refresh=1`。先放一份带一个旧条目的 `state.report` 和一条验证过的 `state.extra` 模型建议（临时文件 `old-hint.tmp` 8 字节，带 `mtime`），`refresh=1` 重扫得到不同报告：断言 200、返回新 token、`state.extra.sweep.length === 1 && state.extra.byKey.has('hint-key')`；再带新 token 发 `POST /delete { keys:['hint-key'], confirmed:true, extra:true }`：断言 200、`moved` 含该 key、`refused` 为空、文件确实已被移走、临时目录随后清理。未改服务端时 3 条 FAIL（`a changed rescan keeps the validated model proposals {"sweep":0,"byKey":0}`、`a kept model proposal can still be cleaned after the rescan` 返回 `refused … not in the current model proposals`、`cleaning the kept proposal moves the file it names`），`routes: 3 check(s) failed`、exit 1；修后 12 条 ok、`routes OK`、exit 0。
- 反向验证：把修好的 `lib/index.js` 拷到 `..\.tmp\index_fixed_extra.js`，`git checkout -- lib/index.js`（保留新测试）→ 同样 3 条 FAIL、exit 1；拷回修复版再跑 `routes OK`、exit 0。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，20 个 `test/*.mjs` 全部 exit 0；Node 24 跑 `test/browser/check.mjs` → **222 PASS / 0 FAIL**、`tab regression check OK`、exit 0（修复后连跑两次稳定）。本轮改动文件：`lib/index.js`、`test/routes.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录。

## 深度清理的 4,000 条写入记录上限会把最新文件丢掉（2026-12-21）

- 现象：一次很长的对话可能写入几千上万个文件，深度清理只送每段对话 40 个候选并告诉我们还有多少没发送。但 `lib/deep.js` 的 `MAX_ARTIFACTS = 4000` 是「满了就不再记」：第 4,001 条写入记录开始被静默忽略，而 `candidatesOf()` 又对剩下的按修改时间升序取 `slice(0, 40)`，于是送出去的永远是 4,000 条里的最旧 40 个；对话最近真正在用的 `.scratch` 文件连候选都不是，页面上的「另有 N 个没发送」也不会解释这件事。
- 修复：`describeSession()` 的写入记录改成一个大小为 `MAX_ARTIFACTS` 的环形缓冲：满了以后用新记录覆盖最旧的一条，并累加 `info.artifactsDropped`；`candidatesOf()` 改 `out.slice(-40)` 取最新的 40 个；候选数组带非枚举的 `dropped` 计数；`buildDigest()` 明说「这段对话的写入记录太多，只保留了最近 4000 条；更早的 N 条没有纳入候选，清单可能不完整」；`planDeep()`、`/deep/plan` 的 `planView` 和运行中的 `deepView`（含 totals）都带上 `dropped`；`DeepPanel` 的会话行在「另有 N 个没发送给模型」后显示「另有 N 条更早的写入记录没纳入」。
- 单元回归（`test/deep.mjs`）：构造 4,001 条 write 调用（`D:\x\.scratch\s0.tmp` … `s4000.tmp`），断言仍只保留 4,000 条且含 `s4000`、不含 `s0`；`artifactsDropped === 1`；`candidatesOf()` 用按尾号给 mtime 的 `virtualStat` 返回 40 个，含 `s4000` 不含 `s0`；`buildDigest()` 含「更早的 1 条没有纳入候选」。修好后 `node test/deep.mjs` → `deep pass OK`、exit 0。反向验证：把 `lib/deep.js` 拷贝到 `..\.tmp\deep.artifacts.fixed.js`，`git checkout -- lib/deep.js`（保留新测试）→ 4 条 FAIL（`artifacts=4000 first=D:\x\.scratch\s0.tmp last=D:\x\.scratch\s3999.tmp`、`undefined`、`n=40 last=D:\x\.scratch\s39.tmp`、`dropped=undefined`），exit 1；恢复后 `deep pass OK`、exit 0。（早期同一次排查还曾在只改缓冲之前的原实现上看到候选检查红 1 条。）
- 浏览器回放：`test/browser/fixtures.mjs` 的第一条深度计划会话加 `dropped: 7`；`test/browser/check.mjs` 的 DeepPanel 断言加 `ok(/另有 7 条更早的写入记录没纳入/.test(deepText), ...)`。Node 24 跑 `test/browser/check.mjs` → **223 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，20 个 `test/*.mjs` 全部 exit 0。本轮改动文件：`lib/deep.js`、`lib/index.js`、`lib/client.js`、`test/deep.mjs`、`test/browser/fixtures.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- CI 首轮（PR #143，Linux 三个 node 任务）在 `test/deep.mjs` 红了一条：新测试把写死 Windows 路径的 `D:\x\.scratch\sN.tmp` 交给 `candidatesOf()`，在 POSIX 上 `normKey()` 不把它当作 `.scratch` 候选，`n=0`。这是测试数据不跨平台，不是产物逻辑；改用 `fsPath.join(os.tmpdir(), 'dsh-sweeper-artifact-tail', '.scratch', 'sN.tmp')` 构造这台机器原生路径后本地 `deep pass OK`，其余断言不变，再推一次看 CI 转绿。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 磁盘「让模型说明」失败或停止后，已经计费的 tokens 从账单消失（2026-12-31）

- 现象：磁盘页的「让模型说明」在模型流报错、超时或被用户停止时，错误或中断提示不显示已经花掉的用量。宿主在流中断前已经上报过 `usage`，但 `lib/disk.js` 的 `askBatch()` 在 catch 里新建错误（取消/超时）或原样重抛时没有带上已累计的 `acc.usage`；`reviewRows()` 只在 `askBatch()` 正常返回后才把 `answer.usage` 加总，也在 catch 的提前 return 里丢掉了错误上的 usage，于是 `job.usage` 和 `disk.review.usage` 都是 0。
- 修复：`askBatch()` 的 catch 统一把 `{ ...acc.usage }` 挂到抛出的错误（`failure.usage`）上，取消/超时文案与普通异常都保留；`reviewRows()` 新增 `addUsage()` 按 input/output/total/reasoning 四项累加，在 `await askBatch()` 后、检查中止之前立即记入 `answer.usage`，catch 开头则先记入 `err.usage`。`lib/client.js` 的 DiskPanel 用 `disk.review.usage.totalTokens` 算出 `reviewSpent`，在 cancelled 和 failed 两种结果卡文字后追加「本次已消耗 N tokens。」（没有 usage 时不显示；done 的原有「这次用了 N tokens」不变）。
- 回归测试：`test/stream-failure.mjs` 新增两条（failed finish 的 askBatch 错误与 `reviewRows` 的 `out.usage` 都保留 20 input / 5 output / 25 total）；`test/disk.mjs` 的 hangCtx、quietCtx 先 yield usage 3 in / 2 out / 5 total，新增三条（停止 review 的 usage.total=5、cancelled askBatch 错误带 usage.total=5、静默结束的流也保留 5）；`test/routes.mjs` 设置假 LLM 的 reviewUsage=1100（900 in / 200 out）并令流失败，断言 `/disk/review` 启动的任务最终 state done、failed=1、usage 总量 1100/900/200（job 与 `disk.review` 都对）；`test/browser/server.mjs` 的 `reviewFailed|reviewCancelled` 模式都带 usage 1100，`test/browser/check.mjs` 新增 failed 回放（PORT 原模式）与 cancelled 回放（PORT+39）两条断言，正文必须出现「本次已消耗 1,100 tokens」。
- 先红（Node 24）：`test/stream-failure.mjs` exit 1、2 条失败；`test/disk.mjs` exit 1、3 条断言失败（usage 都是 0）；`test/routes.mjs` exit 1、2 条 FAIL（`state:done, failed:1, usage:0`）；`test/browser/check.mjs` exit 1、**280 PASS / 2 FAIL**（failed 与 stopped 两条新断言）。本轮共 9 条新断言先红。
- 修后（Node 24）：stream-failure、disk、routes 分别 exit 0（`stream-failure OK` / `disk OK` / `routes OK`）；`test/browser/check.mjs` → **282 PASS / 0 FAIL**、`tab regression check OK`、exit 0（首跑仅 failed 新断言因未匹配 humanReason 翻译后的完整原因而红，修正测试正则后全绿，逻辑未变）。
- 反向验证：把修好的 `lib/disk.js`、`lib/client.js` 备份到 `..\.tmp\disk.diskusage.fixed.js` 和 `..\.tmp\client.diskusage.fixed.js`，`git checkout -- lib/disk.js lib/client.js`（保留新测试）后 Node 24：stream-failure 2 条失败、disk 3 条失败、routes 2 条 FAIL、browser **280 PASS / 2 FAIL**（exit 1）；恢复备份后三项单测/routes 全绿、browser 282 PASS / 0 FAIL。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`（98/98）、`node scripts/selfcheck.mjs` → `self-check OK`；Node 24 上 25 个 `test/*.mjs` 全部 exit 0；Node 14 上 CI 清单的 21 个测试全部 exit 0，改动过的 stream-failure/disk 在 Node 14 也 exit 0。
- 本轮改动文件：`lib/disk.js`、`lib/client.js`、`test/stream-failure.mjs`、`test/disk.mjs`、`test/routes.mjs`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 深度清理校验只核对「大小没变」，同长度改写仍被当成原文件（2026-12-23）

- 现象：深度清理的预演候选本来就带着 `mtime`（`candidatesOf()` 在 `lib/deep.js:309` 写入 `mtime: st.mtimeMs`），但模型答完后的 `vetDeepResult()` 只把 `st.size` 和候选的 `size` 比。一个文件被改写成同样字节数（比如脚本里 `aaaa` 改成 `bbbb`）时 `size` 没变，旧判定照样通过校验并出现在可以清理的结果里——模型评价的是改写前的文件。
- 修复：`lib/deep.js` 的 `vetDeepResult()` 在查完大小后同时检查 `Number.isFinite(c.mtime) && Number.isFinite(st.mtimeMs) && st.mtimeMs !== c.mtime`，不同就按同一个原因 `the file changed after the deep plan` 拒绝，不再进入 `sweep` / `optional`。旧测试夹具没有带 `mtime` 的候选仍按原样工作，不会把 `undefined` 误判成变化；生产路径里 `candidatesOf()` 的候选一定带 `mtime`。普通模型复核的 `checkProposal()` 早就在比 mtime（±2s），这次是深度清理这条漏了。
- 回归测试：`test/deep.mjs` 的 `vetDeepResult` 块新增两个文件 `same-size.md`（不动）与 `rewritten-same-size.mjs`（写入 `aaaa` 后把 mtime 调远，再改写成同长度 `bbbb` 并把 mtime 再调远，避免依赖计时器分辨率）。候选快照用 `statSync` 取 `mtimeMs` 通过 `candFixture` 的 extra 带入。断言未变的文件仍能通过校验、同长度改写则进入 `rejected`（原因 `the file changed after the deep plan`）且不在 `sweep` / `optional` 里。
- 先红：Node 24 `node test/deep.mjs` → exit 1，两条失败：`an unchanged file still passes vetting by its saved mtime`（两个文件都在 sweep 里）与 `a same-size rewrite is rejected because its mtime changed`（`rejected` 为空）。修复后 `deep pass OK`、exit 0。
- 反向验证：把修好的 `lib/deep.js` 备份到 `..\.tmp\deep_mtime_fixed.js` 后 `git checkout -- lib/deep.js`（保留新测试）→ `exit=1`，同样两条失败；恢复备份后 `deep pass OK`。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，23 个 `test/*.mjs` 全部 exit 0；Node 24 浏览器回放 **268 PASS / 0 FAIL**、`tab regression check OK`、exit 0。本轮改动文件：`lib/deep.js`、`test/deep.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 复核等模型建议校验时被重扫，旧报告的建议仍被装进新列表（2026-12-23）

- 现象：模型复核答完后，宿主在 `vetProposals(...)` 里异步校验模型提出的文件建议（`checkProposal` 会 `await gitTracked(...)`）；如果另一处扫描在这段等待中换掉了报告和令牌，旧复核恢复后仍然写入 `state.extra`，并继续用旧报告的 `plan.auto` 去移文件，返回 200。页面看到的建议属于已经被替换掉的列表。
- 原因：`/review` 在 `await review(...)` 后检查了 `state.token !== tokenAt`，但 `const veto = await vetProposals(out.proposals || {}, report)` 返回后没有再检查；后续的 `state.extra = ...` 与自动清理分支直接使用了旧报告的结果。
- 修复：`lib/index.js` 在 `await vetProposals(...)` 之后再次检查令牌；变了就 `sendJSON(res, 409, { error: 'the report changed while the model was checking its proposals; nothing was moved — rescan and try again', stale: true })` 并返回。此时尚未安装 `state.extra`，也没有调用 `quarantine`。
- 测试：`test/routes.mjs` 新增异步关卡：桩掉 `scan._internal.gitTracked` 让它停在 promise 上，`llm` 回 `A x1` 产生一条 `sweep` 建议，确认进入 `vetProposals` 后把 `state.token` 换掉再放行。断言响应 409 且带 `stale:true`、没有安装这轮旧建议（`state.extra` 哨兵保持不变）、`state.reviewing` 已复位。
- 先红：Node 24 `node test/routes.mjs` → exit 1、**3 条失败**（`a review whose report changed while vetting returns 409` 实际 200、`the late-vetting rejection carries stale:true`、`the late-vetting rejection does not install the old proposals`）。修后 `routes OK`、exit 0。
- 反向验证：把修好的 `lib/index.js` 备份到 `..\.tmp\index_vetfix.js` 后 `git checkout -- lib/index.js`（保留新测试）→ exit 1、**3 条失败**；恢复备份后 `routes OK`。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，23 个 `test/*.mjs` 全部 exit 0；Node 24 浏览器回放 **268 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 本轮改动文件：`lib/index.js`、`test/routes.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 工具循环用尽六轮预算才回落时，前六次调用的 tokens 与工具轮数从账单消失（2026-12-23）

- 现象：深度清理的带工具循环把 6 轮预算用完后仍没有给出 S/O/K 判定，`runDeep` 会回落到单条提示词。上一轮已经让「中途抛错」的情形把 `usage` 计数带上，但「预算用尽」这个分支抛出的是一个不带 `usage` 的新错误：`spent` 为空，回落成功后行里只有单提示词那次（实际 50/5），`turns`/`calls` 为 0，`totals.tokens {input:50,output:5}`；回落也失败时同样只显示 50/5。前面 6 次已经发生的调用（每次 100/10，共 600/60）从账单和工具轮数里消失了，页面把花过的钱报少。
- 原因：`lib/deep.js` 的 `runDeep` 在 `!audited.finished && decided === 0` 时执行 `throw new Error('the model used its tool budget without answering')`，没有把 `audited.usage`、`audited.turns`、`audited.calls` 附在错误上；之后的 `catch (err)` 只认 `err.usage`，记不到 `spentTurns`/`spentCalls`；成功回落返回 `{...single, ok:true, usage, fallback:true}` 没有 `turns/calls`；失败合并出 `failure.usage` 后也没有附 `turns/calls`。
- 修复：`lib/deep.js` 的预算耗尽错误附上 `err.usage = audited.usage || null`、`err.turns = audited.turns || 0`、`err.calls = audited.calls || 0`；`spent` 同时记下 `spentTurns`/`spentCalls`；成功回落返回 `turns: spentTurns, calls: spentCalls`；回落也失败时把两者附在最终 `failure` 上，让 `runPool` → `onResult` 的失败行也能显示工具轮数和完整用量。
- 先红（只改 `test/deep-usage.mjs`，未改 `lib/deep.js`）：新增脚本让工具循环连续 6 轮调用 `list_dir`（每次 usage 100/10），然后回落 `{usage:[50,5], text:'S i1 | old artifact'}`。`node test/deep-usage.mjs` exit 1，3 条失败：`the fallback bill includes all six tool-loop turns {"inputTokens":50,"outputTokens":5,...}`、`the answer records the tool turns it actually used {... "turns":0,"calls":0,"usage":50/5}`、`the pass total includes the budget-exhausted turns {"input":50,"output":5}`。
- 修后（Node 24）：`deep-usage OK`，断言行 `usage 650/65`、`turns 6`、`calls 6`、`totals.tokens {input:650,output:65}`；再补「预算耗尽 + 回落也失败」脚本（6×100/10 加 50/5 失败），断言失败行 `usage 650/65`、`turns 6`、`calls 6`、`totals.tokens` 同样为 650/65，同时断言第一次「工具循环失败」的会话保留 `turns 1`。共 19 条断言。Node 14.21.3 也 `deep-usage OK`。
- 反向验证：`git diff -- lib/deep.js` 存入 `..\.tmp\deep_budget.patch` 后 `git checkout -- lib/deep.js`（保留新测试）→ `deep-usage` exit 1，**7 条失败**：`a failed conversation keeps the tool turn it used 0`、`the fallback bill includes all six tool-loop turns`、`the answer records the tool turns it actually used`、`the pass total includes the budget-exhausted turns`、`the row fails but keeps the whole bill after a failed fallback`、`the failed row records the six tool turns it used`、`the pass total keeps the budget-exhausted turns after failure`。`git apply ..\.tmp\deep_budget.patch` 后重新跑 → `deep-usage OK`、exit 0。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`；`node test/messages.mjs` → `messages pass OK`；`node scripts/selfcheck.mjs` → `self-check OK`；23 个 `test/*.mjs` 全部 exit 0；Node 24 浏览器 `test/browser/check.mjs` → **268 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 本轮改动文件：`lib/deep.js`、`test/deep-usage.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录。

## 深度规划途中磁盘变了，旧计划仍被当成新计划缓存并拿去启动（2026-12-22）

- 现象：`/deep/plan` 与 `/deep/start` 都要先 `await planDeep(...)`（读会话日志、逐段 `stat()` 候选文件），再决定是否把结果写进 `deepPlan` 缓存。如果规划期间发生清理或重扫，`noteDiskChanged()` 已经把 `deepPlanAt` 归零，但 await 返回后路由仍无条件 `deepPlan = plan; deepPlanAt = Date.now()`，把按旧盘算出的计划重新标成 fresh。之后 `/deep/plan` 会命中这份缓存（`cached: true`），`/deep/start` 也可能按它把已移走文件所在的会话送进付费模型调用。
- 原因：缓存失效只清时间戳，没有版本号；异步规划开始前记下的「旧盘」与 await 之后的磁盘状态无法区分。`/deep/start` 的 `planFresh` 也在 await 前判断，同样挡不住规划途中落地的清理。
- 修复：`lib/index.js` 新增 `deepPlanGen` 计数器，`noteDiskChanged()` 与 `publish()` 的 `!same` 失效分支都 `deepPlanGen += 1`；新增 `planDeepFresh(opts)`：记下当前 gen 后 `await planDeep`，若 gen 变了就重算一次，连续变化则 `throw fail(409, 'the disk changed while planning; try again')`。`/deep/plan` 与 `/deep/start` 的两处规划调用都改走它；`lib/client.js` 的 `REASONS` 补上该 409 的中文映射「规划的时候磁盘又变了，请再试一次」。
- 回归测试：新增 `test/deep-plan-race.mjs`（Node 14 兼容，临时 `DSH_HOME` 与临时工作目录，真实 `apply` + 路由处理器，gated `sessionPersistence.open` 卡住第二段会话，真实文件经 `/delete` 移入回收站）。场景一：`GET /deep/plan?refresh=1` 规划中移走 session-a 的文件，放行后返回的计划里 session-a `candidates === 0`，下一次 `GET /deep/plan` 为 `cached: true` 且仍为 0。场景二：`POST /deep/start`（`refresh:true, consent:true, maxSessions:1, concurrency:1, agent:false`）规划中移走文件，放行后返回 202 jobId，轮询 `/deep/status` 到结束，`job.sessions` 只有 `session-b`。共 9 条 `ok`，`deep-plan-race OK`；Node 24 与系统 Node 14 都通过。
- 先红：未修 `lib/index.js` 时 `node test/deep-plan-race.mjs` → `exit=1`，3 条失败：`FAIL the plan returned after the cleanup does not count the moved file {"candidates":1}`、`FAIL the next plan no longer counts the file that was moved {"candidates":1}`、`FAIL the started pass does not include the session whose file was moved ["session-a"]`。
- 反向验证：把修好的 `lib/index.js` 备份到 `..\.tmp\index.deepplan.fixed.js`，`git checkout -- lib/index.js`（保留新测试）→ 同样 3 条失败、`exit=1`；复制回备份后 `deep-plan-race OK`、exit=0。
- 测试接入：`scripts/preflight.mjs` 的 `FILES` 加入 `test/deep-plan-race.mjs`（preflight 现在报 `cross-platform guards OK (11 test files + 11 lib files)`）；`.github/workflows/ci.yml` 的语法检查列表加入该文件，并新增步骤 `A deep plan invalidated while in flight is rebuilt` 运行 `node test/deep-plan-race.mjs`。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (11 test files + 11 lib files)`；`node test/messages.mjs` → `server messages: 98, mapped: 98`、`messages pass OK`；`node scripts/selfcheck.mjs` → `self-check OK`；22 个 `test/*.mjs` 全部 exit 0；Node 24 `test/browser/check.mjs` → **268 PASS / 0 FAIL**、`tab regression check OK`、exit 0。本轮改动文件：`lib/index.js`、`lib/client.js`、`test/deep-plan-race.mjs`、`scripts/preflight.mjs`、`.github/workflows/ci.yml`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null`；本轮无新增宿主路由）。

## 另一标签页已永久删除的批次，再点「彻底删除」只说正在刷新，扫描结果和深度清理却还挂着旧行（2026-12-22）

- 现象：两个标签页都开着回收站，另一页先把 `mreplay1-aaaaaa` 这批彻底删掉；本页再点它的「彻底删除」→ 确认。宿主 `/purge` 读不到该批，回 404 `that batch is already gone`，页面的 `doPurge` catch 里 `setDialog(null)`、toast「这一批已经不在回收站里了，正在刷新。」然后只 `loadTrash()`。回收站列表里的卡片消失了，但「扫描结果」页仍列着刚被另一页永久删掉的 `launch-p4b.ps1`、`probe.sh`；保留的深度分析结果也仍列着它们。提示语说「正在刷新」，实际只刷新了回收站。
- 原因：`doPurge`/`doPurgeAll` 成功分支会 `load(false)` 重取报告，有 `deepJob` 时还会重读 `/deep/status`；但 404 分支只有 `loadTrash()`。另一个标签页的 permanent delete 已经在宿主侧 `forgetRestored` 清掉报告、`state.extra` 与保留的 deepJob，本页不重读就永远拿不到新数据。
- 修复：`lib/client.js` 在 `doPurge` 的 `err.status === 404` 分支里，`loadTrash()` 之后补 `load(false)` 与 `refreshDeepAfterMove()`（与成功路径一致）。`doPurgeAll` 是 `all: true`，宿主没有这种「批次不见了」的 404，保持原来的通用失败提示。
- 浏览器回放：`test/browser/server.mjs` 新增 `PURGE_GONE=1`（与 `PURGE_REPORT=single` 同用）：`/purge` 仍像另一页已经删掉那样把 safe 项从报告/回收站剔除，然后回 404 `that batch is already gone`。`test/browser/check.mjs` 新增 PORT+36 块（`PURGE_REPORT='single' PURGE_GONE='1' KEEP_JOB='1'`，打开 trash、确认保留的 deep job 已加载）：点该批「彻底删除」→ 确认「永久删除」→ 等 toast「这一批已经不在回收站里了，正在刷新。」→ 等 `/__log` 的 report 计数增长 → 切「扫描结果」断言 `launch-p4b.ps1`/`probe.sh` 都没了但仍列着 `graph-restore.ts` → 切「深度清理」断言剩下 `start-p4b-mock.ps1` 而不再列那两条。
- 先红：`exit=1 PASS=265 FAIL=3`，分别是 `a 404 purge asks for a fresh report after promising one: /report 1 → 1`、`after a 404 purge the report tab no longer offers files another tab deleted: launch-p4b.ps1, probe.sh`、`after a 404 purge the kept deep pass no longer offers files another tab deleted: launch-p4b.ps1, probe.sh`。修后 Node 24 `test/browser/check.mjs` → **268 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 反向验证：把修好的 `lib/client.js` 备份到 `..\.tmp\client.purge404.fixed.js` 后 `git checkout -- lib/client.js`（保留 mock 与断言）→ `exit=1 PASS=265 FAIL=3`，失败仍是那三条；把备份复制回去，重跑绿。
- 结构守卫：`test/bookkeeping.mjs` 新增断言：`doPurge` 的 `err.status === 404` 分支里必须同时有 `load(false)` 和 `refreshDeepAfterMove()`。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，21 个 `test/*.mjs` 全部 exit 0（含改后的 `bookkeeping.mjs`）。本轮改动文件：`lib/client.js`、`test/bookkeeping.mjs`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 深度清理只移走一批里的一部分文件时，页面说整批成功，还把没移动的行取消了勾选（2026-12-22）

- 现象：在「深度清理」结果里勾选几项点「全部清理」→ 确认，其中一个文件恰好被别的程序占用（或已经变了）。宿主 `quarantine` 把它放进 `failed`，只把真正移动的项放进 `moved`；`deepJob` 仍保留那个文件。但 `lib/client.js` 的 `doDeepClean` 成功后按 `d.keys` 把整批从 `deepSel` 里删掉，toast 又只看 `res.batch.count` 的移动成功数，显示绿色「已移到回收站：2 个文件（890 B）」——跳过的文件和原因一个字没写，那个文件明明还在列表里（因为 `setDeepJob(res.deep)` 会让它留着），勾选却被清掉了。
- 修复：`lib/client.js` 的 `doDeepClean` 用 `res.moved` 构建 `gone` 集合，只把成功移动的 key 从 `deepSel` 移除；失败/被拒的行继续勾着，方便关掉占用它的程序后直接重试。提示从 `res.failed` 取条数和第一条 `humanReason` 原因（多条写「N 个跳过（原因 等）」），从 `res.refused` 取过期项数；有移动时写「已移到回收站：N 个文件（bytes）…」，一个都没移动时写「没有文件被移动…」。只有确实有文件移动且没有 failed/refused 才是 `success`，否则 `warn`；刷新仍只在 `moved > 0` 时调用 `refreshAfterMove(false)`。
- 浏览器回放：`test/browser/server.mjs` 新增 `DEEP_CLEAN_PARTIAL=1` 分支：在 `DEEP_CLEAN` 的 `/delete` 中固定留下 `sweep` 的第一条 `heldKey`（`launch-p4b.ps1`），其余两条真的移走，返回 `failed:[{path, reason:'the file is still open by another program'}]`，deep 视图里的 `sweep` 只剩不含 `heldKey` 的部分（所以它仍在可选里）。`check.mjs` 新增 PORT+35 块（`KEEP_JOB=1 DEEP_CLEAN=1 DEEP_CLEAN_PARTIAL=1`，在故意放慢的深度页等结果 → 全选 `sweep` 三条 → 确认移入回收站）：断言 toast 同时写出「已移到回收站：2 个文件」「1 个跳过（还有程序在用这个文件，关掉它再试）」；toast 的 border-left 颜色不是成功绿 `rgb(63, 185, 80)`；只有 `选择 launch-p4b.ps1` 仍被勾（`选择 ` 行 checkbox；`全选` 不计入），选择条写「已选 1 项」，只剩的那行仍显示请重试。
- 先红：Node 24 `test/browser/check.mjs` → `exit=1 PASS=255 FAIL=5`，包括 `FAIL a partially failed deep clean reports the moved files and the skipped one: 已移到回收站：2 个文件（890 B）`、`…names why the skipped row stayed`、`…uses the warning tone, not the success green: rgb(63, 185, 80)`、`FAIL only the deep-clean row that failed its move stays selected for a retry: none selected`、`FAIL the deep selection strip still counts the failed row: missing`。修后第一次跑 PASS=259 FAIL=1，是本轮新断言把自动勾上的「全选 模型认为可以无脑删」也数组进去了；断言改成只取 aria-label 以 `选择 ` 开头的 checkbox 后 **260 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 反向验证：把修好的 `lib/client.js` 复制到 `..\.tmp\client.deeppartial.green.js` 后 `git checkout -- lib/client.js`（保留 mock 与断言）→ `exit=1 PASS=255 FAIL=5`，失败仍是上面五条；把备份复制回去（SHA-256 相同）重跑 260 PASS。
- 结构守卫（`test/bookkeeping.mjs`）：旧断言要求 `doDeepClean` 里写死 `if (n > 0) refreshAfterMove(false)`，变量改名后先红在 `a successful deep clean refreshes the report instead of leaving moved rows on it`。改为 `if (moved > 0) …`，并新增两条：`const gone = new Set(res.moved || [])` + `!gone.has(k)` 保证只取消移动成功的行；读取 `res.failed.length` 与「个跳过」保证提示会写失败原因。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，21 个 `test/*.mjs` 全部 exit 0，Node 24 浏览器 **260 PASS / 0 FAIL**。本轮改动文件：`lib/client.js`、`test/bookkeeping.mjs`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 带尾分隔符的盘根绕过了整盘保护，会列出系统盘里的文件（2026-12-22）

- 现象：磁盘清理的根目录来自文件夹选择器或手填输入，常见写法是 `C:\` 或 `C:/`。`refusedRoot()` 拿 `tidyPath()` 的结果（保留尾分隔符）去比 `/^[a-z]:$/`，只有 `C:` 能匹配；带尾斜杠的盘根被当成普通目录放行。`scanRoots(['C:\\'], …)` 不返回 “whole drive” 警告，反而返回真实候选（如 `C:\Bin\AFCtrl.dll`、`C:\Program Files\…` 下的文件）；这些路径的父级不是被 `PROTECTED` 拒绝的那个子目录，因此 `rejectionReason()` 也不拒绝，`/disk/delete` 会真的把它们移进回收站。
- 原因：整盘判断比较的是原样拼写而不是归一化路径；`tidyPath('C:\\')` 仍是 `C:\`，`tidyPath('C:/')` 变成 `C:\`，`normKey()` 则会把它们都折成 `c:\`。另外 `C:\Windows` 会被拒绝，但它的父目录 `C:\` 本身不在 `isInside('c:\\', 'c:\\windows')` 里，一旦盘根漏过就没有第二道拦截。
- 修复：`lib/disk.js` 的 `refusedRoot()` 在原来的 `C:` 判断之外增加 `/^[a-z]:\\$/i.test(normKey(t) || '')`，带任意尾斜杠写法的盘根都会返回 `a whole drive is not a cleanup target`，不产生任何候选行。
- 回归测试（`test/disk.mjs`，Windows 下新增 3 条）：分别以 `C:\`、`C:/`、`c:\\` 调用 `scanRoots(…, { maxEntries: 4, maxDepth: 1 })`，断言 `rows.length === 0` 且警告含 `whole drive`。修前：`exit=1`，3 条 `✗ the whole drive is refused even when written as …`，每次 `{"rows":4,"warnings":[{"reason":"skipped hidden folders",…}]}`；修后：`exit=0`、`disk OK`。正常临时目录的既有断言仍然通过，未被误伤。
- 反向验证：把修好的 `lib/disk.js` 复制到 `..\.tmp\disk-root-fix.green.js`，`git checkout -- lib/disk.js`（保留新测试）→ 同样 3 条 FAIL、`exit=1`；复制回来后 `exit=0`、`disk OK`。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，21 个 `test/*.mjs` 全部 exit 0；Node 24 跑 `test/browser/check.mjs` → **249 PASS / 0 FAIL**、`tab regression check OK`。本轮改动文件：`lib/disk.js`、`test/disk.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（本轮未改客户端或宿主路由）。

## 连点两次「开始深度分析」会同时跑两轮，第一轮既看不见也停不了（2026-12-22）

- 现象：深度清理需要先读会话日志做预演，再 `deepJob = job` 发布任务。`/deep/start` 只在入口检查 `deepJob.state === 'running'`；两个几乎同时到达的请求都在预演等待期间看到旧状态，于是都返回 202、各建一个 job、各调一次模型。`/deep/status` 只返回后写入的那个 job，`/deep/cancel` 也只能停后一个；前一个任务继续消耗 token，在页面上完全不可见。
- 原因：`lib/index.js` 把「检查有没有正在跑的任务」放在 `await planDeep(...)` 之前，却把 `deepJob = job` 放在 await 之后，没有在异步等待期间占位。两个并发请求可以同时越过检查。
- 修复：`lib/index.js` 在 `apply` 的深度状态里新增 `deepStarting` 单飞标志：通过「已有任务在跑」检查后立即置位，整个异步规划和发布阶段用 `try / finally` 包住，发布完或任意失败路径都在 finally 复位；入口同时检查 `deepStarting || deepJob.state === 'running'`，后到的请求得到 409，不读日志、不建任务、不调用模型。
- 回归测试：新增 `test/deep-race.mjs`，用真实 `apply` + 注册的路由处理器、带栅栏的 `sessionPersistence`（两条会话，在 `open()` 上等待）和计数的 `llm.prepareCall` 驱动；同时发起两个 `POST /deep/start`（`refresh:true, consent:true, maxSessions:1, concurrency:1, agent:false`），等第一个请求进入预演后再发起第二个/等待片刻，放行栅栏，断言恰有一个 202、另一个 409、只有一次真实模型流调用，且 `/deep/status` 的 job 正常跑完。测试兼容 Node 14（补 `AbortController` shim），只写系统临时目录的 `DSH_HOME`。`.github/workflows/ci.yml` 新增步骤运行它。
- 先红：`node test/deep-race.mjs` → `exit=1`，6 条断言失败：`the first start reached the asynchronous plan 2`、`a second start did not enter the plan while the first is planning 2`、`only one concurrent deep start is accepted`（两个 `{"status":202,...}`）、`the other concurrent start gets a conflict [202,202]`、`the accepted start still returns one job id`（因有两个 jobId）、`only one paid model call was made 2`。
- 修后：Node 24 与 Node 14 下都运行 `test/deep-race.mjs`，7 条断言全部 `ok`（只有一次 202、另一个 409、一次模型调用）。反向验证：把修好的 `lib/index.js` 备份到 `..\.tmp\index.deep-race-fixed.js` 后 `git checkout -- lib/index.js`（新测试保留）→ 同样 6 条失败、`exit=1`；恢复备份后 `deep-race OK`。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，21 个 `test/*.mjs`（含新测试）全部 exit 0。本轮改动文件：`lib/index.js`、`test/deep-race.mjs`、`.github/workflows/ci.yml`、`README.md`、`docs/verification.md`。

## 深度清理、模型建议和待决问题撞上「列表已过期」时，页面说正在重新扫描却没有扫（2026-12-22）

- 现象：在「深度清理」点「全部清理」、在「模型建议 · 可选清理」勾选后点「清理选中」、或在「需要你决定」里对某条模型提问点「清理」时，如果这份报告已经在别处刷新过，宿主会按 `requireToken()` 回 **409 `{ error: 'this list is out of date …', stale: true }`**。`humanError()` 已经把它翻成「这份列表在别处刷新过了，正在重新扫描」，但三处 `catch`（`doDeepClean`、`cleanExtra`、`answerAsk`）都只是弹红色「清理失败：这份列表在别处刷新过了，正在重新扫描」。页面根本没发 `/report` 请求，还拿着旧 `report.token`，用户再点一次仍是同一个 409。
- 修复：`lib/client.js` 在这三个 `catch` 里分别识别 `err.status === 409 && err.data && err.data.stale`，先 `setToast({ tone: 'warn', text: '这份列表在别处刷新过了，正在重新扫描…' })` 再 `load(true)`（`doDeepClean` 仍先关掉确认框）；普通错误继续显示「清理失败：…」。这与 `doDelete`、`runReview`、`startDeep` 已有的过期分支一致。
- 浏览器回放：`test/browser/server.mjs` 把 `STALE === '409'` 的检查从 `/delete` 成功分支之后提到它们之前（这是令牌层面的结果，不该被 `DEEP_CLEAN` / `ASK_KEEP` 的成功分支抢先），因此一条 `STALE: '409'` 的 mock 能分别回放三条路径。`test/browser/check.mjs` 新增 PORT+32（`KEEP_JOB=1 DEEP_CLEAN=1`：「全部清理」→ 确认）、PORT+33（`EXTRA=1`：勾选 `a.mjs` → 「清理选中 1 项」→ 确认）与 PORT+34（`ASK_KEEP=1`：在 `graph-restore.ts` 的提问卡点「清理」）三块；每块都断言 toast 含「正在重新扫描」且不含「清理失败」，并数 `/__log` 的 `report` 计数确实增加。
- 先红：`exit=1 PASS=243 FAIL=6`，三条路径各 2 条失败（`FAIL a stale deep cleanup says it is rescanning, not a failed cleanup: 清理失败：这份列表在别处刷新过了，正在重新扫描`；`FAIL a stale deep cleanup really re-reads /report: 1 → 1`，extra 为 `2 → 2`，ask 为 `2 → 2`）。修后 Node 24 `test/browser/check.mjs` → **249 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 反向验证：把修好的 `lib/client.js` 拷贝到 `..\.tmp\client.stale409.fixed.js` 后 `git checkout -- lib/client.js`（保留新 mock 与断言）→ `exit=1 PASS=243 FAIL=6`，失败仍是那 6 条；把备份复制回去 SHA-256 一致，重跑 249 PASS。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，20 个 `test/*.mjs` 全部 exit 0。本轮改动文件：`lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null`；本轮无新增宿主路由）。

## 在扫描结果里清理后，保留着的深度清理结果仍列着已经进回收站的文件（2026-12-22）

- 现象：先让深度清理跑出一轮结果，再切到「扫描结果」页点「清理」（或模型复核/「待你决定」里清理同一批文件）成功。宿主已经通过 `forgetPaths(result.movedPaths)` 把移走的路径从报告、模型建议 `state.extra` 和保留的 `deepJob` 里一起移除。但客户端 `doDelete` 成功后只调 `load(!!refused)` 和 `loadTrash()`；`runReview`、`answerAsk` 成功后只调 `load(false, true)` 和 `loadTrash()`——没有一个重读 `/deep/status`。页面里按列表挂载时就取回的 `deepJob` 仍是清理前的 finished 结果，切回「深度清理」还会列出 `launch-p4b.ps1`、`probe.sh` 这样已经进回收站的文件；点清理只会被宿主当成已经移走。
- 原因：此前加过 `refreshAfterMove(keepReview)`，它除了 `load(false, keepReview === true)` 还会在 `deepJob` 存在时 GET `/deep/status` 把最新结果放回去；但它只在 `cleanExtra`、`doDiskClean`、`doDeepClean` 三个成功分支里被调用，扫描结果页的普通清理、模型复核和待决问题的清理各走各的刷新函数，把这一步漏了。
- 修复：`lib/client.js` 抽出 `refreshDeepAfterMove()`（无 `deepJob` 直接返回；否则 GET `/deep/status`，有 `d.job` 就 `setDeepJob(d.job)`）；`doDelete`、`runReview`、`answerAsk` 成功刷新报告后都调用它，`refreshAfterMove` 也改用它去重。这样无论从哪个页签移走文件，页面里保留的深度结果都与宿主一样立刻去掉那些行。
- 浏览器回放：mock 新增 `REPORT_DELETE_DEEP=1`（`/delete` 正常路径把 `report.items` 里被删项去掉并返回一份 batch；`keptJob()` 已经按 `PURGED` 过滤 sweep）；`check.mjs` 新增 PORT+31 块（`KEEP_JOB=1 REPORT_DELETE_DEEP=1`，在 report 页选「一键清理 2 项」→ 确认「移到回收站」→ 等 toast 完成与 report 重取 → 切到深度清理页等 `start-p4b-mock.ps1` → 断言 `deepText` 不再含 `launch-p4b.ps1` 与 `probe.sh`）。修前：`exit=1 PASS=231 FAIL=1`，`FAIL after a report cleanup the kept deep pass no longer offers the moved rows: launch-p4b.ps1, probe.sh`；修后：Node 24 `test/browser/check.mjs` → **232 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 反向验证：把修好的 `lib/client.js` 拷贝到 `..\.tmp\client.deepend.patch.js`，`git checkout -- lib/client.js`（保留 mock 和断言）→ `exit=1 PASS=231 FAIL=1`、同一条 `FAIL after a report cleanup ... launch-p4b.ps1, probe.sh`；把备份复制回去再跑绿。
- 结构守卫（`test/bookkeeping.mjs`）：这类刷新由一条断言守着（旧断言写死「`refreshAfterMove` 函数体里必须有 `/deep/status`」，拆出共享 helper 后它先红在 `the post-move refresh also re-reads any deep pass the host keeps`）。现在拆成两个守卫：`refreshDeepAfterMove` 负责 `GET /deep/status` 并 `setDeepJob(d.job)`；`refreshAfterMove` 调用它，并新增断言 `doDelete`、`runReview`、`answerAsk` 三个刚补上的成功分支都必须调用它。浏览器断言的等待条件也从「出现 start-p4b-mock.ps1 就继续」改为「该行出现且旧的 launch-p4b.ps1 / probe.sh 已消失」，避免在 `/deep/status` 返回前读一次旧快照造成假红。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (10 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，20 个 `test/*.mjs` 全部 exit 0，Node 24 浏览器 **232 PASS / 0 FAIL**。本轮改动文件：`lib/client.js`、`test/bookkeeping.mjs`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 深度清理的工具循环失败后回落单条提示词，已经花掉的 tokens 从账单消失（2026-12-22）

- 现象：深度清理默认先跑带工具的模型循环；工具循环中途失败（连接断了、超时、用完工具预算仍没有结论等）时，`runDeep` 会回落到单条提示词再问一次，并返回 `ok: true`。但返回行的 `usage` 只包含回落那次调用，第一次调用已经上报的 `usage` 被丢掉了；整轮 `totals.tokens` 随之偏小，页面的「实际约 N tokens」会把花过的钱报少。如果回落也失败，行状态是 `failed`，`onResult` 走 `!payload.ok` 分支，连 `usage` 都不写，整轮 `totals.tokens` 可能是 `{input:0,output:0}`。
- 原因：`lib/agent.js` 的 `runAgentLoop` 在 `catch` 里新造错误对象或重抛，但 `summary.usage` 只在正常返回时带出；`lib/deep.js` 的 `askConversation` 在超时分支换成新的错误也丢了 `acc.usage`；`runDeep` 的 `catch (err)` 直接空着继续回落，没有保存这次已经花掉的用量；`runPool` 的失败 `payload` 只有 `error`；`lib/index.js` 的 `onResult` 失败分支不写 `row.usage`。
- 修复：`lib/agent.js` 在 `runAgentLoop` 的错误上附上 `usage`（以及 `turns`、`calls`，中止分支也保留）；`lib/deep.js` 的 `askConversation` 超时/异常错误附上 `acc.usage`；`runDeep` 记住工具循环失败的 `err.usage`，回落后把它与单提示词的 `usage` 相加（`fallback: true`），回落也失败时把两份用量附在最终错误上；`runPool` 失败 `payload` 透传 `usage/turns/calls`；`lib/index.js` 的 `onResult` 失败分支写入 `row.usage = payload.usage || null`（并写 `turns/calls`）。`deepView.totals.tokens` 原本就对所有行求和，所以半成功回落与最终失败的行都会进入整轮用量。
- 回归测试：新增 `test/deep-usage.mjs`，用真实 `apply` + 路由处理器、假 `llm.prepareCall` 脚本、30 天前的临时文件和 `mode` 路由驱动，不联网、不碰用户文件。第一段脚本让工具循环先报 `usage 300/30` 再抛错，回落提示词报 `usage 50/10` 并返回 `S i1 | old artifact`，断言行状态 `done`、行 `usage 350/40`、`job.totals.tokens {input:350,output:40}`；第二段两次调用都先报 usage 再失败（100/20、40/5），断言 `totals.failed=1`、行 `failed` 且 `usage 140/25`、整轮 `totals.tokens {input:140,output:25}`。把 `addUsage` 的合并或失败分支的 `row.usage` 去掉，对应断言会红。
- 先红：Node 24 `node test/deep-usage.mjs` → exit 1，**4 条失败**：`the fallback bill includes the failed tool-loop call {"inputTokens":50,"outputTokens":10,...}`、`the pass total is the combined bill, not just the fallback {"input":50,"output":10}`、`a failed conversation keeps the tokens it spent null`、`the pass total includes tokens from a failed conversation {"input":0,"output":0}`。修后 Node 24 与 Node 14.21.3 都 `deep-usage OK`（9 条断言）。
- 反向验证：把修好的 `lib/agent.js`、`lib/deep.js`、`lib/index.js` 备份到 `..\.tmp\*.usage.fixed.js` 后 `git checkout -- lib/agent.js lib/deep.js lib/index.js`（保留新测试与 mock）→ `deep-usage` exit 1，同样 **4 条**失败；恢复三个文件后 `deep-usage OK`。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`（新测试已加入跨平台静态检查）、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，23 个 `test/*.mjs` 全部 exit 0；Node 24 浏览器回放 **268 PASS / 0 FAIL**、`tab regression check OK`、exit 0。调度/CI 接线：`.github/workflows/ci.yml` 的语法检查列表加入 `test/deep-usage.mjs`，并新增 `A failed deep attempt still bills the tokens it spent` 步骤运行它。
- 本轮改动文件：`lib/agent.js`、`lib/deep.js`、`lib/index.js`、`test/deep-usage.mjs`、`scripts/preflight.mjs`、`.github/workflows/ci.yml`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 深度清理点「停止」后，已经花掉的 tokens 从账单消失（2026-12-23）

- 现象：深度清理运行中，模型已经流式回报 `usage`（例如输入 123 / 输出 45），这时点「停止」会让任务进入 `cancelled`。页面上那一行的「实际约 N tokens」却是空、整轮 `totals.tokens` 是 `{input:0,output:0}`、`turns` 回到 0——好像已经花的 tokens 没发生过。
- 原因：`lib/index.js` 的 `onResult` 开头是 `if (job.cancelled) { row.status = 'cancelled'; return }`。上一轮已经让 `runDeep` / `agent.js` 在取消的中止错误上带上 `usage`、`turns`、`calls`，`runPool` 也会把它们放进 `payload`；但取消分支在这之前就 return，既没写 `row.usage`，也没写 `row.turns`、`row.calls`。`deepView.totals.tokens` 是从每行的 `usage` 求和的，所以整轮也归零。
- 修复：取消分支先把 `row.usage = payload.usage || null`、`row.turns = payload.turns || 0`、`row.calls = payload.calls || 0` 记回那一行，再 `mergeDeep(job)` 并 return；该行仍是 `cancelled`，不计入 `done` 或 `fail`。普通成功/失败两路的记账与之前一样。
- 回归测试：在 `test/deep-usage.mjs` 的假 LLM 脚本里给一个 turn 加 `hang: true`（先 yield `usage [123,45]`，再等真实 `AbortSignal` 中止）；新增一段用 `/deep/start` 后等待流已进入挂起点、调用 `/deep/cancel`，断言 `job.state === 'cancelled'` / 行状态 `cancelled`、行 `usage` 为 123/45、`totals.tokens` 为 123/45、`turns === 1` 且 `calls === 0`。共 25 条断言。
- 跨 Node 版本的测试夹具：CI 首跑时 Node 14.21.3 失败（4 条 cancelled 断言拿到 `null`），因为 Node 14 没有全局 `AbortController` 时该文件顶部的 polyfill 把 `addEventListener()` 写成了空函数，`hang` 的 Promise 永远收不到中止。polyfill 改为保存 listen 集合、`abort()` 时逐个调用；本地 Node 14.21.3 与 Node 24 都 `deep-usage OK`，随后 CI 重跑 4/4 全绿。
- 先红：Node 24 `node test/deep-usage.mjs` → exit 1，**3 条失败**：`a cancelled conversation keeps the tokens it already used null`、`the pass total includes the cancelled conversation tokens {"input":0,"output":0}`、`a cancelled conversation keeps the turn it was in`（`turns:0, usage:null`）。修后 `deep-usage OK`。
- 反向验证：把修好的 `lib/index.js` 备份到 `..\.tmp\index_cancel_fixed.js` 后 `git checkout -- lib/index.js`（保留新测试）→ exit 1，同样 3 条失败；恢复后 `deep-usage OK`。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，23 个 `test/*.mjs` 全部 exit 0；Node 24 浏览器回放 **268 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 本轮改动文件：`lib/index.js`、`test/deep-usage.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 模型流以错误结束时，四个读取方仍把它当成成功的空答案（2026-12-23）

- 现象：宿主在模型服务失败时不抛异常，而是用一个终态 `finish` 块收尾（`reason.kind` 是 `error` 或 `aborted`，`failure.message` 是服务商给的原因）。工具循环、深度分析的单提示词、模型复核、磁盘复核的流读取方都只收文本和 usage，不检查这个终态——已经到达的部分文本会被当成模型结论，空文本会被解析成「没有发现要清理的文件」，已经回报的 tokens 则保留下来。磁盘复核还没走 catch，`reviewRows` 会把这一批算成成功（`failed=0`）却一条也没有标记 reviewed。
- 原因：`lib/agent.js`、`lib/deep.js`、`lib/disk.js`、`lib/review.js` 各自有一个 `for await (const chunk of call.stream(...))` 循环，都只判断 `text-delta`/`block-end`/`usage`；`lib/review.js` 与 `lib/deep.js` 的 `collectText` 也把 `type === 'error'` 当成一个真实类型，但宿主 `StreamChunk` 没有这个类型，失败只出现在 `finish.reason` 里。
- 修复：新增 `lib/stream.js` 的 `terminalFailure(chunk)`：识别 `type === 'finish'` 且 `reason.kind` 为 `error`/`aborted`，返回带 `model call failed: <failure.message>` 的 Error（没有 message 时退回 code/status，并保留 `streamReason`、`failureCode`、`failureStatus`、`requestId`）。四个读取方都在收到每个 chunk 时先调用它，命中即 `throw`，不再等循环自然结束；原有 catch 分支照常把 `usage`/`turns` 附在错误上，或把磁盘复核那一批计入 `failed` 并保留未复核的行。`review` 的这类失败也不再被当成空回答而重试一次。
- 回归测试：新增 `test/stream-failure.mjs`（Node 14 没有 `AbortController` 时带 polyfill），用假 `llm.prepareCall` 脚本让流先报 usage、再发一段部分文本、最后以 `{ type: 'finish', reason: { kind: 'error', failure: { code: 'HTTP_503', message: 'provider returned 503: ...' } } }` 结束；断言四个读取方都 reject 且错误带 503 原因，工具循环保留 `usage.totalTokens === 12`/`turns === 1`，单提示词保留 15 tokens，`reviewRows` 的 `failed === 1`、行未 reviewed、`errors` 含 503。
- 先红：Node 24 `node test/stream-failure.mjs` → exit 1，**8 条失败**（四条 `resolved without an error`、两条 `null` 用量、一条 review 同因、一条磁盘批 `failed:0, reviewed:[true]`）。修后 `stream-failure OK`（8 条检查全过）；Node 14.21.3 也 `stream-failure OK`。
- 反向验证：把修好的 `lib/agent.js`、`lib/deep.js`、`lib/disk.js`、`lib/review.js`、`lib/stream.js` 备份到 `..\.tmp\streamfix_1223`，只 `git checkout --` 那四个读取方（保留新测试与 `lib/stream.js`）→ 同样 **8 条失败**、exit 1；把备份复制回 `lib` 后 `stream-failure OK`、exit 0。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，24 个 `test/*.mjs` 全部 exit 0；Node 24 浏览器回放 **268 PASS / 0 FAIL**、`tab regression check OK`、exit 0。CI 的语法检查列表与独立步骤都加入 `test/stream-failure.mjs`（步骤名 `A terminal model error is a failed call in every stream reader`）。
- 本轮改动文件：`lib/stream.js`（新增）、`lib/agent.js`、`lib/deep.js`、`lib/disk.js`、`lib/review.js`、`test/stream-failure.mjs`、`.github/workflows/ci.yml`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 模型复核的自动清理只移动了一部分时，提示仍说「自动清理 1 项」且从不提跳过的文件（2026-12-30）

- 现象：`/review` 的自动清理可能只成功一部分：扫描后被改过、被占用或被拒绝的文件会留在原处，响应里的 `failed` 列出它们的路径和原因，只有真正移动的才进 `moved`。但 `runReview` 的成功分支只写 `tone: 'success'` 的「模型判定完成：自动清理 1 项，待确认 0 项」，从不看 `res.failed`；`ModelPanel` 也没有任何 `review.failed` 的渲染。于是模型点名两个「无脑删」文件、宿主只移走一个时，页面仍是绿色成功提示，复核面板只说「已移入回收站 1 项」，用户不知道另一个还留在原处。
- 修复：`runReview` 计算 `skipped = (res.failed || []).length`，有跳过时 toast 用 `warn` 色调，并写成「自动清理 N 项，K 个跳过（<中文原因> 等），待确认 M 项」（原因经 `humanReason` 翻译）；已移入回收站的统计仍只按 `res.moved` 计数。`ModelPanel` 在统计卡下新增警告卡：标题「K 个文件没有移动」，正文写「自动清理只移走了一部分；这些文件还在原处（原因），可以再试。」并列出前 6 条失败路径（多出的写「… 其余 N 项」）。这张卡存在 `review.failed` 上，toast 消失后也一直保留到下一次复核。无失败时 toast 文案和色调与以前完全一样。
- 浏览器回放：`test/browser/server.mjs` 新增 `REVIEW_PARTIAL=1`（在 `/review` 的 ASK_KEEP 分支之前）：取 `REPORT.items` 里两个 `safe` 文件作为 `auto`，只把第一个加进 `PURGED` 并作为 `moved` 返回；第二个作为 `failed: [{ path: probe.sh, reason: 'changed size since the scan' }]` 留在原处，`/report` 因此只剩失败的那个 safe 与原有 unsure。`check.mjs` 新增 PORT+37 块：打开 review 页点「让模型复核」，等 `模型判定完成` 的 toast，断言 7 条——①按钮点击成功；②toast 含「1 个跳过」；③toast 含中文原因「扫描之后文件大小变了」；④色调不是成功绿；⑤统计仍是「已移入回收站 1 项」；⑥面板有「1 个文件没有移动」且含原因；⑦切到「扫描结果」后 `probe.sh` 还在、`launch-p4b.ps1` 已被 `/report` 过滤掉。
- 先红：修前 Node 24 `test/browser/check.mjs` → `exit=1 PASS=271 FAIL=4`，四条失败为 `a review whose auto-clean skipped a file says so in the toast`（实际 toast：`模型判定完成：自动清理 1 项，待确认 0 项`）、`the review toast names why the file was left in place`、`a partly failed review cleanup uses a warning colour`（`rgb(63, 185, 80)` 成功绿）、`the review view keeps the skipped file notice after the toast`（`missing`）。其余三条（统计、报告只剩 `probe.sh`、点击）本来就通过。
- 修后：Node 24 `test/browser/check.mjs` → **275 PASS / 0 FAIL**、`tab regression check OK`、exit 0（首次全套重跑曾出现 9 条旧磁盘页块等待超时，独立复跑和再全套均全绿，与本次改动无关）。修后新断言六条非 setup 的 `PASS` 均命中，toast 实际为「模型判定完成：自动清理 1 项，1 个跳过（扫描之后文件大小变了，插件不动它），待确认 0 项」，色调 `rgb(210, 153, 34)`。
- 反向验证：把修好的 `lib/client.js` 备份到 `..\.tmp\client_review_partial.js` 后 `git checkout -- lib/client.js`（保留新 mock 与断言）→ `exit=1 PASS=271 FAIL=4`，失败仍是上述四条；恢复备份后再跑 `275 PASS / 0 FAIL`。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，24 个 `test/*.mjs` 全部 exit 0，Node 24 浏览器回放 275 PASS / 0 FAIL。
- 本轮改动文件：`lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 磁盘状态轮询偶发失败后，红色报错一直留在页面（2026-12-31）

- 现象：磁盘复核进行中，`lib/client.js` 的 `loadDisk` 每 1.5 秒轮询一次 `/disk/status`。一次偶发 500（或短暂断网）会走 catch 的 `setDiskErr(humanError(err))`；下一次成功轮询只 `setDisk(d)`，从不清掉 `diskErr`。结果是复核仍在跑、列表已经恢复，页面顶部却永久留着红色的 `temporary disk status outage`，看起来像整个插件坏了。这次错误与扫描/复核动作自己报的失败混在同一个 `diskErr` 状态里，无法只清掉临时轮询错误。
- 修复：新增独立的 `diskPollErr` 状态，`loadDisk` 成功时 `setDiskPollErr(null)`、失败时只写它；`DiskPanel` 的 `err` 为 `diskErr || diskPollErr`，动作错误和临时轮询错误分开。重载过期列表、选文件夹、扫描开始、模型复核开始时同时清掉两种错误；动作失败的 `setDiskErr` 不受影响，成功轮询不会误清掉「扫描/复核失败」说明。
- 浏览器回放：`test/browser/server.mjs` 新增 `DISK_STATUS_FLAKY=N`（配合 `DISK_REVIEWING=1`）：第一次成功的运行中 `/disk/status` 之后，接下来 N 次返回 500 `{ error: 'temporary disk status outage' }`，随后恢复真实运行中状态。`test/browser/check.mjs` 在 PORT+42 新增回放：等红字出现 → 等下一次成功状态把这条红字清掉 → 等三档标题仍在、磁盘列表没有消失。新增 3 条断言。
- 先红：Node 24 `test/browser/check.mjs` → `exit=1 PASS=298 FAIL=1`，唯一红的是 `the disk error clears on the next good status poll (the review never stopped)`；新断言中「错误确实显示」与「恢复后列表仍在」都通过（说明复现的是错误残留，不是没有轮询）。
- 修后：Node 24 `test/browser/check.mjs` → **299 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 反向验证：备份修好的 `lib/client.js` 到 `..\.tmp\disk-status-client.fixed.js` 后 `git checkout -- lib/client.js`（保留新 mock 与断言）→ `exit=1 PASS=298 FAIL=1`，同一新断言再次红；恢复备份后全绿。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`（98 mapped）、`node scripts/selfcheck.mjs` → `self-check OK`，25 个 `test/*.mjs`（Node 24）全部 exit 0，Node 24 浏览器回放 **299 PASS / 0 FAIL**。
- 本轮改动文件：`lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 深度分析开始前等待规划时列表被重扫，旧 token 仍启动了付费分析（2026-12-31）

- 现象：`/deep/start` 一开始调用 `requireToken(body)`，随后用 `await planDeepFresh(...)` 读会话日志并 `stat()`；这期间另一个标签页重扫会轮换 `state.token`，但处理函数只在进入时检查过一次 token。规划返回后它仍会缓存这份计划、创建 `deepJob`、调用 `runDeep` 并开始调用模型，最后回 202；旧页面发送的明明是已经作废的 token。规划途中盘上变动有 `deepPlanGen` 复查，但 token 换了一份报告却没人复查。
- 修复：`lib/index.js` 的 `/deep/start` 在 `await planDeepFresh(...)` 所在的计划分支之后、使用 `plan` 之前（`const cap = ...` 之前）再调用一次 `requireToken(body)`。此时 token 已过期就抛 409 `{ stale: true }`；它发生在写回 `deepPlan`、创建 `deepJob` 和调用 `runDeep` 之前，不会计费；外层 `finally` 仍会把 `deepStarting` 清掉，客户端收到 stale 409 后按已有逻辑自动重扫。
- 回归测试：`test/deep-plan-race.mjs` 新增第三个场景并给假 LLM 加 `paidCalls`（在 `prepareCall` 里递增）。它沿用第二个场景的 gated `session-b` 持久化，用 `refresh:true` 开始 `/deep/start`，等两个 session 都被读到（第二个还卡在 gate）时把 `state.token` 从 `T` 改成 `rotated-token` 再放行；断言响应 409 且 `body.stale === true`，并且 `/deep/status` 仍是上一轮已完成的同一个 job、不是新的 running job，`paidCalls === 0`。
- 先红：不加修复跑 `node test/deep-plan-race.mjs` → exit 1，2 条新增断言失败：`a token rotated while /deep/start awaited the plan is rejected`（实际 202，带 `jobId`、`replanned:true`）和 `a stale start leaves no running paid job`（新 job `state:"running"`，`paidCalls:1`）。
- 修后：`node test/deep-plan-race.mjs` → `deep-plan-race OK`、exit 0（12 条 ok）。初次修后有一条断言曾把上一场景已完成 job 误当成「新 job 还在」，改为允许同一个已完成 job 保留、只禁止新 job 且要求 `paidCalls === 0` 后通过。
- 反向验证：备份修好的 `lib/index.js` 到 `..\.tmp\index.deep-start-token.fixed.js`，`git checkout -- lib/index.js`（保留新测试）→ 同样 2 条 FAIL、exit 1；恢复备份 → `deep-plan-race OK`、exit 0。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`（98 mapped）、`node scripts/selfcheck.mjs` → `self-check OK`，25 个 `test/*.mjs` 全部 exit 0；Node 24 `PORT=8900` 的 `test/browser/check.mjs` → **296 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 本轮改动文件：`lib/index.js`、`test/deep-plan-race.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 深度分析轮询短暂失败被误判成「已中断」（2026-12-31）

- 现象：深度分析在跑时，页面每轮问一次 `/deep/status`。只要连续三次请求失败（网络抖动或宿主短暂回 500），`lib/client.js` 的轮询 catch 就会调用 `lose('连不上后台，这次分析的进度已经看不到了（DSH 可能正在重启）。')`：把 `deepJob.state` 写成 `lost`、停止继续轮询，页面顶部显示「已中断」错误卡。但三次请求没回来不等于宿主丢了任务——真实的分析可能还在跑甚至已经完成。后台确实忘掉任务（`/deep/status` 回 `{ job: null }`）才是「已中断」。
- 修复：客户端新增独立的暂态状态 `deepRetrying`；轮询 catch 只累计 `fails`，到三次就 `setDeepRetrying(true)`，不再调用 `lose`、不把 `deepJob.state` 改成 `lost`、仍按原节奏轮询；下一次 `/deep/status` 成功就清零并 `setDeepRetrying(false)`。真正 `{ job: null }` 的 `lose()` 路径保持不变（并清掉暂态提示），`startDeep` 开始新分析时也清零。`DeepPanel` 在运行区多显示一条 `warn` 色提示「暂时连不上后台，正在自动重试… 已返回的进度先保留。」，恢复后提示消失；`deepErr` 错误卡不会因为暂态失败而弹出。
- 浏览器回放：`test/browser/server.mjs` 新增 `DEEP_STATUS_FLAKY=N` 环境变量：`/deep/start` 重置 `deepStatusSeen` 与 `deepStatusFails`，`/deep/status` 首次正常、之后 N 次回 500 `temporary deep status outage`，再正常推进（所以任务本身始终在跑，最终完成）。`test/browser/check.mjs` 新增 PORT+39 回放：带 `DEEP_STATUS_FLAKY=3` 打开 `?mode=deep&stop=12000`，轮询页面直到看到「暂时连不上后台，正在自动重试… 已返回的进度先保留。」（不能看到「已中断」或「这次分析的进度已经看不到了」），然后断言最终仍出现完成结果（「重新分析」「实际约 10,200 tokens（输入 9,000 / 输出 1,200）」）且重试提示已消失。最后一条断言同时要求 `sawRetry`，防止从未看到提示时假绿。
- 先红：Node 24 `test/browser/check.mjs` → `exit=1`，新增场景 3 条 FAIL（`a short deep-status outage says it is retrying without calling the pass interrupted: 已中断`、`a brief deep-status outage never marks the running pass interrupted`、`the section recovers after the status endpoint returns and shows the completed result`），其余旧检查通过；随后把「提示消失」断言也加上 `sawRetry &&`，再用旧代码反向验证时 4 条新断言全部红。
- 修后：`node --check lib\client.js test\browser\check.mjs` 通过；Node 24 `test/browser/check.mjs` → **296 PASS / 0 FAIL**、`tab regression check OK`、exit 0，4 条新断言全绿。
- 反向验证：把修好的 `lib/client.js` 备份到 `..\.tmp\client.deepflaky.fixed.js` 后 `git checkout -- lib/client.js`（保留新 mock 和断言）→ `exit=1`、`4 check(s) failed`，4 条新断言全部复现；恢复备份后重跑 → **296 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`（98 mapped）、`node scripts/selfcheck.mjs` → `self-check OK`，25 个 `test/*.mjs` 全部 exit 0，Node 24 浏览器回放 296 PASS / 0 FAIL。
- 本轮改动文件：`lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 磁盘「继续看」把已看过数量重复累加（2026-12-30）

- 现象：`/disk/scan` 带 `more:true` 走「继续看后面的文件（跳过已看过的）」时，`ignore` 是上一轮的 `state.disk.seen`，而 `state.disk.rows` 已经包含前几批的全部行；接口随后执行 `state.disk.seen = ignore.concat(state.disk.rows.map((r) => r.key))`，把旧 seen 与合并后的全部行（含旧行）再拼一次。600 项之后再看 40 项，`/disk/status` 的 `seen` 变 1240、页面显示「累计看过 1240 项」，实际只列了 640 个文件；重复还会写进磁盘状态文件，每看一批就多一层，填到保存上限后可能截掉真正看过的 key。
- 修复：`state.disk.seen = [...new Set([...ignore, ...state.disk.rows.map((r) => r.key)])]`，用 Set 保序去重，旧 key 与新行 key 各只留一个；`more` 的跳过逻辑与 `diskView` 的计数不变。
- 回归测试：新增 `test/disk-seen.mjs`（Node 14 无 `AbortController` 时带 polyfill），在临时目录建 640 个 5 KB 文件，内存里 `apply(ctx)` 后直接调用真实 `/disk/scan` 路由：第一次 600 行，第二次 `more:true` 后 640 行；断言 `seen === rows.length`（两次）以及 `/disk/status` 的 `seen === 640`。不接触用户目录、不调用模型。
- 先红：修前 `node test/disk-seen.mjs` → exit 1，2 条 FAIL：`the looked-at counter counts files, not page overlaps {"seen":1240,"rows":640}`、`the status poll reports the same deduplicated counter {"seen":1240,"rows":640}`（其余 3 条通过）。
- 修后：`node test/disk-seen.mjs` → exit 0，`disk-seen OK`（5 条 ok）。反向验证：备份修好的 `lib/index.js` 到 `..\.tmp\index.diskseen.fix.js` 后 `git checkout -- lib/index.js`（保留新测试）→ 同样 2 条 FAIL、exit 1；恢复备份 → 再跑 5 条 ok、exit 0。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，25 个 `test/*.mjs` 全部 exit 0。
- 本轮改动文件：`lib/index.js`、`test/disk-seen.mjs`（新增）、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 模型复核失败时丢掉已经计费的 tokens（2026-12-30）

- 现象：模型复核在流中断、超时或回答解析失败时，错误卡只说「复核没有完成」，不显示已经花掉的用量。宿主其实已经把 `usage` 块送来了，但 `lib/review.js` 在 `await call.stream()` 抛错时直接从 catch 抛出，`usageTotal` 的累加放在成功循环之后，丢掉了这次（以及此前重试）已上报的 input/output tokens；`/review` 的 502 响应也没有 `usage`，于是页面只能把它当成 0 费用。
- 修复：`lib/review.js` 在失败 catch 里先把 `acc.usage` 计入 `usageTotal`（按 input/output/total/reasoning 四项），把 `{ ...usageTotal }` 和 `attempts` 挂到抛出的错误（超时新建的 Error 也带同样的账单）；`parseVerdict` 失败包出来的 Error 也挂上 `usage` 与 `attempts`。`lib/index.js` 的 `/review` 502 响应增加 `usage: err.usage || null`。客户端新增 `reviewErrUsage` 状态，`runReview` 开始或重扫时清空，失败时从 `err.data.usage` 取值传给 `ModelPanel`；错误卡在「复核没有完成」下显示「本次已消耗 N tokens（输入 X / 输出 Y）；即使复核没有完成，这部分也已经计费。」，没有 usage 时不显示。
- 回归测试：`test/review.mjs` 新增 `failCtx`，断言流报 usage 后 `terminalFailure`、回答无法解析、以及先 `max-tokens` 重试再一次失败时，错误上的 usage 分别保留、累计（两次尝试合计 4,900 input / 150 output / 5,050 total）并带 `attempts: 2`。`test/routes.mjs` 的假 LLM 支持先报 usage 再以 `finish error` 结束，断言 `/review` 返回 502 时 `body.usage.totalTokens === 1100`、input 900 / output 200，且 `state.reviewing` 已清掉。`test/browser/server.mjs` 新增 `REVIEW_FAIL=1` 返回 502 + usage；`test/browser/check.mjs` 新增 PORT+38 回放：点「让模型复核」等错误卡，断言正文出现「复核没有完成」「本次已消耗 1,100 tokens」「输入 900」「输出 200」「已经计费」。
- 先红：`node test/review.mjs` → exit 1，**5 条失败**（失败流 usage、失败流 input/output 计数、解析失败 usage、重试合计、重试 attempts）；`node test/routes.mjs` → exit 1，1 条 `FAIL a failed review 502 carries the tokens already spent`；Node 24 `test/browser/check.mjs` → `exit=1 PASS=277 FAIL=3`（token 消耗文案缺失两条、以及拆分的 input/output 提示缺失）。
- 修后：`node test/review.mjs` → `review OK`（26 ✓ / 0 ✗）、`node test/routes.mjs` → `routes OK`（0 FAIL）；Node 24 `test/browser/check.mjs` → **280 PASS / 0 FAIL**、`tab regression check OK`、exit 0（首跑全量曾有一次旧的深度清理列表刷新时序断言 FAIL，独立复跑与最终复跑均 280 PASS / 0 FAIL，与本次改动无关）。
- 反向验证：备份三处修好的源码到 `..\.tmp` 后 `git checkout -- lib/review.js lib/index.js lib/client.js`（保留新测试）→ `review.mjs` 又 5 条失败、`routes.mjs` 又 1 条失败；恢复后只 `git checkout -- lib/client.js` → `check.mjs` 又 `PASS=277 FAIL=3`，恢复备份后全绿。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，25 个 `test/*.mjs` 全部 exit 0；Node 24 浏览器回放 280 PASS / 0 FAIL。
- 本轮改动文件：`lib/review.js`、`lib/index.js`、`lib/client.js`、`test/review.mjs`、`test/routes.mjs`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## UNC 路径被归一成 null（2026-12-30）

- 现象：`normKey()` 先执行 `replace(/\\{2,}/g, '\\')`，把 UNC 路径开头的 `\\server\share\…` 压成 `\server\share\…`；`isAbsPath()` 随即判它不是绝对路径，`normKey()` 返回 `null`。同一轮里多个 UNC 根在 `splitRoots()` 去重只剩第一条，`rootOf()` 返回空串，`depthOf()` 把 server/share 当普通目录段，`isInside()` 永远为假；同一网络共享路径在扫描结果里也只留第一行，根边界和保护目录的判断对 UNC 失效。修前 probe：`normKey('\\\\filesrv\\share\\a.txt') === null`、`rootOf(...) === ''`、`depthOf(...) === 3`、`isInside(...) === false`。
- 修复：`lib/paths.js` 新增接受正反斜杠的 `WIN_UNC` 与 `uncRootOf(s)`（返回 `\\server\share\`）。`normKey()` 在 Windows 上先把 `/` 换成 `\`，记下是否以 `\\` 开头，合并重复的 `\` 后给 UNC 补回前导 `\\`；根识别统一走 `uncRootOf()`。`rootOf()` 对 UNC 返回共享根，`depthOf()` 按共享根计算，`isInside()` 不再把不同 share 当成同一棵树。
- 回归测试：`test/paths.mjs` 引入 `rootOf`，新增 7 个断言：正斜杠 UNC 也绝对、`normKey` 保留前缀并统一分隔符/大小写（不混 share、共享根与尾分隔符同 key）、`rootOf` 返回共享根、`depthOf` 从共享根算 1、`isInside` 不跨 share。`test/disk.mjs` 的 Windows 分支加 `splitRoots(['\\\\filesrv\\share', '\\\\filesrv\\other', '\\\\FILESRV\\SHARE\\'])`，断言留下 2 个 root 且第二个是 other。
- 先红：修前 `node test/paths.mjs` exit 1，6 条 FAIL（正斜杠绝对、normKey 保留、normKey 统一、rootOf、depthOf=3、isInside）；共享根同 key 那条起初只比较两个 null，后来加强为必须等于 `\\filesrv\share\`。按真实后果新增的 `test/disk.mjs` 断言在旧代码上 exit 1：`two UNC share roots are not collapsed into one by dedupe [{"take":["\\\\filesrv\\share"],"extra":[]}]`。
- 修后：`node test/paths.mjs` exit 0、`paths pass OK`；probe `normKey('//filesrv/share/a.txt') === '\\filesrv\\share\\a.txt'`、`rootOf(...) === '\\filesrv\\share\\'`、`depthOf(...) === 1`，同 share 的 `isInside` 为真，跨 share 为假；`node test/disk.mjs` exit 0、`disk OK`。
- 反向验证：备份修好的 `lib/paths.js` 到 `..\.tmp\paths.unc.fixed.js`，`git checkout -- lib/paths.js` → `node test/paths.mjs` exit 1（同 6 条 FAIL）、`node test/disk.mjs` exit 1（`take` 只剩 `\\filesrv\share`）；恢复备份后两套分别 exit 0（`paths pass OK` / `disk OK`）。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`、`node scripts/selfcheck.mjs` → `self-check OK`，25 个 `test/*.mjs` 全部 exit 0；Node 24 `node test/browser/check.mjs` → **280 PASS / 0 FAIL**、`tab regression check OK`、exit 0。
- 本轮改动文件：`lib/paths.js`、`test/paths.mjs`、`test/disk.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。

## 磁盘页遇到列表过期只报错、不重载最新列表（2026-12-31）

- 现象：另一个标签页或重扫刷新了磁盘列表后，这边仍显示旧行与旧 token。此时在磁盘页点「移到回收站」或「让模型说明」，宿主按 `requireToken()` 返回 **409 `{ stale: true }`**。`doDiskClean` 的 catch 只弹红色「移到回收站失败：…」并让确认框继续开着；`reviewDisk` 的 catch 只调用 `setDiskErr(humanError(err))`。页面既不重读 `/disk/status`，也不换新 token，用户看到的是已被移走的旧行、旧报错或旧确认框，再点还是同一个 409。其他入口（`doDelete`、`doDeepClean`、`cleanExtra`、`answerAsk`）此前已统一处理过期并重扫，磁盘页这两个入口漏了。
- 修复：`lib/client.js` 在 `loadDisk` 之后新增 `reloadDiskAfterStale()`：`setDiskErr(null)`、`setDiskAck(false)`、`setDiskSel(new Set())`、`setDialog(null)`，弹 `warn` 色 toast「这份磁盘列表在别处刷新过了，已重新载入最新列表。」，并 `await Promise.all([loadDisk(), loadDiskRoots()])`。`reviewDisk` 的 catch 先判 `err.status === 409 && err.data && err.data.stale`，命中则 `await reloadDiskAfterStale()`，否则才 `setDiskErr(humanError(err))`；`doDiskClean` 的 catch 命中 stale 同样 `await reloadDiskAfterStale()`，普通失败仍保留原 `danger` 色「移到回收站失败：…」toast。
- 浏览器回放：`test/browser/server.mjs` 新增 `deleteStale` 与 `reviewStale` 两种 `DISK_STATE`。首次 `/disk/status` 返回旧 token `disk-replay-token` 和包含 `msi9f2.tmp` 的 rows；`/disk/delete`（`deleteStale`）或 `/disk/review`（`reviewStale`）首次请求置 `DISK_STALE_SHOWN = true` 并返回 409 `stale:true`；之后的 `/disk/status` 换成新 token `disk-replay-token-after-stale`、去掉 `msi9f2.tmp` 行并相应减 `tiers.safe`、清 `review`。原 `deleteFails` mock 从“过期 409”改成真实的 500 `simulated host failure`，确保普通失败路径与 stale 路径分开测试。`test/browser/check.mjs` 更新 `deleteFails` 的两条旧断言（应为明确失败且 danger 红，不再是“过期”），并在 PORT+40/41 新增回放：点「移到回收站」→确认，或点说明卡里的「模型说明」按钮 →等 toast 为新文案且颜色不是 danger 红也不是 success 绿 →等 `msi9f2` 行从页面消失 →断言确认框关闭 / 旧「磁盘列表已经过期」错误不再出现。
- 先红：Node 24 跑 `test/browser/check.mjs` → `exit=1 PASS=285 FAIL=7`，恰好 7 条新断言红（`a stale disk delete reloads instead of reporting a failed move: no toast`、对应颜色断言、`the stale delete reloads the new status…`、`the stale delete closes its confirmation dialog: open`；`a stale disk review reloads instead of showing an error: no toast`、`the stale review reloads the new status…`、`the stale review does not leave the old error message on the page`）。改后的普通失败断言为 PASS（实测 toast「移到回收站失败：simulated host failure」，边框色 `rgb(248, 81, 73)`）。
- 修后：Node 24 `test/browser/check.mjs` → **292 PASS / 0 FAIL**、`tab regression check OK`、exit 0；实测 stale toast 文案与新文案完全一致，颜色 `rgb(210, 153, 34)`，既不是 danger `rgb(248, 81, 73)` 也不是 success `rgb(63, 185, 80)`。
- 反向验证：把修好的 `lib/client.js` 备份到 `..\.tmp\client.diskstale.fixed.js`（SHA-256 一致）后 `git checkout -- lib/client.js`（保留新 mock 和断言）→ `exit=1 PASS=285 FAIL=7`，七条新断言再次红；恢复备份后连跑两次均 `292 PASS / 0 FAIL`。
- 全量：`node scripts/preflight.mjs` → `cross-platform guards OK (12 test files + 11 lib files)`、`node test/messages.mjs` → `messages pass OK`（98 mapped）、`node scripts/selfcheck.mjs` → `self-check OK`，25 个 `test/*.mjs` 全部 exit 0，Node 24 浏览器回放 292 PASS / 0 FAIL。
- 本轮改动文件：`lib/client.js`、`test/browser/server.mjs`、`test/browser/check.mjs`、`README.md`、`docs/verification.md`。
- 宿主自测：发布并重载后见本轮最终记录（`selftest-out.json` 的 `error: null` 与各步 ok 作回归；本轮无新增宿主路由）。
