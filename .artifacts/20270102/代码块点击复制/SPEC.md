# SPEC - 代码块点击复制

> Date: 2027-01-02 | Status: agreed

## 1. Goal

在 LLM 回复正文（assistant 正文及流式草稿）中，为 Markdown 围栏代码块（```` ```anything``` ````）提供与 Present 交付文件行一致的点击复制能力：围栏起始行显示可见复制提示，左键点击代码块任意位置即可复制代码内容。

## 2. Users and scenarios

- 在 TUI 中查看模型回复代码的用户：回复里出现一个或多个围栏代码块（带语言标识或无标识、含 diff 等）时，代码块起始围栏行显示复制提示，用户用鼠标左键点击该代码块任意一行即可把代码内容复制到系统剪贴板，并看到与现有 `[copy]` / 交付文件行一致的 `Copied` 或 `Copy failed` 瞬时反馈。
- 模型仍在流式输出时：已经渲染出的围栏代码块同样显示复制提示，点击复制的是点击时刻已经渲染出的代码快照。
- 维护者：功能目录中英文同步记录代码块点击复制的行为与鼠标命中规则，不改变现有 `[copy]`、交付文件行点击复制、拖选复制与折叠交互。

## 3. Scope

**References**:
- `docs/feature-catalog/03-transcript.md` §3.3、§3.6、§3.7、§3.9、§3.11 与 `docs/feature-catalog/zh-CN/03-transcript.md` 对应章节（助手正文 Markdown 渲染、现有复制与 Present 交付块点击规则）。
- `docs/feature-catalog/13-keyboard-and-mouse.md` 与 `docs/feature-catalog/zh-CN/13-keyboard-and-mouse.md`（transcript 鼠标命中与点击规则）。
- `src/core/transcript/copy.ts`、`src/ui/transcript-view.ts`、`src/ui/message-view.ts`、`src/app/tui-app.ts`、`src/i18n/en.ts`（现有标签复制、Present 行复制与剪贴板反馈路径）。

**Do**:
- 在 assistant 正文（已落定的 assistant 条目正文与流式 assistant 草稿）中，每个 Markdown 围栏代码块的起始围栏行显示可见的本地化复制提示；提示文案与样式复用/沿用现有 i18n 与本项目纯文本、无边框、弱色风格，具体文案（如 `[copy]` 或 `click to copy`）由设计阶段确定。
- 代码块整块可点击：左键无修饰点击代码块任意一行（起始围栏行、代码行、结束围栏行）任意列，复制该代码块的代码内容。
- 复制内容为围栏之间的原始代码文本：不包含起始/结束围栏行与语言标识，保留原始换行与缩进，不附加渲染用的缩进或 ANSI 样式，去除终端转义序列并清洗控制字符，不额外附加末尾换行。
- 复用与 `[copy]`、Present 文件行相同的剪贴板写入路径与瞬时反馈：成功显示 `Copied`，失败显示 `Copy failed`；空代码块不写剪贴板、不报成功。
- 流式草稿中已渲染的围栏代码块同样支持点击复制，复制点击时刻的代码快照。
- 点击不抢编辑器焦点、不向输入框输入字符、不触发折叠/展开、不写会话或设置文件、不写日志。
- 保持现有 `Assistant` 标签 `[copy]` 复制整段正文的行为、Present 交付文件行点击复制、拖选复制、双击选词、滚轮与滚动条交互不变。
- 同步更新功能目录 03 与 13 的中英文文档，记录代码块复制提示、点击命中与复制内容规则。

**Don't**:
- 不为用户消息正文和思考块正文中的代码块增加复制提示或点击复制（仅 assistant 正文生效）。
- 不改变 Markdown 现有代码块内容、语言标识、语法高亮配色或折行行为，不新增代码块折叠、语言选择、下载或编辑入口。
- 不为代码块新增键盘快捷键、命令、持久化状态或独立复制按钮的悬停显隐机制（围栏提示沿用常显）。
- 不改变步骤计数、turn 编号、`/tree`、`/fork` 分支列表或标签复制候选与复制载荷。
- 不新增第三方依赖，不修改 DSH 宿主包、预设、bundle 组合或 profile 配置，不新增 DSH 版本状态文档条目。

## 4. Acceptance criteria

