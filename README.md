# dsh-sweeper

[![CI](https://github.com/Dushiqi1987/dsh-sweeper/actions/workflows/ci.yml/badge.svg)](https://github.com/Dushiqi1987/dsh-sweeper/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

清理对话留下的临时文件、缓存与垃圾，释放磁盘空间（常被叫作「清理内存」，实际清理的是磁盘上的文件，不动进程内存）。
静态扫描历史会话里的工具产物，分两档展示；你自己勾选，点「清理选中」批量移到插件回收站，可随时恢复。

## 反馈

设置页右上角有「★ 点个 star」，页面底部有「反馈问题或建议」，都会跳到 GitHub。装完之后遇到任何不对的地方，直接开 issue 就行——比起下载数，我更想知道它在哪里判断错了。

## 截图

三张都是真实数据（46 个会话、16,400 次工具调用，模型 `deepseek-v4.1-flash` 的真实回答），不是设计稿。

**扫描结果**：两档分开，无脑删一键清理，其余逐项勾选。

![扫描结果：两档候选、真实路径与模型给出的原因](https://raw.githubusercontent.com/Dushiqi1987/dsh-sweeper/HEAD/docs/store/scan.png)

**模型复核**：一次调用给整份清单评档，清单外还发现的新候选也在这里。

![模型复核：模型逐条给判定，有疑问的直接反问你](https://raw.githubusercontent.com/Dushiqi1987/dsh-sweeper/HEAD/docs/store/model-review.png)

**深度清理**：把某段对话的摘要发给你的模型，让它按上下文判断哪些文件已经没用了。

![深度清理：按对话问模型，谁先返回先显示](https://raw.githubusercontent.com/Dushiqi1987/dsh-sweeper/HEAD/docs/store/deep-sweep.png)

这三张由 `test/browser/` 的回放页在无头 Chrome 里渲染真实抓包得到；
`test/screenshots.mjs` 保证 `screenshots.json` 里的路径都存在、都是横版 PNG —— 商店那排图是它读的。

## 安装

```bash
# 从 GitHub Release（始终是最新版）
dsh plugin add https://github.com/Dushiqi1987/dsh-sweeper/releases/latest/download/dsh-sweeper.tgz
```

也可以直接从 npm 装：

```bash
dsh plugin add dsh-sweeper
```

npm 上这个包喂给官方 `dsh-plugin-catalog` 索引，插件商店里因此能显示版本号；
Release 与 npm 的内容一致，选哪条都行。

### 预览版本

合并进 `main` 且改动触及可安装内容（`lib/`、`package.json`、`cordis.patch.yml`、
`locale/`、`icon.svg`、`screenshots.json`）时，`publish` 会自动发一个快照：

```bash
dsh plugin add dsh-sweeper@preview
```

版本号形如 `0.0.0-preview.123.abc1234`（工作流运行号 + 提交短 SHA），带 provenance，
`latest` 不受影响。只改测试、文档或 CI 的合并不会发——版本要对应一次真实改动，而不是
为了让计数器动一下。手工触发：Actions → **publish** → Run workflow → `channel: preview`。

另外每天 **09:00（Asia/Singapore）** 有一次兜底：如果当天还没有任何预览版本（`preview`
标签指向的版本不以当前提交的短 SHA 结尾），就补发一个 `0.0.0-nightly.<日期>.<短SHA>`。
同一天重复运行会自己跳过，不会重复发版；发版提交（`Release ...`）也跳过。

### 发版

发版是自动的：在 Actions 里跑 **release**（`gh workflow run release -f bump=patch`），
它会跑完整测试、bump 版本、打 tag、发 GitHub Release，随后 **publish** 把这一版
送到 npm。想先确认会发生什么，加 `-f dry_run=true`：只跑测试并打印新版本号，
不打 tag、不发 Release。

npm 那边用**受信任发布（trusted publishing）**，不需要在仓库里存 token，也不
需要每次人工批准：发布时 GitHub Actions 用 OIDC 向 npm 换一张短期凭证，npm 据此
签发 provenance。一次性配置在 npmjs.com：**package → Settings → Trusted
publishing → Add publisher → GitHub Actions**，填

| 字段 | 值 |
| --- | --- |
| Organization or user | `Dushiqi1987` |
| Repository | `dsh-sweeper` |
| Workflow filename | `publish.yml` |
| Environment | 留空 |
| Allowed actions | `npm publish` |

配好之后每次 Release 都直接进 npm。没配也不要紧：`publish` 会先看仓库里有没有
`NPM_TOKEN` secret，有就用 token 发，没有就走 OIDC，两者都不可用时这一步**故意
失败**——一个悄悄没进 npm 的 Release 比一条红色流水线更难发现。


## 怎么用

装好后，DSH 设置的左侧栏出现「清理对话垃圾」。打开它：

0. 四个页签：**扫描结果**（静态）· **模型复核**（可选，一次模型调用给整份清单评档）· **深度清理**（可选，按对话问模型）· **回收站**。
1. 静态读取所有会话的工具执行流（`tool/call` / `tool/result` / `job/*`），不需要模型参与，不产生对话，不花 token。
2. 建一份产物账本：每个被 `write`/`edit` 写过的文件、每个 `dsh-spill` 落盘文件，记录产生它的会话、轮次、工具、时间，以及之后有没有被**工具再次使用**。
3. 与磁盘对账（是否存在、大小、mtime），按两档列出：

| 档位 | 条件 |
|---|---|
| **无脑删** | 位于 `.scratch/`、`tmp/`、`temp/`、`__pycache__`、`*.bak` 等临时目录（或 `%TEMP%/dsh-spill-*`），产生后再没被任何工具当文件用过，且最后活动时间早于 7 天前 |
| **不确定** | 同上但之后被工具用过；或产生它的工具调用失败过（半成品）；或超过 1 MB |

两条硬规则：

- 一周内**被工具用过**的，不进列表（只在顶部「保护」里计数）。
- 清理 = `rename` 进 `DSH_HOME/plugin-data/dsh-sweeper/trash/<批次>/`，并写 `manifest.json`；不调用 `unlink` 删用户文件。

## 扫描在后台继续（v1.5）

一次扫描要读几十上百段会话日志（本机约 10–20 秒）。它**属于宿主进程，不属于这个页面**：切到别的设置页、关掉侧边栏、去干活，扫描都不会停，读完后照样把报告发出来。

重新打开时先问 `GET /status`，如果一遍正在跑，就按 `第 1/2 遍 · 12 / 46 个会话` 继续显示进度，而不是从 0 重来；页面每 900 ms 拉一次进度，扫描结束后自动把新报告渲染出来。横幅上写着一句话：「可以离开这个页面，扫描会在后台继续；回来时接着显示进度，不会从头再来。」

具体实现只有三处：`lib/scan.js` 在每段会话上报 `onProgress({pass, done, total})`；`lib/index.js` 把它写进 `state.scanJob` 并由 `/status` 暴露；`lib/client.js` 在挂载时先读 `/status`、再决定是显示横幅还是直接读报告。`/report` 本身仍然阻塞到扫描结束（这样它的响应一定是完整的），所以页面必须并行去问 `/status`——否则刷新时只会看到一句「正在读取会话日志」。

`test/browser/check.mjs` 用 `?scanning=1` 让回放服务的 `/status` 一直返回「进行中」，断言横幅、计数（`31 / 46`）和那句离开提示都在；`test/harness.js` 另有两个静态状态（`scanning`、`scanningSecondPass`）。

## 路由

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/plugins/dsh-sweeper/report` | 报告 JSON（`?refresh=1` 强制重扫，默认缓存 60s）；含一次性 `token` |
| POST | `/plugins/dsh-sweeper/delete` | `{token, keys, confirmed:true, acknowledge?}`，把选中项移进回收站 |
| GET | `/plugins/dsh-sweeper/trash` | 回收站批次列表 |
| POST | `/plugins/dsh-sweeper/restore` | `{batchId}`，整批恢复 |
| POST | `/plugins/dsh-sweeper/purge` | `{batchId, confirmed:true}`，永久删除该批次 |
| GET | `/plugins/dsh-sweeper/deep/plan` | 深度清理预演：哪些闲置对话会被送进模型、各带多少候选、预计 token（`?refresh=1` 强制，默认缓存 60s） |
| POST | `/plugins/dsh-sweeper/deep/start` | `{token, consent:true}`，启动深度分析（最多 4 段并发），立即返回 `jobId`；未带 `consent` 返回 400 |
| GET | `/plugins/dsh-sweeper/deep/status` | 当前任务进度与已收集结果（客户端每 900ms 拉一次） |
| POST | `/plugins/dsh-sweeper/deep/cancel` | `{jobId}`，停止派发新的对话，已返回的结果保留 |
| GET | `/plugins/dsh-sweeper/status` | 正在跑的扫描：`{scanning, job:{pass,done,total,startedAt,finishedAt}, hasReport, ageMs}`；页面靠它显示后台进度 |
| GET | `/plugins/dsh-sweeper/health` | 扫描状态 |

POST 必须带 `x-dsh-sweeper: 1` 头（跨站请求无法携带自定义头，借此挡掉 CSRF）；`token` 与最近一次扫描绑定，过期或重扫后失效；选中「不确定」项时必须 `acknowledge: true`。

**每个路由在进入处理前都先过 DSH 自己的浏览器信任检查**：优先调 `ctx.connection.requestRejection(req)`（与 `/api` 同一套判定），该服务缺席时退化为 fail-closed 兜底——`sec-fetch-site: cross-site`、`Origin` 与 `Host` 不同源、`Host` 不是 loopback，三者任一命中即 403。因此浏览器里打开的任意网页既读不到报告，也调不动删除：未认证的请求连根路径都是 401。

## 深度清理：让模型自己去看（v1.4）

前几版只把「像临时产物」的文件发给模型，于是候选永远是 KB 级的小文件。这是设计上的盲区，不是巧合：**一个 900 MB 的 checkpoint 通常没有 write 调用留下路径**，它压根不在任何清单里，模型再聪明也只能对清单说不。

v1.4 起，每段闲置对话的分析变成一个**有界工具循环**：模型拿到摘要后可以自己查看工作目录，再作判断。

| 工具 | 作用 | 边界 |
|---|---|---|
| `list_dir` | 列目录，按大小倒序，带 mtime | 只读；不跟随符号链接 |
| `stat_path` | 单个路径的类型/大小/修改时间 | 只读 |
| `find_files` | 按名字片段或通配符 + `minBytes` 递归查找 | 深度 ≤6，最多 400 次 stat |

- 循环上限：**每段对话最多 6 轮、18 次工具调用**（页面上会显示实际用了多少次）。超出预算时模型会收到一句「预算用完了，用现有的信息回答」。
- 工具全部由插件实现，**没有 shell**：模型不能执行命令、不能写、不能删、不能读 `DSH_HOME`/`~/.agents`/回收站，也不能越出该对话自己的工作目录（realpath 校验，链接一律不跟随）。
- 模型给回的路径**不直接可信**：服务端逐条复核（必须是该对话工作目录内的普通文件、不在 DSH 状态里、不被 git 跟踪、仍然存在），任何一条不过就进「已拒绝」列表并写明原因。
- **分层规则**：规则扫描认定的临时目录仍然是「无脑删」；**模型自己找出来的文件一律进「需要你判断」**，哪怕它躺在 `.scratch` 里——模型猜错一次可能是几个 GB，值一下勾选。
- 大文件（>5 MB）永远不进「无脑删」，页面上按 MB/GB 显示大小，并带上模型自己写的那句理由。

实测（本机，`D:\OpenFuture` 那段对话）：
```
4 轮 / 6 次工具调用 / 21s
模型找出了规则扫描完全看不到的东西：
  182.3 MB  .scratch/realdb-copy.sqlite      「.scratch 里的旧工作副本，源库还在」
   70.5 MB  .scratch/beir/trec-covid.zip     「可重新下载的基准数据集」      → 需要你判断
   61.3 MB  .android-sdk/platform.zip        「旁边已经解压好了，这份多余」
   57.1 MB  .android-sdk/build-tools.zip     「同上」
   15.1 MB  .scratch/agent-desktop/pkg.tgz   「打包产物，源码能重建」
```

## 深度清理（可选，第四页签）

前两个页签看的是「这次扫描能找到什么」。深度清理换一个问题：**这个对话当时生成的东西，现在还有用吗？**——这只有读过那段上下文才能判断，所以它把**闲置满 7 天**的对话摘要发给你的模型，让模型只回答「哪几个文件可以丢」。

1. 点「深度清理」，先出一份**预演**：会分析哪几个对话、各自带多少候选、一共预计花多少 token。此时代码只读日志和文件大小，不发任何网络请求。候选只取**已经像临时产物的东西**（`.scratch`、`tmp`、`__pycache__`、`*.bak`、spill 文件……）——把 `package.json`、源码、配置发给模型，只会花 token 换回一句「保留」。一段对话如果没留下这类文件，直接跳过，预演里会写「N 段无临时产物已跳过」。
2. 勾选「我明白会消耗 token」再点「开始分析」。最多 **4 段对话同时**发；**谁先回来就先在页面上显示谁的结果**，进度条和每行状态实时更新。
3. 模型按行回答 `S i3 理由`（无脑删）/ `O i3 理由`（可选删）/ `K i3`（留着）。回来的编号在插件侧重新核对一遍：文件还在、大小没变、没被 git 跟踪、不是链接、不在 `~/.dsh` 里——任一条不满足就丢弃，并出现在「未通过校验」里。
4. 结果同样分两档：**S 且确实在临时目录** → 无脑删；**S 但不在临时目录，或只回了 O** → 可选删。两档都要你点按钮才会移动，移动仍是进回收站。

发给模型的内容：标题、工作目录、起止与闲置天数、工具调用统计、用户最初那句请求（截断 900 字）、最近一次回答（截断 1400 字）、最近 22 条工具调用（只留命令/路径）、以及候选文件的编号清单。**不发原始日志、不发附件内容、不写入任何会话。**

坏一台机器/换模型的代价也考虑到了：模型调用失败的那一段会把原因写在自己的行上（“此时不会有任何文件被移动”），不影响其它段。

## 删除前的兜底检查

`lib/trash.js` 对每个待移动的路径独立复核，任何一条不满足就跳过：

- 必须是绝对路径、不带 `..`、不在盘符根/一级目录；
- 不在 `DSH_HOME`（sessions / storages / attachments / profiles）或 `~/.agents` 之内；
- `realpath` 必须等于原路径（穿过链接/联接点的拒绝）；
- 必须是普通文件，大小与 mtime 与扫描时一致（扫描后被改过就跳过）；
- 跨卷时退化为「复制 + 删源」，任一步失败就不动原文件。

## 边界

- 不给模型注册任何工具。
- 不发任何外部网络请求。
- 报告只含路径与元数据，不含对话正文。

## 模型复核（可选，第三页签）

`POST /plugins/dsh-sweeper/review {token, autoDelete?, model?, timeoutMs?, debug?}`

把当前扫描结果的**摘要**（最多 100 条，短编号 `i1…iN`，只含路径/档位/类型/大小/闲置天数/是否失败）交给宿主模型服务（`ctx.get('llm')`，默认取 `agentDefaultModel.currentSelection()`，本机是 `opencode-go / deepseek-v4.1-flash`），让它逐行回答：

```
D i12          → 删
K i30          → 留
Q i24 问题      → 问用户
```

约束（提示词 + 代码双层）：
- 模型**只能引用编号**，输不出文件操作；插件侧不做 shell、不拼命令行、不执行模型给的任何字符串。
- 返回里 `tier === 'safe'` 的 `D` 才会自动进回收站；`tier === 'unsure'` 的 `D` 一律降级为「询问用户」。
- 编号对不上的（乱编、大小写变体、路径回显）进 `unknown`，直接丢弃（fail-closed）。
- 模型调用失败 → 502，**一个文件都不动**。
- 所有「删」都是 `rename` 进回收站，可在「回收站」页签整批恢复。

调用方也可不开自动清理：`autoDelete: false` 只返回建议，由前端按钮逐条确认。

### 让模型顺便「发现」新垃圾

除了给定候选，插件还会把**已知临时目录里从没出现在任何会话日志中的旧文件**（`.scratch/`、`tmp/`、`__pycache__/`、`dsh-spill-*` 内，深度 3，跳过 `node_modules/.git/.venv/dist/build` 等，只取 7 天前修改的）作为 B 段清单 `x1…xN` 一起交给模型，让它分两类：

```
A x12          → 可以直接清理（无脑删档）
S x30          → 可选清理（有价值但可删，交给用户勾选）
K x44          → 留着
```

返回的每一项都要过 `vetProposals()` 复检才会展示：key 必须在本轮 hints 里、`lstat` 必须是普通文件且不是链接、大小与 mtime 未变（±2s）、不超过 50 MB、`git ls-files` 确认未跟踪。没过的进 `extra.rejected` 并在界面上折叠显示，**不会被执行**。

- 前端：`extra.sweep` 给一个「清理这 N 项」按钮；`extra.optional` 是复选框，勾完才走 `/delete {extra:true}`。
- 想连这部分也自动清：`/review {extraAuto: true}`（默认关）。
- 扫描范围硬限制：**系统临时目录整根不扫**（`%TEMP%` 里有别的程序的文件），只认 `dsh-spill-*` 这种 DSH 自己建的目录；含 U+FFFD 或 `[object` 的坏路径直接丢弃。

## 移植到别的电脑

代码里**没有任何绝对路径**、没有用户名、没有盘符假设。所有根目录都是运行时算出来的：

| 用途 | 来源 |
|---|---|
| DSH 主目录 | `$DSH_HOME`，没设就是 `~/.dsh` |
| 回收站 | `<DSH 主目录>/plugin-data/dsh-sweeper/trash`（自动创建） |
| 候选路径 | 从目标机器自己的会话日志里解析，不预置任何目录 |
| 临时目录根 | `os.tmpdir()`，并且**整根不扫**，只认其中的 `dsh-spill-*` |
| 模型 | 目标机器的 `agentDefaultModel.currentSelection()` |

`lib/paths.js` 统一处理分隔符、大小写、盘符与 POSIX 路径，Windows / macOS / Linux 走同一套判断。

在别人的电脑上装：

1. 把整个 `dsh-sweeper` 目录拷过去（`node_modules` 不用带，本插件零运行时依赖）。
2. `plugin_manager` → `install_bundle`，target 指向那个目录。
3. 打开设置左栏的「清理对话垃圾」。

依赖只有两个：目标 DSH 版本要提供 `sessionPersistence` / `webServer` / `settings.section`（缺了会在插件加载时报错，不会静默）；`git` 是可选的，没有它只是 `gitTracked` 那一道校验变成「未知」，其余四道照旧。

## 上线硬化（v1.0）

- **并发**：同一时刻只允许一次扫描、一次模型复核，重复请求返回 `409`。
- **句柄**：预估阶段每读一段对话就打开一次读句柄，`try/finally` 保证关闭；日志最多读到 20 万条事件、每段最多记 4,000 个候选来源，避免长会话把内存顶上去。
- **令牌**：`token` 与「当前这一份报告」绑定；报告不重建就不换 token，多次 GET 可以共用一个 token；重扫或恢复后自动作废。
- **缓存**：`GET /report` 默认复用 60 秒内的结果（`?refresh=1` 强制重扫）；缓存判定用首次发布时间，不会因为反复刷新而永不重扫。
- **恢复**：`restore` 会逐条校验 manifest 里的原始路径（绝对盘符、无 `..`、不落在 `~/.dsh`、`~/.agents`、回收站自身），失败条目保留在批次里，全部成功才删批次目录。
- **复制完整性**：跨卷搬运后校验目标大小与原文件一致，不一致就反向搬回并报错。
- **清单原子写**：每搬一个文件就重写一次 `manifest.json`，写的是 `manifest.json.tmp` 再 `rename` 覆盖，进程被杀也不会留下撕裂的清单。
- **损坏可见**：真读不出清单的批次不会被悄悄跳过，页面会标「清单损坏」、照实显示磁盘上的文件数，只允许整批删除（恢复需要原位置，已经无从得知）。
- **错误可见**：服务端异常写入 `/report.lastError` 与 `/health.error`，页面顶部显示可重试的错误卡片。
- **接口约定**：所有写接口要求 `x-dsh-sweeper: 1` 头；`/delete` 还需 `token` + `confirmed:true`；勾选包含「不确定」项时再加 `acknowledge:true`。
- **访问检查**：六个路由统一走 DSH 的 `requestRejection`（缺服务时 fail-closed 兜底），未认证请求 401、跨站请求 403；这一层与 `x-dsh-sweeper` 头互为纵深，不是替代。

### 复核页签的回归检查

```bash
node test/browser/check.mjs        # 需要本机有 Chrome/Edge，或 CHROME=<path>
```

它启动回放服务、用无头浏览器点开「模型复核」并按一次「让模型复核」，然后**等到复核之后那次报告刷新落地**，再确认判定卡片还在屏幕上。v1.2.5 的那个 bug（结果刚出来就被刷新清空）就是它盯着的；把 `load(force, keepReview)` 改回无条件 `setReview(null)`，这条检查会红。

## 边界与自保

- **工具的遍历上限会说出来**：模型自己找文件时走到 400 个条目上限会收到一句「只看了前 400 个」，不会把「没扫完」当成「没有」。
- **模型复核撞上列表过期**也走同一条路：提示一句、重扫、让用户再点一次，而不是留一张永远失败的错误卡。
- **列表过期不会留下一个按不动的按钮**：点「开始分析」时若报告已在别处刷新（token 失效），页面会自己重扫并提示，而不是弹一个重试也永远失败的卡片。
- **损坏批次的体积也是递归算的**：计数和体积来自同一遍遍历；数到上限时两个数字都写「至少」，不会出现「200 个文件 · 0 B」。
- **「彻底删除」这一步不撒谎**：损坏批次的文件数只数到 2,000，对话框写「至少 2,000 个文件」，和列表里同一口径；数字也统一按千分位显示。
- **页面读的字段，路由一定发**：新增 `test/route-fields.mjs`，从 `lib/client.js` 抽出所有 `review.*` 字段，逐条核对 `/review` 的响应里确实有——本轮就是它抓到 `hintsCapped` 只写进了提示词、没写进响应。
- **回收站不会为了报一个数字去扫整棵树**：清单损坏的批次靠数文件来报数量，数到 2,000 个就停，页面写「至少 2,000 个文件」，而不是让每次刷新都遍历几万个文件。
- **清单外文件太多时会说「至少」**：模型复核的清单外文件最多收集 160 个、提交 80 个；命中上限时页面写「清单外文件至少 N 个……磁盘上还有更多没有列出来」，提示词里也会告诉模型这份清单不完整。
- **清理大目录不会越来越慢**：一次清理每搬一个文件只追加一行 `journal.jsonl`（而不是重写整份清单），搬完再折成一份 `manifest.json`；批次跑到一半崩溃时，`journal.jsonl` 仍是完整的记录，列表和恢复都认得它。
- **缓存与构建目录也点名**：`node_modules`、`.pnpm-store`、`.gradle`、`.m2`、`.cargo`、`.turbo`、`.next`、`dist` 等 21 个目录不遍历，跳过了多少个会写在结果末尾（「N 个缓存或构建目录没有搜」），免得模型以为整棵树都看过了。
- **不敢跟的链接、读不到的条目会被数出来**：`list_dir` / `find_files` 遇到符号链接（可能指向工作目录之外）和权限不足的条目时不再静默跳过，而是写「N 个链接未跟随」「N 个条目读不出来」；整目录读不进去时单独写「N 个目录读不出来」，不会把目录说成文件。
- **有日志读不出来，就不给「无脑删」**：一份会话日志打不开时，它可能用过任何文件；这一轮所有原本能一键清理的条目都会降到「需要你判断」，并在理由里写明原因。
- **看不到的路径会被点名**：权限不足或文件被占用的路径不能判断，会写成「另有 N 个路径读不到」，不会悄悄少列。
- **没列出来的对话会说明**：每轮最多分析 24 段，超出的段数会写成「另有 N 段没有列出」，而不是装作全都看过。
- **读不下去的日志会被点名**：会话日志读到一半失败时会计入「N 段日志读不出来」，而不是悄悄从计划里消失。
- **失败不会藏在别的页签里**：扫描失败时，四个页签都会看到同一张错误卡与「重试扫描」，不会再出现「等待扫描」却永远等不到的情况。
- **读不到运行中的对话就不出报告**：列不出「哪些对话正在跑」时扫描直接失败并说明原因，宁可这次不扫，也不把还在用的文件列成候选。
- **模型被预算截断会说出来**：工具调用跑到上限、又没给出任何判定时，会退回单提示词再问一次；有判定但行被截断的行标「· 到工具上限，结论可能不全」，不会伪装成「看过了，很干净」。
- **动不了文件时说得清楚**：权限、占用、磁盘满这类系统错误会翻成一句话（`MOVE_ERRORS`），不再把 `EPERM` 直接丢到页面上；未列出的代码也会写成「系统拒绝了这次操作（CODE）」。
- **重新扫描不会打断正在跑的深度分析**：报告换了，但运行中的那一轮继续，页面继续轮询；结果里的每个路径在移动前都会对磁盘重新校验。
- **模型读报告期间如果你重扫了**，这一轮复核会被丢弃并返回 409，什么都不移动——判定针对的是你刚才看的那份报告。
- **读不出来的会话日志**只让那一段从计划里消失，不会让整份计划失败；页面会写「N 段日志读不出来」。
- 客户端断开连接时，请求体读取会立刻放弃，不会留下一个永远挂起的处理函数。
- **两个标签页同时开着**：另一个页先清理了同一批文件时，这边的勾选会逐条被拒（提示里写明「已经不在原位」而不是只说没移动）；
  如果那份报告整体过期了，请求返回 409 并带上 `stale`，页面自己重扫，不会留着一屏失效的行。
- **回收站里点「彻底删除」**：清单损坏的批次照样能整批删掉（删完不再回 404 说「已经不存在」）；
  如果批次里有文件被别的程序占用，返回 409 并提示「关掉占用它的程序再试」，不会把系统错误原文丢给用户。
- **回收站里的批次标签**：五种来源（扫描、模型复核、模型建议、深度分析、手动清理）都有中文标签；
  新增一种 note 而忘了配标签时，契约测试会直接报出来。
- **弹窗说的一定是会发生的事**：清理弹窗写明「移到回收站，可整批恢复」；永久删除弹窗写明无法撤销，
  且不带 Markdown 星号；批次在别处被删掉时弹窗自己关闭，不留一个点不动的确认框。
- **提示文案有契约**：服务端能返回的每一条错误/原因都必须有中文映射，`test/messages.mjs` 会逐条
  比对 `REASONS` 表；漏一条 CI 就红，页面上不会再出现半句英文。
- **worktree 也算仓库**：`.git` 是文件（worktree / submodule）时同样按仓库处理，里面被跟踪的文件
  不会变成候选——只有 `.git` 是目录才算仓库，曾让整个 worktree 的源码暴露在清理列表里。
- **保护根在哪个平台都生效**：拒绝清单（`DSH_HOME`、`~/.agents`、回收站自身）用平台感知的
  `normKey()` 比较；曾经这里是 Windows 形状的局部实现，在 POSIX 上那条保护等于没写。
- **读不全会说**：一段对话的事件超过 20 万条时只读前面一部分，摘要里会写明这一点，会话行显示
  「日志过长，只读了前面一部分」，不会让模型（或你）以为整段都看过了。
- **分不清就不动**：拿不到「正在运行」的会话列表时分不清哪段是闲置的，深度清理直接停手并说明原因，
  不会把正在用的对话发给模型。
- **错的请求是 400 不是 500**：坏的批次号、空选择、超量批次都带 `status: 400`；会话服务暂时读不到是
  `503`。页面据此显示「页面可能过期了，点回收站刷新」，而不是让用户去重试一个永远不会成功的请求。
- **相对路径也算「用过」**：日志里的 `node .scratch/probe.mjs` 与绝对路径清单做后缀匹配时走平台感知的
  `relKey()`（Windows 拼反斜杠并折大小写，POSIX 拼 `/` 且保留大小写），所以「之后还被用过」在
  macOS/Linux 上同样数得到。
- **上限会说出来**：模型复核只发送前 100 条候选、80 个清单外文件，每段对话只发送前 40 个；页面会把
  没发送的条数写在行内和结果卡片上，而不是让人以为整份报告都被看过一遍。只有清单外文件、没有候选时
  也会照常问模型——「没有候选」不等于「没有东西可看」。
- **动过盘就作废缓存**：任何一次「移入回收站」都会让已发布的报告和深度清理的预演
  立刻失效（下一次读取重新扫描），所以页面不会指着已经进回收站的文件让你再点一次。
  这条由 `test/bookkeeping.mjs` 守着：每个搬文件的调用后面都必须跟着失效逻辑。
- **后台重启之后**：DSH 重启会让宿主忘掉正在跑的深度分析。页面不会假装还在分析——连续三次轮询
  失败或后台回 `job: null` 就标成「已中断」，说明原因，并让你重新估算或重跑。
- **盘上文件变了之后**：报告、扫描中的 epoch、深度计划三份缓存一起失效，所以模型刚清理掉的文件不会在
  「深度清理」里继续列出 60 秒；`/deep/plan` 的响应带 `cached` 与 `plannedAt`，可以直接看出是否走了缓存。
- **扫描期间磁盘变了**（你点了清理或恢复），这一轮扫完会在同一份请求里再读一遍：它先看到的是变动之前的磁盘，
  直接把那份列表发出去会列出一批刚被移走的文件。自测里有 `mutateDuringScan` 触发器复现这一条（`scanPasses` 应为 2）。

## 验证记录

「模型给出的候选真的会出现在页面上」这件事怎么验证的、哪些是自动化的、哪一步需要人在桌前点：见 [docs/verification.md](docs/verification.md)。

## 自测

```sh
npm run guards     # 跨平台断言守卫
npm run contract   # 回放 fixtures 与真实响应的契约
```


仓库自带两套检查，`git push` 后由 GitHub Actions 在 **Node 14.21.3 / 20 / 22** 三个版本上跑：

```bash
node --check lib/*.js test/harness.js scripts/selfcheck.mjs   # 语法
node scripts/selfcheck.mjs                                    # 清单 + 补丁 + 语言文件

cd test && npm install && npm test                            # 12 个 UI 状态的 SSR 冒烟
```

`selfcheck` 检查的是商店和 `dsh plugin add` 真正会看的东西：`dsh.bundle.patch` 存在、`cordis.patch.yml` 里有 `insert` 且有 `id`/`name`（且 `name` 等于包名）、`exports` 与 `files` 里的路径都真实存在、两份 locale 都有 `meta.title` 与 `meta.description`。任何一个不满足就退出码非 0。

CI 里还有一步 `npm pack` 后检查 tarball 里确实有 `package/cordis.patch.yml` —— 这一条最容易在「本地能装、发出去装不上」时踩到。

Node 14 是特意留着的：宿主运行时就是 `v14.21.3`，插件在这上面必须能 `import`（`node:` 前缀、`??=`、可选链这些都不能越界）。

装好以后还可以让插件自己跑一遍只读回归（不发对话、不动文件）：

```bash
echo '{"go":true}' > "$HOME/.dsh/plugin-data/dsh-sweeper/selftest.json"
# 重载插件后约 30 秒，结果出现在同目录的 selftest-out.json
```

它依次走 `report → deep/plan → deep/start(maxSessions:1) → deep/status`，把每一步的状态码、条数和深度清理的候选写成 JSON，并记一条 **timeline**（每 2 秒采样各对话的状态），用来看「谁先返回先更新」是否真的在逐行推进。**绝不会调用 `/delete`、`/purge`**，跑完自动删掉触发器。

本机一轮实测（12 段闲置对话）：过滤后只剩 1 段真正留有临时产物、5 个文件，预计 **994 tokens**（过滤前是 13,697）；分析用 8.4 秒，5 个文件全部被模型判为可删，行状态按 `queued → done` 逐行变化。

额外的手工预览（不在 CI 里，需要本机装过 DSH）：

```bash
cd uitest && npm i && node harness.js   # 同 test/，路径指向本仓库
node preview.js                         # 生成 ../preview.html 静态预览
```

### 会话文件夹

老会话的日志头里可能没有 `cwd`，页面上就会显示「未知目录」。这时用 DSH 自己维护的 `~/.dsh/storages/workspace.json`（侧栏那份工作区登记表）按会话 id 反查文件夹，显示真实的 `D:/OpenFuture` 这样的路径，摘要里也会带上它——模型知道文件属于哪个项目，判断会更准。

### 真浏览器回放（test/browser）

SSR 冒烟只能证明「组件拿到这份 JSON 不会崩」。要看真实浏览器里**先返回先显示**的动效，用这一套：它起一个本地假后端（数据形状与真实接口一致），加载**真实的 `lib/client.js`**，然后用无头浏览器点开「深度清理」页签、勾同意、点开始，再把几个时刻截下来。

```bash
node test/browser/server.mjs                 # http://127.0.0.1:8731/
# 另开一个终端：
chrome --headless=new --hide-scrollbars --window-size=1180,1600 \
  --virtual-time-budget=20000 --screenshot=done.png \
  "http://127.0.0.1:8731/?stop=16000"
```

`?stop=` 是让页面自动点按钮的时长（毫秒），假后端按**轮询次数**推进：第 2 次轮询第 2 段完成、第 3 次第 3 段、第 4 次第 1 段——所以截图里三段分别是 1.5s / 1.9s / 2.3s 完成，而不是最后一起变。它只用于开发验证，不发布、不进 CI。

**回放真实模型输出**：加 `REAL=1`，服务器改读 `~/.dsh/plugin-data/dsh-sweeper/selftest-out.json` 里那次真实自测的 `deep` 结果，页面看到的就是模型当时的原话和理由：

```bash
REAL=1 PORT=8737 node test/browser/server.mjs
```

判定结果按轮询逐个放出来，所以能同时看到「会话已完成、候选一条条冒出来」的过程，而不是一次刷出全部。

复核页签也能这样回放：`http://127.0.0.1:8731/?mode=review&stop=4000`——它点开「模型复核」、按一次「让模型复核」，假后端把抓到的真实响应返回给页面。这一套抓出过一个真 bug：`load()` 在复核结束后的刷新里把 `review` 一并清空了，结果刚出来就消失（v1.2.5 修：复核后的那次刷新 `load(false, true)` 保留结果）。
点「停止」不只是把界面上的状态改掉：正在流式返回的模型调用会被 abort，队列里还没开始的对话不再发出去（本机实测：1 段对话、4 秒时点停止，`job.state=cancelled`、耗时 6.0 秒，模型那边的流当场断开）。

## 错误状态

服务端返回的英文错误会经 `humanReason()` 整句映射成中文；宿主包装的
`model call failed:` 前缀先剥掉、翻译完再接回中文前缀。失败时页面上一定能看到：

| 失败点 | 页面表现 |
|---|---|
| 扫描 | 顶部错误卡 + 「重新扫描」，统计卡保持上一轮数字 |
| 深度预演 | 深度页签错误卡 + 「重新估算」 |
| 深度分析 | 错误卡 + 「重试分析」，列表行回到「待分析」，**不移动任何文件** |
| 回收站读取 | 回收站错误卡 + 「重试」，统计卡显示 `—`（不假装是空的） |

回放服务可以用 `FAIL=report,deep,trash,start` 复现这些状态。

## 在插件商店里被搜到

商店的搜索（`dshmarket` 的 `pluginRelevance`）只匹配四类字段：包名、作者、**描述**、分类——**没有 keywords 字段**。
所以「清理内存」「清理对话」「清理垃圾」「释放空间」这些词必须写进描述里，否则搜不到。

`data/entry.yml` 是商店条目的副本，`test/market-listing.mjs` 用商店同一套归一化规则
（`searchText` + 同字段内全部 token 命中）回放 22 个常见查询，少一个词 CI 就红。
当前：改动前 3/22 可达，改动后 22/22。

