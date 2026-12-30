# Review - /bg 工作区会话分页与全屏切换

> 审查范围：`13adb26..HEAD`（`839e6cc`）｜分支：`feat/dsh-v0.2.3-alpha.2`｜审查方式：单次独立审查

## Phase status

| Phase | Status | Notes |
|---|---|---|
| P1 工作区会话分页与 `Ctrl+A` | completed | 纯树投影与弹层分页状态分工符合 PLAN；A1–A6、A11 及 P1 Test contract 均有行为测试覆盖，实现一致。 |
| P2 整屏 `Ctrl+Z` 切换 | completed | A7–A10 及 P2 Test contract 覆盖并通过；整屏下 `PgUp`/`PgDn` 存在边界缺陷（见 Important 1）。 |
| 文档同步（PLAN §3.4） | partial | 中英文 feature catalog 08/13 与 visual style 04 已与实现一致；feature catalog 02 中英文仍保留与整屏矛盾的描述（见 Important 2）。 |

### 验收与 Test contract 映射

P1/P2 共享契约 1–8 均由下列测试覆盖，未发现契约实现偏差。

| 验收项 | 实现位置 | 行为测试证据 |
|---|---|---|
| A1 | `src/ui/workspace-tree.ts:118-128`、`src/app/background-modal.ts:742-759` | `test/workspace-tree.test.ts:273`；`test/background-modal.test.ts:1098`；`test/app-e2e-background.test.ts:1201` |
| A2 | `src/app/background-modal.ts:560-569`、`:595-647`；`src/ui/workspace-tree.ts:50-53` | `test/background-modal.test.ts:1133`、`:1159`；`test/app-e2e-background.test.ts:1201` |
| A3 | `src/app/background-modal.ts:628-647` | `test/background-modal.test.ts:1133`、`:1159` |
| A4 | `src/app/background-modal.ts:614-623`、`:1128-1145` | `test/background-modal.test.ts:1182`、`:1216`；`test/app-e2e-background.test.ts:1201`（关闭重开） |
| A5 | `src/app/background-modal.ts:649-676` | `test/background-modal.test.ts:1264`、`:1293`、`:1315`、`:1328`；`test/app-e2e-background.test.ts:1201` |
| A6 | `src/ui/workspace-tree.ts:110-116`、`src/app/background-modal.ts:890-906` | `test/workspace-tree.test.ts:300`；`test/background-modal.test.ts:1370` |
| A7 | `src/app/background-modal.ts:339-365`、`:1057-1069`；`src/ui/layout.ts:38-41`、`:109-118` | `test/layout-status.test.ts:483`；`test/background-modal.test.ts:1409`、`:1500`；`test/app-e2e-background.test.ts:1302`、`:1517` |
| A8 | `src/app/background-modal.ts:398-402`；`src/app/tui-app.ts:406` | `test/background-modal.test.ts:1409`、`:1462`；`test/app-e2e-background.test.ts:1302`（resize）、`:1390`（四标签+重开） |
| A9 | `src/app/background-modal.ts:398-402`；`src/app/tui-app.ts:1365-1369` | `test/app-e2e-background.test.ts:1607` |
| A10 | `src/i18n/en.ts:189-190`、`:641`、`:656-689`；`src/ui/help-modal.ts:105-106` | `test/background-modal.test.ts:1397`、`:1521`；`test/help-modal.test.ts:124`（及原快捷键全集/键存在性断言）；全量既有回归测试通过 |
| A11 | `src/app/background-modal.ts:628-647`、`:1091-1110` | `test/background-modal.test.ts:1341` |

## 门禁与证据

### 本次独立复跑

| 命令 | 退出码 | 关键结果 |
|---|---|---|
| `npm run typecheck` | 0 | `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit` 无错误 |
| `npm test` | 0 | `tests 1823 / pass 1823 / fail 0 / skipped 0`（约 10.2s） |
| `npm run lint` | 0 | `Checked 333 files in 148ms. No fixes applied.` |
| `npm run format:check` | 0 | `Checked 333 files in 93ms. No fixes applied.` |
| `npm run arch:check` | 0 | `arch check passed (156 source files, 332 total files, zero baseline)` |
| `npm run pack:check` | 0 | `pack check passed: dist imports resolved in minimal profile, tarball clean` |

`pack:check` 内含 `clean && build`；执行后 `git status --short` 仍为空（`dist/` 被忽略）。

### 已记录的 TEST/BUILD 证据核对

