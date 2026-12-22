# 附录 A：各组件推荐方案

[← 返回目录](README.md)

> 遵循 §4.2 的规律：**需要同时比较或勾选的选项**（Question、MultiSelect）把描述放在行内 ` — 描述`；**只解释当前焦点**的选择、动作、设置、错误（Choice、Provider、Model、Settings）把描述放在聚焦项 hint；时间、路径、数量等结构化短元数据留在行内弱色；重复描述直接删掉。
>
> 以下为纯文本版式示意，不显示颜色转义：
> - **选中行（`❯` 开头）**：整行所有内容统一 `accent + bold`，但状态点 `●` 保留绿/黄/红语义色；不铺背景、不反色。
> - **未选中行**：主词条 `text`（浅蓝 `#c0caf5`）；描述/时间/路径/标签/分隔符 `muted`；状态点按绿（完成）/黄（运行中·待定）/红（失败）；错误 `error`。
> - **hint 说明与键位**：全部 `muted`；颜色关闭时只靠 `❯`、符号和文字。
> - 错误统一用 `error` 红；警告使用 `warning` 黄（主题辅色）；警告/错误 notice 整段着色。
> - `[current]` / `(default)` 已确认；`·` 只作分隔符。

| 组件 | 描述位置 | 说明 |
|---|---|---|
| Choice（`/preset`、`/permission`、确认、向导单选、Provider 动作） | 聚焦项 hint | 标签常含 `id — name` 与 `[current]`/`(default)`，行内保持干净 |
| Question | 行内 ` — 描述` | 选项需要同时比较、单选/多选切换 |
| MultiSelect | 行内 ` — 描述` | 多项同时浏览；与标签重复的描述直接删除 |
| Provider 路由列表 | 聚焦项 hint（错误 `error` 色） | active 绿点；`[current]`/`(default)`/`[error]` 标签；删掉 `catalog`/`custom`/`active`；认证状态值按 Settings 两列右列对齐 |
| Model（模型步与 effort 步） | 聚焦项 hint | description / contextWindow 作为聚焦项说明展示 |
| Settings | 聚焦项 hint | 键值列对齐；不要用行内长说明破坏列宽 |
| Resume / Background / Session tree / 附件条 / 补全菜单 / 工具卡 | 无独立描述字段（元数据留行内弱色） | 选中整行 `accent + bold`；未选中按状态色/弱色 |

## A.1 Choice（`/preset`、`/permission`、确认与向导选择）

```text
────────────────────────────────────────────
 Permission preset

 > Search choices

 ❯ workspace-write — Workspace Write [current] (default)
   danger-full-access — Full access
   auto — Auto review

 Write inside the workspace
 ↑/↓ select · enter apply · shift+enter default · esc cancel
```

样式：选中行整行（含 `workspace-write — Workspace Write [current] (default)`）`accent + bold`；未选中行标签 `text`、`[current]`/`(default)` `muted`；聚焦项描述在 hint 里 `muted`，键位行 `muted`。

说明：标签已经用 ` — ` 连接 id 与展示名，描述放 hint，行内不出现第二个 ` — `；无描述的行维持单行原样。确认类 Choice 可以关闭搜索框。

## A.2 Question（单选/多选）

```text
────────────────────────────────────────────
 Question 1 / 1

 Color
 Pick a color
 One choice only.

 ❯ [x] Red — warm
   [ ] Blue — cool
   [ ] Green — fresh
   Type a custom answer…

 ↑/↓ select · enter next
```

样式：选中选项整行（`❯ [x] Red — warm`）`accent + bold`；未选中选项标签 `text`、`[ ]` 与描述 `muted`；未聚焦的自定义行 `muted`；问题正文 `text`，header/detail 与键位 `muted`。

说明：多个选项同时可见并需要比较，描述直接跟在标签后 ` — 描述`，未选中时弱色；选中整行时描述随整行变色。多选（`multiSelect: true`）共用同一行式，仅把键位换成 `space toggle · enter next`；`[x]/[ ]` 是勾选列，`❯` 只表示光标。

## A.3 MultiSelect（多选列表，如 Provider 模型多选）

