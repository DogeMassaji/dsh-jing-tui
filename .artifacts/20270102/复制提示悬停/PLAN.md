# PLAN - 复制提示悬停

> Date: 2027-01-02 | Status: agreed

## 1. Approach

把代码块与 Present 交付块的复制提示改为与正文 `[copy]` 一致的 `[click below to copy]` 样式，并让它们复用正文 `[copy]` 的悬停显隐规则：

1. **文案与样式统一**：`transcript.codeBlock.copyHint` 与 `transcript.presented.copyHint` 值改为 `click below to copy`；渲染为 `theme.accent('[click below to copy]')`，与 `renderCopyButton` 的 `[copy]` 完全同一套 accent 着色与方括号格式；与前面的围栏/计数之间只留一个普通空格，不再使用弱色 `·` 前缀。
2. **代码块提示改为按需渲染**：assistant 正文 Markdown 后处理缓存只保存无提示的基础行、标记剥离结果与代码块元数据；每次渲染按当前悬停状态，仅给需要显示的代码块起始围栏行追加/截断提示，避免悬停移动触发重新 lexer 解析或 Markdown 重渲染。
3. **交付块提示按需渲染**：`renderPresentedBlock` 增加显隐入参；标题行按需追加提示，隐藏时标题仍为 `Presented files ({count})`；文件行布局与点击路径不变。
4. **正文同款悬停状态机**：`TranscriptView` 把现有只针对标签 `[copy]` 的悬停逻辑扩展为“标签目标 + 辅助目标（代码块/Present 块）”的统一状态：
   - `copyButtonMode === 'always'`（`tmux`/`zellij`/`screen` 及显式测试模式）：所有标签与代码块/Present 提示常显；
   - `copyButtonMode === 'hover'`（默认普通终端）：初始隐藏；鼠标移入目标区域立即显示；目标之间直接切换时旧目标立即隐藏、新目标立即显示；移出全部目标后按 `copyHoverKeepMs`（默认 2000ms）延迟隐藏，期间重新进入取消计时；外部 `clearHover()` 与现有标签行为一致；
   - 悬停代码块时，原有 `Assistant [copy]` 标签悬停区域仍覆盖其正文区域，因此正文 `[copy]` 与代码块 `[click below to copy]` 可同时显示；标签悬停规则本身不改变；
   - 提示隐藏不影响点击：代码块整块仍可点击复制代码，Present 文件行仍可点击复制路径。
5. **悬停区域**：代码块为起始围栏行到结束围栏行（含折行续行）整块行范围；Present 块为标题行到最后一个文件行的整块范围；按 y 行命中（与现有 `[copy]` 悬停区域规则一致），区域随缓存/布局/滚动偏移保持对齐。
6. **文档同步**：更新功能目录 03（transcript）与 13（keyboard-and-mouse）中英文，以及视觉风格指南 `05-persistent-areas.md` 中英文的 Present 交付块头部样式/提示说明，明确新文案、`accent` 样式与悬停行为。

**Key decisions**:
- 复用 `theme.accent` 与同一方括号渲染形式，不抽新样式体系；文案仍走两个既有 i18n 键，只更新值以保留按功能定制能力。
- 悬停状态按“目标 ID + 所属 entry key”管理，标签与辅助目标分开记录；直接切换立即生效，离开所有目标才进入 linger 计时，语义与现有 `[copy]` 完全一致。
- 代码块提示显隐在渲染阶段按 block 元数据追加，不把悬停状态写入 `CachedMarkdown` 的解析缓存；块缓存/草稿缓存仍把当前提示显隐状态纳入重渲染条件，防止悬停后复用旧行。
- Present 块默认在直接调用 `renderPresentedBlock` 时仍显示提示（保持该纯函数独立渲染的直观性），由 `TranscriptView` 在 hover 模式按悬停状态传参控制。

**Rejected alternatives**:
- 把提示保留为常显再叠加一个不可见悬停层：不满足“移动在对应行时才显示”。
- 只在鼠标移到起始围栏行时显示：已与用户确认选择“悬停整个代码块”。
- 为代码块/Present 单独维护第二套计时器：会导致从代码块移动到标签时旧提示延迟残留，不符合正文 `[copy]` 的切换语义。
- 悬停时重跑整个 Markdown 解析：会引入流式/长正文性能回退。

## 2. Shared contracts