- P1 test 提交 `07c5e8d` 后：`npm run typecheck` exit 0；目标测试 exit 1，且失败均为行为断言（初始投影 `25 !== 20`、缺少 `Show more (...)`、第 40 条当前会话未回退父行、缺少 `ctrl+a` 提示/help、e2e pager 初始 `/22)` 实际 `/26)`），与 `test/workspace-tree.test.ts:273-332`、`test/background-modal.test.ts:1098-1407`、`test/app-e2e-background.test.ts:1201-1300` 的新断言一致，不是编译/harness 错误。
- P2 test 提交 `b6deb7a` 后：`npm run typecheck` exit 0；目标测试 exit 1，失败均为行为断言（`fullscreen` 非 `false`、`Ctrl+Z` 未请求重绘、提示/help 缺 `ctrl+z`、整屏后 transcript 仍显示、整屏高度/首行断言失败），与 `test/layout-status.test.ts:483-518`、`test/background-modal.test.ts:1409-1528`、`test/app-e2e-background.test.ts:1302-1664` 一致。
- P1 实现 `8f9db1f` 后：目标测试 101/111 通过，剩余 10 项全部为 P2 用例；全量 1812/1823，剩余 11 项为 P2 用例，符合 PLAN §3.1 测试先于实现提交的阶段状态。
- P2 实现 `58bf3ec` 后：目标测试 128/128、全量 1823/1823、typecheck/lint/format/arch 均 exit 0；本次独立复跑再次确认。
- 说明：历史 red 以任务方记录的 TEST 证据为准，本次通过提交顺序、diff 与当前 green 复跑核对一致性；未改动历史提交。

## 五轴审查

- **Correctness**：A1–A11 全部满足；发现 1 项全屏翻页边界回归（Important 1）。其余边界（归档过滤、搜索恢复、当前会话第 40 条回退、折叠/切标签/重开重置、隐藏会话焦点回退、pending undo 隔离、resize 不溢出）核对正确。
- **Readability**：none。命名与现有风格一致，常量 `DEFAULT_WORKSPACE_SESSION_LIMIT`/`WORKSPACE_SESSION_PAGE_SIZE` 明确；无调试残留或死代码。
- **Architecture**：none。分页投影在 `workspace-tree.ts`，分页状态与光标规则在 `BackgroundModal`，整屏布局通过 PLAN 共享契约中的可选 `fullscreen` 声明与 `AppLayout` 协作，依赖方向未倒置，无新增依赖。
- **Security**：none。安全预检：逐行检查新增代码，未发现硬编码 secret/token/api_key、SQL/Shell 字符串拼接、未验证外部输入直用、新增文件/网络访问或日志泄露；新增输入仅键盘 `matchesKey` 与由列表长度推导的 `remaining` 数值，外部文本仍经 `sanitizeExternalText`/`sanitizeModalLine` 处理。本次不涉及认证、授权、支付、上传或外部集成，无需额外安全清单项。
- **Performance**：none。分页投影按工作区切片，`workspaceLimits` 大小受工作区数量约束；整屏仅按终端行预算渲染/开窗；无循环内 I/O、N+1 查询或无条件定时器。

## TDD checks

- **History and ownership: pass** — 测试提交 `07c5e8d`（P1 test）、`b6deb7a`（P2 test）均先于对应实现提交 `8f9db1f`（P1 impl）、`58bf3ec`（P2 impl）；`git show --name-only 8f9db1f`/`58bf3ec` 无任何 `test/` 文件，`07c5e8d`/`b6deb7a` 无任何 `src/` 文件；范围内 `test/` 仅这两个测试提交改动。`0264ecd` 为 SPEC/PLAN 澄清，`839e6cc` 仅改文档。P1 实现提交时全量仍有 P2 预先提交的 11 个失败用例，属于 PLAN“测试先提交、实现分阶段转绿”的既定顺序。
- **Evidence: pass** — 新行为测试在实现前均为行为断言失败（见上节记录，失败项与测试断言逐项对应），实现后目标测试与全量套件均转绿；本次独立运行六项门禁全部 exit 0，`npm test` 1823/1823。
- **Test quality: pass（边界缺口见 Findings）** — 测试通过 `BackgroundModal` 公开构造选项/`handleInput`/`render`、`buildWorkspaceTree`、`createLayout`、`HELP_SECTIONS` 与端到端 harness 断言可观察行为；A1–A11 与 8 条共享契约均有对应测试。未发现 mock 被测单元、同义反复或测试专用生产分支。缺口：全屏下长列表 `PgUp`/`PgDn` 无测试（Important 1），workspace 搜索框内 `Ctrl+A` 无测试（Suggestion 1）。
- **Overfitting: pass** — 实现为通用分页/状态机逻辑，20/10 常量为具名导出常量；无针对测试输入硬编码、测试专用分支或特殊 case。`Ctrl+Z`/`Ctrl+A` 由公开 `matchesKey` 统一处理。
- **Test changes: none（越权改动）** — 测试改动仅存在于授权的 `07c5e8d`、`b6deb7a`；其中既有 `maxVisible` 40 条用例按 PLAN Notes 更新为 20 条分页期望，提示文案断言因文案增长改为关键按键存在性断言（仍保留 120 列全部键断言），`b6deb7a` 含纯格式化调整。实现与文档提交未改测试。

## Findings

### Critical

- none

### Important

