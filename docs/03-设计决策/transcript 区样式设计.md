# transcript 区样式设计

> 日期：2026-12-10 | 状态：已实现（2026-12-10；2026-12-15 同步 dev.7 交互）
>
> 基线：`dsh-jing-tui` v0.1.0-dev.1 当前工作树。现行样式口径见 `docs/03-设计决策/视觉样式规范.md`；本文保留为 2026-12-10 的 transcript 设计记录。
>
> 关联：`docs/01-项目概述/项目原型.md`（目标原型）、`docs/03-设计决策/TUI 组件命名规范.md`、`docs/03-设计决策/会话树命令设计.md`、`docs/02-技术验证/TUI 渲染陷阱与回归清单.md`。
>
> 范围：transcript 区（消息流）的视觉与交互。dock、modal、审批/提问、DSH 协议与工具结果内容不在本文范围。

---

## 一、结论

本次把 transcript 从「工具卡靠整宽底色表达状态」改为「无底色、靠前缀与文字色表达状态」，并新增按轮收起的步骤显示模式、轮分隔线和回到底部的浮层。

| 区域 | 现状 | 新样式 |
|---|---|---|
| 工具卡 | running 灰底 / ok 绿底 / failed 红底，上下各一行同色留白 | **取消全部状态底色**；行首进度圈 + 灰/绿/红状态文字 |
| 思考块 | 折叠为斜体 `Thinking...`，无状态前缀 | 行首进度圈；结束后改为静态点；展开时保留标题行 |
| 步骤显示 | 工具卡/思考块始终逐条显示 | 三档：`after turn`（默认，轮结束收起）/ `always fold`（进行中只留一行）/ `always show` |
| 轮边界 | 空行分隔 | 整宽 `──── turn N ────` 分隔线，中间显示轮号 |
| 跳转最新 | 无 | 不在底部时，transcript 左下角显示整条 `YOU` 样式徽标 `↓ Jump to latest · Ctrl+End`（dev.7 起键位提示也在徽标内） |
| 用户消息 | 蓝色整宽背景 | **改为 YOU 头行 + 左侧竖条**（2026-12-11 调整）；徽标蓝底白字，正文不再铺整宽底色 |
| 设置 | `thinking view` / `tools view` 两态 | 新增 `steps view` 三态，默认 `after turn` |
| 快捷键 | `ctrl+o` / `ctrl+t` | 新增 `ctrl+e`，切换最近一轮的步骤收起/展开 |

三条不变量：

1. **状态只由前缀和文字色表达，不再由底色表达**；用户消息不使用整宽底色，只有 `YOU` 徽标保留蓝色背景。
2. **步骤收起发生在 `turn/end`，不是进程退出、会话切换或 `/new`**；历史轮在恢复后按当前设置直接呈现。
3. **收起只影响工具卡与思考块的可见性**；助手正文、notice、轮尾和用户消息始终可见。

---

## 二、术语与数据模型

### 2.1 术语

| 术语 | 定义 |
|---|---|
| 轮（turn） | 一次 `turn/start` 到 `turn/end` 的完整回合，包含该轮的用户消息、助手正文、步骤、notice 与轮尾 |
| 步骤（step） | 一轮内的一个工具调用（`kind: 'tool'`）或一个思考块（assistant 条目中的 thinking 部分） |
| 步骤组（step group） | 一轮内全部步骤的集合；只影响可见性，不合并工具数据、不改事件顺序 |
| 进行中（running） | 工具 `running`，或思考正文仍在流式产出 |
| 已结束（settled） | 工具进入 `ok` / `failed` / `rejected` / `cancelled`，或助手条目已落定 |

助手正文不是步骤；notice、轮尾、用户消息也不是步骤。工具卡内部的 PTC 子调用属于父步骤，不单独计入步骤数。

### 2.2 数据模型

现有 `TranscriptState.entries` 只有 `user` / `assistant` / `tool` / `turn` / `notice`，没有轮号，也没有「轮开始」条目。新设计需要补两层信息：

- **轮号**：在 `turn/start` 折叠时递增一个 1-based 计数，并写到该轮的条目上（或单独维护 `turnIndex` 映射）。这是视图层数据，不写入 DSH 会话日志。
- **步骤归属**：`assistant` 条目在渲染时拆成「思考步骤」和「正文」两部分；`tool` 条目各自是一个步骤。步骤组按轮号聚合。

轮号从 1 开始，按本次 transcript 折叠到的 `turn/start` 顺序递增。完整历史恢复时即为会话真实轮次；如果从会话中途接入、折叠不到之前的 `turn/start`，首个可见轮从 1 开始（已知限制，见第十三节）。

### 2.3 新增设置

`GlobalSettings` 增加：

