# Pi 会话加载与 resume 调研

> 日期：2026-12-06 | 状态：已验证（源码核对 + 本机实测）
> 对象：`~/workspace/pi4study`，pi `1.6.1`，commit `db7971285`（2026-11-26）

---

## 一、结论

pi 的 resume 快，不是因为缓存更聪明，而是因为读取路径短：

1. **会话是普通 JSONL**，没有压缩、没有逐事件校验，流式 parse 一遍就进内存；
2. **resume 只读一次**：`SessionManager.open()` 先扫 4 KB 头部拿 cwd，再全量读一次，之后所有内容都从内存里的 `entries` 派生；
3. **列表按 scope 懒加载**：默认只读当前 workspace 目录，切到 "all" 才全量；
4. **列表加载随时可取消**：选中/取消/退出时 `cancelLoads()` 直接 abort，不会和 resume 抢主线程；
5. **有进度**：`Loading x/y` + partial rows，不像“看起来加载完了但后台还在读”。

代价是：没有 DSH 的 `Session.create` 校验、没有持久投影缓存、切换是 teardown-first（新 runtime 创建失败就丢掉旧会话）。这些取舍在第六、七节展开。

本文只记 pi 侧的机制与实测；DSH 侧的读取语义见 `docs/02-技术验证/DSH 会话读取路径与投影语义.md`。

---

## 二、存储格式与读取

### 2.1 格式

- 文件：`~/.pi/agent/sessions/<encoded-cwd>/<timestamp>_<id>.jsonl`，**纯文本 JSONL**，无压缩。
- 每条是带 `parentId` 的树节点；头部是 `{ type: "session", version: 3, id, timestamp, cwd, parentSession? }`（`session-manager.ts:34`、`:38-50`）。
- `SessionManager` 在内存里持有 `fileEntries`、`byId`、`leafId`；resume 后不再碰磁盘。

### 2.2 全量读

`loadEntriesFromFile`（`session-manager.ts:630-680`）：

- 1 MB 读缓冲（`:607`）+ `readSync` 循环 + `StringDecoder`，按 `\n` 切行；
- 每行 `JSON.parse`，坏行跳过（`parseSessionEntryLine`，`:619-628`）；
- 只校验“第一条解析出来的是 session header”，不做事件级校验；
- 读完是纯解析成本，不复制、不冻结。

### 2.3 头部读

`readSessionHeader`（`:690-733`）：

- 只读前 **4 KB**（`SESSION_HEADER_READ_BUFFER_SIZE`，`:608`），上限 **1 MB** 扫描（`:610`）；
- 用于 `--continue` 的“最近会话”发现、`findById`、以及 `SessionManager.open` 拿 cwd；
- 超过上限抛 `SessionHeaderScanLimitError`，discovery 路径降级为全量读（`:1788-1808`）。

### 2.4 恢复与会话语义

- `SessionManager.open(path)`：header 扫描 → 构造函数 `_setSessionFile` 全量读一次（`:1788-1808`、`:1041-1060`）。
- `buildSessionPath` 从 leaf 沿 `parentId` 回到 root，只取活动分支（`:390-416`）。
- `buildContextEntries` 应用 compaction：取最新 compaction，并从 `firstKeptEntryId` 开始保留（`:476-517`）。
- `buildSessionProjection` / `buildSessionContext` 直接在 entries 上产出消息、thinkingLevel、model（`:546-590`）。
- **没有** DSH 那种“每个事件 `snapshotJsonValue` + `deepFreeze` + 3 次深拷贝”的校验/克隆环节。

---

## 三、会话列表（resume picker）

### 3.1 范围与加载

- 默认只列当前 workspace：`SessionManager.list(cwd, sessionDir)`（`:1927-1946`）。
- 切到 "all" 才调 `SessionManager.listAll`（`:1948-2037`），它先并发扫目录（64 并发，`:904`），再按 mtime 排序读文件。
- picker 构造时立即 `loadScope("current")`；切 scope 时才加载另一侧（`session-selector.ts:965-1035`）。

### 3.2 每个会话读什么

`buildSessionInfo`（`:804-895`）用 `readline` 流式读整个文件，抽取：

- `name`（最新的 `session_info` 条目）；
- `messageCount`；
- `firstMessage`（第一条用户消息文本）；
- `lastActivityTime`；
- `allMessagesText`（所有 user/assistant 文本拼接，给全文搜索用）。

这解释了“为什么 pi 也读全量”：它的 picker 需要**全文搜索**。但它只 parse，不建 Session、不校验、不深拷贝。

