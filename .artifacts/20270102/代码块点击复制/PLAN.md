# PLAN - 代码块点击复制

> Date: 2027-01-02 | Status: agreed

## 1. Approach

在 assistant 正文（已落定条目与流式草稿）的 Markdown 渲染链路上增加一层专注代码块的后处理，而不修改 pi-tui 包或用户消息/思考块现有的 Markdown 路径：

1. **代码块来源解析**：利用 pi-tui 已导出的 `Marked` 解析器读取正文源码，按渲染顺序遍历 token 树收集所有 code token；依据 token 原始围栏判定是否为围栏代码块，取围栏之间的原始文本作为复制载荷（保留原始换行、缩进与 tab），并沿用 pi-tui 对流式未闭合围栏尾部残缺围栏行的裁剪语义。
2. **渲染期定位与提示**：仅 assistant 正文的 Markdown 主题在 `codeBlockBorder` 输出前加一个临时私有 SGR 标记；渲染完成后按“标记行成对出现”的稳定不变量定位每个已渲染代码块的起止行，移除标记，并在围栏代码块的起始围栏行追加本地化复制提示（` · click to copy`，走 muted 样式，按可用宽度截断，不换行不越界）。围栏代码块与解析出的 token 按顺序配对，返回代码块的行偏移、行跨度与复制载荷元数据。
3. **命中与反馈接线**：`TranscriptView` 把代码块元数据随现有块/草稿缓存一起保存，并在插入轮分隔线、Assistant 标签、步骤汇总行时同步平移偏移；为每个围栏代码块的起始行到结束围栏行整行宽度注册新的 `copyCode` 命中目标。新增 `onCopyCode` 回调选项，点击时把已清洗的代码文本交给调用方；`tui-app` 复用现有 `copyTextToClipboard` 路径显示 `Copied` / `Copy failed`，不触碰焦点、会话或设置。
4. **文档同步**：更新功能目录 03（transcript）与 13（keyboard-and-mouse）中英文，记录提示、整块点击、复制内容与仅 assistant 正文的范围。

