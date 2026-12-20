# DSH 适配层设计

> **历史文档（v0.1.0-dev.0 早期蓝图）**：本文中的 `UiEvent`/`UiState`、`approval-bridge.ts`、`question-bridge.ts`、`session-commands.ts` 等契约/文件已不存在，不再代表当前实现。当前分层、会话/投影与维护约定以 [`项目架构建议与改善.md`](./项目架构建议与改善.md)、[`Transcript 投影 ADR.md`](./Transcript%20投影%20ADR.md) 与 [`架构不变量检查清单.md`](./架构不变量检查清单.md) 为准。

> 日期：2026-11-27 | 状态：草稿
>
> 对象：dsh-jing-tui v0.1.0-dev.0。对照 DSH `0.2.2-rc.5`，依据本机安装的 `@deepseek-ai/dsh` 文档与源码；本文只做前端适配设计，不修改 DSH。

---

## 一、结论

dsh-jing-tui 不实现 DSH 的底层逻辑，而是做 DSH 的**前端投影**。它只做三件事：

1. 把 `session/event` 投影成屏幕；
2. 把用户输入送进 `agent`；
3. 把 approval / question 接给人。

Agent loop、模型请求、工具执行、会话持久化都属于 DSH。TUI 不跑第二个循环，不自己调用模型，不直接解析会话文件，也不为任何第三方 Agent 后端预留适配层。

这条定位可以压成四个不变量：

- **事件是唯一输入**：屏幕状态来自 DSH 事件与查询结果，不来自 TUI 自己的轮询或推断。
- **命令是唯一输出**：输入走 `agent.followup/steer`，审批走 waterfall 返回值，命令走 `ctx.commands`。
- **DSH 是唯一后端**：模型访问只经 DSH profile 或其账号能力。
- **投影是纯的**：DSH 事件先折叠成与 DSH 无关的 UI 状态，再交给 pi-tui 渲染。

部署形态是独立的 `dsh-jing-tui` profile（暂定名）：与 DSH Web 共存时共享 `$DSH_HOME` 的会话与凭据，但各自有独立进程和 Cordis 根，不把两个前端塞进同一棵树（见 3.1）。

---

## 二、DSH 的底层模型

### 2.1 Cordis：一切是插件与服务

DSH 的运行实例是一棵 Cordis 插件树，由 profile 按序叠加 bundle patch 组成。插件通过 `apply(ctx)` 注册能力，通过 `inject` 声明硬依赖，通过 `ctx.effect()` 管理生命周期；注册项随插件卸载撤销。

对 TUI 的直接含义：

- 以 DSH bundle 交付，挂进 profile，复用已安装 DSH 的 Cordis 根与包解析，不加载第二份 `@deepseek-ai/*`。
- 硬依赖只需要 `agents` 这类不可缺的服务；approval、userQuestions、commands、sessionQuery、tokenMeter 均可选，缺失时用 `ctx.get()` 软探测并降级。
- 终端、定时器、watcher 这类 Cordis 不管理的资源必须包在 `ctx.effect()` 里，返回 disposer；插件卸载时按逆序撤销。
- 硬依赖服务消失时 Cordis 会卸载插件；因此组件不能长期持有服务引用，监听器与句柄要随 effect 一起释放。

一个容易忽略的事实：`dsh-base` 默认不创建 agent（`agent-loop.config.agents: []`）。TUI 插件通常要自己 `ctx.agents.create()` 或 `ctx.agents.resume()`；如果 profile overlay 已经创建了根 agent，则改为 attach，且不能 dispose 一个借用的 agent。

### 2.2 Session：追加日志是唯一真源

`Session` 是一份只追加的 `SessionEvent` 日志；`deriveMessages()` 从日志投影出模型可见历史。这里要区分两个投影：

- **模型历史**：由 `surfaceOp` 折叠，压缩会用 `replace` 遮蔽旧消息；
- **人类 transcript**：读取日志中“追加来源”的事件。

因此 TUI 不能用 `deriveMessages()` 当聊天记录，否则压缩后历史会消失。transcript 应消费 `user/message`、`assistant/message`、`tool/call`、`tool/result` 等追加事件，并按 `seq` 排序。

读取路径：

- 初始回放、断线补齐：`ctx.sessionQuery.readSession(sessionId)`，返回带 header 的完整逻辑日志；由它负责 live-preferred 与 replay 校验。
- 持久化本身：`ctx.sessionPersistence` 的 `create/open/stat/list` 与 `SessionHandle`；不要自己读 JSONL。
- 实时尾流：`session/event`，提交后同步广播，监听器失败被隔离，不阻塞提交。

`session/event` 是“提交后、fire-and-forget”的通知：监听器必须快速返回，不能在里面做渲染或 I/O；先写入事件队列，再合并到下一帧。

