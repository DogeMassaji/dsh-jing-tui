# Review - 后台归档与恢复快捷键

> 审查范围：`2bcfa84..19a0e93`（当前 HEAD `19a0e93`），无 `SPEC.md`，以 `PLAN.md` 的共享契约与 Test contract 为准。
> 说明：工作区中无关未提交修改 `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.1.md` 未触碰、未纳入本审查；本次仅写入本 `REVIEW.md`，未修改 `src/`、`test/`、`docs/`，未提交 git。

## Phase status
| Phase | Status | Notes |
|-------|--------|-------|
| P1 `/bg` 会话归档取消二次确认 | completed | 共享契约 1、2 均已由测试覆盖并通过。`ffe8d12`（test）先于 `654228a`（feat）；实现移除 `archiveBackgroundSession` 的 `confirmBackground` 调用并删除仅供确认使用的 `command.bg.archiveTitle` / `command.bg.archiveHint`，保留当前会话保护、注册表缺失提示、异常处理与 `notice.session.archived`。`deleteWorkspaceRow` 的 `Alt+D` 确认流程未改动。目标测试 28/28，全量 1768/1768。 |
| P2 `/resume` 删除快捷键改为 `Ctrl+D` | completed | 共享契约 3、4 均已由测试覆盖并通过。`890eed9`（test）先于 `7131a3d`（feat）；实现仅响应 `ctrl+d`，`d` / `Delete` 不再移除；底部提示改为 `ctrl+d remove`，帮助 Session views 行改为 `ctrl+d`；全局帮助的 `ctrl+d` 退出条目不受影响。目标测试 84/84，全量 1768/1768。 |
| 文档同步 | partial | `19a0e93` 同步了 10 个 feature-catalog / visual-style-guide（含 zh-CN）文件，但仍有与本次行为直接冲突的残留文案/示例（见 Important findings），且未触碰无关脏文件。 |

### 契约映射（共享契约与 Test contract -> 测试 / 实现）
| 契约 | 测试映射 | 实现映射 |
|------|----------|----------|
| 共享契约 1：非当前会话归档无确认直接执行、传 `{ stopActivity: true }`、发 `notice.session.archived`；当前会话拒绝 | `test/background-controller.test.ts:429`（直接归档、无弹层、`archiveCalls` 含 options、notice level）；`:456`（当前会话拒绝、无 registry 调用）；`test/app-e2e-background.test.ts:838`（`Ctrl+D` 后无 `Archive this session?`、行消失、`archivedCalls`） | `src/app/background-controller.ts:639` |
| 共享契约 2：移除工作区仍先确认；取消不 `delete`；确认后删除并 `notice.workspace.deleted` | `test/background-controller.test.ts:362`（确认/取消与 notice）；`test/app-e2e-background.test.ts:688`（`Alt+D` 出现 `Remove this workspace?`，Esc 取消不改状态，确认后移除） | `src/app/background-controller.ts:604`（未改动） |
| 共享契约 3：`/resume` 仅 `Ctrl+D` 移除非当前项、重排/相邻光标/分组标题规则；当前行仅提示 `keepCurrent`；`d` / `Delete` 不触发移除 | `test/resume-modal.test.ts:479`、`:503`、`:528`、`:550`、`:568`；`test/app-resume.test.ts:1018`（`d`/`Delete` 持久化不变，`Ctrl+D` 移除且不退出）、`:1083`（持久化与再访问重记）、`:1157`（当前行保护与 `Ctrl+X`）、`:1255`（移除清 dock 状态） | `src/ui/resume-modal.ts:119`（`:151` 仅匹配 `ctrl+d`，`:312` 移除逻辑不变） |
| 共享契约 4：底部提示 `ctrl+d remove` 且无 `d/delete remove`；帮助 Session views 移除行为 `ctrl+d`，旧键不在键位集合 | `test/resume-modal.test.ts:568`、`:664`（提示文案/宽度/无 ANSI）；`test/help-modal.test.ts:32`（`ctrl+d` 行、无 `d / delete`） | `src/i18n/en.ts:336`；`src/ui/help-modal.ts:88` |

- Test contract 中“分组首项删除后光标跟随重排后的相邻项”“删除后分组标题按规则消失”由 `test/resume-modal.test.ts:528`、`:550` 覆盖。
- Test contract 中“端到端 `/resume` 用 `Ctrl+D` 移除并持久化”“旧 `d` 测试改为 `Ctrl+D`”“当前会话保护改用 `Ctrl+D`”由 `test/app-resume.test.ts:1018`、`:1083`、`:1157` 覆盖。
- 边界：`test/app-resume.test.ts:1018` 明确断言弹层聚焦时 `Ctrl+D` 不退出应用；`test/help-modal.test.ts:32` 断言旧 `d / delete` 不再出现在帮助键位集合。

