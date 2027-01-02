# Review - 代码块点击复制

## Phase status

| Phase | Status | Notes |
|---|---|---|
| P1 Assistant 代码块点击复制与文档 | partial | Test scope（`test/transcript-code-block-copy.test.ts`、`test/app-transcript-mouse.test.ts`、`test/i18n.test.ts`）、Impl scope（6 个源码文件，含新增 `src/ui/assistant-code-blocks.ts`）与 4 个中英文功能目录文件均已落实；A8 五项门禁全部退出码 0。但 A1/A2 在解析器差异与伪造私有标记输入下不成立（见 Findings 的 C1、I1），阶段状态记为 partial。 |

### 验收与测试映射

| 验收 | 对应测试 / 证据 | 结果 |
|---|---|---|
| A1 提示与范围隔离 | `test/transcript-code-block-copy.test.ts:93,114,130,148,164,181,199`；手动补查 CJK、长语言标识、嵌套引用/列表 | 常规路径 pass；混合 LaTeX/围栏输入与伪造标记路径受 C1/I1 影响，partial |
| A2 点击命中与事件规则 | `test/transcript-code-block-copy.test.ts:209,225,250,274,476`；`test/app-transcript-mouse.test.ts:458` | 常规路径 pass；C1 的伪造标记错配可导致点击复制错块，partial |
| A3 载荷、反馈与副作用 | `test/transcript-code-block-copy.test.ts:294,323`；`test/app-transcript-mouse.test.ts:458,509,559` | pass（含空载荷、`Copied`/`Copy failed`、焦点/会话不变） |
| A4 流式草稿 | `test/transcript-code-block-copy.test.ts:337`；手动补查未闭合/部分闭合围栏 | pass |
| A5 既有交互、偏移与缓存 | `test/transcript-code-block-copy.test.ts:381,408,431,476`；`test/app-transcript-mouse.test.ts:96,245,379`；现有全量测试 | pass（共享标签、步骤汇总、缓存复用、resize、`[copy]` 优先级、Present 路径） |
| A6 宽度与主题 | `test/transcript-code-block-copy.test.ts:130,148`；手动补查 80/120/20 与极窄宽度、长语言标识、CJK | pass（提示行不越界；颜色关闭无新 ANSI） |
| A7 文档 | `docs/feature-catalog/03-transcript.md`、`docs/feature-catalog/zh-CN/03-transcript.md`、`docs/feature-catalog/13-keyboard-and-mouse.md`、`docs/feature-catalog/zh-CN/13-keyboard-and-mouse.md` 中英文对照人工核对 | pass（提示、仅 assistant、整块点击、载荷与空块规则均同步） |
| A8 门禁 | 见下方门禁表 | pass |

### PLAN Test contract 映射

| Test contract 项 | 对应测试 |
|---|---|
| 渲染可观察行为（提示、muted、无 ANSI、宽度） | `test/transcript-code-block-copy.test.ts:93,114,130,148` |
| 范围隔离（用户、思考、缩进代码块） | `test/transcript-code-block-copy.test.ts:164,181,199` |
| 点击复制契约（任意行列、多块、块外、事件类型） | `test/transcript-code-block-copy.test.ts:209,225,250,274,476` |
| 载荷边界（围栏/tab/CRLF/控制字符/空块） | `test/transcript-code-block-copy.test.ts:294,323` |
| 流式草稿 | `test/transcript-code-block-copy.test.ts:337` |
| 偏移与缓存（标签、步骤汇总、复用、resize） | `test/transcript-code-block-copy.test.ts:381,408,431` |
| 既有行为兼容（标签复制、Present、copy 优先） | `test/transcript-code-block-copy.test.ts:431,476`；现有全量测试 |
| 应用端到端 | `test/app-transcript-mouse.test.ts:458,509,559` |
| i18n | `test/i18n.test.ts:17,39` |
| 文档 | 四个功能目录文件人工核对 |

### 门禁

| 门禁 | 命令 | 退出码 | 关键输出 |
|---|---|---|---|
| typecheck | `npm run typecheck` | 0 | 无错误（主工程与测试 tsconfig 均通过） |
| test | `npm test` | 0 | `tests 2006`、`pass 2006`、`fail 0` |
| lint | `npm run lint` | 0 | `Checked 346 files in 87ms. No fixes applied.` |
| format:check | `npm run format:check` | 0 | `Checked 346 files in 60ms. No fixes applied.` |
| arch:check | `npm run arch:check` | 0 | `arch check passed (160 source files, 345 total files, zero baseline)` |