### 2.3 Agent：TUI 只持有句柄

`ctx.agents.create()` / `ctx.agents.resume()` 返回 `AgentHandle`：

```ts
interface AgentHandle {
  agent: Agent
  dispose(): Promise<void>
}
```

`Agent` 是实时句柄，不是 UI 对象。TUI 需要的能力只有：

- `followup(message)`：开一个新轮；
- `steer(message)`：在下个步骤边界插话；
- `inject(message)`：不唤醒的模型上下文（v0.1.0-dev.0 暂不用）；
- `cancel(cause, { keepInbox })`：中断当前活动；
- `whenIdle()`：等待整个 agent 静默；
- `status`、`inbox`、`session`、`model`。

这些名字的公开面并不相同：

| 名称 | 类型 / 公开面 | 谁调用 / 谁发出 | TUI 的用法 |
|---|---|---|
| `turn/end` | 持久 `SessionEvent`，经 `session/event` 广播 | AgentLoop 写入 | 只读，不能自己 append |
| `agent/status` | `agent/*` 实时事件；`Agent.status` 属性 | AgentLoop / Registry 发出 | 只读，不能伪造 |
| `agent.cancel()` | `Agent` 的公开方法 | TUI 调用 | 中断当前活动 |
| `agent.whenIdle()` | `Agent` 的公开方法 | TUI 调用 | 等静默，不销毁 |
| `AgentHandle.dispose()` | `AgentHandle` 的能力 | 仅 `create` / `resume` 持有者 | 释放自有会话 |
| 进程退出 / 插件卸载 | Cordis fiber / `dsh` app-boot 生命周期 | 宿主 | 不直接调用 |

- `turn/end` 是 agent loop 写入的持久事实，不是 TUI 能发的动作；`turn/start`、`step/*`、`assistant/message` 同理。
- `cancel` / `whenIdle` 是 `Agent` 接口上的方法；`cancel` 的 cause 用 `{ kind: 'user' }`，`whenIdle` 只等静默，不会释放会话。
- `dispose` 不在 `Agent` 上，而在 `AgentHandle` 上；`ctx.agents.get(id)` 只返回裸 `Agent`，拿不到 dispose。provider 卸载也会结构性拆除它创建的 agent。
- 进程退出 / 插件卸载由宿主负责；TUI 在 `ctx.effect()` 的 disposer 里显式 dispose 自有 handle、结算审批 / 提问、恢复终端，再让宿主退出。不要随手 `process.exit()`，那会绕过 Cordis 的清理顺序。

DSH 的公开面是 `Agent` 接口、`AgentHandle`、Cordis 服务与事件；`agent-loop` 的内部实现不在 TUI 的依赖范围里。

`agent/status: running` 描述整个驱动器的排空区间，可能横跨多个排队轮次；它不能证明“某一个轮次正在跑”。轮次状态要从 `turn/start` / `turn/end` 读，步骤状态从 `step/start` / `step/end` 读。

### 2.4 轮次、步骤与实时流

一个**步骤**是一次模型请求加它调用的工具；一个**轮次**包含零个或多个步骤：

```text
turn/start
  step/start
    assistant-stream* → assistant/message
    tool/call* → tool/result*
  step/end
turn/end
```

- `agent/assistant-stream` 的 `start` / `chunk` / `end` 是进程本地瞬态帧；`chunk` 不是持久事实。
- 真正的结算事件是 `assistant/message` 或 `assistant/attempt`；`assistant/message` 嵌入精确 stream，`assistant/attempt` 保留失败、重试、取消的 attempt。
- 取消中的轮次可能产生 `assistant/message` 且带 `interrupted: true`；没有可见内容时可能只有 `turn/end`。
- `agent/error` 报告没有持久位置可落的失败；UI 要把它当 inline 错误卡，不要伪造 assistant 消息。

### 2.5 交互 seam

#### 审批

`ctx.approval.request(req)` 在轮次内追加 `approval/asked` / `approval/decided`，并分发 `approval/request` waterfall。UI 作为 answerer 返回：

```ts
type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
```

关键事实：

- 结果集是闭合的，**没有 always-allow**；`always` 只存在于 user-questions 的 `approval` intent，和工具审批不是同一个 seam。
- 请求带 `toolName`、`callId`、`reason`、`displayReason`（以及 agent / signal），但不带工具参数；参数在已流式输出的 `tool/call` 卡片里，用 `callId` 关联。
- `signal` 中止应回 `cancelled`；没有 answerer 或 answerer 抛错会得到 `unavailable`，调用方 fail-closed。
- 多个并行工具可能同时发问，UI 要 FIFO 排队；插件卸载时把所有未决请求结算为 `cancelled`。

