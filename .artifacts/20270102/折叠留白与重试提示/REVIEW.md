# Review - 折叠留白与重试提示

> 日期：2027-01-02 | 基线：`aa43b04` | 审查范围：`ad5973e`（分支 `feat/tui-collapse-retry-hint`）

## Phase status
| Phase | Status | Notes |
|---|---|---|
| P1 `llm/retry-started` 提示 | completed | 测试提交 `01e96c0`（`test/transcript-retry.test.ts` 追加 6 个用例）先于实现提交 `76ed12a`（仅改 `src/adapters/dsh/transcript-fold.ts`、`src/core/transcript/types.ts`、`src/i18n/en.ts`）。`affectsTranscript` 已纳入 `llm/retry-started`（`src/adapters/dsh/transcript-fold.ts:294`）；折叠逻辑只接受正安全整数 `retry`（`src/adapters/dsh/transcript-fold.ts:1104`），生成 `level: 'info'`、`messageKey: 'notice.retryStarted'`、`params.retry` 的 notice，并在 `turnOpen` 时 `markTurn`；文案键与英文文案落在 `src/core/transcript/types.ts:460`、`src/i18n/en.ts:77`。满足 SPEC A1–A2。 |
| P2 折叠态工具行两行占位 | completed | 测试提交 `9e51c30`（新建 `test/transcript-live-tool-layout.test.ts`，18 个用例）先于实现提交 `7c3baec`（仅改 `src/ui/transcript-view.ts`）。实现在 `render()` 的所有正常返回路径调用 `syncToolTrailingPadding()`（`src/ui/transcript-view.ts:1000,1007,1013,1056`），触发条件为进行中轮、思考折叠、最后非空渲染块为非草稿工具块（`src/ui/transcript-view.ts:1061`），占位只追加到 `flat` 尾部，不改 `blockEnds`、块缓存、命中/hover 区域（`src/ui/transcript-view.ts:1086`）。满足 SPEC A3–A5。 |
| P3 文档拆分与功能目录同步 | completed | 测试提交 `34ac2d4`（`test/version-change-docs.test.ts` 新增/扩展 5 处断言）先于文档提交 `ad5973e`（仅改 4 个文档）。`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md:87-88` 拆为 `6.1.1`（`✅`，含 `llm/retry-started`、`notice.retryStarted`、自动化测试证据）与 `6.1.2`（`🟥`，保留统一交付/重试行/工具行显示与查看入口未实现说明），`6.2` 仍为 `⏸️`；结论/基线与 `docs/version-changes/v0.1.1/README.md:17` 统一引用 `2.6.1.2`；功能目录 03 中英文均记录 retry notice 与折叠思考下工具行末尾两行占位（`docs/feature-catalog/03-transcript.md:97,119-121`、`docs/feature-catalog/zh-CN/03-transcript.md:97,119-121`）。满足 SPEC A6。 |

### Acceptance criteria mapping
| 验收标准 | 对应测试/实现证据 |
|---|---|
| A1 | `test/transcript-retry.test.ts:104`（单条 info notice、params、归属当前轮）、`:123`（多次重试顺序与独立 key）、`:210`（渲染文案与宽度）；实现 `src/adapters/dsh/transcript-fold.ts:1104-1110`、`src/i18n/en.ts:77` |
| A2 | `test/transcript-retry.test.ts:145`（单独到达、重复 seq 幂等）、`:161`（缺/0/负/小数/字符串 retry 忽略且不抛错）、`:189`（attempt/retry 折叠不受干扰、成功后保留）；`affectsTranscript` 于 `src/adapters/dsh/transcript-fold.ts:294` |
| A3 | `test/transcript-live-tool-layout.test.ts:77`（running/ok 工具尾恰好两空行）、`:92`（草稿出现/消失/空草稿总行数不变，工具行 + 空行 + `Thinking…`） |
| A4 | `test/transcript-live-tool-layout.test.ts:135`（展开思考不占位）、`:158`（可见草稿内容不占位）、`:182`（always fold 强制折叠仍占位）、`:206`（已结束轮）、`:217`/`:229`/`:243`（用户/助手正文/notice 结尾不占位） |
| A5 | `test/transcript-live-tool-layout.test.ts:257`（spinner 动画帧行数/末尾空行稳定）、`:277`（80/120/30 宽度 `visibleWidth <= width`、关闭颜色无 ANSI）；既有命中/复制路径未改动，全量既有测试通过 |
| A6 | `test/version-change-docs.test.ts:420`（6.1.1/6.1.2/6.2 拆分与描述）、`:571`（结论/基线 `2.6.1.2` 引用）、`:247`（README 摘要）、`:620`/`:663`（功能目录 03 EN/ZH 行为描述） |

## Verification

在 worktree `/home/gnimux/workspace/dsh-jing-tui-collapse-retry-hint` 下由审查者独立执行：

