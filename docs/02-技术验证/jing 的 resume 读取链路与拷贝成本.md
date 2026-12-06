# jing 的 resume 读取链路与拷贝成本

> 日期：2026-12-06 | 状态：已验证（源码核对 + 本机实测）
> 关联：`docs/02-技术验证/DSH 会话读取路径与投影语义.md`、`docs/02-技术验证/Pi 会话加载与 resume 调研.md`

---

## 一、结论

1. **为什么是 `readSession` × 2**：这是两个互不知道对方存在、需求也不同的调用点——
   - `runtime.presetForResume()` 只想从日志里找**最后一条** `agent-preset/selected`；
   - `SessionAdapter.load()` 要**整份事件**来折叠 transcript。
   - 中间 `agents.resume()` 自己还会读一次持久化日志，但那是 persistence 的读，不是 `sessionQuery` 的读；不算在这两次里。

2. **为什么一次 `readSession` 里有 3 次深拷贝**：DSH 的 `readSession` 不是“纯读取”，而是“读取 + 重放校验 + 返回 detached 快照”。三个层次各自为自己的契约克隆一遍，叠加起来就是 3 份：
   - 拷贝 1：`_corpus.load()` 返回 detached 快照（live 或 cold 都克隆）；
   - 拷贝 2：`Session.create()` 以 snapshot 模式构造私有 Session 时，逐事件 `snapshotJsonValue()` + `deepFreeze()`；
   - 拷贝 3：`readSession()` 返回前 `events.map(snapshotSessionEvent)`（`structuredClone` + 消息冻结）。

3. **为什么还要 `Session.create`**：`readSession` 的文档承诺是 “Read and **replay-validate** one complete logical session log”。`Session.create()` 在这里只承担**校验器**角色：事件信封、`seq` 连续、surface 迁移、消息投影；构造出来的 Session 随后被丢弃（`session-query/lib/index.js:1130` 只调用、不接收）。拷贝 2 和深冻结是构造的副作用，不是目的。

**一句话**：两次调用是两个需求各读一遍；三份拷贝是 DSH 读 API 的三层防御；`Session.create` 是为“校验”付的构造费。对“刚 resume 完、已经有 live session”的 jing 来说，这三样大部分是重复劳动。

---

## 二、jing 的调用链

`/resume` 选中会话后（`src/ui/app.ts:347` → `openSession`）：

```
App.openSession()                         src/ui/app.ts:230
  └─ runtime.prepare(sessionId)           src/dsh/runtime.ts:129
       ├─ presetForResume(sessionId)      src/dsh/runtime.ts:248
       │    └─ sessionQuery.readSession() ← 第 1 次   src/dsh/runtime.ts:255
       │         └─ selectedAgentPreset(events)        src/dsh/session-adapter.ts:39
       └─ agents.resume({ resumeSessionId })           src/dsh/runtime.ts:137
            └─ DSH persistence.open + read（memo）     ← 不是 sessionQuery
  └─ created.load()                       src/dsh/session-adapter.ts:131
       └─ sessionQuery.readSession()      ← 第 2 次   src/dsh/session-adapter.ts:144
            └─ applySessionEvents(...) 分块折叠        src/dsh/session-adapter.ts:155-165
```

时序上的关键差别：

- **第 1 次是冷读**：此时目标会话还没有 live，`_corpus.load()` 走 `listPersisted()` + `inspectPersisted()`（`session-query/lib/index.js:128-157`），再克隆。
- **第 2 次是 live 快照**：`agents.resume()` 完成后，session 已进入 `ctx.sessions`，`_corpus.load()` 走 `snapshotLive()`（`:302-308`），**不再读盘**，但克隆和 `Session.create` 照旧。

所以“读日志两次”不准确：真正读盘（decode）的通常只有第 1 次，以及 `agents.resume` 自己的那次（persistence 有 `coldLogMemo`，容量 2，命中时直接复用 frozen 事件）。**贵的是两份 `readSession` 的三次拷贝 + 一次 `Session.create`，不是读盘。**

---

## 三、一次 `readSession` 内部到底做了什么

### 3.1 拷贝 1：`_corpus.load()` 的 detached 快照

`SessionQueryEngine.readSession()` 先调 `this._corpus.load(sessionId)`（`session-query/lib/index.js:1129`）。`SessionCorpus.load`：

- live 分支：`snapshotLive(live)` → `{ header: structuredClone(header), events: session.snapshotEvents().map(e => structuredClone(e)) }`（`:302-308`）；
- cold 分支：`inspectPersisted(...)` 拿到事件后，`events: loaded.events.map(e => structuredClone(e))`（`:150-154`）。

**目的**：`load()` 的契约是“detached live-preferred snapshot”——不能把 live 日志或 persistence 的 frozen 数组 alias 给调用方，否则调用方可以改到会话内部状态。

### 3.2 拷贝 2：`Session.create()` 的构造

`readSession` 拿到 events 后调用：

```js
Session.create(sessionId, loaded.events, loaded.header, loaded.inheritedEventCount, currentSessionMessageProjections)
```