- [x] `src/app/background-modal.ts:1066-1069`（调用点 `src/app/background-modal.ts:453-459`、`:579-585`） - 全屏时 `rowWindow()` 返回 `Infinity`，而 `PgUp`/`PgDn` 直接用该值作为光标步长：当全屏列表高于终端预算（如 40 行终端下 50 个 jobs，实际只显示约 33 行）时，`PgDn` 从当前行直接跳到列表最后一项、`PgUp` 跳到第一项，而不是翻一页，回归了既有“`PgUp`/`PgDn` 翻页”语义（feature catalog 08 §8.1、13 §13.1）。已复现：40 行终端、50 个 jobs，全屏下从 job 02 按 `PgDn` 选中变为 job 50。建议将“整屏取消列表条数上限/渲染窗口”与“翻页步长”解耦：保留有限的翻页步长（由当前可见窗口行数或 `rowBudget()` 扣除 chrome/hints 后计算），渲染仍可不受 `maxVisible` 限制；并补一条全屏长列表 `PgUp`/`PgDn` 回归测试。→ 已在 `7429d3e` 修复并补测试。
- [x] `docs/feature-catalog/02-interface-and-status-presentation.md:20,26` 与 `docs/feature-catalog/zh-CN/02-interface-and-status-presentation.md:20,26` - 文档仍无条件声明“模态形态 transcript 仍在上方可见”“弹层高度最多约半屏”，与本次 `/bg` 整屏（`Ctrl+Z`，隐藏 transcript/编辑器/状态栏并使用终端完整高度）矛盾；SPEC Do 要求同步更新相关 feature catalog 文档。建议在中英文 02 的模态形态/高度条目补充 `/bg` 整屏例外（或指向 08 §8.1 与 visual style 04 §4.2）。→ 已补充中英文整屏例外说明。

### Suggestion

- [x] `src/app/background-modal.ts:520-523`（搭配 `:650-652`） - workspace 标签下 `Ctrl+A` 先被 `handleWorkspaceInput` 捕获，搜索文本非空时 `toggleWorkspaceSessions()` 直接返回且不转发给 `input.handleInput(data)`，导致 workspace 搜索框内 `Ctrl+A` 被吞掉；`team` 标签和既有文本输入仍保留 pi-tui `Input` 的 `ctrl+a` 行首光标行为（帮助“Text inputs”亦列出 `ctrl+a / ctrl+e`）。建议搜索文本非空时把 `Ctrl+A` 转发给搜索 `Input`（或在文档/帮助中明确禁用并说明），并补覆盖测试。→ 已在 `7429d3e` 转发给搜索输入并补测试。

## Verdict

- [ ] Approve (no items to fix)
- [x] Request changes (Critical or Important items exist)

## FIX 记录

| 项 | 状态 | 证据 |
|---|---|---|
| 单轮 FIX：Important 1 全屏翻页、Important 2 文档 02、Suggestion 1 搜索框 `Ctrl+A` | fixed | 测试作者先补回归测试 `26fb88b`（+ 清理步骤修正 `d39c78d`），基线上两条行为断言红；实现修复 `7429d3e`，目标测试 92/92 绿；FIX 后主线程复跑全部门禁退出码 0（见下） |

- Important 1：`src/app/background-modal.ts` 新增 `pageRows()`，普通模式沿用 `rowWindow()`（`maxVisible`），全屏模式用 `rowBudget()` 扣除 chrome/hints/pager 后的有限步长；`PgUp`/`PgDn` 在两处处理路径改用 `pageRows()`。回归测试 `test/app-e2e-background.test.ts` 新增 `fullscreen PgDn and PgUp page the jobs list instead of jumping to its ends`（修复前 PgDn 从 job 02 跳到 job 50，修复后翻一页且 PgUp 回到 job 02）。
- Important 2：`docs/feature-catalog/02-interface-and-status-presentation.md` 与 `docs/feature-catalog/zh-CN/02-interface-and-status-presentation.md` 在模态形态与高度条目补充 `/bg` `Ctrl+Z` 整屏例外，并指向 08 §8.1 / 04 §4.2。
- Suggestion 1：`src/app/background-modal.ts` 在 workspace 搜索文本非空时把 `Ctrl+A` 转发给 `this.input.handleInput(data)` 并重建行，分页状态不变；回归测试 `test/background-modal.test.ts` 新增 `Ctrl+A with workspace search text moves the search cursor instead of toggling paging`（修复前 `> docsx`，修复后 `> xdocs`，清空后仍为 `Show more (5 remaining)`）。
- FIX 后验证（主线程复跑）：`npm run typecheck`、`npm test`（1825 tests / 1825 pass / 0 fail）、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check` 全部退出码 0。
- 提交：测试 `26fb88b`、`d39c78d`；实现 `7429d3e` `fix(bg): page fullscreen lists and forward search ctrl+a #review`；文档与 REVIEW 记录随后提交。FIX 后所有 Critical/Important/Suggestion 已处理，无待办项。
