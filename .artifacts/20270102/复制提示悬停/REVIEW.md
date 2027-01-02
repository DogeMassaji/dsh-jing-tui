# Review - 复制提示悬停

审查范围：`7d42415..HEAD`（`99875e8` PLAN、`26df226` 测试、`a30cecf` 实现、`bee0aac` 文档）。未跟踪文件 `delivery-test.md` 当前工作区不存在，未纳入审查与提交。

## Phase status
| Phase | Status | Notes |
|---|---|---|
| P1 复制提示样式与悬停改造 | completed | 实现覆盖 PLAN 的 Impl scope 全部 5 个源码文件与 6 篇文档；测试覆盖 PLAN 的 Test scope 全部 5 个测试文件；点击载荷、命中类型、`[copy]` 悬停语义、空载荷与剪贴板路径未变；文档已同步新文案/accent/悬停行为。 |

**门禁（本次审查实跑）**
- `npm run typecheck` → exit 0
- `npm test` → exit 0（2025 tests, 2025 pass, 0 fail）
- `npm run lint` → exit 0
- `npm run format:check` → exit 0
- `npm run arch:check` → exit 0（arch check passed, 160 source files, zero baseline）
- 目标 4 文件 `./node_modules/.bin/tsx --test test/transcript-code-block-copy.test.ts test/transcript-extras-view.test.ts test/transcript-view-extras.test.ts test/i18n.test.ts` → exit 0（65/65）
- `./node_modules/.bin/tsx --test test/app-transcript-mouse.test.ts` → exit 0（8/8）

**验收 / Test contract 到测试的映射**
| 契约条目 | 测试映射 |
|---|---|
| 文案与样式（i18n、accent、单空格、无 muted `·`、无 ANSI、宽度截断/不增行） | `test/i18n.test.ts:14-17`；`test/transcript-code-block-copy.test.ts:199-239`；`test/transcript-extras-view.test.ts:95-131, 151-192, 194-283` |
| 代码块悬停显示（初始隐藏、整块任意行、块内不重绘、直接切换、linger、重入取消、`clearHover`、`keepMs<=0`、always/tmux 回退） | `test/transcript-code-block-copy.test.ts:719-1119` |
| Present 块悬停显示（标题/文件行、linger、跨块/跨代码块切换、`clearHover`、`keepMs<=0`、always） | `test/transcript-view-extras.test.ts:593-722, 831-849` |
| 点击不变（隐藏状态点击代码块/Present、空块、标签复制、标题不复制、相邻点击） | `test/transcript-code-block-copy.test.ts:918-1004`；`test/transcript-view-extras.test.ts:724-784`；`test/app-transcript-mouse.test.ts:245-333, 472-635` |
| 偏移与缓存（共享标签、折叠步骤、resize 折行、缓存复用、无旧提示残留） | `test/transcript-code-block-copy.test.ts:590-638, 1032-1119`；`test/transcript-view-extras.test.ts:724-829` |
| 应用端到端（hover 初始隐藏→移动显示→点击复制与反馈，焦点/日志/followups 不变） | `test/app-transcript-mouse.test.ts:245-333, 472-635` |
| 文档同步 | `docs/feature-catalog/03-transcript.md`、`zh-CN/03-transcript.md`、`13-keyboard-and-mouse.md`、`zh-CN/13-keyboard-and-mouse.md`、`docs/visual-style-guide/05-persistent-areas.md`、`zh-CN/05-persistent-areas.md`；`git grep` 确认相关章节已无旧 `· click to copy` / muted 提示残留 |

**安全预检**
- 新增行仅含 i18n 文案值、渲染/悬停状态逻辑、类型与注释，无硬编码 secret、无 SQL/shell 拼接、无未校验外部输入直接使用。
- 控制序列/ANSI：提示文本来自 `src/i18n/en.ts` 并经 `theme.accent`；`TranscriptView.renderEntry`/`renderDraft` 统一经 `sanitizeLines`（`sanitizeLine`）处理，颜色关闭主题输出无 ANSI（测试断言 `\u001b` 不存在）。
- 宽度越界：`applyAssistantCodeHints` 用 `truncateToWidth` + 剩余宽度判定，`renderPresentedBlock` 用单行 `truncateToWidth`；测试覆盖 120/80/40/20 及 64/48/30/12/4/1 宽度。
- 文本截断/空载荷/剪贴板：空或纯空白代码块点击仍不触发 `onCopyCode`（`target.text.trim() !== ''` 未改）；Present 空路径与标签空载荷路径未改；点击路径未新增写入。
- 结论：无 Critical/Important 安全问题。