```ts
type StepsViewSetting = 'afterTurn' | 'fold' | 'expand'

interface GlobalSettings {
  stepsView: StepsViewSetting
  thinkingView: ToggleSetting
  toolsView: ToggleSetting
}
```

| 存储值 | 界面文案（en） | 中文语义 |
|---|---|---|
| `afterTurn` | `after turn` | 会话结束后收起（默认） |
| `fold` | `always fold` | 始终收起 |
| `expand` | `always show` | 始终显示工作 |

缺省或非法值回退到 `afterTurn`，不因手写坏值使整个 settings 对象失效。`ctrl+e` 的临时展开不写入这份设置。

---

## 三、工具卡

### 3.1 取消状态底色

- 删除 `toolPendingBg` / `toolSuccessBg` / `toolErrorBg` 三个主题背景 token，以及工具卡里的 `statusBand`、上下同色 padding 行、整宽刷底。
- 工具卡不再有背景带，也不再有折叠态的三行高度；折叠态就是一行文本。
- `userBg` 取 `accent` 色，不再铺整条用户消息，只作为 `YOU` 徽标背景；正文左侧竖条同用 `accent`，两者颜色一致。
- 因为工具卡不再刷底，PTC 子调用也不再需要「父卡背景带」来填 gutter；gutter 只保留 muted 的 `│ `。

### 3.2 前缀进度圈与状态文字

前缀固定为「1 个图标 + 1 个空格」，放在行首 1 空格 padding 之后。折叠态示例：

```text
 ⠋ Run tests · 0.4s · running
 ✓ Run tests · 1.3s · ok
 ✗ Run tests · 1.3s · failed
 ⊘ Run tests · 1.3s · cancelled
```

| 状态 | 前缀 | 前缀颜色 | 状态词颜色 | 状态词 |
|---|---|---|---|---|
| `running` | 动画帧 `⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏` | `muted`（灰） | `muted`（灰） | `running` |
| `ok` | `✓` | `success`（绿） | `success`（绿） | `ok` |
| `failed` | `✗` | `error`（红） | `error`（红） | `failed` |
| `rejected` | `✗` | `error`（红） | `error`（红） | `rejected` |
| `cancelled` | `⊘` | `muted`（灰） | `muted`（灰） | `cancelled` |

规则：

- 动画帧沿用 pi-tui `Loader` 的默认 10 帧，间隔 80 ms；只在存在 `running` 工具或流式思考时驱动重绘，空闲不产生动画刷新。
- 只给「前缀 + 状态词」上色；标题保持 bold，参数摘要与耗时保持 muted。不要整行染色，否则标题层级会消失。
- 状态词沿用现有 i18n key（`tool.running` / `tool.ok` / `tool.failed` / `tool.rejected` / `tool.cancelled`），不新增文案。
- `cancelled` 与 `rejected` 分开：取消是灰色 `⊘`，拒绝是红色 `✗`；拒绝仍属于失败语义，取消不算失败。

### 3.3 折叠与展开

**折叠态**：一行，` ⠋ 标题 · 参数摘要 · 耗时 · 状态`。没有正文、没有「还有 N 行」提示、没有上下留白。

**展开态**：标题行 + 正文，全部左对齐 1 格；不再有整宽带，因此也不需要在行内重置背景。正文规则保持现状：

- terminal 卡先给 `$ 命令`，再列标题未覆盖的参数；其他卡列参数；diff 卡跳过调用信息。
- 结果是 terminal 输出 / diff / read 行号 / search 匹配 / web 来源；错误正文用 `error`，diff `+/-` 用 `diffAdd` / `diffDel`，其余工具输出用 muted。
- 展开时标题完整换行，不再用 `…` 截断。
- `ctrl+o` 仍只控制工具正文的 fold/expand，与步骤是否收起相互独立。

**PTC 子调用**：只有展开的父卡显示子调用；子卡宽度 `width - 2`，每行前缀 `│ `（muted），子卡自己按状态显示进度圈与文字色；深度上限仍为 256。

**宽度降级**：内容宽度仍为 `width - 2`；`width < 8` 时只返回 fit 后的一行标题，不画前缀之外的结构，不越界。

---

## 四、思考块

### 4.1 结构

思考块从 assistant 条目中拆出，作为一个步骤渲染，固定两段：

```text
 ⠋ Thinking...                         ← 标题行（折叠态只有这一行）
   reasoning body ...                   ← 展开态才有，1 格 padding、斜体
```

- 标题行：行首 1 空格 + 状态前缀 + `Thinking...`。
- 展开态：标题行 + 斜体思考正文；正文不再重复标题，也不加背景。
- 思考块没有成功/失败语义，不使用 success/error 色；标题、前缀、正文统一用 `thinking` 色。