目标测试复跑：
- `./node_modules/.bin/tsx --test test/transcript-code-block-copy.test.ts test/i18n.test.ts`：exit 0，26/26 pass。
- `./node_modules/.bin/tsx --test test/app-transcript-mouse.test.ts`：exit 0，8/8 pass。

## 五轴审查

- **Correctness**：2 项发现（C1 固定 marker 可在代码内容中伪造并造成错配/复制错块；I1 独立 `Marked` 解析器与 pi-tui 解析器不一致，导致部分合法正文的真实代码块丢失提示与命中）。
- **Readability**：none。`assistant-code-blocks.ts` 的 token 收集、行对齐、载荷恢复与后处理分层清晰，命名和注释足够；未发现死代码或调试残留。
- **Architecture**：none。新模块位于 `src/ui/`，依赖方向符合 `ui -> core/i18n` 及 pi-tui 既有约定，`arch:check` 通过；未新增依赖或改动宿主/配置。解析器不一致问题归入 I1。
- **Security**：C1。已核对控制序列与剪贴板路径：正常返回前所有 `CODE_BLOCK_MARKER` 均被剥离（含无色/窄宽度/引用块路径），提示来自静态 i18n，复制载荷经 `sanitizeCodeCopyText` 去除 CSI/OSC/APC 并折叠 C0/C1，空/纯空白载荷在视图与 app 两侧均有守卫；未发现硬编码 secret、SQL/shell 拼接或未校验外部请求输入。固定可预测的私有 OSC marker 可被输入代码伪造，是 C1 的根因；本功能不涉及认证、权限、上传或外部集成。
- **Performance**：none。`parsedSourceCache` 有 256 项上限，`CachedMarkdown.assistantRender` 随 Markdown 组件按 source/width/theme/i18n 复用，`TranscriptView` 的 block/draft cache 与偏移平移完整保存 `codeBlocks`；未发现无界增长或对同一已缓存正文的重复解析。新增正文变化时仍会多执行一次源码 lexer（与既有 Markdown 重渲染同阶），未发现门禁范围内的回归。

## TDD checks

- History and ownership: pass - `git log` 顺序为 `ca062a3`（SPEC）→ `0e7e5bc`（PLAN）→ `6ba83f1`（test）→ `7332af1`（feat）→ `7656f54`（docs）；测试提交先于实现提交。`git show --stat 6ba83f1` 显示测试提交仅包含 `src/core/transcript/copy.ts` 的 `copyCode` 联合类型、`src/ui/transcript-view.ts` 的 `onCopyCode` 选项两处类型签名占位及测试文件；`git show --stat 7332af1` 无任何测试文件改动；`git diff --name-only 7332af1..HEAD` 仅 4 个 docs 文件。BUILD 后无测试改动、无跳过/删除/弱化测试。
- Evidence: pass - 已记录 TEST 阶段红证据：实现前 `./node_modules/.bin/tsx --test test/transcript-code-block-copy.test.ts test/i18n.test.ts` exit 1（12 个断言失败：i18n 键缺失、围栏提示缺失、muted 样式/宽度、点击未命中、载荷/tab/CRLF、草稿提示、缓存/汇总对齐、resize 对齐等）；`./node_modules/.bin/tsx --test test/app-transcript-mouse.test.ts` exit 1（3 个失败：screen 缺 `click to copy`、writes 为空、Copy failed/空块场景）。当前 HEAD 复跑目标测试 26/26、8/8 通过；全量门禁及 `npm test` 2006/2006 通过（命令与退出码见上表）。测试提交的两处类型占位使测试提交可编译，再在实现提交补齐行为，符合红→绿顺序。
- Test quality: pass - 测试通过公开契约（`TranscriptView.render`/`handleMouse`、`hitTestTranscriptMouse`、App 事件流与屏幕输出、i18n catalog）断言可观察行为；未发现实现细节断言、mock 被测单元、同义反复或测试专用生产分支。SPEC A1–A8 与 PLAN Test contract 各项映射见上表。覆盖缺口（lone CR、嵌套 list/blockquote、代码内容含私有 marker、LaTeX/parser 差异）见 Suggestion。
- Overfitting: pass - 实现按通用 Markdown token 顺序、源码行恢复、缓存与偏移平移工作，支持 diff/tilde/无语言/嵌套 list/blockquote 与空块，无硬编码测试输入或测试专用分支。
- Test changes: none - BUILD 后无测试改动；`7332af1` 未触碰测试文件，`7656f54` 仅改 4 个 docs 文件；测试文件最后修改停留在 `6ba83f1`。