- **i18n 键值**：`transcript.codeBlock.copyHint` 与 `transcript.presented.copyHint` 均为 `click below to copy`。
- **提示渲染格式**：
  - 代码块起始围栏行：plain 文本在围栏语言标识后追加 ` [click below to copy]`（无语言块为 ` ``` [click below to copy]`）；有颜色时方括号提示部分与 `[copy]` 同样为 `theme.accent('[click below to copy]')`，分隔空格不加样式；颜色关闭时无 ANSI 且文本可读；窄宽度下按剩余宽度截断，不折行、不越界。
  - Present 块标题行：plain 文本为 ` ◆ Presented files ({count}) [click below to copy]`；有颜色时提示为 `theme.accent('[click below to copy]')`，`◆`/标题/计数的既有颜色与加粗规则不变；隐藏提示时为 ` ◆ Presented files ({count})`；窄宽度按既有单行截断规则处理。
- **显示状态**：
  - `copyButtonMode === 'always'`：所有提示常显。
  - `copyButtonMode === 'hover'`：初始隐藏；鼠标移入代码块（围栏行/代码行/折行续行/结束围栏行）任意 y 行时仅该代码块显示提示；鼠标移入 Present 块（标题行或任意文件行）任意 y 行时该 Present 块显示提示；移出目标进入 `copyHoverKeepMs` 延迟隐藏；移动到另一目标立即切换；`clearHover()` 语义与现有 `[copy]` 一致。
  - 隐藏状态下点击代码块仍触发 `onCopyCode`；隐藏状态下点击 Present 文件行仍触发 `onCopyPath`；点击不依赖提示是否可见。
- **悬停命中范围**：代码块从起始围栏行首行到结束围栏行末行（含折行）整块可悬停；Present 块从标题行到最后一个文件行整块可悬停；悬停区域与标签 `[copy]` 的悬停区域相互独立，可同时生效。
- **缓存与偏移**：悬停状态变化只重渲染受影响的 entry（经现有 `pendingHoverEntries` 失效链），代码块元数据/命中区/文件行偏移不因提示显隐改变；复用块缓存时若提示显隐状态变化必须重建该块行。
- **范围边界**：不改变任何点击复制载荷、命中目标类型、空块/纯空白块不复制、标签 `[copy]` 的悬停与复制语义、Present 文件行点击复制路径语义、`copyButtonMode`/`copyHoverKeepMs` 默认值或主题机制；不新增外部依赖。

## 3. Phases

### P1 复制提示样式与悬停改造

- Outcome：assistant 正文围栏代码块与 Present 交付块的复制提示统一为 `[click below to copy]` 的 `[copy]` 同款 accent 样式，并在 hover 模式下仅在鼠标移入对应代码块/Present 块时显示（含与正文 `[copy]` 一致的延迟隐藏与常显回退）；点击复制行为、载荷与既有标签悬停规则不变；中英文功能目录与视觉风格指南同步。
- Depends on: none
- Parallel: serial（唯一实现阶段）
- Test scope:
  - `test/transcript-code-block-copy.test.ts`
  - `test/transcript-extras-view.test.ts`
  - `test/transcript-view-extras.test.ts`
  - `test/app-transcript-mouse.test.ts`
  - `test/i18n.test.ts`
- Impl scope:
  - `src/ui/assistant-code-blocks.ts`
  - `src/ui/message-view.ts`（或新增 `src/ui/` 内共享复制提示辅助模块）
  - `src/ui/transcript-view.ts`
  - `src/ui/transcript-extras-view.ts`
  - `src/i18n/en.ts`
  - `docs/feature-catalog/03-transcript.md`
  - `docs/feature-catalog/zh-CN/03-transcript.md`
  - `docs/feature-catalog/13-keyboard-and-mouse.md`
  - `docs/feature-catalog/zh-CN/13-keyboard-and-mouse.md`
  - `docs/visual-style-guide/05-persistent-areas.md`
  - `docs/visual-style-guide/zh-CN/05-persistent-areas.md`
- Test contract:
  - **文案与样式**：`new I18n(en).t('transcript.codeBlock.copyHint') === 'click below to copy'` 且 `transcript.presented.copyHint` 同为 `'click below to copy'`；always 模式下 assistant 代码块起始围栏行 plain 结尾为 ` ```ts [click below to copy]`（无语言块 ` ``` [click below to copy]`），颜色主题行内包含 `theme.accent('[click below to copy]')` 且不再包含 muted 的旧提示或 `· click to copy`；Present 标题行 plain 为 ` ◆ Presented files (2) [click below to copy]`，颜色主题行内包含 `theme.accent('[click below to copy]')` 且不再包含 muted 提示；颜色关闭主题下两类提示均无 ANSI 且文本可读；80/120 宽度完整显示，窄宽度（如 20/40）所有行 `visibleWidth <= width`、提示截断或省略且代码块不增加行数。
  - **代码块悬停显示**：`TranscriptView` 以 `copyButtonMode:'hover'` 构造时，初始渲染所有代码块均不显示 `[click below to copy]`；向代码块起始围栏行、代码行、折行续行或结束围栏行发送 `move`（`button:'none'`）事件后该代码块起始围栏行显示提示，其它代码块仍隐藏；同一代码块内移动不闪烁/不重复重绘；移动到第二个代码块时第一个立即隐藏、第二个立即显示；移出所有可悬停目标后保持提示直至 `copyHoverKeepMs` 到期才隐藏（使用注入 scheduler 验证计时与 `onHoverChange`），期间重新进入取消隐藏。
  - **Present 块悬停显示**：hover 模式下 Present 标题行初始不显示提示；`move` 到标题行或任意文件行后标题行显示 `[click below to copy]`；移出后按 `copyHoverKeepMs` 延迟隐藏；直接移动到另一个 Present 块或代码块时立即切换；`clearHover()` 触发既有延迟隐藏语义。
  - **常显回退**：`copyButtonMode:'always'`（TranscriptView 默认及 `tmux`/`zellij`/`screen` 回退）下代码块与 Present 提示始终显示；hover 模式下 `copyHoverKeepMs <= 0` 的行为与现有标签一致（移出即隐藏）。
  - **点击不变**：hover 模式下提示隐藏时点击 assistant 代码块行仍触发 `onCopyCode` 并收到正确载荷；点击 Present 文件行仍触发 `onCopyPath`；点击 Present 标题行/代码块外仍不触发；空代码块仍不复制；`Assistant` 标签 `[copy]` 悬停/点击行为保持不变，且悬停代码块时正文标签 `[copy]` 与代码块提示可同时显示。
  - **偏移与缓存**：共享标签、折叠步骤汇总、缓存复用、resize 之后代码块与 Present 的悬停区域仍与当前显示行对齐；悬停切换触发该块重渲染后其它块不重新渲染（或至少不出现错位/旧提示残留）；Entering/leaving 悬停后无旧提示行残留。
  - **应用端到端**（`test/app-transcript-mouse.test.ts`）：默认 hover 模式下 App 启动后代码块与 Present 提示初始隐藏；移动鼠标到代码块/文件行后屏幕出现 `[click below to copy]`；点击仍复制并显示 `Copied` / `Copy failed`；编辑器焦点、会话日志与 followups 不变。
  - **文档**（非自动测试，实现与评审核对）：功能目录 03/13 中英文与 `docs/visual-style-guide/(zh-CN/)05-persistent-areas.md` 已更新为新提示文案/accent 样式/悬停显隐，旧 `· click to copy` 与弱色提示描述不再残留于相关章节。
- Inputs: 用户本次需求与确认（代码块悬停整个代码块、Present 悬停整个交付块）；`.artifacts/20270102/代码块点击复制/SPEC.md`、`PLAN.md`、`REVIEW.md`；`docs/feature-catalog/03-transcript.md`、`zh-CN/03-transcript.md` §3.3/§3.7/§3.9/§3.11；`docs/feature-catalog/13-keyboard-and-mouse.md` 与中文；`docs/visual-style-guide/05-persistent-areas.md` 与中文；`src/ui/assistant-code-blocks.ts`、`src/ui/message-view.ts`、`src/ui/transcript-view.ts`、`src/ui/transcript-extras-view.ts`、`src/i18n/en.ts`；现有 hover 测试 `test/transcript-view.test.ts`、`test/transcript-copy.test.ts`。
- Acceptance: 见上方 Test contract；沿用前一任务的 SPEC A1–A8 中未被本需求改变的复制载荷、范围隔离、缓存、i18n 与门禁约束（新文案/悬停行为以本 PLAN 为准）。
- Notes: 测试文件与实现文件严格分离；实现阶段不可修改测试文件；文档与源码可在同一阶段提交但需显式列出文件；`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check` 全部 exit 0。悬停状态切换不应重复进行 Markdown lexer 解析；提示显隐只影响受影响 entry 的行渲染。

## 4. Risks

- **悬停状态机回归**：统一 hover 状态时若破坏现有标签 `[copy]` 的 linger/切换/`clearHover` 语义，会打破现有 hover 测试；需保持 `hover keeps [copy]...`、`hover clear uses injected scheduler...` 等既有测试全绿。
- **重叠区域**：代码块位于 assistant 文本悬停区域内；必须支持标签目标与辅助目标并存，避免代码块区域导致正文 `[copy]` 失效或区域查找返回 undefined。
- **缓存陈旧**：`CachedBlock`/`DraftCachedBlock` 若未把代码块/Present 提示显隐状态纳入缓存条件，悬停后可能复用旧行；`CachedMarkdown.assistantRender` 需保存无提示基础行并按需追加，防止悬停切换污染缓存或重复解析。
- **宽度与截断**：新的 `[click below to copy]` 比旧文案长，窄宽度下提示截断/省略、Present 标题行与代码围栏行都不得越界或增加行数；命中区与行偏移保持稳定。
- **应用默认模式**：App 默认 `defaultCopyButtonMode()` 在普通测试环境为 hover，现有 App 测试若假定提示常显需更新为“初始隐藏→移动显示”，同时验证隐藏状态点击仍可复制。
- **文档残留**：视觉风格指南与功能目录中旧 `· click to copy`、muted 提示描述需全部更新，避免行为与文档不一致。