#### 提问

`ctx.userQuestions.ask()` 分发 `user-questions/request` waterfall，返回：

```ts
interface AskUserQuestionAnswer {
  answers: Array<{
    id: string
    selected: string[]
    custom?: string
  }>
}
```

- 选项来自调用方（`options`），单选 / 多选由 `multiSelect` 决定，自由文本走 `custom`；单选时 `custom` 覆盖 `selected`，多选时可补充。
- `intent.kind === 'approval'` 只改变呈现方式（可带 `always` 标签），答案编码不变；UI 不认识的 intent 按普通问题渲染。
- `signal` 中止时抛 `ASK_ABORTED`；每个问题 id 必须恰好回答一次。
- 计时提问（`askTimed`）可能返回 `{ pending: true, callId }`；v0.1.0-dev.0 可按普通事件卡处理，不阻塞输入。

#### 命令

`ctx.commands.list(agent)` 给出插件注册的命令，`ctx.commands.execute(agent, line, attachments, signal)` 直接执行，不产生模型轮次，结果直接回 UI。

因此 `/compact` 这类 DSH 命令不要在 TUI 里重写；`/new`、`/resume`、`/quit`、`/help` 是 TUI 本地生命周期，可以在本地命令表处理，未知命令再委托给 `ctx.commands`。

#### 工具卡

工具的 `presentCall` / `presentResult` 返回 `card` 联合：`generic`、`terminal`、`diff`、`search`、`read`、`web`。TUI 只实现这些卡片的渲染器，通过 `ctx.tools.get(name, agent)` 拿到实际执行的工具定义；拿不到或返回 `undefined` 时回退 generic 卡。

`tool/result` 的 `meta` 是工具私有的、可 JSON 序列化的展示载荷，回放能复现同一张卡；`error` 携带失败身份与用户可读原因。

### 2.6 状态与文案

- 上下文占用优先读 `ctx.tokenMeter.contextPressure(session)`；缺失时从最近 `assistant/message.usage` 与 `request/context.contextWindow` 折叠。
- 模型显示以 `agent.model.current()` 或会话记录的 `request/header` 为准，不读 TUI 自己的配置。
- 状态栏（P4）的数据来源固定为四类可选服务，全部同步读取、缺则显 `--`：
  - 权限模式取 `ctx.permissionPresets.current(session)`，即用户选的**权限预设**（`read-only` / `workspace-write` / `danger-full-access` / `auto` / `custom`）。`approval/policy` 的 `ask`/`never` 只是预设内部的旋钮，状态栏不显示它。
  - preset 取 `agentPresets.composedPreset(agent.ctx)`；不 fold `agent-preset/selected`（新会话经 `mount` 组合时不一定写该事件）。
  - effort 取 `agent.model.current().reasoningEffort` 原值，不异步解析显示名。
  - git 分支在打开会话时读工作区上层的 `.git/HEAD`（支持 `.git` 目录与 `gitdir:` 文件）并缓存，渲染路径不做 IO。
- 模型访问与认证由 DSH 提供（API key 或 DeepSeek 账号 provider）；TUI 不实现登录、不读取密钥、不做模型路由。
- DSH 的 `display` 字段是 `{ en, [locale]: string }` 映射；TUI 自己的文案也走消息目录。首版只有 `en`，但所有字符串从一开始就进目录，不硬编码。

---

## 三、适配架构

### 3.1 接入拓扑：profile 与会话

DSH 的 profile 是**应用组合**，不是账号或数据分区：`dsh --profile <name>` 用该 profile 的 bundle 栈启动一个独立进程；每个进程有自己的 Cordis 根、Agent 运行时和前端（终端或 HTTP）。默认数据根仍在 `$DSH_HOME`。下文以 `dsh-jing-tui` 作为暂定 profile 名。

```text
$DSH_HOME/
├── sessions/              # session-persistence-jsonl 默认 root
├── storages/              # 投影缓存 / KV
├── .credentials.yaml      # 全局凭据
└── profiles/
    ├── web/               # dsh --profile web（HTTP，默认 3080）
    └── dsh-jing-tui/      # dsh --profile dsh-jing-tui（终端）
```

#### 推荐：独立 profile

dsh-jing-tui 以 bundle 交付；profile 只负责两件事：列出 `@deepseek-ai/dsh-base` 与 TUI bundle，以及用 `cordis.patch.yml` 覆盖模型 / 工作区等配置。启动方式是 `dsh --profile dsh-jing-tui`；TUI 插件在自己的 `apply(ctx)` 里创建 / 恢复根 agent 并持有 `AgentHandle`，不另起宿主进程。每个 profile 有自己的 `package.json`、lock、`node_modules` 与 patch，安装 TUI bundle 不会改动 web profile 的依赖。

