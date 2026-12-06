# DSH 会话读取路径与投影语义

> 日期：2026-12-06 | 状态：已验证（源码核对 + 本机实测）

---

## 一、要澄清的问题

排查 `/resume` 切换延迟时出现过两种说法：“`readSession` 读的是会话日志投影”“`inspectSession` 读的是只读投影”。**这两种说法都不准确**：

- `readSession()` 与 `inspectSession()` 读的是**同一份会话事件日志**，差别在返回值、拷贝次数与缓存；
- DSH 里确实存在两类“投影”，但**都不是这两个读接口返回的东西**。

结论先写在前面：

1. `readSession()` 返回会话事件日志本身（整份事件的深拷贝），不是投影结果。
2. `inspectSession()` 在 prepared Session 上跑一个同步只读 getter，`projectionMode: 'none'`，**不计算投影快照**，也不返回事件数组。
3. “消息投影（message projections）”与“投影单元 / 投影缓存（session projections）”是 DSH 的两个派生层，和上面两个读接口不是一回事。

---

## 二、三层概念

### 2.1 会话事件日志（events）

磁盘上的 `session.v4.jsonl.zstd`：按 `seq` 排列的原始事件流，是唯一事实源。

- 冷读：`sessionPersistence` 打开日志、解压、逐行 `JSON.parse`。
- 内存态：`Session.log`，事件对象不可变；`session.snapshotEvents()` 返回共享事件引用的冻结数组（只复制数组，不复制事件）。

### 2.2 消息投影（message projections）

`currentSessionMessageProjections`（`@deepseek-ai/dsh-session-format-catalog/message-projections`）：一类**纯函数**，把事件流解释成“模型侧消息”，例如压缩 checkpoint 替换、工具结果裁剪等。

- 它由 `Session` 在重放/校验事件时使用（`Session.create(..., projections)`）。
- `readSession()` 只是把它作为校验参数传进去，**不返回投影结果**。

### 2.3 投影单元与投影缓存（session projections / `session_projcache`）

每会话的派生状态行：`title`、`turnBoundary`、`modelSelection`、`sessionListMetadata`、`agentPreset`、`tokenMeasurement`、`approvalState` 等。

- 运行时由 `ctx.sessionProjections` 维护（`@deepseek-ai/dsh-session-projection`）。
- 持久化由 `ctx.sessionProjectionCache` 负责（`@deepseek-ai/dsh-session-projection-cache`），落在 `~/.dsh/storages/session_projcache/sessions/<id>.json`；`session_projcache` 域名与版本见该包 `lib/index.js:90`。
- `cachedSnapshot(meta, keys)` 是**零 I/O** 的 listing 读取（`dsh-session-projection-cache/lib/index.js:192`），返回 `{ asOfSeq, values }`；记录可能滞后（`asOfSeq` 说明滞后到哪个事件），但不会错，适合当缓存用。

| 层 | 是什么 | 谁维护 | 典型 API |
|---|---|---|---|
| 事件日志 | 原始事件流，事实源 | `sessionPersistence` / `Session` | `readSession()`、`session.snapshotEvents()` |
| 消息投影 | 事件 → 模型侧消息的纯函数解释 | `Session` 重放时 | `currentSessionMessageProjections`（不直接暴露给 UI） |
| 投影单元 / 缓存 | 每会话派生状态行，可持久化 | `sessionProjections` / `sessionProjectionCache` | `cachedSnapshot()`、`viewCheckpoint()` |

---

## 三、`readSession` 与 `inspectSession`

### 3.1 `readSession()`

`SessionQueryEngine.readSession()`（`dsh-session-query/lib/index.js:1128-1136`）：

- 语义：读完整逻辑会话日志并做重放校验，**不把它变成 live**；返回 `{ session: header, inheritedEventCount, events }`。
- 成本：冷路径上整份 events 被复制三次——
  1. `_corpus.load()` 返回前 `events.map(structuredClone)`（`:150-154`）；
  2. `Session.create()` 对每个事件 `snapshotJsonValue()` + `deepFreeze()`（`dsh-session/lib/index.js:1455-1489`）；
  3. `readSession()` 返回前 `events.map(snapshotSessionEvent)`（`:1134`）。