| 命令 | 退出码 | 输出摘要 |
|---|---|---|
| `npm test` | 0 | `tsc -p tsconfig.json` 构建成功；`tests 1959` / `pass 1959` / `fail 0` |
| `npm run typecheck` | 0 | `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit` 通过 |
| `npm run lint` | 0 | `biome lint .`，`Checked 342 files ... No fixes applied.` |
| `npm run format:check` | 0 | `biome format .`，`Checked 342 files ... No fixes applied.` |
| `npm run arch:check` | 0 | `arch check passed (158 source files, 341 total files, zero baseline)` |

审查者独立复现红/绿证据（用 `git archive <commit>` 解包到临时目录并复用 node_modules，运行对应目标测试）：

| 提交 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| `01e96c0`（P1 test） | `npx tsx --test test/transcript-retry.test.ts` | 1 | `ERR_ASSERTION`：红线为缺失 `notice.retryStarted` 渲染断言失败（非编译/导入错误） |
| `76ed12a`（P1 impl） | `npx tsx --test test/transcript-retry.test.ts` | 0 | `tests 9` / `pass 9` / `fail 0` |
| `9e51c30`（P2 test） | `npx tsx --test test/transcript-live-tool-layout.test.ts` | 1 | `ERR_ASSERTION`：`actual: 0, expected: 2`（尾部空行数） |
| `7c3baec`（P2 impl） | `npx tsx --test test/transcript-live-tool-layout.test.ts` | 0 | `tests 18` / `pass 18` / `fail 0` |
| `34ac2d4`（P3 test） | `npx tsx --test test/version-change-docs.test.ts` | 1 | 断言失败：文档缺少 `llm/retry-started` 与 6.1 拆分描述 |
| `ad5973e`（P3 docs） | `npx tsx --test test/version-change-docs.test.ts` | 0 | `tests 26` / `pass 26` / `fail 0` |
| `01e96c0` / `9e51c30` / `34ac2d4` | `npm run typecheck` | 0 / 0 / 0 | 三个测试提交均可编译/类型检查通过 |

## TDD checks
- History and ownership: pass - `git log --oneline aa43b04..HEAD` 依次为 `385966e`（PLAN/SPEC）→ `01e96c0`（P1 测试）→ `9e51c30`（P2 测试）→ `76ed12a`（P1 实现）→ `7c3baec`（P2 实现）→ `34ac2d4`（P3 测试）→ `ad5973e`（P3 文档）。两个测试提交均先于其对应实现提交（P1/P2 测试均先落地，随后实现按 P1→P2 提交，每阶段测试提交单独类型检查通过）；实现提交 `76ed12a`、`7c3baec` 只改 `src/`，文档提交 `ad5973e` 只改 `docs/`，三个测试提交只改 `test/`，实现/文档提交无任何测试文件改动；测试只增未删，未弱化或跳过既有测试（`test/transcript-retry.test.ts` 仅调整 `notices` 辅助函数类型收窄）。
- Evidence: pass - 上述目标测试红/绿证据已由审查者独立复现（红退出码 1 且为断言失败；绿退出码 0：P1 9/9、P2 18/18、P3 26/26），全量 `npm test` 1959/1959 通过，`typecheck`/`lint`/`format:check`/`arch:check` 全部退出码 0。
- Test quality: pass - 测试通过公开接口（`applySessionEvent`、`TranscriptView.setState`/`render`/`setStepsView`/`setThinkingExpanded`、`createStreamDraft`/`applyStreamFrame`）观察条目与渲染行，未访问私有字段、未 mock 被测单元、无同义反复断言；SPEC A1–A6 与 PLAN 共享契约/Test contract 均可映射到具体用例（见上表）。
- Overfitting: pass - 生产代码无测试专用分支或硬编码测试输入；`retry` 校验为通用的正安全整数判断，占位条件基于通用渲染块/折叠状态判定而非用例特征。
- Test changes: none

## Five-axis review
- Correctness: none. 折叠校验、幂等、归属与保留语义符合 A1–A2；占位逻辑覆盖快路径、动画路径与全量重建路径，草稿出现/消失/空草稿/展开/always fold/结束轮/非工具尾行为与 A3–A4 一致；宽度、无颜色、spinner 帧与缓存统计不受占位影响。
- Readability: none. 辅助方法命名与注释清楚，修改集中在 `render()` 末尾与 `transcript-fold.ts` 既有分支，无调试残留。
- Architecture: none. `llm/retry-started` 折叠位于 `src/adapters/dsh/`，类型在 `src/core/transcript/types.ts`，文案在 `src/i18n/en.ts`，渲染在 `src/ui/transcript-view.ts`；未新增依赖或跨层导入，`arch:check` 通过。
- Security: none. 新增行无硬编码密钥、SQL/shell 拼接或未校验请求输入；`llm/retry-started` 载荷只按正安全整数窄化后作为 number 参数渲染，畸形载荷忽略且不抛错；未涉及认证/权限/上传/外部集成。
- Performance: none. 占位追加为 `flat` 尾部 O(1) 操作；`shouldReserveToolPadding()` 仅从末尾向前扫描到最后一个非空块，未引入全量重算或新的缓存失效。

## Findings
### Critical
none

### Important
none

### Suggestion
none

## Verdict
- [x] Approve (no items to fix)
- [ ] Request changes (Critical or Important items exist)