```text
────────────────────────────────────────────
 Choose models
 > Search choices

 ❯ [x] DeepSeek Chat (deepseek-chat) — Chat completions
   [ ] DeepSeek Reasoner (deepseek-reasoner) — Reasoning model
   [ ] DeepSeek Vision (deepseek-vision) — Image input

 space toggle · enter confirm · esc cancel
```

样式：选中行整行（含 `❯`、`[x]`、标签、描述）`accent + bold`；未选中行标签 `text`、`[ ]` 与描述 `muted`；搜索行 `> ` 与占位符 `muted`、已输入文字 `text`；hint `muted`。

说明：与 Question 同理，描述参与多选判断，随行展示；描述若只是重复标签（例如 `{name} ({id}) — {name}`）直接删除，不要为填位置重复名称。

## A.4 Provider（路由列表与动作选择）

**路由列表：active 绿点 + 左列标签 + 右列状态值，错误在 hint 用 `error` 色**

```text
────────────────────────────────────────────
 Provider
 > Filter providers

 ❯ ● deepseek-account — DeepSeek [current] (default)  signed in
   ● openai — OpenAI                                  not configured
     gemini — Google Gemini                           needs key
   ● gateway — My Gateway [error]                     key: env

 ↑/↓ move · enter actions · esc close
```

样式：选中路由行整行 `accent + bold`；未选中行 active 绿点（`success`），未 active 的列留空；主身份 `text`；`[current]`、`(default)` 弱色，`[error]` 用 `error` 色；右列认证/凭据状态值（`signed in`、`not configured`、`needs key`、`key: env` 等）与 Settings 一样两列对齐，未选中时用 `text`；聚焦 route 的错误/描述在 hint 中显示，错误整行 `error` 色、普通说明 `muted`；键位 `muted`。

```text
 （聚焦到带错误的路由时，hint 首行整行 error 色）
 Authentication failed: invalid API key
 ↑/↓ move · enter actions · esc close
```

说明：删掉 `active`、`catalog`、`custom` 这类文字标签——可用 active 绿点表达启用状态，不可操作的分类信息不再占行；可更改的凭据/认证状态属于设置值，按 Settings 两列对齐。env 变量名等细节在聚焦 hint 中说明。宽度不足时优先保证右列值可读，左列先截断。

**Provider 动作（Choose… / Edit… / Sign in…）：描述在聚焦项 hint**

```text
────────────────────────────────────────────
 Provider: deepseek-account

 ❯ Choose model…
   Edit provider…
   Sign in…

 Pick this provider’s model and reasoning effort
 ↑/↓ action · enter select · esc back
```

样式：选中行整行 `accent + bold`；未选中动作标签 `text`；聚焦项描述在 hint 中 `muted`；键位 `muted`。

## A.5 Model（模型步与 effort 步）

```text
────────────────────────────────────────────
 Model and reasoning
 > Search provider or model

 ❯ deepseek/deepseek-r1 · R1 [current] (default)
   deepseek/deepseek-v3 · V3

 Reasoning model · 128k context
 type to search · ↑/↓ model · enter next · esc cancel
```

样式：选中模型行整行（含 `· R1 [current] (default)`）`accent + bold`；未选中行主身份 `text`、名称/标签 `muted`；聚焦项的描述与 contextWindow 在 hint 中 `muted`；搜索行 `> ` 与占位符 `muted`。

```text
────────────────────────────────────────────
 Reasoning effort · deepseek/deepseek-r1

 ❯ High [current] (default)
   Medium
   Low

 More reasoning effort, slower responses
 ↑/↓ select · enter apply · esc cancel
```

样式：选中行整行 `accent + bold`；未选中行标签 `text`、`(default)` `muted`；effort 描述在聚焦项 hint 中 `muted`。若某个 effort 没有描述，只显示键位行；不额外留空行。

说明：`description` 与 `contextWindow` 都是解释性/比较性信息，放 hint 与 Choice 家族一致；模型行不再因为长描述挤压标签。

## A.6 Settings（设置列表）

