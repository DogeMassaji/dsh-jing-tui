# Review - 排队消息打断与排序

> 审查范围：`931a8e8..HEAD`（`3bd5b09` 诊断、`1698c5c` 测试、`d451279` 修复）。审查者未实现本改动、未编写测试，审查期间未修改源码、测试或文档；仅提交本 `REVIEW.md`。

## Phase status

| Phase | Status | Notes |
|---|---|---|
| DIAGNOSE | completed | `3bd5b09` 新增 `.artifacts/20270101/排队消息打断与排序/DIAGNOSE.md`：现象、复现、根因（`src/app/tui-app.ts:1348-1369`、`src/ui/message-view.ts:138`、`src/ui/help-modal.ts:29`、`src/app/session-presentation-store.ts:388-393`）、修复方案、测试契约、影响面齐全，与基线代码一致。 |
| TEST | completed | `1698c5c` 仅改 6 个测试文件，先于实现提交。覆盖 DIAGNOSE 测试契约 5 项；RED 复验 exit 1，131 tests / 121 pass / 10 fail，全部为断言失败、无编译/导入错误。 |
| FIX | completed | `d451279` 改 5 个源码文件与 10 个文档文件，无测试文件改动。定向 9 文件 197 pass / 0 fail；typecheck/lint/format exit 0；全量 `npm test` exit 1，仅剩 3 项基线失败（见下）。文档同步存在 `07-session-tree-and-branching.md` 残留，见 Important；FIX 轮已在 `31f33b0` 修复并由测试作者在 `33dddf4` 补齐回归覆盖。 |

### 验收与 Test contract 映射

| DIAGNOSE 契约条目 | 对应测试 / 证据 |
|---|---|
| 主进程 running 且有 pending 时，`esc` 先按 FILO 取消 pending、不中断 agent；清空后再 `esc` 才 `agent.cancel` | `test/app-shortcuts.test.ts:489`；`test/app-e2e-core.test.ts:717` |
| 主进程 idle/stopped 且有 pending 时 `esc` 取消 pending；清空后仍保留双击 `Esc` 分支语义 | `test/app-shortcuts.test.ts:531` |
| 主界面 `ctrl+z` 不再取消 pending；`/bg` 内 `ctrl+z` 全屏切换不变、`esc` 仅关闭弹层 | `test/app-shortcuts.test.ts:605`；`test/app-e2e-core.test.ts:717`；`test/app-e2e-background.test.ts:1665` |
| pending 行提示 `esc undo`；`/help` 全局区去掉 `ctrl+z` 撤销 pending，`esc` 说明覆盖 pending 取消与中断 agent | `test/transcript-view.test.ts:127`、`:146`；`test/help-modal.test.ts:124`；`test/app-e2e-core.test.ts:717` |
| 同 `afterSeq` 下 pending 在后续 notice 前、先 notice 后 pending 保持创建顺序、notice 之间按创建顺序；App 层忙碌退出警告排在 pending 之后 | `test/session-presentation-store.test.ts:104`、`:131`；`test/app-e2e-core.test.ts:843` |
| `ctrl+q` 对未完成工作（含未取消 pending）的拒绝语义不变 | 实现未改 `src/app/tui-app.ts:1979` 与 `src/core/session/park-decision.ts`；`test/app-e2e-core.test.ts:843` 验证有 pending 时仍出现 `Cannot exit the current session while it is still working.`；`test/app-exit-session.test.ts:573` 覆盖 pending 存在时拒绝并在 claim 后可退出 |

## Verification

审查者实际执行（仓库工作区，HEAD `d451279`；RED 在临时 detached worktree `1698c5c` 复验后已清理）：

| Command | Exit code | Key output |
|---|---|---|
| `./node_modules/.bin/tsx --test test/app-shortcuts.test.ts test/app-e2e-core.test.ts test/app-e2e-background.test.ts test/help-modal.test.ts test/transcript-view.test.ts test/session-presentation-store.test.ts`（在 `1698c5c` worktree 中，RED 复验） | 1 | `tests 131` / `pass 121` / `fail 10`；10 项失败均为 `AssertionError`（esc FILO、idle queued、`ctrl+z` 主界面、busy 警告顺序、`/bg`、help 全局 `ctrl+z`、pending `esc undo` 提示、overlay same-afterSeq 等），无编译/导入错误 |
| `./node_modules/.bin/tsx --test test/app-shortcuts.test.ts test/app-e2e-core.test.ts test/app-e2e-background.test.ts test/help-modal.test.ts test/transcript-view.test.ts test/session-presentation-store.test.ts test/app-exit-session.test.ts test/session-adapter.test.ts test/i18n.test.ts`（GREEN 定向 9 文件） | 0 | `tests 197` / `pass 197` / `fail 0` |
| `npm run typecheck` | 0 | `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit` 通过 |
| `npm run lint` | 0 | `Checked 338 files in 149ms. No fixes applied.` |
| `npm run format:check` | 0 | `Checked 338 files in 106ms. No fixes applied.` |
| `npm test` | 1 | `tests 1865` / `pass 1862` / `fail 3`；失败均在 `test/version-change-docs.test.ts`：`item 4.8 reflects cordis_inspect cleanup and the absence of the mcp-manager host row`、`item 4.12 reflects the Office document tool migration`、`unimplemented TUI feature rows remain 🟥` |

