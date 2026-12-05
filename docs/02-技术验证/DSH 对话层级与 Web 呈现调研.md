# DSH 对话层级与 Web 呈现调研

> 日期：2026-12-06 | 状态：已验证

---

## 一、概述

本文回答两个问题：DSH 一次 turn 的数据到底分几层，以及 Web GUI 把这些层渲染成几级容器。调查对象为本机安装的 `@deepseek-ai/dsh` **0.2.2-rc.5**，证据来自已安装包的 TypeScript 源码，以及一条真实会话日志（`~/workspace/dsh-lite-tui`，session `d61f3716-1715-4146-bf79-4d8db208f6bf`）。未实测浏览器 DOM。

三条结论：

1. 会话日志是**扁平 append-only 事件流**，`turn`/`step` 只是事件字段和成对括号，不是 JSON 嵌套。语义上固定 **5 层**：`session → turn → step → assistant/message → content block`；工具调用是 step 下的分支。
2. Web 视觉上最多 **4 级容器**：`整轮折叠行 → 过程组 → 节点行 → 展开正文`。只有后三级是真父子；过程组是渲染层自造的聚合，协议里没有 group 实体。
3. 常见的“短阶段总结”**不是结构层**。它通常是 assistant 自己输出的文本块（例如 `⏵ 把公开面写进文档并准备提交`），与过程组头同级，不包含过程组。

---

## 二、一次 turn 的真实结构（证据）

以截图对应的会话为例。截图页脚“已完成，用时 35 秒”，对应 turn 9：

```text
turn/start   seq 881  2026-11-27T03:57:41Z
turn/end     seq 937  2026-11-27T03:58:16Z   reason=completed
共 8 个 step、8 个 tool/call
```

step 1 的事件顺序（节选）：

```text
step/start        {turn: 9, step: 1}
assistant/message seq 886  content = [reasoning, text "⏵ 把公开面写进文档并准备提交", tool-call bash, tool-call read]
tool/call         seq 887  bash  {"command": "... git status ...", "description": "Check branch and changes"}
tool/result       seq 890  text: "* dev\n?? ..."
tool/call         seq 891  read  {"file_path": "docs/03-设计决策/DSH 适配层设计.md", ...}
tool/result       seq 892  text: "<path>..."
step/end          {turn: 9, step: 1}
```

同一轮里另外两条“加粗标题”同样是 assistant 文本块：

| 文本 | 位置 |
|---|---|
| `⏵ 把公开面写进文档并准备提交` | `assistant/message` seq 886（step 1） |
| `⏵ 提交并推送 dev` | `assistant/message` seq 914（step 5） |
| `⏵ 收尾确认提交与推送`（后接最终答复正文） | `assistant/message` seq 935（step 8） |

因此截图里的层级应读作：

```text
turn（已完成，用时 35 秒）
├─ 过程组 #1：已完成分析                 ← 只含 reasoning 的组头
│   └─（折叠的思考行）
├─ 回复文本：⏵ 把公开面…                 ← 组外，与过程组同级
├─ 过程组 #2：执行了命令，已读取文件，修改了文件
│   └─ 工具行：运行命令 · Check branch and changes
│       └─ 展开正文：命令 + 输出 + 复制
├─ 回复文本：⏵ 提交并推送 dev
└─ …
```

日志文件位于 `~/.dsh/sessions/--home-gnimux-workspace-dsh-lite-tui--/d61f3716-1715-4146-bf79-4d8db208f6bf/session.v4.jsonl.zstd`，用 `zstd -dc` 解压后按 `seq` 检索即可复现。

---

## 三、协议层：固定层级与基数

### 3.1 层级

| 层 | 边界事件 | 关键字段 | 基数 |
|---|---|---|---|
| Session | header + `session/end-seed` | `parentSession`、`delegationDepth`、`agentPreset` | 1 会话 1 条事件流 |
| Turn | `turn/start` … `turn/end` | `turn`、`reason` | 1 会话 : N turn |
| Step | `step/start` … `step/end` | `turn`、`step`；一次模型调用 + 它请求的工具 | 1 turn : N step（N 可为 0） |
| Attempt | `assistant/attempt`、`llm/retry` | 同一 step 内的失败/重试 | 1 step : N attempt |
| Assistant 消息 | `assistant/message` | `message.content[]`、`stream[]`、`usage` | 1 step : 0/1 条 |
| 内容块 | 无独立事件 | `ContentBlock` | 1 消息 : N block |
| 工具调用 | `tool/call` … `tool/result` | `callId` 配对 | 1 step : N call；1 call : 1 result |

`turn/end.reason` 的已知取值：`completed`、`aborted`、`blocked`、`error`、`max-tokens`、`interrupted`、`forked`，插件可合并扩展。