### 4.2 前缀

| 状态 | 前缀 | 颜色 |
|---|---|---|
| 思考仍在流式产出 | 动画帧（同工具卡，80 ms） | `thinking` |
| 思考已结束 | `•` | `thinking` |

- 动画只在流式思考期间运行；助手条目落定后停止。
- 判定规则：当前草稿的 thinking 非空且正文为空 → 流式；正文开始出现，或 assistant 条目已落定 → 已结束，换成静态点。
- 折叠文案沿用 `transcript.thinkingCollapsed`（`Thinking...`），不把快捷键提示塞进标题。
- `ctrl+t` 仍只控制思考正文的 fold/expand；步骤是否收起由 `steps view` / `ctrl+e` 决定。

---

## 五、步骤显示样式

### 5.1 三档模式

| 模式 | 进行中的一轮 | 轮结束后 |
|---|---|---|
| `afterTurn`（默认） | 工具卡/思考块逐条显示，和现在一样 | 该轮全部步骤收起为一行 `▸ Show steps` |
| `fold`（始终收起） | 只显示一行：当前进行中的工具卡/思考块 | 该轮步骤收起为一行 `▸ Show steps` |
| `expand`（始终显示工作） | 工具卡/思考块逐条显示 | 仍然逐条显示，不出现收起行 |

- 「会话结束」在本设计里一律指 **`turn/end`**，不是进程退出、会话切换或 `/new`。
- 历史轮在恢复/切换会话后按当前模式直接呈现：`afterTurn` / `fold` 下历史轮默认收起，`expand` 下全部显示。
- 没有步骤的轮不显示收起行；只有 thinking、没有工具调用的轮也算有步骤。

### 5.2 收起行

在 `afterTurn` / `fold` 模式下，每个已结束且含步骤的轮，在该轮**第一个用户输入的正下方**插入一行：

```text
 ▸ Show steps (3) · Ctrl+E        ← 最近一个已结束轮
 ▸ Show steps (2)                 ← 更早的轮：不显示 Ctrl+E
```

展开后同一位置变成：

```text
 ▾ Hide steps (3) · Ctrl+E
```

- `▸` / `▾` 与 `Show steps` / `Hide steps` 用 `accent`，步骤数 `(3)` 与 `Ctrl+E` 用 muted；整行左 1 格 padding，超宽用 `…` 截断。
- dev.7 起整行（含文案、计数与 `Ctrl+E` 提示）都是鼠标左键点击区域；点击任意已结束轮的收起行切换该轮步骤组，不写 `stepsView`。
- 步骤数只统计该轮的根步骤（工具调用 + 思考块），PTC 子调用不单独计数。
- 收起行是视图层 chrome，不进入 `TranscriptState.entries`，不写会话日志；恢复时按事件重新生成。
- 位置固定在该轮第一个用户输入之后、该轮后续可见内容之前，与用户消息同块渲染；收起行上方和下方各留一个空行，间距与正文块一致。同一轮有多条用户消息时只挂在第一条下面。步骤展开后，工具/思考块仍按原始事件顺序出现在收起行之后、助手正文之前。
- 只有最新一个已结束且含步骤的轮显示 `Ctrl+E` 提示；更早的收起行不显示快捷键提示（见 5.3 的取舍）。

### 5.3 Ctrl+E

- `ctrl+e` 切换**最近一个已结束且含步骤的轮**的步骤组：收起 → 展开，展开 → 收起。
- 不修改 `stepsView` 设置，不持久化；切换会话或 `/new` 后回到该设置的默认表现。
- 正在运行的轮不响应 `ctrl+e`；等它 `turn/end` 后再按。`expand` 模式下没有收起行，`ctrl+e` 为 no-op。
- **与编辑器键位的冲突**：pi-tui 默认把 `Ctrl+E` 绑定为编辑器 end-of-line。本设计只在**编辑器为空**时把 `Ctrl+E` 用于步骤切换；编辑器已有文本时仍把 `Ctrl+E` 交给编辑器，避免打断正常输入。若后续认为这个条件切换不可接受，再评估改用 `Alt+E` 并同步所有提示文案。
- **已知取舍**：键盘 `ctrl+e` 仍只服务最近一轮；dev.7 起可用鼠标点击任意已结束轮的收起行展开 / 收起，逐条思考 / 工具标题也可点击，但没有逐条键盘焦点等价，键盘路径仍是 `ctrl+o` / `ctrl+t` 与 `/tree`。避免给 transcript 引入光标与逐行焦点模型。
- `ctrl+o` / `ctrl+t` 的语义不变，仍分别控制工具正文与思考正文；它们不改变步骤组是否收起。