```sh
dsh plugin --profile dsh-jing-tui add <tui-package>
dsh --profile dsh-jing-tui
```

这与参考项目“起另一个 profile”是同一种模型；区别只是我们首版不提供独立 bin / 宿主入口。

#### 与 DSH Web 同时运行

可以，前提是**两个 profile、两个进程**：

| 维度 | 行为 |
|---|---|
| 运行时 | 各自独立的 Cordis 根；`session/event`、`agent/*` 是进程内事件，不跨进程 |
| 会话存储 | 默认共享 `$DSH_HOME/sessions`；同一 cwd 下，web 与 TUI 能看到彼此写下的会话（刷新 / 重开后） |
| 同一会话 | 单写者：一个进程持有写句柄时（包括空闲但 agent 未释放），另一个不能 `resume`，只能读 / 列举 |
| 凭据 / 设置 | 默认共享 `$DSH_HOME/.credentials.yaml` 与 settings；profile 级 patch 各自独立 |
| 端口 / 终端 | web 占 3080，TUI 占终端；不冲突 |
| 实时性 | 不共享内存事件；web 不会实时看到 TUI 的流式输出，只有落盘后重新加载；TUI 释放会话前 web 也无法接管 |

所以“同时存在”= 两个前端共享存储，不是共享同一次 live 会话。两边同时驱动同一会话会撞单写者租约；要双端看同一轮实时输出，得另做远程 client / 多前端 broker。

#### 同一 profile

技术上可以把 web bundle 与 TUI bundle 放进同一个 profile，让一棵 Cordis 树同时挂 HTTP 服务和终端前端；但不建议，也不在 v0.1.0-dev.0 范围：

- 两个 app 会读到同一份 argv，`--port` / `--resume` 等参数语义冲突；启动器没有“选一个 app”的机制；
- 终端所有权与 HTTP 生命周期互相牵制，TUI 的退出流程通常意味着整个进程结束；
- web 的浏览器会话由 client 请求动态创建，TUI 没有“附着到某个浏览器会话”的协议；TUI 会自己创建一个 agent，得到的是另一个会话；
- 若要同一 live 会话双端可见，需要把 TUI 做成 web Host 的远程 client，或自定义多前端 broker，这与“bundle-only、不自带宿主入口”的 v0.1.0-dev.0 设计冲突。

结论：v0.1.0-dev.0 用独立 `dsh-jing-tui` profile；与 web 并存靠共享 `$DSH_HOME`，不靠同一棵 Cordis 树。若确实把两个 bundle 放进同一 profile，也只适合一次只跑一个前端；想同时跑，仍应拆成两个 profile。

#### 会话管理边界

- TUI 的 `/new` 走 `ctx.agents.create`，`/resume` 走 `ctx.agents.resume`；列表用 `sessionQuery.listSessions` 读 header 与标题，按 cwd 过滤。
- 会话日志默认在 `$DSH_HOME/sessions`；profile 若覆盖 `session-persistence-jsonl.root`，web 与 TUI 就不再共享会话。
- 若要完全隔离（独立凭据 / 会话），给 TUI 进程设置不同的 `DSH_HOME`；代价是两边不再共享会话。
- 写所有权跨进程：web 正在驱动某会话时，TUI `resume` 会失败；反之亦然。读取 / 列举不受影响。
- 这里说的“空闲但 agent 未释放”指 `agent/status === 'idle'`（当前没有驱动中的轮次），但 TUI 仍持有 `AgentHandle`、Session 仍在 `ctx.sessions`、持久化写句柄未关闭；只有 `AgentHandle.dispose()`、`/new`、`/resume` 切换或进程退出才释放。
- 空会话在第一次 append / flush 前可能不落盘、不出现在列表；这是 DSH 的延迟物化语义。

### 3.2 分层

```text
┌──────────────────────────────────────────────────────┐
│ DSH / Cordis                                         │
│ agents · sessions · approval · userQuestions ·       │
│ commands · sessionQuery · tokenMeter · tools         │
└──────────────────────┬───────────────────────────────┘
                       │ 事件 / 查询 / 命令
┌──────────────────────▼───────────────────────────────┐
│ src/dsh/  适配层（唯一允许 import DSH 类型的区域）    │
│ runtime · session-adapter · transcript-fold ·         │
│ stream-draft · tool-cards · approval-bridge ·         │
│ question-bridge · session-commands · status           │
└──────────────────────┬───────────────────────────────┘
                       │ UiEvent / UiState（DSH 无关）
┌──────────────────────▼───────────────────────────────┐
│ src/ui/  pi-tui 视图层                                │
│ App · Transcript · Cards · Modal · Editor · Status    │
└──────────────────────┬───────────────────────────────┘
                       │ render(width) / 输入
┌──────────────────────▼───────────────────────────────┐
│ TerminalHost：备用屏、resize、IME、光标、退出恢复     │
└──────────────────────────────────────────────────────┘
```