- 无缓存：`_corpus.load()` 每次都重新 `listPersisted()` + 冷读日志（`:128-157`），不经过 `SessionObservationReader` 的 LRU。

### 3.2 `inspectSession()`

`SessionQueryEngine.inspectSession(sessionId, read, signal)`（`dsh-session-query/lib/index.js:1103-1113` → `:351-361`）：

- 语义：“Inspect domain-owned state without attaching or resuming a cold Session”；getter 在 prepared Session 上同步执行，**不得修改或保留 Session**。
- 实现：`acquire(id, { projectionMode: 'none' })` → 返回 Session 与 observation lease → 执行 `read(session)` → 释放 lease。
- 成本：
  - 冷路径仍然要 `stat` + 完整读日志 + `sessions.prepare(..., eventState)`；但 prepare 走 `Session.fromRestore`，**只校验、不拷贝、不 freeze**（`dsh-session/lib/index.js:1473-1489`）。
  - getter 可以直接遍历 `session.log` 或 `snapshotEvents()`（数组快照共享事件引用），只返回摘要。
  - `SessionObservationReader` 按 persistence identity + `stat` revision 做 LRU 缓存，默认容量 5（`preparedSessionCacheSize`，`dsh-session-query/lib/index.js:1089`、`:391`、`:457-485`）；同一会话重复读可命中，不再读日志。

### 3.3 差异表

| | `readSession()` | `inspectSession()` |
|---|---|---|
| 返回 | 整份 `events` + header | getter 算出的值（摘要/策略） |
| 深拷贝 | 3 次（见 3.1） | 0 次（`fromRestore` 只校验） |
| 投影计算 | 只用于校验，不返回 | `projectionMode: 'none'`，不计算 |
| 缓存 | 无 | 有（identity + revision，LRU 5） |
| 适用 | UI 需要完整事件折叠 transcript | 只要每会话摘要/状态 |

### 3.4 实测

条件：本机 Node 24.22.3；`~/.dsh/sessions/--home-gnimux-workspace-dsh-jing-tui--/34fde0ed.../session.v4.jsonl.zstd`（9.5 MB 压缩 / 4284 events / 4283 事件）。

| 操作 | 耗时 |
|---|---|
| 解压 + `JSON.parse` 全量 | 13 ms + 46 ms |
| 一次 `Session.create` 校验（含每事件 snapshot + deepFreeze） | 160–190 ms |
| 2 次 `structuredClone(events)` | ≈ 110 ms |
| `readSession()` 等价（parse + 3 次深拷贝 + create） | **≈ 370–420 ms** |
| `Session.fromRestore` 校验（inspectSession 冷路径的 prepare） | **≈ 8 ms** |
| 在 prepared Session 的 `log` 上 fold 摘要 | **≈ 0.35 ms** |
| `inspectSession` 冷路径合计（parse + fromRestore） | **≈ 70 ms** |
| `inspectSession` 命中 LRU | ≈ 0（只 `stat`） |

复现方式：解压日志 → 逐行 parse → 分别对 `Session.create(id, events, header, 0, [])` 与 `Session.fromRestore(id, events, header, 0, 'shared-frozen', [])` 计时；摘要折叠直接遍历 `session.log`。基准脚本是临时文件，不进仓库。

---

## 四、对 `/resume` 的含义

当前 `/resume` 的两条路径都在用最贵的方式读日志：

1. **picker 的 enrich**（`src/dsh/session-browser.ts:172-223`）
   - 标题阶段 `readTitleSnapshots(ids)`（`:182`）在 query 里对每个非 live 会话走 `projectMany` → `inspectPersisted` → 完整冷读日志（`dsh-session-query/lib/index.js:1176-1184`、`:202-235`）。
   - 逐行阶段每个会话再 `readSession()`（`session-browser.ts:206`），只为算 turns / model / 首条消息 / 最近活动；返回的整份 events 用完即丢。
   - 本机 136 个会话 / 57.7 MB 压缩 / 213 MB 解压 / 63.5k events：标题阶段 ≈ 1.0 s CPU；逐行阶段按 `readSession` 主要成本模拟 ≈ 5.9 s CPU（4 并发，单个大会话 100–370 ms 是整段同步阻塞）。
   - 这些读取与用户输入、与按下 Enter 后的切换共用主线程；选中会话后 enrich 不会被取消（`src/ui/app.ts:722-751`：`finish()` 只 `unsubscribe`，不 dispose / 不 bump generation）。