**全量测试基线说明**：`git diff --stat 931a8e8..HEAD -- test/version-change-docs.test.ts docs/version-changes/` 输出为空，`git show --stat 931a8e8` 显示基线提交只改了 `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md`；本次诊断、测试、修复三个提交均未触及 `docs/version-changes/` 或 `test/version-change-docs.test.ts`（该测试文件最近提交为范围外的 `04a7aea` / `d2f3a81`）。因此这 3 项失败是相对审查基线 `931a8e8` 已存在的基线问题，不是本次改动引入，也不计为本缺陷修复的缺陷；除这 3 项外全量其余 1862 项通过。

**安全预检（新增 diff 逐行）**：新增内容仅包含按键路由（`src/app/tui-app.ts`）、局部行排序比较器（`src/app/session-presentation-store.ts`）、i18n/帮助文案与文档；无硬编码密钥、无 SQL/shell 字符串拼接、无未校验请求输入直接使用，不涉及鉴权/上传/外部集成，未发现安全问题。

## 五轴检查

| Axis | Result |
|---|---|
| Correctness | 代码行为满足 DIAGNOSE 测试契约，全部对应测试通过；1 项 Important 文档行为描述残留（见下） |
| Readability | 1 项 Suggestion（排序比较器缺少负 `seq` 语义说明，见下）；源码命名与流程清晰，无调试残留或死代码 |
| Architecture | none — 复用既有按键路由、`SessionPresentationStore` 排序与 `BranchController` 保护条件；`undoPending` 仍走既有 DSH inbox 删除与 notice 路径；未引入新抽象或依赖 |
| Security | none — 见安全预检；无新增输入解析、网络、文件或命令执行面 |
| Performance | none — 仅在同 `afterSeq` 时增加一次 `entry.seq` 比较，排序复杂度仍为 O(n log n)；`esc` 路径 O(1) 检查加既有同步 pending 更新，无新增 I/O 或无界增长 |

## TDD checks

- **History and ownership**: pass — 提交顺序为 `3bd5b09`（docs 诊断）→ `1698c5c`（`test(app): cover pending esc priority and overlay ordering`）→ `d451279`（`fix(app): prioritize pending cancellation on esc and order overlay rows #fix`），测试先于实现；`git show --name-only --format= d451279 -- 'test/*'` 输出为空，修复提交仅含 5 个源码文件与 10 个文档文件，无测试文件改动；审查者为独立上下文，未参与实现或测试编写。
- **Evidence**: pass — 审查者在 `1698c5c` 临时 worktree 复跑 RED，exit 1，131 tests / 121 pass / 10 fail，全部断言失败且名称与记录一致；HEAD 定向 9 文件 GREEN exit 0，197 pass / 0 fail；typecheck/lint/format 均 exit 0；全量 `npm test` exit 1 的 3 项失败已核对为范围外基线问题（见 Verification），其余 1862 项通过。
- **Test quality**: pass — 测试通过公开行为断言：真实 `App`/`DshRuntime`/FakeAgent 的屏幕文本、`agent.inbox.nextStep/nextTurn`、`agent.cancels`、`DefaultsStore` 设置、`SessionPresentationStore.state.entries` 顺序与 `HELP_SECTIONS`/i18n 文案；未断言私有方法或内部字段，未 mock 被测单元，未引入测试专用生产分支；DIAGNOSE 测试契约逐条有测试映射（见上表）。未发现测试侧的 Critical/Important 问题。
- **Overfitting**: pass — 实现按契约通用处理：`pendingSubmissions.length > 0` 即优先取消最新 pending，`b.entry.seq - a.entry.seq` 基于既有 `seq = -localSeq` 创建顺序，无硬编码测试消息、测试 id、屏幕文本分支或特判；帮助与文档改动为通用配置/i18n。
- **Test changes**: 测试文件改动集中在 `1698c5c`：`test/app-e2e-background.test.ts`、`test/app-e2e-core.test.ts`、`test/app-shortcuts.test.ts`、`test/help-modal.test.ts`、`test/session-presentation-store.test.ts`、`test/transcript-view.test.ts`，均为契约变化对应的断言更新/新增（`esc undo`、主界面 `ctrl+z` 不再撤销 pending、help 全局移除 `ctrl+z`、同 `afterSeq` 排序），未削弱既有断言；`d451279` 实现提交无任何测试改动。

## Findings

### Critical

- 无

### Important