`/tree` 的 Enter 跳转也会使用同一套 per-turn 临时展开：目标步骤所在的轮若被收起，先展开该轮再滚动，不写入 `stepsView`。接口与边界见 `docs/03-设计决策/会话树命令设计.md`。

### 5.4 `fold` 模式的一行内容

`fold` 模式下，进行中的轮只显示一条「当前步骤」：

```text
 ⠋ Grep TODO in src · 0.3s · running
```

- 取**最新开始且仍在运行**的步骤；如果当前没有运行中的步骤，保留最近结束的那一步及其最终状态（工具为绿/红/灰，思考为静态点），直到下一步开始或轮结束。
- 并行工具不合并、不轮流播放，只显示最新开始的那一条；其余步骤等本轮结束、按 `ctrl+e` 展开后才能看到。
- 这一行强制只显示标题，即使 `tools view` / `thinking view` 是 `expand` 也不展开正文；展开步骤后才按这两个设置显示正文。
- 助手正文、notice 不受影响；它们仍按事件顺序出现。当前步骤行按事件位置出现，不做 pin 到视口底部的浮层。
- 轮结束时，这一行被替换为该轮的 `▸ Show steps` 行；没有步骤则什么都不留。

### 5.5 与 thinking/tools 设置的关系

| 场景 | 步骤可见性 | 正文可见性 |
|---|---|---|
| `afterTurn` 进行中 | 全部步骤可见 | 由 `thinking view` / `tools view` 决定 |
| `afterTurn` 已结束、未展开 | 全部步骤隐藏，只留收起行 | 不适用 |
| `afterTurn` 已结束、`ctrl+e` 展开 | 全部步骤可见 | 由 `thinking view` / `tools view` 决定 |
| `fold` 进行中 | 只留当前步骤 | 强制标题一行，忽略两个 view 设置 |
| `fold` 已结束、`ctrl+e` 展开 | 全部步骤可见 | 由两个 view 设置决定 |
| `expand` | 全部步骤始终可见 | 由两个 view 设置决定 |

`ctrl+o` / `ctrl+t` 仍然会立即持久化各自的设置；即使当前步骤被收起，用户之后再展开时也会看到新的 fold/expand 选择。

### 5.6 设置入口

- `/settings` 增加一行 `steps view`，位于 `thinking view` / `tools view` 之前（先决定步骤是否出现，再决定正文怎么出现）。
- 设置列表当前的两态横向切换改为：`←/→` 在三态之间循环 `after turn → always fold → always show → after turn`；`↑/↓` 仍选行，`Esc` 关闭。
- 提示区需要同时解释三档语义；不能继续复用只描述 `fold: ... · expand: ...` 的 `modal.settings.values` 文案。
- 默认值 `afterTurn`；已有用户文件缺这个 key 时按默认值处理，不需要迁移步骤。

### 5.7 轮结束时的视口行为

- 收起与轮尾摘要在同一帧发生（`turn/end`），不延迟、不用定时器。
- 视口正在跟随底部时，收起后仍停在底部（新内容高度变小，但 follow-end 继续生效）。
- 用户已向上滚动时，不强行拉回底部；尽量保持当前阅读位置（按顶部块锚定），并显示「跳转到最新」浮层。
- 正在流式输出的助手正文不参与收起；只有工具卡与思考块被隐藏。

### 5.8 鼠标点击与标签复制（dev.7）

- 仅消费无拖动的鼠标左键 `click`；`press` / `release` / `drag` / `wheel` 继续交给 pi-tui 的选区、自动滚动与滚轮逻辑，点击不抢焦点、不输入字符、不写 notice / 会话记录。
- 命中目标：
  - 步骤收起行整行 → 切换该已结束轮的步骤展开状态（共享 `revealedTurns`，不写 `steps view`）；
  - 思考块标题行 / 根工具卡标题行 → 切换该条正文的临时 override（不写 `thinking view` / `tools view`）；`fold` 进行中当前步骤强制标题一行，点击不绕过；步骤组收起时隐藏行不可点击；
  - `You` / `Assistant` 标签旁的 `[copy]` 按钮 → 复制该标签对应纯文本正文；按钮区域优先于同位置其它命中。