`Session` 构造函数在 `mode === "snapshot"` 时对每个事件做（`dsh-session/lib/index.js:1476-1490`）：

1. `snapshotJsonValue(source)` —— 按 JSON 无损规则**再深拷贝一次**；
2. `assertSessionEventEnvelope` —— 校验固定信封（只允许 `type/seq/time/data/surfaceOp/sourceEventSeqs/ignorable`）；
3. 校验 `seq` 从 0 连续；
4. `surfaceManager.validateNext(snapshot)` —— 校验 surface 迁移 / 消息投影；
5. `deepFreeze(snapshot)` —— 递归冻结；
6. push 进私有 `log`。

**目的**：`readSession` 的“replay-validate”。`Session.create` 既校验、又保证自己拿到的是私有且不可变的事件；两者都做，只能先克隆。**但对 jing 来说，构造出的 Session 没有被使用**——`readSession` 只想要“校验通过”这个副作用。

### 3.3 拷贝 3：返回前的 `snapshotSessionEvent`

```js
events: loaded.events.map(snapshotSessionEvent)
```

`snapshotSessionEvent(event)` = `adoptSessionEvent(structuredClone(event))`（`dsh-session/lib/index.js:1153-1155`）。`adoptSessionEvent` 再校验一遍并 `deepFreeze` 消息（`user/message` 冻结 `data`，`assistant/message`、`tool/result` 等冻结 `data.message`，`:1130-1147`）。

**目的**：跨 query 边界把事件交给调用方时，保证**返回值是 detached 且消息不可变**的。

### 3.4 三次拷贝一览

| 拷贝 | 位置 | 谁的目的 | 9.5 MB / 4283 事件实测 | 对 jing 是否必要 |
|---|---|---|---|---|
| 1 | `_corpus.load`（live `snapshotLive` / cold `inspectPersisted`） | 返回 detached 快照，不 alias live log | ≈ 55 ms（一次 `structuredClone` 全量） | 否：adapter 只读 fold，preset 只扫描后丢弃 |
| 2 | `Session.create` 构造（`snapshotJsonValue` + `deepFreeze` + 校验） | 重放校验 + 私有冻结 | ≈ 160–190 ms（含校验） | 部分：冷启动校验有意义；resume 后重复 |
| 3 | `readSession` 返回前 `map(snapshotSessionEvent)` | 跨边界 detached + 消息冻结 | ≈ 55–60 ms（以 `structuredClone` 为主） | 否：调用方不修改事件 |

单次冷 `readSession` ≈ parse 60 + 55 + 175 + 60 ≈ **350–400 ms**；resume 后的 live `readSession` 少了 parse ≈ **290–340 ms**。两次合计 ≈ **640–740 ms**（同一会话）。

> 注：三份拷贝是**嵌套的**——`Session.create` 的 `snapshotJsonValue` 与 `readSession` 的 `snapshotSessionEvent` 都是在拷贝 1 的结果上再各拷一次，不是同一份对象被复制三次；但它们对调用方都是纯开销。

---

## 四、为什么会变成两次

### 4.1 `presetForResume`：用整份日志找一个字符串

`presetForResume()`（`runtime.ts:248-267`）的逻辑是：

1. `readSession(sessionId)`；
2. `selectedAgentPreset(snapshot.events)` 从后往前找 `agent-preset/selected`；
3. 找到且可用就用它，否则回退到 registry 默认 preset。

问题在于：

- 目标值只可能出现在**日志尾部**（最后一次 `/preset` 选择），却读了整份日志；
- 本机真实大会话 `34fde0ed…` 里 **`agent-preset/selected` 事件数量为 0**，header 已经写着 `"agentPreset":"standard"`，`session_projcache` 里也有 `agentPreset: "standard"`（seq 4282）——这次整份读取完全是为了确认“没有”；
- 因为没有事件，代码还会走 `defaultPresetId()`，而**没有回退到 header 里的 `agentPreset`**。如果某个会话是带非默认 preset 创建、但之后没有 append 过选择事件，这里会退化成部署默认 preset（这是一个独立的语义风险，本文只记录）。

### 4.2 `SessionAdapter.load`：明明已经 live，却重新走 query

`agents.resume()` 返回后，`agent.session` 已经在内存里，`snapshotEvents()` 是缓存的冻结数组（`dsh-session/lib/index.js:1529-1535`：首次 `[...this.log]` 复制数组指针并缓存，之后 O(1)；**不复制事件**）。此时 adapter 完全可以：

```ts
const events = this.agent.session.snapshotEvents()
```

直接分块 fold。但代码走的是 `sessionQuery.readSession(this.agent.id)`，于是又触发一次 detached 克隆 + `Session.create` + 返回克隆。

### 4.3 两次之间没有共享

- `runtime` 不缓存第 1 次 `readSession` 的结果；
- `App` 也不把 preset 查询拿到的 events 传给 adapter；
- adapter 不知道“preset 已经读过同一份日志”，也不知道“session 已经是 live”。

两次调用是两条独立管线，各自完整地读/拷一遍。

---