### 3.3 并发、进度、取消

- 并发 **10**（`MAX_CONCURRENT_SESSION_INFO_LOADS`，`:903`）。
- current 每 **10** 个、all 每 **100** 个发布一次已排序的 partial 列表（`:905-906`、`:953-981`）。
- header 显示 `Loading x/y`（`session-selector.ts:133`、`:980-1010`），列表行随 partial 结果增长。
- 每个文件读的时候 `signal?.throwIfAborted()`（`:821`），`mapWithConcurrency` 每项前也检查（`:921`）。
- **选中/取消/退出时 `cancelLoads()`**（`session-selector.ts:824-828`、`:896-910`）：abort 两个 scope 的 controller，并把已加载列表置空。resume 开始时后台不会再有文件读取。

### 3.4 搜索缓存

全文搜索把小写文本缓存在 `WeakMap<SessionInfo, ...>` 里，避免每次按键重新 `toLowerCase()` 几 MB 文本（`session-selector-search.ts:42-57`）。

---

## 四、切换会话（`/resume` 或 `-r`）

入口：`handleResumeSession`（`interactive-mode.ts:6044`）→ `runtimeHost.switchSession`（`agent-session-runtime.ts:215-243`）。

顺序：

1. `session_before_switch` 扩展钩子，可取消（`:223-226`）；
2. `SessionManager.open(path)`：header 扫描 + **全量读一次**（`:229`）；
3. `teardownCurrent`：`await session.abort()`（当前 turn 落盘）→ `session_shutdown` → `session.dispose()`（`:186-196`、`:231`）；
4. `createRuntime` 建新 runtime，`apply`（`:232-240`）；
5. `finishSessionReplacement` → `rebindSession`（`:241`、`:201-208`）。

渲染链路（`interactive-mode.ts`）：

- `setRebindSession` 回调（`:729-733`）→ `rebindCurrentSession({ renderBeforeBind: true })`（`:2305-2330`）；
- → `renderCurrentSessionState()`：清空 chat/资源/流式状态（`:2427-2438`）；
- → `renderInitialMessages()`：`buildContextEntries()`（`:4480-4496`）；
- → `renderSessionEntries()` → `renderSessionItems()`：**一次性为所有消息创建组件，最后一次 `ui.requestRender()`**（`:4364-4480`、`:4254-4425`）。

所以 pi **也没有分块/渐进渲染**，也**没有 "Resuming…" 提示**；成功后才 `showStatus("Resumed session")`（`:6057`）。它只是把这一次全量渲染压得很短。

取舍：`teardownCurrent` 在 `createRuntime` 之前，创建失败时旧会话已经 dispose，没有 rollback。DSH 的 prepare → commit → rollback 更安全，但多了一次完整读取和提交前的等待。

---

## 五、实测

`pi4study` 没有安装依赖，无法直接 import 它的模块。下面的数字是**按 `buildSessionInfo` 同样的读法**（`readline` + 逐行 `JSON.parse` + 抽取字段）在真实会话文件上复现的，用来说明格式/路径成本，不是 pi 进程的端到端耗时。

条件：本机 Node 24.22.3；`~/.pi/agent/sessions` 下 15 个会话，合计 3.7 MB。

| 操作 | 耗时 |
|---|---|
| 15 个会话全量列表（readline + 抽字段，单线程累计） | 39 ms |
| 最大会话 1.36 MB / 308 条消息（列表式流读） | 20.9 ms |
| 最大会话 `readFile + JSON.parse`（resume 式） | 6 ms |

对照 DSH（同一台机器，见 `DSH 会话读取路径与投影语义.md` 3.4）：

| 操作 | 耗时 |
|---|---|
| 9.5 MB / 4283 事件一次 `readSession`（解压 + 3 次深拷贝 + `Session.create`） | ≈ 370–420 ms |
| 9.5 MB 仅解压 + `JSON.parse` | ≈ 60 ms |
| DSH 136 会话 picker 两轮（标题 + 逐行） | ≈ 1.0 s + 5.9 s |

**注意**：两边数据量差约 15 倍（3.7 MB vs 57.7 MB 压缩），格式也不同（纯 JSONL vs zstd + 事件级校验）。不能直接比“谁快”，能比的是**每字节经过多少道工序**：pi 是 parse 一次就进内存；DSH 的 `readSession` 是解压 + parse + 3 次深拷贝 + `Session.create` 校验。

---

## 六、与 dsh-jing-tui 的对照

