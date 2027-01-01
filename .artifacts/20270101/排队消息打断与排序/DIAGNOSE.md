# DIAGNOSE — 排队消息打断与排序

## 现象

1. **esc 不会先取消 pending 消息**：主进程已停止、但 inbox 里还有一条尚未发送的 pending 消息（插话或排队）时，会话仍被视为未完成工作，`ctrl+q` 提示 `Cannot exit the current session while it is still working.`；同时主界面中断 pending 消息的快捷键仍是 `ctrl+z`，pending 行也仍显示 `ctrl+z undo`。主进程运行中按 `esc` 会直接中断主进程并保留 pending 消息；主进程停止后按 `esc` 则落入双击分支逻辑，不会取消 pending。
2. **TUI 本地 notice 插到 pending 行上方**：截图里主对话（`Stopped`）之后先出现两条 `Cannot exit the current session while it is still working.` 警告，再出现 pending 用户行。期望顺序是主对话 → pending 行 → 之后由 TUI 产生的警告/提示。

## 复现

### 1. esc 优先级

用 `FakeAgent.mirrorInbox = true` 模拟主进程 running，连续提交两条插话后按 `esc`：

```text
before esc: [ 'first pending', 'second pending' ]
cancels before: 0
after esc 1: [ 'first pending', 'second pending' ] cancels: 1
after esc 2: [ 'first pending', 'second pending' ] cancels: 2
after esc 3: [ 'first pending', 'second pending' ] cancels: 3
```

`esc` 每次都调用 `agent.cancel()`，pending 列表不变；pending 行头提示仍是 `Interjection · pending · ctrl+z undo`。

### 2. notice 与 pending 排序

最小复现（`SessionPresentationStore`）：先以已停止的主对话作为 base，再同步一条 pending，随后追加两条本地警告：

```text
[
  'user:user:user-1',
  'assistant:assistant:assistant-2',
  'turn:turn:3',
  'notice:notice.exitSession.busy',
  'notice:notice.exitSession.busy',
  'pending:pending:m1'
]
```

两条警告排在 pending 之前；在App 场景中主进程停止后 `ctrl+q` 产生这些警告时，屏幕顺序即为主对话 → 警告 → pending。

## 根因

### 1. 快捷键与优先级

- `src/app/tui-app.ts:1348-1363`：`esc` 处理在 `isShowingAutocomplete()` 之后直接判断 `isCurrentAgentBusy()` 并调用 `interruptCurrentAgent()`，从未检查 `this.presentation.pendingSubmissions`。因此主进程忙碌时 `esc` 只会中断主进程，主进程空闲时 `esc` 只进入 `BranchController.handleEditorEscape()`（双击分支），pending 消息没有任何 esc 路径。
- `src/app/tui-app.ts:1365-1369`：pending 的撤销绑定在 `ctrl+z`；`undoPending()`（`src/app/tui-app.ts:1539-1552`）本身已使用 `pendingSubmissions.at(-1)`，即最新一条，顺序是 FILO。
- `src/ui/message-view.ts:138`：pending 行提示硬编码 `key: 'ctrl+z'`。
- `src/ui/help-modal.ts:29`：`/help` 的全局区把 `ctrl+z` 标为 `Undo pending interjection or queued message`。
- 相关文档（`README*.md`、`docs/feature-catalog/`）仍把 `Ctrl+Z` 记为 pending 撤销键。
- 主进程停止后 pending 仍被视为未完成工作，由 `src/app/tui-app.ts:1978` 的 `currentSessionHasUnfinishedWork()` 与 `src/core/session/park-decision.ts:52` 的 queued 判定负责；修复方向是先让 `esc` 取消 pending，pending 清空后 `ctrl+q` 自然恢复可退出，不改变“pending 属于未完成工作”的既有契约。

### 2. overlay 排序

- `src/app/session-presentation-store.ts:388-393`：`sortedLocals()` 只按 `afterSeq` 排序：
  ```ts
  [...this.localEntriesValue, ...this.pendingEntries.values()].sort((a, b) => a.afterSeq - b.afterSeq)
  ```
- `appendLocal()`（`:372-378`）与 `syncPending()`（`:265-303`）都把条目的 `afterSeq` 固定为当时的 `base.lastSeq`，并共用单调递增的 `localSeq` 生成条目 `seq = -localSeq`（创建越早，`seq` 越大）。
- 当主进程停止后没有新的持久化事件，pending 行和随后产生的本地 notice 得到相同的 `afterSeq`；JS 稳定排序保留输入数组顺序，而 `localEntriesValue`（notice）排在 `pendingEntries` 之前，于是晚产生的 notice 被排到了早产生的 pending 行上方，形成“主对话 → notice → pending”。