## 五轴审查
- Correctness: none - 文案、样式、悬停状态机（初始隐藏/移入即显示/块内不重绘/直接切换/linger/`clearHover`/`keepMs<=0`/always 与 tmux/zellij/screen 回退）、重叠区域（Assistant 标签与代码块同时生效/切换）、隐藏态点击、空块、共享标签、折叠步骤、resize 折行、缓存复用与旧提示清理均与 PLAN/SPEC 一致；全量门禁全绿。
- Readability: none - 命名与注释清楚，`buildAuxHoverRegions`/`hoveredAuxAt` 与既有 `buildHoverRegions`/`hoveredLabelAt` 结构对称，无调试残留或死代码。
- Architecture: none - 复用现有 `Theme`/`I18n`/`Markdown` 缓存与 `TranscriptView` 悬停管线；提示显隐通过渲染参数传入，不写入解析缓存；依赖方向与 `src/ui`、`src/core` 分层一致，无新增依赖。
- Security: none - 见上方安全预检。
- Performance: 悬停切换不重跑 Markdown lexer/解析（`CachedMarkdown.assistantRender` 保存无提示基础行与 codeBlocks，`parseSource` 有界缓存 `MAX_PARSED_SOURCES = 256`、`markdownCache` 上限 `MAX_MARKDOWN_CACHE = 512`）；悬停只失效受影响 entry 及之后的块，后续块命中 block cache 复用；`renderStats` 测试确认稳定渲染 `renderedBlocks === 0`。仅有一项可选微优化，见 Suggestion。

## TDD checks
- History and ownership: pass - `git log` 顺序为 `99875e8`(PLAN) → `26df226`(test) → `a30cecf`(feat) → `bee0aac`(docs)；`git diff a30cecf..HEAD --name-only -- test/` 为空，实现与文档提交均未改测试；测试提交仅含 5 个测试文件，实现提交仅含 5 个 `src/` 文件。
- Evidence: pass - 已记录的实现前 RED：4 个目标测试文件 exit 1（65 tests, 33 fail：旧 i18n 值、`· click to copy` 与 muted 样式、hover 初始未隐藏、always/Present 提示缺失等）与 `test/app-transcript-mouse.test.ts` exit 1（8 tests, 4 fail：hover 初始未隐藏 Presented/代码块/空块提示）；本次在 HEAD 复跑目标 4 文件 exit 0（65/65）、app mouse exit 0（8/8）、全量 `npm test` exit 0（2025/2025），与 GREEN 记录一致。
- Test quality: pass - 测试通过 `TranscriptView`、`renderPresentedBlock`、`renderAssistantBlockDetailed`、`I18n` 等公开契约断言可观察输出与 `handleMouse` 返回值；覆盖 SPEC A1–A8 未被本需求改变的约束与 PLAN Test contract 全部条目；仅用 `FakeScheduler` 注入时钟（既有测试模式），未 mock 被测单元、无同义反复、无测试专用生产分支；`renderStats` 为公开 getter，用于验证 PLAN 的增量渲染要求。
- Overfitting: pass - 实现为通用的按目标索引选择 `AssistantCodeHintSelection` 与 `showCopyHint` 布尔参数，无硬编码测试文案/路径/宽度特例；自定义 i18n 目录（`tap to copy`）与 Colorless/Color 主题测试通过。
- Test changes: none - 测试变更全部在 `26df226` 测试提交中先于实现落地；实现及之后提交未再改测试。

## Findings
### Critical
- none

### Important
- none

### Suggestion
- [ ] `src/ui/assistant-code-blocks.ts:327-328` - 在 hover 模式无悬停目标（`selection` 为空 `Set`）时，`applyAssistantCodeHints` 仍无条件 `[...render.lines]`、`[...render.codeBlocks]` 克隆并计算 `theme.accent(...)`，即使没有任何块需要加提示；流式草稿每次更新或大段 assistant 正文渲染都会产生可避免的 O(行数) 数组拷贝与字符串构造。建议在 `selection !== 'all' && selection.size === 0` 时直接返回输入（相应将 `AssistantMarkdownRender` 的 `lines`/`codeBlocks` 放宽为 `readonly` 或原样传递），并把 `hint` 计算延迟到首个命中块再执行。

## Verdict
- [x] Approve (no items to fix)
- [ ] Request changes (Critical or Important items exist)
