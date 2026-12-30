# Review - Ctrl+Q 退出当前空闲会话

## Phase status

| Phase | Status | Notes |
|-------|--------|-------|
| P1 根会话 Ctrl+Q 退出空闲会话 | completed | 实现位于 `afa082c`；`src/app/tui-app.ts` 增加 `exitCurrentSession`、预检与目标选择，`src/core/transcript/types.ts` 与 `src/i18n/en.ts` 增加两条拒绝文案和帮助文案，中英文特性文档同步更新。测试位于 `7a89c6e`，覆盖 PLAN 的 Test contract 全部条目。 |

### 验收与 Test contract 映射

| 条目 | 对应测试 / 证据 |
|------|-----------------|
| A1 空闲非新会话切换到下一个可见历史会话并移除旧历史 | `test/app-exit-session.test.ts` “ctrl+q exits an idle visited session to the next visible visit and drops it from resume history” |
| A2 无可见目标时移除历史、释放旧会话并新建 | “ctrl+q with no other visible session removes history, releases the old session, and creates a new one”；“ctrl+q creates a new session when only archived and missing targets remain” |
| A3 进行中拒绝，工作结束后可退出 | “running”、“unclosed turn”、“queued message”、“background job” 四个测试均断言提示文案、会话/历史/registry 不变及结束后成功退出 |
| A4 新会话拒绝，记录内容后可退出 | “new blank startup session” 与 “/new blank session” 两个测试 |
| A5 子代理内仍返回直接父 agent 且不改历史 | “ctrl+q inside a subagent returns to its direct parent without exiting or touching history” |
| A6 弹层打开或切换进行中不触发 | “ctrl+q is inert for exiting while /help or /resume is open”；“ctrl+q does not preempt an in-flight session switch”；另由 `exitSessionBusy` 守卫覆盖退出流程进行中 |
| A7 帮助文案、i18n 与中英文文档 | `test/help-modal.test.ts` 断言 `ctrl+q` 文案；`src/i18n/en.ts` 增加 `notice.exitSession.busy` / `notice.exitSession.new` 与帮助文案；`docs/feature-catalog/**/06-session-management.md`、`13-keyboard-and-mouse.md`、`08-background-view.md` 中英文均已更新 |
| A7（PLAN Test contract：目标可见性） | “ctrl+q skips archived and missing resume-history entries when choosing its target” 与 “ctrl+q creates a new session when only archived and missing targets remain” |

## Verification

| Command | Exit code | Key output |
|---------|-----------|------------|
| `npm run typecheck` | 0 | `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit` 通过 |
| `npm test` | 0 | `tests 1777`、`pass 1777`、`fail 0`，含 13 个新增 `app-exit-session` 测试与更新的 help 测试 |
| `npm run lint` | 0 | `Checked 332 files in 118ms. No fixes applied.` |
| `npm run format:check` | 0 | `Checked 332 files in 72ms. No fixes applied.` |

### Prechecks（新增 diff 逐行）

- 硬编码密钥：无（无 `api_key` / `secret` / `token` / `password` 新增）。
- 字符串拼接 SQL / shell：无（未新增 SQL 或子进程调用）。
- 未校验输入直接使用：不适用；唯一新增输入为按键事件分发到既有会话切换事务，目标会话 id 来自已持久化的访问历史与 session query 结果，未绕过既有校验路径。
- 仅新增受控状态字段、i18n 文案、文档与测试，未引入外部网络或文件写入面。

## TDD checks

- History and ownership: **pass** — `7a89c6e`（`test(app): cover Ctrl+Q exit session behavior`）位于实现提交 `afa082c` 之前；`git show --name-only afa082c` 仅含源码与文档，无 `test/` 文件；`git diff --stat 7a89c6e..HEAD -- test/` 为空，冻结测试未被修改或削弱。
- Evidence: **pass** — 记录的 TEST 红证据为 `node --import tsx --test test/app-exit-session.test.ts test/help-modal.test.ts` → exit 1，18 tests：13 failed、5 passed（断言失败，缺失行为/帮助文案）。该分布与测试内容一致：13 个新 `app-exit-session` 测试中，既有子代理返回行为的那条在实现前已通过，其余 12 条失败；help-modal 5 条中仅新增文案断言的那条失败，共 13 failed / 5 passed。实现后全量 `npm test` exit 0，1777 passed。
- Test quality: **pass** — 测试通过真实 `App` + `DshRuntime` 夹具、终端按键 `\u0011`、屏幕输出、`DefaultsStore` 持久化历史、registry 创建/恢复/释放记录与 `/resume` 弹层断言公共行为；未断言私有 helper 名称，未 mock 被测对象，未引入测试专用生产分支。
- Overfitting: **pass** — 实现按契约通用处理：`currentSessionHasUnfinishedWork` 复用既有驻留判定并保留保守的异常回退；目标选择按访问历史顺序与可见集合计算，未硬编码测试 id、标题或路径；帮助与拒绝文案走 i18n。
- Test changes: **none** — 实现提交未触及测试；`test/` 自 `7a89c6e` 起无后续改动。

## Five-axis findings

| Axis | Result |
|------|--------|
| Correctness | none — A1-A7 行为与 PLAN 契约逐项对应；失败切换保持当前会话与历史（`coordinator.switchSession` 捕获错误后 `currentSessionId` 不变，`removeResumeHistory` 不执行）；并发/重复触发由 `exitSessionBusy`、`coordinator.busy`、`quickSwitchBusy` 与 `canQuickSwitch`/`submit` 守卫覆盖。 |
| Readability | 1 Suggestion（中文文档笔误，见下）；源码命名清晰、无调试残留与死代码。 |
| Architecture | none — 复用既有 `switchSession` 事务、`recordVisit`/`removeResumeHistory` 历史路径、`shouldParkCurrent`/`isBlankSession` 判定和 notice 机制；未新增依赖、命令、配置或绕过 host 的释放路径；帮助文案复用既有 `HELP_SECTIONS` 与 i18n key。 |
| Security | none — 纯 TUI 按键与会话切换逻辑，不涉及鉴权、上传、外部请求、密钥或注入面；未新增未校验输入的直接使用。 |
| Performance | none — 仅用户触发的 Ctrl+Q 路径增加少量异步预检（复用既有驻留/空会话判定），不在渲染或每键热路径；无循环 I/O 或无界增长。 |

### Critical

- 无

### Important

- 无

### Suggestion

- [x] `docs/feature-catalog/zh-CN/08-background-view.md:108` - 文案笔误“不会触发出子代理返回路径”，多出“出”字；已改为“不会触发子代理返回路径”。（Suggestion，已在 FIX 修复）

## Verdict

- [x] Approve (no items to fix)
- [ ] Request changes (Critical or Important items exist)