- [x] `docs/feature-catalog/07-session-tree-and-branching.md:27,38`（及中文 `docs/feature-catalog/zh-CN/07-session-tree-and-branching.md:27,38`）— 行为说明与修复后实现不一致：第 38 行仍写“当前会话运行中或仍有 pending 插话/排队消息时，`/fork` 与双击 `Esc` 均不打开列表，并提示 `Finish or interrupt the current turn before branching.`”，但修复后 `src/app/tui-app.ts:1356-1360` 在主界面存在 pending 时优先消费 `Esc` 并按 FILO 取消最新一条 pending，既不进入 `BranchController.handleEditorEscape()` 的 busy 提示，也不启动双击计时；只有 `/fork` 仍保留该分支忙碌提示。第 27 行列举双击 `Esc` 打开分支的条件时也未写明“无 pending 消息”，会与已更新的 `docs/feature-catalog/13-keyboard-and-mouse.md:34`、`docs/feature-catalog/04-input-completion-and-attachments.md:81` 矛盾。建议：同步更新中英文 07 文档 §7.2，在第 27 行条件补充无 pending 消息，并将第 38 行拆分说明：`/fork` 在运行中/有 pending 时仍提示 `Finish or interrupt...`；主界面有 pending 时按 `Esc` 是逐条取消 pending（FILO），不展示该提示、需 pending 清空后才进入原有中断/双击分支逻辑。（已修复：`31f33b0` 同步中英文 07 §7.2。）

### Suggestion

- [x] `src/app/session-presentation-store.ts:391-393` — 比较器 `a.afterSeq - b.afterSeq || b.entry.seq - a.entry.seq` 依赖 `seq = -localSeq`（越早创建 `seq` 越大）这一非直观约定，当前无注释说明为何是降序相减，后续重构容易写反导致排序回归；建议补一行注释（如 `// seq = -localSeq, so descending seq keeps creation order`），便于维护。非阻塞。（已修复：`31f33b0` 补充说明注释。）
- [x] `test/app-e2e-core.test.ts:843` — 新增的 busy 警告顺序测试只验证了“仍有 pending 时 `ctrl+q` 会被拒绝并显示警告”，未验证 DIAGNOSE 根因中所述的“按 `esc` 取消 pending 后 `ctrl+q` 恢复可退出/不再被该 pending 拦截”的端到端闭环（现有 `test/app-exit-session.test.ts:573` 覆盖的是 pending 被 claim 后的恢复路径）；建议由独立测试作者补充该断言（先 `esc` 清空 pending 再按 `ctrl+q` 验证不再出现 busy 警告并可退出），不要由修复者内联修改测试。非阻塞。（已修复：测试作者独立提交 `33dddf4` 新增回归用例 `esc clears pending so ctrl+q exits the session without the busy warning`。）

## FIX 记录（单轮 FIX，无二次 REVIEW）

| 项 | 状态 | 证据 |
|---|---|---|
| 单轮 FIX：Important 文档 07、Suggestion 排序注释、Suggestion 缺失回归测试 | fixed | `31f33b0`（仅 3 个 docs/src 文件，无测试改动）+ 测试作者独立提交 `33dddf4`（仅 `test/app-e2e-core.test.ts`）；FIX 后门禁复跑见下 |

- Important：`docs/feature-catalog/07-session-tree-and-branching.md` 与 `docs/feature-catalog/zh-CN/07-session-tree-and-branching.md` §7.2 第 27 行补齐“无 pending 消息”，第 38 行拆分 `/fork` 忙碌提示与主界面 `Esc` 优先按 FILO 取消 pending 的说明。
- Suggestion 1：`src/app/session-presentation-store.ts:391-393` 增加 `seq = -localSeq` 降序比较注释。
- Suggestion 2：测试作者在 `33dddf4` 向 `test/app-e2e-core.test.ts` 新增 `esc clears pending so ctrl+q exits the session without the busy warning`，覆盖 pending 清空后 `ctrl+q` 退出且不再出现 busy 警告；定向 `test/app-e2e-core.test.ts` 20/20 通过、exit 0。
- FIX 后验证（主线程复跑）：`./node_modules/.bin/tsx --test test/app-shortcuts.test.ts test/app-e2e-core.test.ts test/app-e2e-background.test.ts test/help-modal.test.ts test/transcript-view.test.ts test/session-presentation-store.test.ts test/i18n.test.ts test/app-exit-session.test.ts test/session-adapter.test.ts` exit 0（`tests 198` / `pass 198` / `fail 0`）；`npm run typecheck` / `npm run lint` / `npm run format:check` 均 exit 0；全量 `npm test` exit 1（`tests 1866` / `pass 1863` / `fail 3`），仍仅剩前述范围外基线问题，其余 1863 项通过。

## Verdict

- [x] Approve (no items to fix after one FIX round)
- [ ] Request changes (Critical or Important items exist)