约束：

- `src/dsh/**` 之外不出现 `SessionEvent`、`Agent`、`ApprovalOutcome` 等 DSH 类型。
- 适配层内部的事件折叠是纯函数：`(UiState, SessionEvent) => UiState`；跨过适配层后只发 `UiEvent`，方便 fixture 测试。
- UI 不直接在事件回调里渲染；事件只改 store 并调度下一帧。

### 3.3 模块职责

| 模块 | 职责 |
|---|---|
| `plugin.ts` | Cordis 入口：`inject: ['agents']`，软探测其余服务，挂载终端与 UI，注册 disposer |
| `dsh/runtime.ts` | 解析根 agent、读取 profile/模型、持有 `AgentHandle` 与可选服务 |
| `dsh/session-adapter.ts` | 一个 agent 一个适配器：快照、订阅、缝合、submit、cancel、dispose |
| `dsh/transcript-fold.ts` | `SessionEvent` → transcript 条目；处理 turn/step、消息、工具、notice |
| `dsh/stream-draft.ts` | `assistant-stream` 帧 → 草稿；按 attempt/revision 丢弃过期帧 |
| `dsh/tool-cards.ts` | `tool/call` / `tool/result` → 卡片模型；调用 `presentCall` / `presentResult` |
| `dsh/approval-bridge.ts` | `approval/request` answerer：FIFO、abort、teardown、`callId` 关联 |
| `dsh/question-bridge.ts` | `user-questions/request` answerer：选项、多选、自由文本、abort |
| `dsh/session-commands.ts` | `/new`、`/resume`、`/compact`、`/help`、`/quit` 的分发 |
| `dsh/status.ts` | 模型、上下文占用、turn/step、耗时、错误 |
| `ui/**` | pi-tui 组件、布局、编辑器、模态、卡片渲染 |
| `i18n/en.ts` | 首版英文消息目录；键与组件分离 |

### 3.4 核心契约

```ts
// 适配层对外：UI 只看到这些（示意）
interface SessionAdapter {
  readonly sessionId: string
  snapshot(): Promise<readonly UiEvent[]>
  subscribe(listener: (event: UiEvent) => void): () => void
  followup(text: string): void
  steer(text: string): void
  cancel(options?: { keepInbox?: boolean }): void
  dispose(): Promise<void>
}

type UiEvent =
  | { kind: 'message'; role: 'user' | 'assistant'; text: string; interrupted?: boolean }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; phase: 'call' | 'result'; callId: string; name: string; view?: ToolCardView }
  | { kind: 'turn'; phase: 'start' | 'end'; turn: number; reason?: string }
  | { kind: 'status'; state: 'idle' | 'running' | 'disposed' }
  | { kind: 'notice'; level: 'info' | 'warn' | 'error'; text: string }
```

适配器内部仍用 `SessionEvent`，但向上只发 `UiEvent`；审批/提问的请求与回答属于适配层，UI 只拿到“待回答的模态模型”。

---

## 四、生命周期与数据流

### 4.1 启动与接入

profile 拓扑见 3.1；这里只讲单个进程内的启动顺序。

1. Cordis 挂载插件，确认 `agents` 可用；`ctx.get('approval')` 等可选服务做软探测。
2. 确定根 agent：
   - profile overlay 已创建：`ctx.agents.get(id)` 借用，不持有 dispose；
   - 否则 `ctx.agents.create({ sessionId, meta: { cwd }, agentOptions })`；
   - 恢复路径用 `ctx.agents.resume({ resumeSessionId, agentOptions })`。
3. 模型路由只从 DSH 读：`ctx.agentDefaultModel.currentSelection()` 或会话记录的 `request/header`；没有就交给 agent 的默认值，不写死 provider/model。
4. 先完成宿主校验，再进备用屏；失败走可诊断错误，而不是空白界面。
5. 初始快照完成后再显示主界面，避免“先空屏再补历史”的闪烁。

### 4.2 回放与实时缝合

这是最容易丢事件的一步。推荐顺序：

```text
1. subscribe(session/event) 并写入 buffer
2. snapshot = await sessionQuery.readSession(id)
3. 折叠 snapshot.events，记录 lastSeq
4. 依次折叠 buffer 中 seq > lastSeq 的事件
5. 切到实时模式，后续事件直接折叠
```

要点：