| 维度 | pi | dsh-jing-tui 现状 |
|---|---|---|
| 会话格式 | 纯 JSONL，树，无压缩 | zstd JSONL，seq + surface，事件更多 |
| 列表范围 | 默认只读当前 workspace，all 按需 | 先列全部，enrich 无视 scope 读全部 |
| 列表读取 | 流式 readline，10 并发，可 abort，x/y 进度 | 两轮全量（标题 + 逐行），4 并发，选中后不取消 |
| 列表元数据 | parse 全文，因为要全文搜索 | 全文 `readSession` 只为 turns / model / 首条消息 |
| resume 读取次数 | 1 次（open 全量读） | 3 次（preset `readSession`、DSH resume、adapter `readSession`） |
| 校验/拷贝 | 无校验、无深拷贝 | 每次 `readSession` 3 次深拷贝 + `Session.create` |
| 切换顺序 | 先 teardown 再 create（无 rollback） | prepare → commit → rollback（安全但慢） |
| 渐进帧 | 没有，一次渲染 | 有分块，但切换期帧被 `onState` 守卫丢弃 |
| 持久投影缓存 | 没有，每次从 JSONL 重算 | 有 `session_projcache`，但 picker 没用 |
| 失败安全 | 切换失败会丢旧会话 | 切换失败保留旧会话 |

---

## 七、可借鉴 / 不该照搬

### 7.1 值得借鉴

1. **选中即取消列表加载**：`cancelLoads()` 在 select 时 abort（`session-selector.ts:824-828`）。这是最便宜的一刀，直接消除后台 worker 与 resume 抢主线程。
2. **scope 懒加载**：current 只读当前目录，all 才全量；我们目前是先列全部再在渲染层过滤，enrich 仍然读全部。
3. **进度 + partial rows**：`Loading x/y`；我们只有逐行的 “Loading details…”。
4. **header-only 快路径**：只读 4 KB 头部；我们 `presetForResume` 为找一个 preset id 读了整份日志。
5. **切换只读一次**：pi 的 session manager 读一次就同时拿到 header、entries、投影所需数据。
6. **启动先画 chrome 再加载会话**：pi 在渲染消息前已挂好 header/footer；我们的 `start()` 也已经是这个顺序。

### 7.2 不该照搬

- **不做校验**：DSH 的 surface/seq 校验和压缩格式是它自己的契约；而且 DSH 已有 `session_projcache`，应该优先用它，而不是退化成重读。
- **teardown-first**：会丢掉 DSH “切换失败不毁旧会话”的保证。
- **每次重读全部**：pi 的会话小（3.7 MB/15 个），重读很便宜；DSH 是 57.7 MB/136 个，这个假设不成立。
- **一次全量渲染**：pi 的组件数量小；DSH 的 transcript 是 eager 摊平的，长会话重排更贵。

---

## 八、来源与相关文件

pi 侧：

- `packages/coding-agent/src/core/session-manager.ts`：格式与版本（34-50）、`parseSessionEntries`（355）、`loadEntriesFromFile`（607-680）、`readSessionHeader`（690-733）、`buildSessionInfo`（804-895）、并发/进度常量（903-906）、`listSessionsFromDir`（953-981）、`SessionManager.open`（1788-1808）、`list` / `listAll`（1927-2037）。
- `packages/coding-agent/src/core/agent-session-runtime.ts`：`teardownCurrent`（186-196）、`switchSession`（215-243）。
- `packages/coding-agent/src/modes/interactive/interactive-mode.ts`：`setRebindSession`（729-733）、`rebindCurrentSession`（2305-2330）、`renderCurrentSessionState`（2427-2438）、`renderSessionItems`（4254-4425）、`renderSessionEntries`（4364-4480）、`renderInitialMessages`（4480-4496）、`showSessionSelector`（6001）、`handleResumeSession`（6044）。
- `packages/coding-agent/src/modes/interactive/components/session-selector.ts`：进度显示（133）、`onSelect` 取消（824-828）、`cancelLoads`（896-910）、`loadScope`（965-1035）。
- `packages/coding-agent/src/modes/interactive/components/session-selector-search.ts`：搜索文本缓存（42-57）。

本仓库：

- `docs/02-技术验证/DSH 会话读取路径与投影语义.md`
- `docs/02-技术验证/Pi TUI 设计理念调研.md`
- `src/dsh/session-browser.ts`、`src/dsh/runtime.ts`、`src/dsh/session-adapter.ts`、`src/ui/app.ts`