## 门禁证据
| 命令 | 退出码 | 关键输出 |
|------|--------|----------|
| `npm run typecheck` | 0 | `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit` 通过，无报错 |
| `npm test` | 0 | `tests 1768`、`pass 1768`、`fail 0`、`cancelled 0`、`skipped 0`、`todo 0` |
| `npm run lint` | 0 | `Checked 331 files in 146ms. No fixes applied.` |
| `npm run format:check` | 0 | `Checked 331 files in 83ms. No fixes applied.` |
| `npm run arch:check` | 0 | `arch check passed (156 source files, 330 total files, zero baseline)` |
| `npm run pack:check` | 0 | `pack check passed: dist imports resolved in minimal profile, tarball clean` |
| `npx tsx --test test/background-controller.test.ts test/app-e2e-background.test.ts` | 0 | `tests 28`、`pass 28`、`fail 0` |
| `npx tsx --test test/resume-modal.test.ts test/help-modal.test.ts test/app-resume.test.ts` | 0 | `tests 84`、`pass 84`、`fail 0` |

### 已记录的 TEST/BUILD 红绿证据核对
- P1 测试提交 `ffe8d12` 红：记录为退出码 1，28 项中 26 pass / 2 fail（归档非当前会话仍打开确认弹层、e2e 出现 `Archive this session?`）。与 `ffe8d12` 的测试 diff 及 `2bcfa84` 旧实现（`archiveBackgroundSession` 调用 `confirmBackground`、测试新增 `archiveCalls` / 无弹层断言）一致；失败为行为断言而非编译/harness。
- P1 实现提交 `654228a` 绿：记录为同命令退出码 0、28/28，`npm run typecheck` 0、`npm test` 1766/1766 0、`npm run lint` / `npm run format:check` 0；已独立复跑当前 HEAD 门禁与目标测试通过（全量测试数量因 P2 新增用例为 1768）。
- P2 测试提交 `890eed9` 红：记录为退出码 1，84 项中 72 pass / 12 fail（`Ctrl+D` 不移除、`d`/`Delete` 仍移除、提示/帮助旧键、端到端旧行为与持久化断言失败）。与 `890eed9` 测试 diff 及 `7131a3d` 前旧实现（`matchesKey(data, 'd') || matchesKey(data, 'delete')`、旧 hint 与 help 键）一致；失败为行为断言而非编译/harness。
- P2 实现提交 `7131a3d` 绿：记录为同命令退出码 0、84/84，`npm run typecheck` 0、`npm run lint` / `npm run format:check` 0、`npm test` 1768/1768 0；已独立复跑通过。
- 历史红灯状态未在旧提交上重新执行（避免改动工作区/临时检出），通过提交内容与旧实现静态核对；当前 HEAD 的绿灯门禁与目标测试均已独立复跑。

## 安全预检
- 新增行无硬编码 secret（`api_key` / `secret` / `token` / `password` 等直接赋值）。
- 无字符串拼接 SQL；无 shell 命令拼接/执行；无未验证输入直接使用。
- 变更仅涉及按键匹配（`matchesKey(data, 'ctrl+d')`）、删除确认弹层调用、i18n 文案键与静态帮助键位表。

## 五轴审查
- **Correctness**：实现行为符合共享契约 1–4，无发现；文档正确性问题见 Important findings。
- **Readability**：变更最小且直接，命名与既有风格一致；无死代码/调试残留；none。
- **Architecture**：变更沿用现有 controller/ports/uib modal/help 结构，边界未反转，未引入多余抽象层；none。
- **Security**：无输入校验、鉴权、日志泄漏、注入或越权文件访问问题；none（安全预检见上）。
- **Performance**：仅移除一次确认交互、替换按键匹配与静态文案，无循环 I/O、无额外查询或资源增长；none。