2. **切换会话本身**
   - `presetForResume()` 为了找最后一条 `agent-preset/selected` 调 `readSession()`（`src/dsh/runtime.ts:248-267`，读取在 `:255`）；
   - DSH `agents.resume()` 自己再读一遍日志；
   - `SessionAdapter.load()` 又调一次 `readSession()`（`src/dsh/session-adapter.ts:144`）。
   - 探针实测：`runtime.prepare()` + `adapter.load()` 共 2 次 `readSession`（同一 id）；加上 DSH resume 的持久化读，整份日志被解析/校验 3 次。
   - 这 3 次里的 preset 查询只用到一个 id，却支付了整份日志的 `Session.create` 与深拷贝成本。

3. **渐进帧在切换时被丢弃**
   - `SessionAdapter.load()` 按 200 事件分块 `emit()` + `yieldToLoop()`（`session-adapter.ts:155-165`），但 `App` 的 `onState` 守卫是“`this.adapter` 不是 `created` 就 return”（`src/ui/app.ts:248-258`）。切换期间 `this.adapter` 仍是旧 adapter，于是新会话的每一帧都被丢弃；用户看到旧画面定格，直到 commit 后一次性整份 fold + 首帧渲染。

本文只记录上述机制与成本，**修复尚未进行，代码未改**；具体改法（投影缓存优先、inspectSession 兜底、切换期取消 enrich、允许新 adapter 的 hydration 帧）另行落到设计决策或缺陷记录。

---

## 五、结论（可执行规则）

1. **只要摘要，不要事件** → 不要用 `readSession()`：
   - 首选 `sessionProjectionCache.cachedSnapshot(header, keys)`（零 I/O，`title` / `turnBoundary.lastTurn` / `modelSelection` / `sessionListMetadata.lastPromptAt` 都有；`firstUserText` 没有，用标题或 id 兜底）；
   - 缓存 miss 时用 `sessionQuery.inspectSession(id, session => summarize(session.log))`（只读、不克隆）；
   - 投影缓存按 `asOfSeq` 当“可能滞后的缓存”用，不能当权威。
2. **需要完整事件**（transcript 折叠、导出）才用 `readSession()`；同一流程里不要重复调用（preset 查询、resume、UI 水合各读一次是当前延迟的主要来源）。
3. `inspectSession()` 的 getter 必须同步、无副作用、不 retain Session；返回普通数据。
4. “投影”一词在 DSH 里至少有三层含义，写文档/评审时先说清楚指哪一层：事件日志、消息投影、投影单元/缓存。

---

## 六、来源与相关文件

- `@deepseek-ai/dsh-session-query/lib/index.js`：`inspectSession`（1103-1113）、inspect 实现（351-361）、LRU 缓存（374-485）、`readSession`（1128-1136）、`readTitleSnapshots`（1176-1184）。
- `@deepseek-ai/dsh-session/lib/index.js`：`Session.create`（1455-1489）、`Session.fromRestore`（1473-1475）、`snapshotEvents`（1529-1535）。
- `@deepseek-ai/dsh-session-projection-cache/lib/index.js`：域定义（90）、`cachedSnapshot`（192）、`cachedPredecessorTitle`（213）。
- 本仓库：`src/dsh/session-browser.ts`、`src/dsh/runtime.ts`、`src/dsh/session-adapter.ts`、`src/ui/app.ts`。
- 相关文档：`docs/02-技术验证/DSH 对话层级与 Web 呈现调研.md`、`docs/04-问题记录/缺陷记录.md`。