- 逐条 override 的优先级为单条点击 > 全局 `thinking view` / `tools view`；全局 `Ctrl+T` / `Ctrl+O`、`/settings` 修改对应设置时清空，切换会话 / `reset()` 清空；resize 只重排，不清状态。
- 复制按钮：`YOU` 标签行在时间之后显示 `[copy]`（窄屏时先截断时间保持按钮可见）；`Assistant` 标签行在标签后显示 `[copy]`，流式草稿同样显示，空正文不显示标签 / 按钮。按钮文案走 `transcript.copy`（默认 `copy`，方括号为装饰符号），沿用 `accent`，不新增主题 token。
- 悬停显示：普通终端中鼠标 `move` 进入对应用户 / Assistant 的整块文本区域（含 continuation）时显示该标签的 `[copy]`，在同一块内移动不闪烁；离开文本或移到 dock / modal 后保留 2 秒再隐藏，重新进入则取消隐藏。只重渲染受影响的标签块，命中区域随帧更新。`tmux` / `zellij` / `screen` 仅启用按钮拖动追踪、没有悬停 `move` 事件，`[copy]` 回退为常显以保证仍可点击复制。
- 复制载荷：只取源正文文本，不复制 ANSI、标签、时间、thinking、工具输出、notice 或 interrupted 标记；Assistant 连续正文（步骤收起导致共用同一标签）按出现顺序以空行连接；You 不复制图片二进制；空载荷保持剪贴板不变。控制字符按 `sanitizeCopyText` 清理并保留正常换行。
- 剪贴板写入通过可注入 `ClipboardTextWriter`（默认 OSC 52，与 pi-tui 选区复制共用 writer）；成功 / 失败用 `TuiAltScreen.flash` 显示 `Copied` / `Copy failed`，不写 session / defaults / 日志。

---

## 六、轮分隔线

### 6.1 样式

每一轮开始前插入一条整宽分隔线，中间显示 1-based 轮号：

```text
──────────────── turn 1 ────────────────
 YOU  20:26:01
▌ 用户消息（逐行左侧竖条）
```

```text
──────────────── turn 2 ────────────────
 YOU  20:26:01
▌ 用户消息（跨天时显示 2026/12/11 20:26:01）
```

- 线：`─` 重复到 transcript 宽度，颜色 `border`；标签 `turn N` 用 `muted`，小写 `turn`，数字前一个空格、后一个空格。
- 标签居中；左右线段尽量等长。极窄时优先保留 `turn N`，线段可以为 0。
- 轮号来自 `turn/start` 的顺序，不把每条 `user/message` 都当作新轮；同一轮内的多条用户消息共用轮号。
- 分隔线在轮的第一个可见条目之前；其上方保留一个通用空行，其下方紧接用户消息的 `YOU` 头行，不再靠着色 padding 留白。
- 分隔线是视图层 chrome，不进入 `TranscriptState.entries`、不写会话日志；恢复时按事件重建。
- 轮尾摘要仍是该轮最后一行；下一轮的空白 + 分隔线接在它后面。

### 6.2 用户消息

- **改为 `YOU` 头行 + 左侧竖条**（2026-12-11 确认，取代 2026-12-10 的整宽蓝底方案）。
- 头行：` YOU ` 使用 `accent` 背景、白色加粗字体，背景色与正文左侧竖条一致；后面跟本地时间：同一天为 `HH:MM:SS`，跨天为 `YYYY/MM/DD HH:MM:SS`，24 小时制。
- 正文：`paddingX=0`、`paddingY=0`，宽度为 `width - 2`；每条渲染行（含 Markdown 折行）前加 `accent` 色的 `▌` 和一个空格。正文用 `text`，不再传 `bgColor`。
- 插话/排队：沿用同一头行，`Interjection/Queued · pending · Ctrl+Z undo` 接在时间之后；不再单独渲染灰色 pending 条。
- 图片消息：头行照常显示；图片块沿用现有渲染，Kitty/iTerm2 图片行不强行加竖条。
- 用户消息块之间恢复通用空行分隔；轮分隔线与 `YOU` 头行之间不再额外留白。

### 6.3 组合示例

`afterTurn`，一轮进行中（步骤逐条显示）：

```text
──────────────── turn 3 ────────────────
▌ 跑一下测试
 ⠋ Run tests · 1.2s · running
 我先跑单元测试，再跑类型检查。
 ✓ Read package.json · 0.1s · ok
```

`afterTurn`，同一轮结束后（步骤收起，正文与轮尾保留）：

```text
──────────────── turn 3 ────────────────
▌ 跑一下测试

 ▸ Show steps (2) · Ctrl+E

 我先跑单元测试，再跑类型检查。
 Completed in 18s
```

`fold`，同一轮进行中（只留当前步骤；助手正文仍可见）：

```text
──────────────── turn 3 ────────────────
▌ 跑一下测试
 ⠋ Run tests · 1.2s · running
```

---

## 七、跳转到最新消息

### 7.1 形态

当 transcript 不在最新消息（primary `ScrollView` 的 `isFollowingEnd` 为 false）时，在 transcript 视口下方、编辑器上方显示一行：

```text
 ↓ Jump to latest · Ctrl+End
```

