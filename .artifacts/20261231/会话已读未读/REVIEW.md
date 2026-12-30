# Review - TUI 会话已读未读状态

## Phase status
| Phase | Status | Notes |
|---|---|---|
| P1 统一会话状态管理与已读未读语义 | completed | 统一 `SessionStatusStore`、取消 transcript 播种、当前会话激活、失败切换语义、`/resume`/`/bg`/dock/退出确认/park 接入以及中英文 feature-catalog 更新均已完成；审查发现的容量裁剪边界问题已由 FIX 轮 `d922f56` 修复，回归测试 `4246309` 先红后绿，A1-A10 全部满足。 |

## 验证命令
| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit` 通过 |
| `npm test` | 0 | `tests 1782` / `pass 1782` / `fail 0` / `cancelled 0` / `skipped 0` |
| `npm run lint` | 0 | `Checked 332 files in 117ms. No fixes applied.` |
| `git diff --stat feat/dsh-v0.2.3-alpha.2...HEAD` | 0 | 18 files changed（src 5、test 5、docs 6、artifacts 2），未包含上游 `feat/dsh-v0.2.3-alpha.2` 已合入提交的改动 |
| `git show --cc --format='' 729ed72` | 0 | 输出为空，合并无冲突解决改动；`git merge-tree --write-tree 55ee2a3 b177fff` 得到的 tree `707080f92b5a3eaaed150014f2444c5517fb5132` 与 `729ed72^{tree}` 完全一致 |
| 复现脚本（`node --import tsx -e ...`，maxSessions=2：`activate('a')`、`set('a','running')`、`set('b','completed')`、`set('c','completed')`、`set('a','completed')`） | 0 | 输出 `current a settles -> get(a)= completed top= [{"id":"c","state":"completed"},{"id":"a","state":"completed"}]`，复现容量裁剪后当前会话产生未读点 |

## TDD checks
- History and ownership: pass - `359195d`（test commit）早于 `55ee2a3`（implementation commit）；`git show --name-only --format='' 55ee2a3 | grep '^test/'` 无输出；`729ed72` 为干净合并（combined diff 为空且合并结果 tree 与无冲突合并 tree 一致），仅引入上游测试变更，未改动 feature 测试；`git diff feat/dsh-v0.2.3-alpha.2...HEAD -- test/` 仅包含 `359195d` 引入的 5 个 feature 测试文件。
- Evidence: pass - 记录的 TEST 红证据为 `359195d` 上 `node --import tsx --test test/session-unread-status.test.ts test/session-status.test.ts test/app-resume.test.ts test/app-shortcuts.test.ts` 退出码 1、4 处预期断言失败（A1 冷会话播种、A4 切换不清未读、A5 当前会话结算显示未读、app-resume 旧会话播种）；经核对测试提交与旧实现，失败原因与这些断言一一对应。BUILD 记录：`55ee2a3` 后 typecheck 0、目标状态测试 101 通过、lint 0；整合上游后 `729ed72` 全量 1782 通过。本次复审独立复跑全量 `npm test`（1782 通过/0 失败）、`npm run typecheck`（0）、`npm run lint`（0）。
- Test quality: pass - 断言均通过公开行为：`SessionStatusStore.get`/`topLevelSessions`/`subscribe`、渲染文本与颜色点、dock 分组文本、exit confirmation 行为；不读取私有字段，不 mock 被测单元，无 test-only 生产分支。A1-A7 有应用级或管理器级测试覆盖，A8 由源码审查确认统一消费，A9 由既有全套测试（jobs/team/subagents/dock）通过确认，A10 由中英文文档 diff 确认。
- Overfitting: pass - 实现由通用状态规则（原始状态、active session、unread 集合、分类集合）驱动，无测试专用 id/值/分支或硬编码期望。
- Test changes: none - 实现提交不含测试改动；本次修复只需修改实现，容量裁剪回归测试如需要应由测试作者单独提交。

## 五轴审查
- Correctness: 发现 1 项 Critical（容量裁剪清空 active session 导致当前会话结算被记为未读，见 Findings）。其余正确性检查无问题：A1 冷会话不播种；A2/A3 后台结算在 `/resume`、`/bg` 行与工作区聚合、dock `sessions` 组显示绿/红；A4 成功切换清除未读且失败切换保持未读与当前会话不变；A5 常规路径当前会话结算无点；A6 重跑转黄并清除未读、再次后台结算按最新结果标记；A7 四视图与退出确认一致且未读不触发 working；A8 消费方均经统一管理器读取，未发现残留的分叉已读/未读/运行中规则；事件顺序（提交前旧会话结算按当前已读、提交后激活清理未读）合理；模态与 dock 订阅重绘正常。
- Readability: none - 命名清晰，注释解释了有效状态与原始状态的差异；无死代码或调试残留；`activate` 的通知条件较紧凑但已附注释说明 active 切换对 other-running 查询的影响。
- Architecture: none - 继续复用 `SessionStatusStore`，未新增服务、依赖或 `inject`；移除了 `seed`/`statusFromTranscript` 生产路径；退出确认与 park 通过共享查询/`subagentIsLive` 读取状态；UI 与 dock 只消费 `SessionStatusSource`/统一快照，模块边界与依赖方向符合现有分层。
- Security: none - 仅内存状态变更，未引入用户输入校验、认证、授权、文件访问、SQL/shell 拼接或密钥/日志泄漏面。
- Performance: none - `get`/`set`/`activate`/`hasOtherRunningTopLevel` 为 O(1) 或对受 `maxSessions` 约束的表做有限遍历；状态表、未读集合、分类集合、活动时间均有上限；状态变化不触发会话列表或 workspace 注册表重读。

## Findings
### Critical
- [x] `src/adapters/dsh/session-status.ts:225` - `trimSessions()` 淘汰最旧会话时执行 `if (this.activeSessionId === oldest) this.activeSessionId = undefined`，会丢失仍在屏幕上的当前会话身份。若当前会话先被观察、随后又有达到上限的其他会话写入状态，当前会话自身 `turn/end` 结算时会因 `activeSessionId` 为空而走“非当前顶层的未读”分支，`get()` 返回绿/红点且 `topLevelSessions()` 包含当前会话，直接违反 SPEC A5（当前会话自己完成或失败后不显示绿/红点），并会误导依赖 active 的 `hasOtherRunningTopLevel` 查询。复现：`maxSessions=2`，`activate('a')`、`set('a','running')`、`set('b','completed')`、`set('c','completed')` 后 `set('a','completed')`，此时 `get('a') === 'completed'`。建议：容量裁剪时不要清空 `activeSessionId`，或在选择淘汰项时跳过当前会话/将当前会话身份独立于状态表保留，确保当前会话在状态行被裁剪后结算仍视为已读；修复后由测试作者补充“容量裁剪 + 当前会话结算”的回归测试。（已修复：`d922f56` 裁剪时跳过当前会话；回归测试见 `4246309`。）

### Important
- 无。

### Suggestion
- 无。

## Fix round
- 回归测试（测试作者单独提交）：`4246309` `test(session): cover active session protection during capacity trim`；在旧实现上 `node --import tsx --test test/session-status.test.ts` 退出码 1，12 通过 / 1 失败，`get('a')` 实际 `undefined`、期望 `'running'`（当前会话被容量裁剪驱逐）。
- 修复（实现方单独提交）：`d922f56` `fix(session): keep active session across capacity trim #review`；`trimSessions()` 跳过当前会话，只淘汰非当前会话，不再清空 `activeSessionId`；提交只含 `src/adapters/dsh/session-status.ts`，无测试文件改动。
- 修复后验证：`node --import tsx --test test/session-status.test.ts test/session-unread-status.test.ts` 21 通过 / 0 失败；`npm run typecheck` 退出码 0；`npm run lint` 退出码 0；`npm test` 退出码 0，`tests 1783` / `pass 1783` / `fail 0`。按 TDD 流程只执行本轮 FIX，不重复复审。

## Verdict
- 审查时结论：Request changes（1 项 Critical）。
- FIX 后结论：
- [x] Approve (Critical finding resolved in one FIX round; see Fix round)
- [ ] Request changes (Critical or Important items exist)