## 修复方案

1. **esc 优先打断 pending（FILO）**
   - `src/app/tui-app.ts` 的 `escape` 分支在关闭自动补全之后，先检查 `this.presentation.pendingSubmissions.length > 0`（且未 quitting/busy）：有 pending 时调用 `undoPending()` 取消最新一条并 `consume`，不中断主进程、不进入双击分支计时；重复按 `esc` 按 FILO 依次取消，直到 pending 清空。
   - 没有 pending 时才走原有的 `isCurrentAgentBusy()` 中断主进程，再否则走双击分支逻辑。
   - 移除主界面 `ctrl+z` 的 pending 撤销分支（`/bg` 的 `ctrl+z` 整屏切换保持不变）。
   - `undoPending()` 注释更新为 `esc`；保持 `.at(-1)` 的 FILO 语义与 `removePending` 失败提示。
   - pending 行提示改为 `esc undo`（`src/ui/message-view.ts` 传入 `key: 'esc'`）；`/help` 全局区去掉 `ctrl+z` 撤销 pending 行，把该行为并入 `esc` 说明；更新中英文 README 与 feature-catalog 中的快捷键/头行说明。
2. **本地 notice 与 pending 按创建顺序打破同 `afterSeq` 平局**
   - `src/app/session-presentation-store.ts` 的 `sortedLocals()` 在 `afterSeq` 相同时按创建顺序排序：`a.afterSeq - b.afterSeq || b.entry.seq - a.entry.seq`（`seq = -localSeq`，`seq` 越大创建越早）。
   - 效果：同一折叠点上，先提交的 pending 行排在它之后产生的本地 notice 之前；之前产生的 notice 仍可排在后产生的 pending 之前，保持既有“本地 notice 紧贴产生它的事件”语义。
   - 在 feature-catalog 的 transcript 说明中补充同一折叠点按创建顺序排列，避免再次回归。

## 测试契约（供独立测试作者）

- `esc` 在主进程 running 且有 1 条 pending 时只取消该 pending，不调用 agent cancel；有 2 条 pending 时连续按两次 `esc` 按 FILO 依次取消最新一条，第三次 `esc` 才调用 `agent.cancel`。
- 主进程 idle/stopped 且仍有 pending 时，`esc` 取消 pending；取消完后再按 `esc` 才进入原有双击分支语义（连续两次才打开分支）。
- 主界面 `ctrl+z` 不再取消 pending（`/bg` 内 `ctrl+z` 整屏切换不变）；`/bg` 内按 `esc` 仍是关闭弹层而不是取消 pending。
- pending 行头显示 `esc undo`；`/help` 全局区不再以 `ctrl+z` 列出 pending 撤销，`esc` 说明覆盖 pending 取消与中断主进程。
- overlay 排序：相同 `afterSeq` 下，先 `syncPending` 后 `appendNotice` 时 pending 行在 notice 前；先 notice 后 pending 时保持创建顺序；多条 notice 之间按创建顺序排列；App 层在主进程停止且有 pending 时触发退出警告，屏幕顺序为 pending 行在警告之前。

## 影响面

- 波及：`TuiApp` 主界面按键路由、`undoPending` 提示与 `/help` 全局快捷键、pending 行渲染文案、`SessionPresentationStore` 本地行排序、相关中英文文档与快捷键测试。
- 不波及：`/bg` 的 `ctrl+z` 整屏切换与 `esc` 关闭；`ctrl+c`/`ctrl+d` 退出确认；pending 的 DSH inbox 删除语义（仍调用 `agent.inbox.remove`）；`ctrl+q` 对未完成工作（包括尚未取消的 pending）的拒绝逻辑。
- 复验范围：`test/app-shortcuts.test.ts`、`test/app-e2e-core.test.ts`、`test/app-e2e-background.test.ts`、`test/app-exit-session.test.ts`、`test/help-modal.test.ts`、`test/transcript-view.test.ts`、`test/session-presentation-store.test.ts`、`test/session-adapter.test.ts`、`test/i18n.test.ts`，以及 `npm run typecheck`、`npm run lint`、全量 `npm test`。