- 一行，高 1 行；它是 transcript 之外的独立布局行，左侧距视口 1 列。出现时 transcript 视口少 1 行，因此提示不会覆盖任何正文行。
- dev.7 起整条文案（箭头 `↓`、`Jump to latest`、分隔符 `·` 与 `Ctrl+End`）都由同一个 `theme.userLabel`（蓝底白字粗体）徽标包围，不再对键位提示使用 `muted`，也不再使用 `inverse`；颜色关闭时退化为普通文本。
- 宽度不超过 transcript 视口宽度；超宽时先对无样式文案做 `…` 截断再上色，保证截断后的 `…` 仍在标签背景内；优先保留 `Jump to latest` 部分，先裁掉 `Ctrl+End`。
- 使用 non-capturing 行：不抢焦点、不拦截键盘；它不是 transcript 内容的一部分，不进入 transcript 的行缓存，也不随着滚动帧在正文里漂移。
- 不采用 pi-tui 内置的 `scrollToEndIndicator` 作为最终实现：它固定居中，且只提供点击，不满足「下方左侧 + 自定义快捷键提示」；可以借鉴它的「仅在 follow-end 视图离开底部时出现」判据。

### 7.2 行为

- 出现条件只看 transcript 是否离开底部，与是否有新消息无关；用户向上滚动即出现，回到底部即消失。
- `Ctrl+End` 是 pi-tui 全屏的默认回底键（`tui.altScreen.bottom`），沿用，不新增按键；按下后回到底部、恢复 follow-end，浮层随之消失。
- 浮层本身不要求可点击；如果后续要实现点击，也只作为 `Ctrl+End` 的等价操作，不改变焦点模型。
- 新内容在用户离开底部期间到达时，不自动拉回底部；浮层保持显示，直到用户回底或按 `Ctrl+End`。
- 终端 resize、dock 高度变化、modal 打开/关闭后重新计算；提示是独立布局行，不写入 transcript。follow 状态翻转会改变视口高度，此时请求一次完整重绘，避免复用按旧高度测量出的 composer 布局。
- 颜色关闭时仍显示文字与箭头，只是没有 ANSI 颜色/背景。

---

## 八、颜色、主题与 i18n

### 8.1 主题

| token | 处理 |
|---|---|
| `userBg` | 保留；取 `accent` 色，仅用于 `YOU` 徽标背景 |
| `userLabel` | 新增；白色加粗前景 + `accent` 背景，用于 `YOU` 徽标 |
| `toolPendingBg` / `toolSuccessBg` / `toolErrorBg` | 删除；工具卡不再有状态底色 |
| `inverse` | dev.7 起不再用于跳转最新提示；保留 token 供显式调用方使用 |
| `overlayBg` | 已无调用方；保留为后续浮层的背景 token，不再用于跳转最新提示 |
| `muted` | running/cancelled 图标与状态词、参数、耗时、收起行的计数/快捷键、分隔线标签 |
| `success` | ok 图标与状态词 |
| `error` | failed/rejected 图标与状态词 |
| `thinking` | 思考标题、前缀、正文 |
| `border` | 轮分隔线 |
| `accent` | 收起/展开行等强调文案 |
| `customBg` | 仍无调用方，另行清理，不在本设计新增用途 |

### 8.2 i18n

新增 key（en 默认文案）：

| key | 值 |
|---|---|
| `transcript.turnDivider` | `turn {index}` |
| `transcript.stepsExpand` | `Show steps` |
| `transcript.stepsCollapse` | `Hide steps` |
| `transcript.stepsCount` | `({count})` |
| `transcript.jumpToLatest` | `Jump to latest` |
| `transcript.jumpToLatestKey` | `Ctrl+End` |
| `transcript.copy` | `copy` |
| `transcript.copy.copied` | `Copied` |
| `transcript.copy.failed` | `Copy failed` |
| `modal.settings.stepsView` | `steps view` |
| `modal.settings.stepsView.description` | 解释三档：after turn / always fold / always show |
| `modal.settings.afterTurn` | `after turn` |
| `modal.settings.alwaysFold` | `always fold` |
| `modal.settings.alwaysShow` | `always show` |
| `modal.settings.stepsValues` | 三档取值的解释行 |

- 中文目录后续按用户原文使用「展开步骤」「收起步骤」「跳转到最新消息」「turn xx」。
- 状态词沿用现有 `tool.*` key，不新增。
- 图标（`⠋`、`✓`、`✗`、`⊘`、`•`、`▸`、`▾`）不进 i18n；它们不是自然语言。
- 所有可见文案必须走 i18n，组件内不硬编码。

---

## 九、实现影响