- 订阅必须先于快照；否则快照与订阅之间的提交会丢。
- 用 `seq` 去重，而不是用事件对象身份。
- 折叠函数必须幂等：同一 `seq` 重复到达只应用一次。
- 如果 `sessionQuery` 不可用，v0.1.0-dev.0 的 transcript 降级为“仅实时 + 诊断”，`/resume` 也提示不可用；不直接读 JSONL，不把文件解析当成后备。
- 订阅回调里只入队；渲染调度器合并到下一帧，空闲时不重绘。

### 4.3 输入

```ts
const message = createUserMessage({
  content: [{ type: 'text', text }],
  source: { kind: 'user' },
})
agent.followup(message) // 新轮
// 运行中插话：agent.steer(message)
// 中断：agent.cancel({ kind: 'user' }, { keepInbox: true })
```

- `followup` 是普通用户轮；`steer` 进入下个步骤边界；`inject` 不唤醒，v0.1.0-dev.0 不用。
- 排队输入的状态来自 `agent.inbox` 与 `agent/inbox/inserted`、`agent/inbox/claimed`、`agent/inbox/discarded` 事件，不要自己维护第二份队列。
- `Ctrl+C` 的中断语义要明确：`keepInbox: true` 保留已排队输入，`false` 丢弃；用户中断通常保留。
- `followup` 是同步投递；抛错要回滚 UI 的“已发送”状态。

### 4.4 流式回答

- 收到 `start`：为 `attemptId` 建草稿，记录 `revision`。
- 收到 `chunk`：只接受当前 `attemptId/revision` 且 `index` 连续的帧；追加文本或 thinking，调度一帧。
- 收到 `end`：
  - `committed`：等待/确认对应的 `assistant/message`（或 `assistant/attempt`）已折叠，然后移除草稿；
  - `abandoned`：直接丢弃草稿，不生成 assistant 消息。
- 收到持久 `assistant/message`：按 `seq` 折叠；如果草稿还在，用持久消息替换，不重复追加。
- 收到 `assistant/attempt`：显示失败/重试/取消提示，不伪造可见回答。
- 渲染合并：chunk 到达频率远高于终端刷新；用“脏标记 + 下一帧”而不是每 chunk 全量重排。

### 4.5 工具卡

- `tool/call`：解析 `arguments`（失败则保留原始字符串），用 `ctx.tools.get(name, agent)?.presentCall(args)` 得到卡片意图；无 presenter 时 generic。
- `tool/result`：用同一工具定义的 `presentResult(args, result)` 替换 pending 卡；`error` 常开展示错误原因，terminal 卡另带退出码；`meta` 用于 diff/terminal/read 等结构化展示。
- 状态由事件推导：调用已发未结算 = running；有 result 且 `isError` = failed；审批拒绝会以 `APPROVAL_REJECTED` 等错误结果出现；中断以 `ABORTED` 出现。
- 审批请求通过 `callId` 挂到对应卡片，不复制参数。
- 并行工具按 `callId` 分组，不按到达顺序假设串行。

### 4.6 审批

- 在自有 agent 的 context 上注册 `approval/request` answerer（或在根上注册后按 `req.agent` 过滤）；不是自己的请求调用 `next()` 委托，不能抢答。
- 每个请求 park 到 FIFO 队列；同一时刻只呈现一个模态，其余排队。
- 选项只有协议允许的动作：允许一次 / 拒绝；取消走 `cancelled`。
- `signal` 中止、插件卸载、会话切换时，把未决请求结算为 `cancelled`，不能留悬挂 Promise。
- 缺少 approval 服务时 fail-closed：显示“审批不可用”的诊断，不执行、不伪造 allow。
- 审批期间当前轮暂停，但 transcript 仍可滚动；输入框禁用或只接受取消。

### 4.7 提问

- 在自有 agent 的 context 上注册 `user-questions/request` answerer（或在根上按 `request.agent` 过滤）；按请求原样渲染问题、选项、多选与自由文本。
- 单选：`custom` 覆盖 `selected`；多选：`custom` 补充 `selected`；每题必须回答一次。
- `intent.kind === 'approval'` 只改变呈现，答案编码不变；不要把它接到 approval seam。
- 取消/卸载用 `signal` 中止，工具侧收到 `ASK_ABORTED`；计时提问返回 `pending` 时作为事件卡展示。

### 4.8 新建、恢复与命令

- `/new`：结算旧交互 → 释放旧 `AgentHandle`（仅自有）→ `create` 新 agent → 清空 store → 重新订阅。
- `/resume`：`ctx.sessionQuery.listSessions()` 列出会话，`readTitleSnapshots()` 取标题；选中后 `ctx.agents.resume({ resumeSessionId })`，回放历史后再接实时。
- 恢复失败要区分“不存在 / 格式不支持 / 已被其他进程写占用 / 存储不可用”；不能静默降级为全新会话。
- DSH 持久化有单写者所有权；不要绕过它去写同一个日志。
- `/compact` 等 DSH 命令走 `ctx.commands.execute`，结果按 notice 呈现；本地命令只处理 TUI 生命周期。