**Key decisions**:
- 选择“assistant 正文独立 Markdown 主题包装 + 后处理”，而不是修改 pi-tui、继承认私有方法的 `Markdown`、或自行实现完整 Markdown 解析器；用户消息与思考块主题保持不变，天然满足范围隔离。
- 选择 pi-tui 已导出的 `Marked` 做代码块源码解析，不新增依赖、不直接导入传递依赖，且能保留原始 tab 与嵌套列表/引用中的代码块 token。
- 选择在渲染行上用私有 SGR 标记定位边界，再在返回前全部剥离；相比按 ```` ``` ```` 文本扫描，可区分代码内容里的反引号、折行与列表/引用前缀。
- 复制提示常显（不做悬停显隐），与 Present 交付块提示一致；提示文案使用新的 i18n 键，便于与交付块文案解耦。
- 空/纯空白代码块不触发剪贴板写入与成功反馈，与现有 `[copy]` / 交付行空载荷约定一致。

**Rejected alternatives**:
- 通过 `transform` 修改 Markdown 源码信息串注入提示：会污染 `lang` 并让语法高亮解析失败，且难以处理宽度截断。
- 直接扫描渲染后的普通文本查找围栏行：无法可靠区分代码内容中的反引号、折行续行和嵌套前缀。
- 只保留 `Assistant` 标签复制而不做块级复制：不满足用户明确要求的点击代码块复制。

## 2. Shared contracts

- **i18n**：在 `src/i18n/en.ts` 新增键 `'transcript.codeBlock.copyHint': 'click to copy'`；代码块起始围栏行在语言标识之后追加 ` · click to copy`（分隔符前一个空格，提示使用 `theme.muted` 着色；无语言标识块为 ` ``` · click to copy`）。
- **复制载荷**：围栏之间的原始代码文本，不含起始/结束围栏行与语言标识；保留原始换行、缩进与 tab；`CRLF`/`CR` 归一化为 `LF`；去除终端转义序列并把其余 C0/C1 控制字符折成空格；不额外附加末尾换行。只对围栏代码块（```` ``` ```` 或 `~~~` 围栏）提供提示与复制，缩进代码块不提供。
- **鼠标命中目标**：`TranscriptHitTarget` 增加 `{ kind: 'copyCode'; text: string }`；`hitTestTranscriptMouse` 维持既有规则——仅无修饰左键 `click` 命中，`copy` 标签按钮在重叠时仍优先，其余目标按现有回退规则解析。
- **视图选项**：`TranscriptViewOptions` 增加可选 `onCopyCode?: (text: string) => void`；命中的目标文本 `trim()` 非空才调用回调，回调收到已清洗的完整代码载荷。空/纯空白代码块点击不调用回调。
- **命中范围**：对每个已渲染围栏代码块，从其起始围栏行首行到结束围栏行末行之间每一行注册 `xStart = 0`、`xEnd = 渲染宽度` 的整行命中区；覆盖起始围栏行、代码行、结束围栏行及折行续行。
- **应用反馈**：`tui-app` 将 `onCopyCode` 接到现有 `copyTextToClipboard`（空载荷直接返回），成功/失败显示既有 `Copied` / `Copy failed` overlay。
- **范围边界**：仅 assistant 条目正文和流式 assistant 草稿获得提示与 `copyCode` 命中；用户消息、思考块、工具卡正文、缩进代码块保持现状；`Assistant` 标签 `[copy]` 复制整段正文的行为不变。

## 3. Phases

### P1 Assistant 代码块点击复制与文档

- Outcome：assistant 正文（含流式草稿）的围栏代码块起始围栏行显示本地化复制提示，整块左键点击经既有剪贴板路径复制清洗后的代码文本并显示 `Copied` / `Copy failed`；用户消息与思考块不受影响；现有复制与折叠交互保持兼容；功能目录 03/13 中英文同步。
- Depends on: none
- Parallel: serial（唯一实现阶段）
- Test scope:
  - `test/transcript-code-block-copy.test.ts`（新增）
  - `test/app-transcript-mouse.test.ts`（增补端到端用例）
  - `test/i18n.test.ts`（增补新键断言）
- Impl scope:
  - `src/core/transcript/copy.ts`
  - `src/ui/message-view.ts`
  - `src/ui/transcript-view.ts`（及必要时新增的 `src/ui/` 内辅助模块）
  - `src/app/tui-app.ts`
  - `src/i18n/en.ts`
  - `docs/feature-catalog/03-transcript.md`
  - `docs/feature-catalog/zh-CN/03-transcript.md`
  - `docs/feature-catalog/13-keyboard-and-mouse.md`
  - `docs/feature-catalog/zh-CN/13-keyboard-and-mouse.md`
- Test contract:
  - **渲染可观察行为**：通过 `TranscriptView`（或 `renderAssistantBlockDetailed` 公开返回）渲染含 ```` ```ts ... ``` ```` 的 assistant 正文，起始围栏行去掉 ANSI 后包含 ` ```ts · click to copy`（无语言块为 ` ``` · click to copy`）；结束围栏行与代码行文本不变；使用颜色主题时提示为 muted 样式，颜色关闭主题下整行无 ANSI 且仍可读到提示；提示不产生额外行；`visibleWidth(line) <= width` 在 80、120 及窄宽度（例如 20）下成立，窄宽度下提示被截断或省略但不换行/不越界。
  - **范围隔离**：用户消息中的围栏代码块无提示且点击对应行不调用 `onCopyCode`；展开思考块中的围栏代码块无提示且点击不调用 `onCopyCode`；缩进代码块无提示且不产生 `copyCode` 命中。
  - **点击复制契约**：使用 `TranscriptView` 注入 `onCopyCode` 回调，渲染并点击 ` ```ts\nconst x = 1\n  y\n``` ` 的起始围栏行、代码行、结束围栏行任意列（包括第 0 列与最右列），回调依次收到相同的 `const x = 1\n  y`；同一正文包含两个围栏代码块时，各自点击只复制各自载荷；点击代码块外的正文行、块间空行或标签行不调用回调；右键、Shift/Alt/Ctrl 左键、drag、press、wheel 均不调用回调；点击不改变焦点/不产生 notice。
  - **载荷边界**：复制文本不含围栏行与语言标识；保留行首缩进与 tab（测试载荷含 tab 时按 `\t` 保留）；CRLF 归一化为 LF；输入源码中的终端转义序列与控制字符被去除或折为空格；代码块末尾没有源码额外换行时不附加末尾 `\n`；空代码块（```` ```\n``` ````）与纯空白代码块点击不调用 `onCopyCode`、应用端不写剪贴板也不显示 `Copied`。
  - **流式草稿**：以 `TranscriptView.setState(state, draft)` 渲染含围栏代码块的流式 assistant 草稿，起始围栏行有提示，点击命中行回调收到当前草稿代码快照；追加/更新草稿代码后重新渲染，命中行与载荷随最新内容更新。
  - **偏移与缓存**：assistant 正文前后存在轮分隔线、Assistant 标签、共享标签（continuations）、已折叠步骤组汇总行、或从缓存复用块时，点击实际显示代码块所在行仍能命中并复制对应代码；终端宽度变化重新渲染后命中行随排版更新。
  - **既有行为兼容**：`Assistant` 标签 `[copy]` 复制完整正文（包含 ``` 围栏源码）不变；Present 文件行点击复制路径与 `copyPath` 目标不变；`copy` 目标在重叠命中时仍优先。
  - **应用端到端**（`test/app-transcript-mouse.test.ts`）：通过事件流生成含围栏代码块的 assistant 消息，render 后点击代码块行，`clipboardText.write` 收到期望代码文本且屏幕出现 `Copied`，`clipboardText.write` 返回 `false` 或抛错时屏幕出现 `Copy failed`；编辑器焦点保持、会话日志与 followups 不增加；点击空代码块不写入不闪现。
  - **i18n**（`test/i18n.test.ts`）：`new I18n(en).t('transcript.codeBlock.copyHint') === 'click to copy'`。
  - **文档**（非自动测试，实现与评审核对）：功能目录 03/13 中英文描述与上述行为一致（提示、仅 assistant 正文、整块点击、载荷规则、空块不复制）。