| 文件 | 改动 |
|---|---|
| `src/dsh/defaults.ts` | 新增 `StepsViewSetting` 与 `stepsView`；默认 `afterTurn`；读取时校验/回退；`setSettings` 合并 |
| `src/ui/settings-modal.ts` | 增加 `steps view` 行；三态循环；三档说明；不再假设所有设置都是两态 |
| `src/ui/app.ts` | 应用 `stepsView`；`ctrl+e`；把滚动状态/视口信息接到浮层；设置变更后重绘 |
| `src/ui/transcript-view.ts` | 轮号与步骤组；三档可见性；收起行；轮分隔线；思考/工具步骤前缀；动画帧 bucket；缓存 key 纳入 stepsView / turn / frame |
| `src/ui/message-view.ts` | 思考块拆成标题行 + 正文；标题行前缀；用户消息改 YOU 头行 + 竖条；轮尾不变 |
| `src/ui/tool-card-view.ts` | 删除状态底色与 padding 行；前缀 + 状态色；折叠一行、展开无带；PTC gutter 去父背景 |
| `src/ui/theme.ts` | 删除三个工具背景 token；新增 `overlayBg`；状态色映射 |
| `src/ui/layout.ts` | 暴露 primary ScrollView / 视口位置；给「跳转最新」浮层提供锚点；不改变 transcript 布局高度 |
| 新文件（建议） | `src/ui/step-view.ts`（步骤组/收起行纯函数）、`src/ui/jump-to-latest.ts`（浮层组件与可见性判断） |
| `src/i18n/en.ts` | 第八节列出的 key |

实现上建议保持「纯渲染函数 + 可注入时钟」：`renderToolCard` / `renderThinkingStep` / `renderStepRow` / `renderTurnDivider` 接收固定宽度、主题、状态与帧序号，测试不需要真实终端。浮层只依赖 `isFollowingEnd` 与视口矩形，可用 fake scroll state 测。

---

## 十、测试计划

> 按 AGENTS.md：功能必须能在没有真实终端、真实模型与网络的情况下测试，并且实际写测试；本设计落地时至少覆盖以下用例。

### 10.1 工具卡与思考块

- 三种成功/失败/取消状态下不出现任何工具背景 SGR；`YOU` 徽标仍出现 `accent` 背景，用户正文不出现背景 SGR。
- running 前缀是动画帧，ok/failed/rejected/cancelled 前缀分别是 `✓` / `✗` / `✗` / `⊘`；状态词颜色正确。
- 80 / 120 列下标题、状态、PTC gutter 不越界；颜色关闭时无 ANSI。
- 折叠态只有一行；展开态有标题 + 正文，且没有上下同色 padding 行。
- 思考块：流式时显示动画帧，落定后显示 `•`；展开时有标题行与斜体正文，颜色为 `thinking`。

### 10.2 步骤模式

- `afterTurn`：进行中步骤逐条可见；`turn/end` 后在第一条用户输入下方出现 `▸ Show steps (N)`，正文与轮尾仍在下方。
- `fold`：进行中只有一条当前步骤；步骤切换时该行更新；轮结束后变为收起行。
- `expand`：进行中和结束后都逐条可见，无收起行。
- `ctrl+e`：只切换最近一个已结束且含步骤的轮；running 时 no-op；`expand` 时 no-op；不写 settings。
- `ctrl+o` / `ctrl+t` 在步骤展开后仍生效；在 `fold` 的 live 行不展开正文。
- 无步骤的轮不出现收起行；PTC 子调用不增加计数。

### 10.3 轮分隔线与用户消息

- 每个 `turn/start` 前出现一条 `turn N` 分隔线，编号连续；同一轮多条用户消息不重复编号。
- 恢复历史会话后编号仍正确；中途接入时首个可见轮从 1 开始（记录为已知限制）。
- 用户消息显示 `YOU` 头行（蓝底白字 + 本地时间），正文逐行带左侧 `accent` 竖条；跨天时头行显示完整日期。
- 80 / 120 列；极窄宽度只保留 `turn N`；颜色关闭时无 ANSI。

### 10.4 跳转最新浮层

- 在底部时不渲染；向上滚动后渲染；回底后消失。
- 浮层位置在 transcript 左下角，是独立布局行（占 1 行、不覆盖正文）；宽度受限不越界；resize 后重算。
- 整条提示（含 `Ctrl+End`）在同一个 `theme.userLabel` 背景内；超宽截断后的 `…` 仍有背景，颜色关闭无 ANSI。
- `Ctrl+End` 回底并恢复 follow-end；浮层随之消失。
- 浮层不抢焦点、不拦截输入；modal 打开时仍不破坏 modal 的键位。
- 屏幕不在最新时新消息到达不自动回底，浮层保持。

### 10.5 设置与性能

