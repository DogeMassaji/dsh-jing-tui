# PLAN — 后台会话归档取消确认与 `/resume` 删除改为 `Ctrl+D`

> 日期：2026-12-31 | 依据：用户请求「`/bg` 中的删除会话取消二次确认，删除工作区保留二次确认，`/resume` 中的删除快捷键改为 `ctrl+d`，直接执行不需要跟我确认」 | 现有实现：`src/app/background-controller.ts`、`src/ui/resume-modal.ts`、`src/ui/help-modal.ts`、`src/i18n/en.ts`

## 1. 目标与范围

- `/bg` 的 workspace 标签中，会话子行归档（界面按键 `Ctrl+D`，用户称“删除会话”）不再弹出二次确认，直接从列表隐藏、保留日志并停止活动；当前会话仍不可归档，取消归档行为不变。
- `/bg` 的 workspace 标签中，移除工作区登记（`Alt+D`）仍保留二次确认，取消确认不得改动注册表。
- `/resume` 中从访问历史移除选中会话的快捷键由 `d` / `Delete` 改为 `Ctrl+D`；当前会话仍受保护，`Ctrl+X` 清空其余历史的行为不变；`d` 与 `Delete` 不再触发移除。
- `/resume` 弹层提示与 `/help` 快捷键表中的对应键位同步改为 `ctrl+d`。
- 同步更新受影响的 feature catalog 与视觉规范文档。

不在范围：`/bg` 的 `Ctrl+X` 批量停止作业/子代理确认、归档工作区等其他确认流程、`/resume` 的历史持久化与切换事务。

## 2. 技术方案与关键决策

- **归档直接执行**：移除 `BackgroundController.archiveBackgroundSession` 中归档前的确认调用，保留当前会话保护、注册表缺失提示、异常处理与成功 notice；删除仅为该确认服务的 `command.bg.archiveTitle` / `command.bg.archiveHint` 文案键。
- **工作区移除保持确认**：`deleteWorkspaceRow` 的确认流程（`command.bg.deleteTitle` / `command.bg.deleteHint`）不改动；现有 controller 确认/取消测试继续有效。
- **`/resume` 键位替换而非新增**：`ResumeModal` 只响应 `ctrl+d` 触发移除；`d`、`Delete` 不再是移除键。提示文案、帮助弹层键位与文档同步更新。
- **文档同步在实现验证通过后进行**：功能文档与视觉规范按实际行为更新，不改动当前工作区已有的无关未提交文档修改（`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.1.md`）。

### 共享契约

1. **`/bg` 归档会话**：对非当前、未归档会话发起归档时，不弹出任何确认弹层；在无用户额外输入的情况下完成 `registry.archiveSession(sessionId, { stopActivity: true })`，并发出 `notice.session.archived` info notice。当前会话仍只产生 `command.bg.currentSession` warn notice，不调用归档。
2. **`/bg` 移除工作区**：对非当前、非合成、已登记工作区发起移除时，仍先显示确认弹层；取消时不调用 `registry.delete`，确认后才移除并发出 `notice.workspace.deleted`。
3. **`/resume` 移除历史项**：在 `/resume` 弹层中按 `Ctrl+D` 移除选中的非当前会话，立即重排列表、光标落到相邻项并触发 `onRemove(id)`；在当前会话上按 `Ctrl+D` 只显示 `modal.resume.keepCurrent` 提示，不移除。按 `d` 或 `Delete` 不触发移除。
4. **提示与帮助**：`/resume` 底部提示的新键位为 `ctrl+d remove`（不再出现 `d/delete remove`）；`/help` 的 Session views 分区中“移除 resume 列表条目”行的键位为 `ctrl+d`。

## 3. 阶段拆分

### P1 `/bg` 会话归档取消二次确认

- **Outcome**：`/bg` 中对会话按 `Ctrl+D` 直接归档，不再出现确认弹层；移除工作区登记仍需确认。
- **Depends on**：none
- **Parallel**：与 P2 共享 `src/i18n/en.ts`，serial
- **Test scope**：`test/background-controller.test.ts`、`test/app-e2e-background.test.ts`
- **Impl scope**：`src/app/background-controller.ts`、`src/i18n/en.ts`
- **Test contract**：
  - 通过 `BackgroundController.workspaceActions().archiveSession(row)` 归档非当前会话时，无需任何弹层交互即调用 `registry.archiveSession(id, { stopActivity: true })`，并产生 `notice.session.archived`；全程无确认弹层打开。
  - 归档当前会话仍被拒绝并产生 `command.bg.currentSession`，不调用 `archiveSession`。
  - `workspaceActions().deleteWorkspace(row)` 仍先打开移除工作区确认弹层；取消不调用 `registry.delete`，确认后才调用并产生 `notice.workspace.deleted`（保留/覆盖既有断言）。
  - 端到端：在 `/bg` workspace 列表对非当前会话按 `Ctrl+D`，无需确认即调用归档、该行从列表消失；无 `Archive this session?` 确认界面。