### 4.9 退出与卸载

顺序要固定，避免 UI 已销毁但 DSH 还在回调：

1. 停止接受新输入；
2. `cancel` 当前活动（按需保留 inbox）；
3. 结算未决 approval / question；
4. 取消订阅、停止渲染调度；
5. 仅对自有 `AgentHandle` 调 `dispose()`；
6. 恢复终端主屏、光标与鼠标状态。

`ctx.effect()` 的 disposer 里做 1–5；终端恢复放在同一异步 disposer 里按顺序 await，不要依赖多个并发 disposer 的先后。

### 4.10 终端所有权与日志

- fullscreen 期间 stdout/stderr 归 TUI；DSH logger、插件 console 输出、未捕获异常都不能直接写终端，否则会撕裂画面。
- 启动时把宿主日志接到文件或环形缓冲；需要用户看见的错误走 inline notice 卡，而不是 `console.log`。
- `SIGWINCH` 触发重排；`SIGINT` / `SIGTERM` 先走中断/退出流程，再恢复主屏、光标与鼠标。
- 异常退出也要兜底恢复；恢复顺序与 4.9 一致。

---

## 五、关键决策与坑

| 问题 | 决策 |
|---|---|
| 用 `deriveMessages()` 当聊天记录 | 不用。transcript 读追加来源事件，压缩后的旧消息仍保留在人类视图 |
| 先读快照再订阅 | 反过来。先订阅并缓冲，再读快照，按 `seq` 缝合 |
| 每个 chunk 直接重绘 | 不。事件只改 store，渲染合并到下一帧；空闲不重绘 |
| 把 `agent/assistant-stream` 当持久消息 | 不。chunk 是瞬态，`assistant/message`/`assistant/attempt` 才是结算 |
| 审批加“总是允许” | 不加。原生 approval 只有 allow-once / reject；`always` 属于 user-questions 的 approval intent |
| 没有 approval 服务就直接执行 | 不。fail-closed，显示诊断；TUI 不能替工具放行 |
| 用 `agent/status` 表示“当前轮” | 不。`running` 可能跨多个排队轮次；轮次看 `turn/start/end` |
| TUI 自己写工具卡逻辑 | 不。工具通过 `presentCall` / `presentResult` 声明卡片，TUI 只做通用渲染器 |
| 自己解析 JSONL 做 `/resume` | 不。走 `sessionQuery` / `sessionPersistence`；单写者冲突要报错 |
| 自己实现 `/compact` | 不。走 `ctx.commands`；TUI 只实现本地生命周期命令 |
| 在根 ctx 上监听所有 agent 事件 | 需要过滤；v0.1.0-dev.0 只响应自有 agent，其余 `next()` 或忽略 |
| 事件回调里做 I/O | 不。回调只入队；持久化与渲染各自异步 |

---

## 六、测试策略

按 `AGENTS.md` 的硬性要求，适配层从第一天就要可测，且必须实际写测试。

### 6.1 分层测试

| 层 | 测试方式 |
|---|---|
| 投影纯函数 | `SessionEvent` fixture → UiState；覆盖 turn/step、工具、压缩、中断、失败 |
| 适配器 | fake `Agent` / fake `approval` / fake `userQuestions`；断言 submit、cancel、answer、dispose |
| 流式草稿 | 手工构造 `start/chunk/end` 帧；乱序、重复、过期 revision、abandoned |
| UI 渲染 | 注入 VirtualTerminal（参考 pi-tui 的 `Terminal` seam）；断言 80×24 / 120×40 ANSI |
| 审批/提问 | FIFO、并行请求、abort、teardown、重复回答、单选/多选/自由文本 |
| i18n | 所有可见字符串来自 `en` 目录；用测试 locale 验证组件无硬编码 |
| 生命周期 | 挂载 → 卸载；断言订阅解除、未决请求结算、终端恢复、无残留 patch |

### 6.2 测试数据

- 用真实会话日志（脱敏）做 fixture；不要每次调用真实模型。
- 事件 fixture 覆盖：空轮、纯文本、thinking、工具成功/失败/拒绝、并行工具、压缩替换、崩溃恢复的 `interrupted`。
- 时间与调度器可注入；测试不依赖真实时钟和真实终端。

### 6.3 验收映射