- `stepsView` 三态持久化、读取回退、缺省默认 `afterTurn`；`/settings` 循环顺序正确。
- 动画只在有 running 步骤时以约 80 ms 帧率重绘；空闲时不因 spinner 重绘。
- 只有变化的步骤块/尾部被重渲染，复用缓存；不得因 spinner 导致整段 transcript 每帧重建。
- 既有 `npm test` 与 `npm run typecheck` 全绿；80×24 / 120×40 人工过一眼。

---

## 十一、边界与非目标

- 不改 DSH 协议，不新增后端能力；轮号、步骤组、收起行都是视图层数据。
- 不改变工具结果的内容与 presenters；只改状态呈现和卡片外壳。
- 不改变 dock、modal、审批/提问、状态栏的两行布局。
- 不做整轮折叠（轮尾摘要仍是只读一行）；收起的是步骤组，不是整轮。
- 不做 transcript 的逐行键盘焦点模型；`ctrl+e` 仍只服务最近一轮，鼠标点击可切换任意已结束轮与逐条标题（见 5.3、5.8）。
- 不新增依赖；动画复用 pi-tui `Loader` 的帧与间隔约定。
- 不新增可配置的用户消息主题；`YOU` 徽标固定使用 `accent` 背景 + 白色加粗字，与左侧竖条同色。

---

## 十二、验收场景

1. **长任务**：连续跑 3 轮，每轮多个工具与思考；默认 `afterTurn` 下，进行中逐条可见，轮结束变成 `Show steps`，按 `ctrl+e` 能展开最近一轮。
2. **始终收起**：`fold` 下进行中只有一条当前步骤行；步骤完成/切换时该行更新；轮结束变成 `Show steps`。
3. **始终显示**：`expand` 下历史轮与当前轮的步骤都逐条显示；`ctrl+e` 无效。
4. **状态色**：running 灰、ok 绿、failed/rejected 红、cancelled 灰；工具卡无绿色/灰色/红色底；思考块无成功/失败色。
5. **轮边界**：每条 `turn/start` 前有 `turn N` 分隔线；用户消息显示 `YOU` 头行与逐行竖条；轮尾在分隔线之前。
6. **跳转最新**：上滚后左下角出现浮层；`Ctrl+End` 回底后消失；新消息不强行拉回。
7. **恢复**：`/resume` 一个 9.5 MB 会话，历史轮按当前 `stepsView` 呈现，轮号连续，滚动不因收起/展开跳位。
8. **回归**：`npm test`、`npm run typecheck` 通过；80/120 列、颜色关闭、无 ANSI 泄漏。

---

## 十三、已知取舍与后续

1. **历史轮缺少逐条键盘路径**：`ctrl+e` 只切最近一轮；更早轮次可用鼠标点击收起行，或把 `steps view` 切到 `always show`；单条思考 / 工具标题没有逐条键盘等价，仍可用全局 `ctrl+t` / `ctrl+o` 或 `/tree`。
2. **中途接入的轮号从 1 开始**：没有更早的 `turn/start` 可数；完整恢复不受影响。
3. **收起行的位置固定在用户输入下方**：工具/正文交错时，收起行跟在第一条用户输入之后，不改变正文的事件顺序；展开后步骤仍出现在收起行与助手正文之间。
4. **`fold` 模式不 pin 当前步骤行**：步骤行按事件位置出现，助手正文继续输出时可能把它推离视口；如果实际使用中觉得看不见进度，再评估是否改成视口底部的非捕获浮层。
5. **跳转提示复用用户徽标**：dev.7 起跳转最新整条提示使用与 `YOU` 徽标相同的 `theme.userLabel` 背景，不再使用 `inverse`；`overlayBg` 不参与提示样式。

---

## 十四、参考

- `docs/01-项目概述/项目原型.md`：本轮目标原型与状态标记。
- `docs/03-设计决策/视觉样式规范.md`：现行视觉样式规范（本文与它冲突处以它与当前代码为准）。
- `docs/03-设计决策/TUI 组件命名规范.md`：`StepGroup` / `TurnDivider` / `JumpToLatestOverlay` 的命名词条。
- `docs/03-设计决策/会话树命令设计.md`：`/tree` 如何用同一套 per-turn 临时展开跳转到步骤。
- `docs/02-技术验证/TUI 渲染陷阱与回归清单.md`：无背景带后仍需遵守的清洗、折行与缓存不变式。
- `node_modules/@earendil-works/pi-tui/dist/components/loader.js`：10 帧、80 ms 的默认 spinner。
- `node_modules/@earendil-works/pi-tui/dist/components/scroll-view.d.ts`：`isFollowingEnd` / `scrollToEnd()`。
- `src/ui/transcript-view.ts`、`src/ui/tool-card-view.ts`、`src/ui/message-view.ts`、`src/ui/settings-modal.ts`、`src/ui/layout.ts`、`src/dsh/defaults.ts`。