```text
────────────────────────────────────────────
 Settings
 > Search settings

 ❯ steps view          after turn
   thinking view       fold
   tools view          fold
   send while running  interject

 Work steps (thinking + tool cards) in a turn: after turn collapses them when the turn ends, always fold keeps one live step, always show keeps every step.
 fold: collapsed by default · expand: shown by default
 ←/→ change · ↑/↓ select · esc close
```

样式：选中行整行（标签与值）`accent + bold`；未选中行的标签与值均为 `text`，保持列对齐；说明、取值解释、键位全部 `muted`。

说明：Settings 是键值对齐表，行内描述会破坏列宽与单行结构，说明固定在 hint；键始终保留在最后，空间不足先裁说明再裁解释。

## A.7 其他条目（整行选中、标签与状态组合）

**Resume 列表**

```text
────────────────────────────────────────────
 Resume session

   Workspace  ~/workspace
   ❯   ● Fix login page [current] · 2h ago
       ● (untitled) · yesterday

 ↑/↓ select · enter resume · d/delete remove · ctrl+x clear · esc cancel
```

样式：选中会话行整行 `accent + bold`（状态点保留绿/黄/红/空语义色）；未选中行状态点按绿/黄/红/空，标题 `text`，`[current]`、时间、组路径 `muted`；工作区标题 `text`，路径 `muted`。

**Background workspace 树**

```text
────────────────────────────────────────────
 Background │ Workspace  Jobs  Subagents  Team
 > Search this view

 ❯ ▾ project [current] · 2 sessions          ~/workspace/project
   ● Fix login page [current] · 2h ago
   ● Write docs [archived] · yesterday
   ▸ other · 1 session                      ~/workspace/other

 ←/→ collapse/expand · ↑/↓ move · enter open · tab switch · esc close
```

样式：标签栏活动标签 `Workspace` 整段 `accent + bold`，非活动标签 `muted`；选中树行整行 `accent + bold`（状态点保留语义色）；未选中行标题 `text`，状态点按状态色，`[current]`、`[archived]`、`(unregistered)`、路径、会话计数、时间 `muted`；`★ ` 置顶标记位于主词条之前，未选中时正常色。

**Session tree（`/tree`）**

```text
────────────────────────────────────────────
 Session tree

 ❯ ▾ user       Fix login page
     thinking   Thinking…
     bash       Run tests
     notice     Turn failed: timeout
   assistant    I updated the login flow.

 ↑/↓ move · → expand · ← collapse · enter jump · esc close
```

样式：选中行整行 `accent + bold`；未选中 user/assistant 内容 `text`，label 列、缩进、折叠标记 `muted`；thinking/tool/notice 行整行 `muted`；`Thinking…` 使用统一 `…`。

**附件条（聚焦态）**

```text
 🖼 2 images · shift+tab to manage images
 ❯ 1 screenshot-login.png (182.4 KB)
   2 screenshot-error.png (91.0 KB)
 shift+tab/esc back · ↑/↓ select · backspace/delete remove
```

样式：选中行整行（`❯`、编号、文件名、大小）`accent + bold`；未选中行与顶部说明 `muted`；预览行由图片渲染器绘制，不参与文字选中样式。

**补全菜单（命令/文件）**

```text
 /mod
 ❯ /model     Choose the model and reasoning effort
   /preset    Choose or switch the agent preset
   /provider  Manage providers, credentials, and models
```

样式：选中行整行（`❯`、命令名、描述）`accent + bold`；未选中命令行 `text`、描述 `muted`；不铺底、不反色。

**工具卡（无背景状态对照）**

```text
 ⠋ Run tests · 0.4s · running · ctrl+o
 ✓ Run tests · 1.3s · ok · ctrl+o
 ✗ Run tests · 1.3s · failed · ctrl+o
 ⊘ Run tests · 1.3s · cancelled · ctrl+o
```

样式：标题 `bold` + `muted`；耗时、分隔符、参数与行尾 `ctrl+o` 提示 `muted`（`always fold` 下进行中当前展示的标题行不显示行尾提示）；前缀图标与状态词分别按灰/绿/红语义色；无整行背景、无状态底色；选中规则不作用于工具卡。