### 3.2 内容块

`AssistantMessage.content` 与 `ToolResultMessage.content` 都是 `ContentBlock[]`。核心 7 种：

| block | 语义 |
|---|---|
| `text` | 可见文本 |
| `reasoning` | 思维链 |
| `image` | 持久图片引用 |
| `file` | 文件引用（仅 user） |
| `tool-call` | `{id, name, arguments}`，`arguments` 是模型原始 JSON 字符串 |
| `tool-addition` | 激活历史 header 中的工具（developer） |
| `tool-removal` | 动态移除工具（developer） |

本机日志里 assistant 实际只出现 `reasoning`、`text`、`tool-call`；工具结果只出现 `text`、`image`。

### 3.3 流

协议层 `StreamChunk` 7 种：`block-start`、`text-delta`、`reasoning-delta`、`tool-call-delta`、`block-end`、`usage`、`finish`。持久层 `AssistantStreamRecord` 把 delta 压成 run，只保留 4 种记录：`text-chunks`、`reasoning-chunks`、`tool-call-chunks`、`chunk`。

### 3.4 层数

只算骨架，固定是 **5 层**：

```text
session → turn → step → assistant/message → content block
```

把 `tool-call.arguments` 的 JSON 解析算一层，再加工具结果的 content 列表，最多 **6～7 层**；这些都是固定深度，不递归。

---

## 四、Web 呈现层：容器层级

```text
ChatFlow
├─ 整轮折叠行（TurnProcessNodeView：“已完成，用时 35 秒”）
├─ 过程组（ChatGroupSeat：ProcessGroupHeader + 限高正文）
│   └─ 节点行（ChatNodeSeat）
│       ├─ 工具行（ToolCallTree → ToolRow，一行）
│       │   └─ 展开正文（TerminalBlock / ReadBlock / DiffBlock / Details / 图片画廊）
│       │       └─ PTC 子调用行（递归，缩进 22px + 竖线）
│       ├─ 思考行（ReasoningRow）
│       └─ 上下文注入 / 压缩 / 命令卡 / 重试行
├─ 回复文本（组外，Markdown）
└─ 轮尾（时长/用量/plan 卡/交付物）
```

### 4.1 整轮折叠行

`TurnProcessNodeView` 是合成节点，文案只有四种：`已完成`、`已完成，用时 N`、`已停止`、`处理失败`。它是整轮过程的总开关。

### 4.2 过程组

- 分组发生在**一个 turn 内**：把“连续的非回复节点”合成一组；遇到 assistant 回复、`process` 位置的节点（如重试）就切断。
- 一个 assistant 节点可以拆成两行：reasoning 加入过程组，回复文本留在组外。这正是截图里“文本行夹在两个组之间”的原因。
- 组头文案分两种状态：运行中显示实时类别 + 当前工具的一行详情（如“正在运行命令 · …”）；整轮结束后才换成按类别计数生成的总结。后者按 distinct `callId` 归类，按数量降序取**前 3 类**，不带次数；1 类直接显示，2 类用“并”连接（相同“已”前缀会去掉），3 类用逗号，超过 3 类加“等”。
- 类别映射：`read`、`read_image`、`grep/glob/*_inspect`、`write`、`edit/apply_patch`、`bash/pwsh/exec_command/write_stdin/terminal_*`、`run_code`、`web_search`、`web_fetch`、`subagent*`、`todo_write/create_goal/update_goal/get_goal`、`ask_user_question/request_user_input`、其余工具；组内全是 context 时另有 `context` 类别。
- 组正文有高度上限 `min(400px, 50vh)`，超出时组内自己滚动。
- 组头在 `compact/standard` 模式恒有；`detailed` 模式下运行中的轮次隐藏、历史保留；`verbose` 全隐藏。因此“层数”本身是阅读模式的函数。

### 4.3 工具行与正文

- 工具行：`[图标][标题][·][摘要]`，单行、超宽省略。
- 标题来自工具名映射（bash 为 `tool.title.bash` = “运行命令”）；摘要来自参数，bash 优先取 `description`，所以是 `运行命令 · Check branch and changes`。
- 状态：`preparing/running/ok/error/stopped`；运行中有扫光，失败摘要变红，停止用警告色。
- 展开正文按工具类型互斥：终端卡（命令 + 输出 + 退出码 + 复制）、读文件卡（默认 8 行）、搜索卡（8 行）、diff 卡（9 行）、详情卡、问答卡、图片画廊等。
- 每层工具行都可以再展开，子调用复用同一套 `ToolCall`，所以正文可以无限向下看。

---

## 五、可递归分支与上限