- **A1**：assistant 正文中的每个围栏代码块（带语言标识、无语言标识均可）在起始围栏行显示可见的本地化复制提示，结束围栏行与代码行不因为提示而改变内容；用户消息正文与思考块正文的代码块不显示该提示；提示通过 i18n 目录提供，颜色关闭时仍可辨认且输出无 ANSI。
- **A2**：左键无修饰点击 assistant 正文中某个围栏代码块的任意一行（起始围栏行、代码行、结束围栏行）的任意列，触发复制该代码块内容且返回已消费；同一 assistant 正文中有多个代码块时各自复制自己的内容；点击代码块之外（正文文字、块间空行、标签行）不触发代码块复制；右键、带 Shift/Alt/Ctrl 修饰的左键、拖拽、按下、滚轮不触发复制。
- **A3**：复制载荷为围栏之间的原始代码行（不含围栏行与语言标识），保留原始换行与缩进，不包含渲染缩进、ANSI 转义序列或控制字符，不额外附加末尾换行；空代码块不写剪贴板也不显示 `Copied`；复制成功显示 `Copied`、剪贴板写入失败显示 `Copy failed`，复用现有居中 overlay 反馈；点击不抢编辑器焦点、不输入字符、不写会话/设置/日志。
- **A4**：流式 assistant 草稿中已渲染的围栏代码块同样显示复制提示并可点击复制，复制结果为点击时刻的代码内容；流式追加新内容后提示与命中区域仍与最新渲染行对齐。
- **A5**：与既有交互共存：`Assistant` 标签旁的 `[copy]` 仍复制整段正文（含代码围栏源码），Present 文件行点击复制路径、拖选复制、双击选词、滚轮、滚动条、步骤折叠展开（`Show steps` / `Hide steps`、思考/工具标题点击）行为不变；终端 resize、transcript 滚动与增量缓存重绘后代码块复制命中区域仍与代码块显示行对齐。
- **A6**：宽度与主题：在 80、120 列及窄宽度下，含复制提示的代码块所有渲染行可见宽度不超过终端宽度，提示按宽度截断且不越界；颜色关闭时无 ANSI，代码内容与语法高亮在正常配色下保持原样；不新增运行时依赖。
- **A7**：文档：`docs/feature-catalog/03-transcript.md` 与 `docs/feature-catalog/zh-CN/03-transcript.md` 增补 assistant 正文围栏代码块的复制提示、整块点击复制、复制内容范围与仅限 assistant 正文的说明；`docs/feature-catalog/13-keyboard-and-mouse.md` 与 `docs/feature-catalog/zh-CN/13-keyboard-and-mouse.md` 增补代码块整块点击复制为可用命中区域；中英文描述与实际行为一致。
- **A8**：门禁：`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check` 全部退出码 0。

## 5. Constraints

- 仅使用现有分层与依赖：渲染与鼠标命中在 `src/ui/`，复制命中目标与纯文本载荷在 `src/core/transcript/`，剪贴板反馈接线在 `src/app/tui-app.ts`，文案在 `src/i18n/en.ts`；遵守 `scripts/check-arch.ts` 的层级约束，不新增第三方依赖或直接依赖 pi-tui 的传递依赖。
- 复用现有鼠标规则：仅无修饰左键 `click` 命中；不改变 pi-tui Markdown 组件的既有渲染内容、宽度约束与缓存/增量渲染复杂度级别，不修改 `node_modules` 或 pi-tui 源码。
- 所有新增用户可见文案进入英文 i18n 目录并通过 `test/i18n.test.ts` 的键与占位符校验；源码不含硬编码 CJK UI 文案。
- 保持现有 UI 纯文本、无边框、弱色/强调色配色风格；外部文本经现有清洗路径处理。
- 测试与实现遵循仓库现有 `node:test`、`tsx` 与 `scripts/test-gate.ts` 门禁约定。

## 6. Assumptions and open questions

| Assumption | Basis | Status (confirmed / unverified) |
|---|---|---|
| 代码块采用“整块可点 + 起始围栏行可见提示”交互，左键点击代码块任意位置即可复制，而非只在围栏行放一个独立按钮 | 用户回答选择“整块可点 + 围栏提示（推荐）” | confirmed |
| 仅 assistant 正文生效，包括已落定条目和流式草稿；用户消息正文与思考块不生效 | 用户回答选择“仅 assistant 正文（推荐）” | confirmed |
| 复制提示沿用交付文件卡风格的可见提示（`[copy]` 或 `click to copy` 等现有 i18n 文案），常显而非悬停显隐 | 用户选项说明与 Present 交付块 `click to copy` 现有样式 | confirmed |
| 复制内容只包含围栏之间的原始代码文本，不含围栏行与语言标识；不额外附加末尾换行 | 用户回答选择“去末尾换行，空块不复制（推荐）”；与现有标签复制纯文本约定一致 | confirmed |
| 空代码块不写剪贴板、不显示 `Copied`，与现有标签复制“空载荷不写入、不报成功”一致 | 用户回答选择“去末尾换行，空块不复制（推荐）”；`src/app/tui-app.ts` 现有 `copyLabelPayload` / `copyPath` 空值直接返回的实现约定 | confirmed |
| 复制提示与代码块命中区域覆盖起始/结束围栏行及代码行整行宽度，点击提示本身也复制 | 与 Present 文件行“整行可点击”一致；用户选择整块可点 | confirmed |
| 规则同样适用于带语言标识、无语言标识及 diff 代码块，具体语言高亮不变 | 用户要求覆盖 ```` ```anything``` ```` 结构，现有 Markdown 支持多语言与 diff | confirmed |
| 提示常显而不做悬停显隐，因为代码块提示是静态渲染内容而现有 `[copy]` 悬停机制只作用于标签行 | 用户选择“围栏提示”而非新增悬停按钮，且 Present 块提示同样常显 | confirmed |