## TDD checks
- **History and ownership**：pass。提交顺序为 `2bcfa84`（PLAN）→ `ffe8d12`（P1 test）→ `654228a`（P1 impl）→ `890eed9`（P2 test）→ `7131a3d`（P2 impl）→ `19a0e93`（docs）。`git show --name-status` 确认两个实现提交只改 `src/`（P1：`src/app/background-controller.ts`、`src/i18n/en.ts`；P2：`src/i18n/en.ts`、`src/ui/help-modal.ts`、`src/ui/resume-modal.ts`），不含测试文件改动；docs 提交只改 `docs/`；实现之后无测试被弱化、跳过、删除（无 `.skip`/`.todo`/`only` 新增；P1/P2 测试 diff 中删除的旧断言均为被新契约取代的旧确认/旧键行为）。
- **Evidence**：pass。新行为测试先红后绿：`ffe8d12` 的失败为无确认弹层/直接归档行为断言，`890eed9` 的失败为 `Ctrl+D`/旧键/提示/帮助/持久化行为断言，非编译或 harness 错误；`654228a`、`7131a3d` 后目标测试分别 28/28、84/84 并通过全量门禁。当前 HEAD 全部门禁与目标测试已独立复跑（见门禁证据表）。
- **Test quality**：pass。测试通过公共接缝断言：`BackgroundController.workspaceActions()` + 注入的 workspace registry/DialogHost/Notice 记录、`ResumeModal.handleInput()/render()`、`HELP_SECTIONS` 导出数据、终端输入与 `DefaultsStore` 持久化。无被测单元 mock、无同义反复断言、无 test-only 生产分支；共享契约 1–4 及 P1/P2 Test contract 每条均有对应测试。
- **Overfitting**：pass。实现无测试专用分支、无硬编码测试输入；`ctrl+d` 对所有会话行统一处理，归档直接调用 registry 并对任意非当前行生效（仅受现有 current/registry 守卫约束）。
- **Test changes**：none（本次审查无需修改测试；发现均为文档同步问题，直接修复 docs 即可）。

## Findings
### Critical
- none

### Important
- [x] `docs/feature-catalog/06-session-management.md:39` 与 `docs/feature-catalog/zh-CN/06-session-management.md:39` - 同句已改为 `Ctrl+D`，但仍写 “pressing delete on it only shows ...” / “按删除只显示提示”，与共享契约 3（`d` 与 `Delete` 不再触发移除，只有 `Ctrl+D` 在当前行显示 `The current session stays in the list.`）冲突，读者会误以为 `Delete` 仍会显示提示。建议改为 “pressing `Ctrl+D` on it only shows `The current session stays in the list.`” / “按 `Ctrl+D` 只显示提示 `The current session stays in the list.`”（中英文同步）。
- [x] `docs/visual-style-guide/06-terminology-casing-and-copy.md:14`、`:23` 与 `docs/visual-style-guide/zh-CN/06-terminology-casing-and-copy.md:14`、`:23` - 仍以已删除的 `d/delete remove` / `d/delete` 作为键位提示示例，视觉规范与当前 UI（`/resume` 已改为 `ctrl+d remove`，帮助与弹层不再出现 `d/delete`）不一致，也与本次文档同步范围冲突。建议改用当前真实存在的多键提示示例（如 `pgup/pgdn move`、`backspace/delete remove`、`shift+tab/esc back`），键名小写示例改用 `pgup/pgdn` 或 `backspace/delete` 等现存键位（中英文同步）。

### Suggestion
- none

## FIX 记录
| 项 | 状态 | 证据 |
|----|------|------|
| 单轮 FIX（仅上述 2 项文档同步修复；无需改测试/实现） | fixed | `76a96bb` 同步修正中英文文档；FIX 后主线程复跑全部门禁退出码 0（见下） |

- Important #1：`docs/feature-catalog/06-session-management.md:39`、`docs/feature-catalog/zh-CN/06-session-management.md:39` 改为「pressing `Ctrl+D` on it only shows ...」/「按 `Ctrl+D` 只显示提示 ...」。
- Important #2：`docs/visual-style-guide/06-terminology-casing-and-copy.md:14,23`、`docs/visual-style-guide/zh-CN/06-terminology-casing-and-copy.md:14,23` 改用现存示例 `backspace/delete remove`、`shift+tab/esc back` 与 `backspace/delete`。
- FIX 后验证（主线程复跑）：`npm run typecheck`、`npm test`（1768 tests / 1768 pass / 0 fail）、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check` 全部退出码 0。
- 提交：`76a96bb docs(shortcuts): fix stale archive and resume docs #fix`（仅 4 个 docs 文件，不含 src/test）。

## Verdict
- [ ] Approve (no items to fix)
- [x] Request changes (Critical or Important items exist)

结论：P1/P2 行为实现、测试与全部门禁均通过，TDD invariants 成立；因文档同步仍有 2 处 Important 残留（仅 docs 文案/示例，不涉及 src/test），请求修复文档后由主线程提交。FIX 后 2 项 Important 已修复并复跑门禁全绿，无待办项。