- Inputs: `SPEC.md`（A1–A8）；`docs/feature-catalog/03-transcript.md` §3.3/§3.6/§3.7/§3.9/§3.11 与对应中文；`docs/feature-catalog/13-keyboard-and-mouse.md` 与对应中文；`src/core/transcript/copy.ts`；`src/ui/message-view.ts`；`src/ui/transcript-view.ts`；`src/app/tui-app.ts`；`src/i18n/en.ts`；现有 `test/transcript-view.test.ts`、`test/transcript-view-extras.test.ts`、`test/app-transcript-mouse.test.ts` 的测试写法。
- Acceptance: SPEC A1–A8
- Notes: 测试文件与实现文件严格分离；实现阶段不得修改测试文件；所有门禁 `npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check` 必须退出码 0。Markdown 组件缓存与流式渲染性能不得回退：代码块后处理结果应按 Markdown 组件/渲染行缓存复用，避免每帧重复解析同一正文。

## 4. Risks

- **token 与渲染块顺序不一致**：若源码解析出的 code token 数量与渲染标记对不齐（极端 Markdown/流式边界），不得猜测配对导致复制错误代码；应安全降级为不产生该错误的提示/命中，并保证既有渲染不被破坏。
- **私有 SGR 标记泄漏**：标记必须在 assistant 正文返回前全部剥离；颜色关闭与宽度折行路径也需覆盖测试，避免 ANSI 泄漏或行宽异常。
- **缓存与偏移**：代码块元数据进入块缓存与草稿缓存，轮分隔线/标签/步骤汇总行插入时必须与 `textOffset` 等同步平移；renderAnimatedBlocks 的布局变化判断需包含代码块元数据，避免点击命中错位。
- **性能**：流式草稿每帧重绘时不得对正文重复完整 lexer 解析；按组件/源行缓存处理结果，保持现有增量渲染复杂度。
- **测试文件冻结**：TEST 阶段提交的测试实现阶段不可改动；若发现测试与契约不一致，停止并回报。