- **Inputs**：用户请求；`src/app/background-controller.ts`、`src/i18n/en.ts`、`test/background-controller.test.ts`、`test/app-e2e-background.test.ts`；共享契约 1–2。
- **Acceptance**：共享契约 1、2
- **Notes**：执行测试时不得依赖旧确认文案键仍存在；`test/modals.test.ts` 中 ChoiceModal 的独立字面量测试不属于本阶段。

### P2 `/resume` 删除快捷键改为 `Ctrl+D`

- **Outcome**：`/resume` 中仅 `Ctrl+D` 触发历史项移除，`d` / `Delete` 不再移除；底部提示与 `/help` 同步更新。
- **Depends on**：P1（共享 `src/i18n/en.ts`）
- **Parallel**：serial
- **Test scope**：`test/resume-modal.test.ts`、`test/help-modal.test.ts`、`test/app-resume.test.ts`
- **Impl scope**：`src/ui/resume-modal.ts`、`src/ui/help-modal.ts`、`src/i18n/en.ts`
- **Test contract**：
  - `ResumeModal` 中对非当前行输入 `Ctrl+D`（`\u0004`）会移除该行、调用 `onRemove`，光标落到相邻项；在分组首项删除后光标跟随重排后的相邻项；删除后分组标题按既有规则消失。
  - 在当前行输入 `Ctrl+D` 不调用 `onRemove`，并显示 `The current session stays in the list.` 提示，临时替换底部提示行。
  - 对选中行输入 `d` 或 `Delete`（`\u001b[3~`）不再移除该行，也不调用 `onRemove`。
  - 弹层底部提示包含 `ctrl+d remove`，不再包含 `d/delete remove`；帮助弹层 Session views 中对应移除条目键位为 `ctrl+d`，`d / delete` 不再出现在帮助键位集合。
  - 端到端：`/resume` 中按 `Ctrl+D` 移除访问历史并持久化；旧 `d` 移除测试改为 `Ctrl+D`，当前会话保护用例改用 `Ctrl+D` 触发。
- **Inputs**：用户请求；`src/ui/resume-modal.ts`、`src/ui/help-modal.ts`、`src/i18n/en.ts`、`test/resume-modal.test.ts`、`test/help-modal.test.ts`、`test/app-resume.test.ts`；共享契约 3–4。
- **Acceptance**：共享契约 3、4
- **Notes**：`Ctrl+D` 在主界面是退出键，但弹层获得焦点时输入由弹层处理；测试应验证弹层内行为。全局帮助中 `ctrl+d` 退出条目不受影响。

## 4. 集成顺序与验证

1. 独立测试作者按 P1、P2 契约分别提交测试，并记录红证据（新断言失败，非编译/harness 错误）。
2. 独立实现者按 P1、P2 实现（不得修改测试文件），分别运行目标测试转绿并提交实现。
3. 门禁：`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check`。
4. 行为验证通过后，同步更新 `docs/feature-catalog/08-background-view.md`、`docs/feature-catalog/13-keyboard-and-mouse.md`、`docs/feature-catalog/06-session-management.md`（及 `zh-CN/` 对应文件）和视觉规范中的相关键位/确认说明，提交文档 commit。
5. 独立 reviewer 按 `tdd-review` 产出 `REVIEW.md`；如有问题执行单轮 FIX。

## 5. 风险与 TBD

- **键位冲突**：`Ctrl+D` 在主界面用于退出，在 `/resume` 弹层内应只移除历史项；端到端测试需确认不会触发退出。
- **旧测试依赖**：`test/app-resume.test.ts` 多处用 `d` 移除历史、用 `Delete` 测试当前行保护，必须随契约更新为 `Ctrl+D`，不得保留对旧键位的成功预期。
- **文档同步范围**：只更新与本次行为直接冲突的说明，不批量改写无关示例。