| 功能点 | 关键测试 |
|---|---|
| F1 启动 | 安装后进入主界面；宿主缺失时诊断；卸载恢复终端 |
| F2 对话流 | 回放 + 尾流；resize 重排；宽字符/emoji 对齐 |
| F3 工具卡 | 各类 present 视图 + generic 回退；失败常开 |
| F4 审批/提问 | 允许/拒绝/取消/自由文本；abort；fail-closed |
| F5 输入/命令 | followup/steer/cancel；本地命令与 `ctx.commands` 分流 |
| F6 会话 | `/new`、`/resume`；恢复后历史与上下文一致；单写者冲突 |
| F7 状态/中断 | turn/step 状态；tokenMeter；中断后继续 |

---

## 七、与第一版功能设计的差异

以下三处需要回写到 `docs/01-项目概述/功能设计_v0.1.0-dev.0.md`：

| 设计稿 | 实际协议 | 建议 |
|---|---|---|
| F4 模态示例含“总是允许” | 原生 approval 只有 allow-once / reject / cancelled / unavailable | 删除该按钮；若要 always，需另立策略，不要伪装成 approval |
| F4 “没有 approval 服务时降级为直接执行” | 审批不可用时调用方 fail-closed | 改为“显示不可用诊断，工具按 fail-closed 处理” |
| F4 “选项完全来自 DSH” | approval 是固定结果集；动态选项属于 user-questions | 拆成“审批模态”和“提问模态”两个渲染器 |

另外两点建议同步：

- 在 F2/F6 补一句：人类 transcript 读追加来源事件，模型历史是另一个投影。
- `/compact` 明确写“调用 DSH 命令”，避免后续在 TUI 内重写。

---

## 八、落地顺序

每个切片都必须带测试，未测试不算完成。

1. **契约与 fixture**：`UiEvent`、`SessionAdapter`、投影纯函数；用真实日志 fixture 做回放断言。
2. **只读 transcript**：回放 + 虚拟终端渲染；80×24 / 120×40。
3. **实时尾流**：订阅缝合、`assistant-stream` 草稿结算、状态栏。
4. **输入与中断**：followup / steer / cancel / inbox 展示。
5. **工具卡**：present 视图分发 + generic 回退 + 失败/中断。
6. **审批与提问**：FIFO、abort、teardown、fail-closed。
7. **会话与装载**：`/new`、`/resume`、`/compact`、bundle 安装/卸载、终端恢复。

---

## 九、待定

- 根 agent 的所有权：v0.1.0-dev.0 是“TUI 自建”还是“attach profile 已建”；两者都要定义清楚 dispose 边界。
- `/resume` 的跨进程占用：v0.1.0-dev.0 不额外做会话挂载账本，直接依赖 DSH 的单写者租约；冲突以可诊断错误呈现。
- 子代理事件：v0.1.0-dev.0 只显示单行事件卡，还是订阅子 agent 的 session；后者会扩大事件过滤范围。
- 压缩展示（已定）：`compaction/end` 成功推一条 notice，失败不造行、交给 `/compact` 的命令失败框；不做紫底摘要块，摘要正文不进 transcript。详见 `docs/01-项目概述/功能设计_v0.1.0-dev.3.md` 的 P3 与缺陷记录 BUG-006。
- `sessionQuery` 缺失时的降级：仅实时 + 诊断，还是允许兼容读取；不引入文件解析。
- 计时提问：`pending` 结果的 UI 语义与后续回答入口。

---

## 十、参考

以下 DSH 路径相对于 `$DSH_INSTALL_DIR`（本机为 `@deepseek-ai/dsh` 0.2.2-rc.5）：

- 架构：`docs/architecture.zh.md`
- 核心 Agent / Session：`docs/subsystems/core.zh.md`、`docs/subsystems/session.zh.md`
- 持久化：`docs/subsystems/persistence.zh.md`
- 审批：`docs/subsystems/approval.zh.md`
- 提问：`docs/subsystems/user-questions.zh.md`
- 命令：`docs/subsystems/commands.zh.md`
- 工具卡：`docs/subsystems/tools.zh.md`
- Token 计量：`docs/subsystems/token-meter.zh.md`
- Cordis 教程：`docs/cordis-tutorial/02-lifecycle-and-effects.zh.md`、`03-services.zh.md`、`04-events.zh.md`、`07-into-the-harness.zh.md`

组合与参考实现：

- 组合：`@deepseek-ai/dsh-base/cordis.patch.yml`（`agent-loop.config.agents: []`）。
- 参考实现（仅借鉴结构，不作依赖）：`~/workspace/dsh-TUI/src/dsh-adapter/`，已安装包版本 `@deepseek-harness-tui/dsh-tui@0.20.2`。
- pi-tui 调研：`docs/02-技术验证/Pi TUI 设计理念调研.md`、`docs/03-设计决策/Pi TUI 布局分区设计.md`。