## 五、为什么必须有 `Session.create`（在 DSH 的语义里）

`readSession` 的注释写得很明确：

> “Read and **replay-validate** one complete logical session log without making it live.”
> “@returns cloned header and complete raw event log from one observation.”

也就是说它同时承担三件事：

1. 读事件；
2. **用 `Session` 重放校验**（信封、seq、surface、消息投影）；
3. 返回 detached 快照。

`Session.create` 是第 2 件的实现方式。DSH 选择“构造一个真实 Session 来校验”，而不是写一个独立的校验器，所以拷贝 2 和 `deepFreeze` 跟着发生；而 `readSession` 又不需要这个 Session，于是构造完就丢。

对 jing 的两种用法：

- **冷启动（`app.start`）**：校验有意义——日志可能损坏，早失败比 fold 到一半炸好；
- **resume（`openSession`）**：`agents.resume()` 已经通过 `sessions.prepare` 校验/恢复了同一份日志，adapter 再 `Session.create` 一遍是**重复校验**。

同一套 API 覆盖两种场景，代价由所有调用方分摊。

---

## 六、本机实测

条件：Node 24.22.3；`~/.dsh/sessions/--home-gnimux-workspace-dsh-jing-tui--/34fde0ed…/session.v4.jsonl.zstd`（2.9 MB 压缩 / 9.5 MB 解压 / 4283 事件）。

| 操作 | 耗时 |
|---|---|
| 解压 + `JSON.parse` 全量 | 13 + 46 ms |
| 一次 `structuredClone(events)` | ≈ 55 ms |
| `Session.create`（snapshot + deepFreeze + 校验） | 160–190 ms |
| `snapshotSessionEvent` map（clone + adopt） | ≈ 55–60 ms |
| 单次冷 `readSession` 估算 | ≈ 350–400 ms |
| 单次 live `readSession` 估算 | ≈ 290–340 ms |
| 两次合计 | ≈ 640–740 ms |

持久化层的 `coldLogMemo`（容量 2）会避免第二次磁盘 decode，但不影响上述克隆/校验成本。

---

## 七、与 dsh-TUI 的对照

dsh-TUI 的 resume 不走 `sessionQuery`：

- preset / route 用 `readPersistedSession`（`compat/persistence.ts:23-36`）直接 `persistence.open + read`，**不克隆、不 `Session.create`**；
- replay 用 `snapshotLiveSessionEvents(agent.session)`（`compat/liveSession.ts:66-80`），直接拿 frozen 数组；
- 会话列表用 revision + 本地索引 + head/tail digest，不读全量。

所以两者都会“读日志”，但 dsh-TUI 的切换成本 ≈ 一次 decode + 一次 fold；jing 多付了两次 `readSession` 的克隆 + 校验。

---

## 八、可改的方向（本次未改代码）

1. **去掉第 1 次 `readSession`**：`presetForResume` 改用 `sessionProjectionCache.cachedSnapshot(header, ['agentPreset'])`（零 I/O，本机会话的行就在），miss 时读 header 的 `agentPreset`，再 miss 才做尾部有界扫描；
2. **去掉第 2 次 `readSession`**：`SessionAdapter.load` 在 session 已 live 时直接用 `agent.session.snapshotEvents()` 折叠；query 读只保留给冷启动/非 live 路径；
3. **如果还要用 query**：推动 DSH 提供“不 clone、不 create”的只读校验入口（例如 `Session.fromRestore` 式校验，或 `inspectSession` 的 getter），别让 UI 为 detached 快照付费；
4. **合并两次读**：`runtime.prepare` 把 preset 结果随 `PreparedSession` 传给 adapter，或 adapter 复用 `readSession` 的 events（同一个 id 只读一次）。

---

## 九、来源与相关文件

jing 侧：

- `src/ui/app.ts:230-345`（`openSession`）、`:281`（`created.load()`）
- `src/dsh/runtime.ts:129-154`（`prepare`）、`:248-267`（`presetForResume`，`:255` 的 `readSession`）
- `src/dsh/session-adapter.ts:131-170`（`load`，`:144` 的 `readSession`）、`:39-47`（`selectedAgentPreset`）
- `src/dsh/session-browser.ts:172-223`（picker 的 enrich，另一条读全量日志的路径）

DSH 侧：

- `@deepseek-ai/dsh-session-query/lib/index.js`：`load`（128-157）、cold 克隆（150-154）、`snapshotLive`（302-308）、`readSession`（1120-1136）。
- `@deepseek-ai/dsh-session/lib/index.js`：`snapshotSessionEvent` / `adoptSessionEvent`（1130-1155）、`Session` 构造（1476-1490）、`snapshotEvents`（1529-1535）。
- `@deepseek-ai/dsh-util-values/lib/index.js`：`snapshotJsonValue`（774）、`deepFreeze`（809）。
- `@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js`：`coldLogMemo`（2289、2834-2844）。

相关文档：

- `docs/02-技术验证/DSH 会话读取路径与投影语义.md`
- `docs/02-技术验证/Pi 会话加载与 resume 调研.md`