| 分支 | 挂载方式 | 实际上限 |
|---|---|---|
| PTC 子调用 | 同会话内 `tool/ptc-dispatch-start` / `tool/ptc-dispatch`，靠 `rootCallId/parentCallId/subCallId` 挂树 | 客户端投影有 `MAX_DEPTH = 256`，超出截断 `subCalls: []`；协议层没有显式深度字段 |
| subagent | 独立 session 文件，header 带 `parentSession`、`delegationDepth` | 服务默认 `maxDepth = 1`，即父→子最多 2 个会话层；本机 123 个会话实测最深为 1 |
| workflow | 父会话里平铺的 `tool-workflow/*` 记录 + 成员 `childId` | 单次运行默认最多 1000 个 agent；成员是独立子会话，不在父 turn 内联渲染 |
| goal | 同一会话里开新 turn，`user/message.source.kind = 'goal'` | 默认 256 轮，不是嵌套 |
| todo | `todo_write` 工具的平铺数组；另有输入框上方的收起面板 | 一层，没有“阶段”父子关系 |
| plan | Markdown 交付物，挂轮尾卡片 | 不进入 turn 树 |

需要强调：**subagent 的完整 turn/step 不会出现在父 turn 里**。父 turn 只留一行工具调用，子会话是另一份 ChatView。

---

## 六、对 TUI 的含义

1. 不要假设存在“阶段”实体。协议只有 turn/step；“短阶段总结”是模型自由输出的文本，可能缺失、可能很长，不能作为容器键。
2. Web 的“过程组”是渲染层发明，规则可以照搬：连续非回复节点成组，组头取工具类别前 3 名。若要实现，必须自己派生，不能从事件里读。
3. 真正可依赖的树只有 `turn → step → (message blocks | tool call/result)`；工具结果正文是唯一需要折叠/展开的长内容。
4. 子 agent、workflow、goal、todo 都不是 turn 内的子节点，分别对应独立会话、工具面板、新 turn、平铺数组。
5. 若 TUI 想复刻 Web 的观感，至少需要三层：整轮折叠、过程组、工具行 + 展开正文；更深的层级只来自 PTC 子调用。

---

## 结论

- **数据层**：固定 5 层（session/turn/step/message/content block），工具调用与结果作为 step 下的分支；解析参数后可算到 6～7 层，但不再加深。
- **Web 层**：最多 4 级容器（整轮 → 组 → 行 → 正文）；组与组并列，不互相嵌套；唯一可递归处是 PTC 子调用（客户端上限 256）。
- **跨会话**：subagent 默认只有 1 层委派；workflow 的成员也是独立会话；它们都不构成 turn 内的嵌套。
- 截图中的“1/2/3/4”不是四级父子：1 是 assistant 文本，2 是过程组头，二者同级；2 包含 3，3 展开是 4。

---

## 附：依据

- 事件定义：`dsh-session/src/types.ts:287-436`（turn/step/message/tool/header）；`dsh-session/src/types.ts:206-238`（`TurnEndReasonMap`）。
- 内容块与流：`dsh-llm/src/types.ts:69-157`（7 种 block）、`dsh-llm/src/types.ts:496-508`（`StreamChunk`）、`dsh-llm/src/assistant-stream.ts:20-44`（持久 stream 记录）。
- 分组与组头：`dsh-client-ui-chat/src/client/conversation-nodes/process-groups.ts:147-165`（回复切断组）；`.../process-activity.ts:9-23`（类别映射）、`:136-170`（计数与排序）；`.../chat/step-process.ts:11-27`（前 3 类拼标题）；`.../chat/ChatGroupSeat.tsx:93-130`（组头渲染）。
- 整轮折叠：`dsh-client-ui-chat/src/client/chat/TurnProcessNodeView.tsx:10-62`。
- 工具行：`dsh-client-ui-tool/src/client/tool/models/tool-call-model.ts:77-146`（标题映射）、`:245-253`（摘要键序）；`.../tool/components/ToolRow.tsx:217-229`（展开与状态）；`.../tool/ToolCallTree.tsx:84-101`（子调用递归）。
- 递归上限：`dsh-client-ui-chat/src/client/conversation-nodes/tool.ts:19`、`:231-238`（`MAX_DEPTH = 256`）。
- subagent 深度：`dsh-subagent/src/index.ts:192-200`（默认 `maxDepth = 1`）；`dsh-subagent/src/child-agent.ts:49-60`（超限抛错）。
- workflow 上限：`dsh-workflow-ptc/src/index.ts:109`（`maxTotalAgents` 默认 1000）。
- 真实会话：`~/.dsh/sessions/--home-gnimux-workspace-dsh-lite-tui--/d61f3716-1715-4146-bf79-4d8db208f6bf/session.v4.jsonl.zstd`（turn 9，seq 881-937）。