## Findings

### Critical

- [ ] `src/ui/assistant-code-blocks.ts:27` - 私有 marker `'\x1b]9999;jing-code-block\x07'` 是固定、可从源码得知的 OSC 字符串，且 `processAssistantMarkdownLines`（同文件 `210-243`）只按 marker 所在行数与顺序配对（`line.includes`、`markerRows.length % 2`、`pairs === parsed.length`），不校验 open/close 身份或每块恰有两个 marker。assistant 代码内容在无语言/未知语言或颜色关闭路径中原样进入 Markdown 渲染行，输入可在代码行写入该 marker；当同一正文存在 LaTeX 块使 stock Marked 额外解析出 code token 时（见 I1），两个伪造 marker 可把 `pairs` 凑齐并错配。实测：正文中 `\[...\]` 内含围栏行，后接真实无语言代码块且其两行代码含 marker 时，提示被追加到代码内容行，点击起始围栏行/首代码行复制的是 `\[...\]` 内的隐藏代码而非可见代码块，违反“不得复制错误代码块/不得改变代码行内容/标记不可伪造”。建议：marker 使用每次渲染不可预测的 nonce（参考 `createImageLineCodec` 从 composition root 注入 nonce 的模式）并区分 open/close 标记、校验每个代码块恰有两个标记及其结构位置；或改为从 pi-tui 实际渲染回调中收集 code token 与行边界，不依赖可被源码伪造的字符串计数。该修复需由独立 test-author 增加“代码内容含 marker + LaTeX 围栏”回归测试。

### Important

- [ ] `src/ui/assistant-code-blocks.ts:29` - 独立构造的 `const markdownParser = new Marked()` 与 pi-tui `Markdown` 实际使用的解析器不一致：pi-tui 的 `node_modules/@earendil-works/pi-tui/dist/components/markdown.js:205-212` 注册了自定义 `MarkdownTokenizer`、`marked-cjk-friendly` emphasis tokenizer 和 LaTeX block/inline extensions（`\[...\]`、`$$...$$`），并在 lexer 后执行 `removeHtmlCommentBlocks`；本文件 `parseSource`（`174-176`）只运行 stock Marked lexer。正文中出现 `\[...\]` 或 `$$...$$` 块且其中含围栏行时，pi-tui 将其渲染为 latex 纯文本（无代码块 border），stock Marked 却额外产出 code token，使 `parsed.length` 与渲染 marker 对数不等，`processAssistantMarkdownLines:215-225` 直接返回 `codeBlocks: []`。实测 `\[...\]` 内含围栏行后接真实 ` ```js ` 代码块时，真实代码块既无提示也不响应点击，违反 A1/A2。建议：不要在 UI 层另起一套解析器；改为与 pi-tui 同一次渲染流收集 code token（例如在 `createAssistantMarkdownTheme` 中包装 `theme.highlightCode` 记录实际渲染的 token 文本/顺序），仅对源码行做 fence 边界与原始载荷恢复；或完整复制 pi-tui 的 tokenizer/extensions/comment 处理配置。并请独立 test-author 增加 LaTeX/混合正文回归测试。

### Suggestion

- [ ] `test/transcript-code-block-copy.test.ts:294` - 载荷测试只覆盖 CRLF，未覆盖 lone CR（PLAN Shared contract 要求 `CRLF`/`CR` 归一化为 `LF`）；同时缺少嵌套 list/blockquote 载荷恢复、代码内容含私有 marker、LaTeX/parser 差异的用例，导致 C1/I1 未被测试拦截。建议由独立 test-author 补测这些边界（不得由 fixer 直接改测试文件）。

## Verdict

- [ ] Approve (no items to fix)
- [x] Request changes (Critical or Important items exist)
