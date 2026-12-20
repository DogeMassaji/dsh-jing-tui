Provider 专项已经返回，并给出了多项实际竞态与泄密复现；其余四个代理此前中断，我会让它们基于已有审查直接交付结论，不再无边界扩大范围。

主线复核又确认了一个高严重度问题：**借用（borrowed）的共享会话在退出 TUI 时可能被取消。** 调用链是 `TuiApp.shutdown → SessionCoordinator.shutdown → SessionAdapter.shutdown → agent.cancel`，整条链路没有检查 `owned=false`。这与“borrowed 只订阅、不影响其他客户端”的核心契约直接冲突，切换前水合失败的路径也有同类风险。Provider 的高危发现也都与当前源码吻合，不是历史问题重复上报。

目前结果已经足够明确：问题不是“架构需要推倒重写”，而是**若干关键所有权、事务和取消契约在异常时序下失效**。我会把相近发现合并成可执行的修复主题，避免给你一份几十条但无法排序的清单；文档问题与实现问题会分开报告。

五个专项审查都已完成。最后还确认了一个需要放在最高优先级的安全问题：**Ctrl+V 的外部文本可以把 ESC/C1 控制序列带进主 Editor 并发送到真实终端**；Modal 对私有光标标记的无条件保留也允许伪造光标位置。接下来我会直接给最终分级报告，不再继续扩展审查范围。

## 总体结论

**有问题，而且当前实现的异常路径问题比文档问题更紧迫。** 但整体分层和插件化方向是合理的，**不需要推倒重写**。

本轮由 5 个专项代理并行审查，并对关键发现做了最小复现。需要强调：下面的问题大多发生在**并发、取消、迟到响应、跨进程和恶意输入**场景，所以现有测试全绿并不能覆盖它们。

### 验证结果

- `typecheck`、`lint`、`format:check`、`arch:check`、`pack:check`：全部通过。
- 默认测试：**1,491/1,491 通过**，无跳过、无未预期 warning。
- 真实 DSH 契约测试：通过。
- 真实 profile/PTY 启停与终端恢复：通过。
- 工作树保持干净，**没有修改代码或文档**。
- 未运行 Provider 联网 live 测试、远程 GitHub Actions；Windows 问题来自当前代码与 DSH Windows 源码交叉验证，未在 Windows 主机实测。

---

# 一、当前实现：高优先级问题

## 1. 外部输入可以突破终端可信边界

### Ctrl+V 控制序列注入

剪贴板文本直接进入主 Editor：

- `src/app/tui-app.ts:1050-1070`
- `src/ui/editor-pane.ts:182-185`
- `src/ui/editor-pane.ts:72-77`

这条路径没有经过项目的终端清洗。专项复现确认，CSI、OSC、C1 等序列可以出现在最终渲染输出中，可能造成清屏、改变终端模式、干扰后续输入。

**修复方向：** 在进入编辑缓冲区之前清洗外部多行文本：保留逻辑换行，删除 ESC/C0/C1，统一 tab；文件路径检查也应覆盖 C1。

### Modal 私有光标标记可以伪造

- `src/ui/runtime/pi-tui-compat.ts:95-104`
- `src/ui/modal.ts:52-60`

通用 Modal 清洗无条件保留私有光标 marker，因此外部粘贴也能伪造“可信”marker。复现中，一行同时存在伪造 marker 和真实 marker，硬件光标可能跳到攻击者指定的位置。

**修复方向：** 外部字段先按不可信数据清洗；只允许已经确认由 pi-tui 生成、且输入已清洗的渲染行保留真实 marker。

---

## 2. Provider 并发回滚会覆盖另一事务已经提交的凭证

位置：

- `src/adapters/dsh/provider/admin.ts:273-321`
- `src/adapters/dsh/provider/admin.ts:376-420`

已复现的时序：

1. A、B 同时读取旧凭证 `old-key`。
2. A 写 `key-a`，B 写 `key-b`。
3. B 的 settings 提交成功。
4. A 因 revision 冲突进入回滚，无条件恢复 `old-key`。
5. 最终 B 显示成功，但凭证已经被 A 覆盖。

settings revision 只保护设置文档，**不能保护凭证**。同类问题还包括 Apply 期间 shared 引用关系变化后误删凭证。

**修复方向：** 需要 DSH 侧 CAS、版本化恢复或事务能力；至少回滚时必须确认当前值仍是本事务写入值。仅在单个 host 内加 mutex 不能解决跨进程问题。

---

## 3. 旧、新自定义密钥仍可通过错误通道泄露

### Apply 错误没有携带已知 secret 集合

`src/adapters/dsh/provider/admin.ts:376-420` 在 settings 失败时：

```ts
const detail = clean(errorMessage(error))
```

没有传入已经读取的旧 secret 和刚写入的新 secret。专项复现中，不包含 `sk-` 等常见前缀的：

- `old-custom-credential`
- `new-custom-credential`

都原样进入了 `ProviderApplyOutcome.detail`。这同时破坏了“旧明文不出适配器”的承诺。

### 多次 secret prompt 只保留最后一个 secret

- `src/core/provider/auth.ts:144`
- `src/core/provider/auth.ts:231`
- `src/core/provider/auth.ts:238-240`
- `src/core/provider/auth.ts:274-296`

`lastSecret` 会被后一次输入覆盖。授权流程输入两个 secret 后，如果错误包含第一个 secret，它不会被脱敏；notice 路径甚至没有携带当前 secret。

**修复方向：**

- 每次 Apply/Authorization attempt 维护 secret 集合，而不是单值。
- 所有 error、warning、notice、rollback 诊断统一使用全集脱敏。
- `finally` 清空整个集合。
- 测试必须使用没有常见前缀的自定义密钥，避免被通用正则掩盖。

---

## 4. Session 所有权在退出和重叠激活时没有闭合

这一组包含三种已复现的破坏方式。

### 退出会取消 borrowed 会话

调用链：

- `src/app/session-coordinator.ts:124-130`
- `src/adapters/dsh/session-adapter.ts:482-491`

`shutdown()` 不检查 `owned=false`，running borrowed agent 会收到 `agent.cancel()`。

结果是：**关闭当前 TUI，可能中断另一个 TUI/Web 客户端正在运行的轮次。**

### 新代次可能借到随后被旧代次释放的 agent

- `src/plugin/lifecycle.ts:177-180`
- `src/plugin/lifecycle.ts:249-255`
- `src/adapters/dsh/session-host.ts:361-369`
- `src/adapters/dsh/session-host.ts:821-840`

新激活只 fire-and-forget 地关闭旧代次。相同 `sessionId` 下，新 runtime 可以先把旧 agent 当作 borrowed 接入，随后旧 runtime 又把它 dispose。最终新代次绑定一个已经从 registry 删除的对象。

### claimed/prepared handle 会在 dispose 后泄漏

- `src/adapters/dsh/session-host.ts:349-359`
- `src/adapters/dsh/session-host.ts:689-703`
- `src/adapters/dsh/session-host.ts:848-875`
- `src/adapters/dsh/session-host.ts:943-969`

已复现：

- claimed parked 会话在水合期间退出，迟到 rollback 把它重新放进已 dispose runtime 的 parked map，之后无人释放。
- created 会话在 prepare/hydration 中被提前清除 created 标记，最终 handle 关闭后不会再次回收，空会话残留磁盘。

**修复方向：**

- borrowed 永远只能 `detach()`，不能 cancel/dispose。
- 新激活开始 prepare 前，等待旧代次清理完成，或实现显式 ownership transfer。
- 统一跟踪 prepared、claimed、current、parked 和 disposed epoch。
- dispose 后禁止 rollback 重新 park；迟到 handle 必须进入最终释放路径。

---

## 5. best-effort workspace attach 可以永久卡住启动、切换和退出

位置：

- `src/adapters/dsh/session-host.ts:396-406`
- `src/adapters/dsh/session-host.ts:448-464`
- `src/adapters/dsh/session-host.ts:883-923`
- `src/app/session-coordinator.ts:440-448`

create、fork 和 post-commit flush 都会直接等待：

- `registry.resolveByPath()`
- `workspace.attachSession()`

没有超时、AbortSignal 或 generation 检查。

主线复现确认：

- 会话已经 publish，但 FSM 永远停在 `committing/busy`。
- `shutdown()` 可以先返回，而启动/切换 Promise 仍悬空。
- registry 迟到恢复后，还能继续 `attachSession`，把已销毁会话重新挂到工作区。
- busy 时 Ctrl+C 只被消费，不能退出：`src/app/tui-app.ts:1174-1177`。

**修复方向：** 将工作区登记移出会话关键事务，使用有界、可取消、带 generation 的后台任务；await 后和 `attached.set` 前都要检查 disposed 状态。不能只靠放宽 Ctrl+C 绕过根因。

---

## 6. Provider 登出存在实时状态竞态和部分删除失真

位置：

- `src/core/provider/auth.ts:418-491`
- `src/adapters/dsh/provider/admin.ts:331-339`

已确认三类问题：

1. 只依据快照中的 `flow.inFlight` 决定取消。快照为 false、实时已经 true 时，会直接删除记录。
2. 多 flow 中第一个取消等待失败，后面的 flow 连取消请求都不会收到。
3. 多条记录删除时，第一条成功、第二条失败，第一条已永久删除，但 UI 只得到笼统失败，丢失部分成功和 warning 信息。

**修复方向：** 登出应收敛为 host/DSH 侧操作；删除前重新检查实时状态，先向所有 flow 发出取消，再统一等待。无法原子批量删除时，必须返回逐 record 的部分成功结果，不能伪装成可回滚事务。

---

## 7. Windows 自动回收可能删除仍在使用的会话

位置：

- `src/adapters/platform/session-reclaim.ts:39-48`
- `src/adapters/platform/session-prune.ts:265-268,335-352`

Windows 上 `postDisposeProbe()` 固定返回 `false`，把“无法探测锁”当成“无锁”。

当前 DSH `0.2.2-rc.5` 的 Windows 写锁使用**命名内核信号量**，不是文件锁；持有写锁也并不能保证目录删除被文件系统拒绝。因此现有注释中的安全假设不成立。

**立即修复建议：** 在实现兼容的 Win32 信号量探测前，Windows 应返回 `undefined`，让自动回收以 `lock-unknown` 安全保留会话。

---

# 二、中优先级实现问题

| 主题 | 当前问题与位置 |
|---|---|
| 重叠激活的终端清理 | 新 terminal lease 覆盖旧 lease 后，旧 lease 因 token 不匹配直接不执行 `stop()`；最终可能只停止新 TUI。`src/plugin/terminal-host.ts:93-108` |
| 审批/提问 abort | 原 Promise 已结算，但弹层不关闭，broker 仍等待旧 host Promise，后续请求发生队头阻塞。`approval-broker.ts:61-89`、`question-broker.ts:72-101` |
| Discovery 15 秒超时 | 只调用 `abort()`，没有 `Promise.race`；不支持取消的 provider 可以永久卡住向导。`src/app/provider-controller.ts:577-609` |
| Apply 取消契约 | await 期间 abort 后仍可能继续写凭证和 settings。`src/adapters/dsh/provider/admin.ts:250-252,324-414`；当前向导未传 signal，因此也是公共 Gateway 契约缺口 |
| 无认证 Provider 编辑发现模型 | 编辑流程无条件携带派生 `credentialRef`，导致 no-auth 路由在调用 discovery 前就被拒绝。`src/core/provider/wizard.ts:1708-1719`、`src/adapters/dsh/provider/admin.ts:474-499` |
| 环境凭证来源判断不一致 | UI 允许 `project-env`/`user-env` 选择 `use-env`，提交却只接受字面量 `env`。`src/core/provider/wizard.ts:557-620,851-862` |
| ModelCatalog 旧请求回写 | invalidate 前的旧请求可以晚到并覆盖新缓存。`src/core/provider/model-catalog.ts:67-75,87-140` |
| 多 flow 状态投影 | 路由和动作菜单只看第一条 flow，后续已登录/在途状态可能被隐藏。`src/core/provider/admin.ts:363-372,412-447`、`src/app/provider-controller.ts:409-437` |
| 长历史水合卡住事件循环 | `emitHydrationFrames=false` 时整批同步 fold，完全绕过 `loadChunkSize/yieldToLoop`。`src/adapters/dsh/session-adapter.ts:267-280` |
| Spinner 尾部复杂度 | 早期 running tool 会让每个 80ms frame 从其位置扫描并重建到 transcript 末尾。`src/ui/transcript-view.ts:854-920` |
| 文件补全跨工作区污染 | scope 切换不使旧请求失效，workspace A 的迟到结果可覆盖 B 的缓存。`src/ui/file-completion.ts:57-60,121-137` |
| 超大图片反复读取 | 单张图片超过 base64 上限时，完成即被驱逐，`onChange` 又触发读取，形成循环。`src/ui/image-render.ts:107-127,157-208` |
| preferences 活锁抢占 | 只凭 mtime 超过 10 秒就回收锁；持锁进程被 SIGSTOP/长 GC 后，另一进程可抢锁，随后旧写者覆盖新字段。`src/adapters/platform/preferences.ts:216-326` |
| POSIX prune TOCTOU | 二次 flock 仍是瞬时探测；writer 可在隔离后按原路径重新建目录和锁，当前复核不能保证 writer-open 安全。`src/adapters/platform/session-prune.ts:265-268,328-352,420-430` |
| 动态打包门禁过宽 | preset-host 整个文件的白名单会放行任意 `@deepseek-ai/*`，`js-yaml` 又未纳入真实动态解析验证。`scripts/pack-check.ts:42-45,83-97,352-377` |
| 真实契约默认不进 PR CI | DSH contract 和 PTY 仅手动 `workflow_dispatch`，真实宿主 ABI/终端回归可以在 PR 全绿后才暴露。`.github/workflows/ci.yml`、`.github/workflows/smoke.yml` |
| 已知 BUG-015 仍存在 | 自动重试前的 `assistant/attempt` 仍无条件生成 warning，后续 `llm/retry` 不会撤销它。`src/adapters/dsh/transcript-fold.ts:528-533` |

水合问题同时也是**设计文档的问题**：文档把“不发布中间帧”和“不让出事件循环”绑定在一起。实际上 staging 已经屏蔽中间 UI 发布，完全可以分块 fold、块间让出，同时只提交最终一帧。

---

# 三、低优先级但确定的问题

- **后台交互诊断无界增长**：`InteractionRouter.recordsValue` 没有容量或清理，5,000 次请求后 closeAll 仍保留 5,000 条。`src/app/interaction-router.ts:69-70,203-205`
- **模块级诊断去重跨激活泄漏**：第一代出错后，后续 TuiApp 激活不再报告同类错误。`src/app/tui-app.ts:1700-1701`
- **DialogHost 构造失败不清理**：`createView()` 抛错时跳过 `request.dispose()`。`src/app/dialog-host.ts:131-144`
- **pi-tui compat 降级不完整**：合法但冻结的 autocomplete list 被回调修改时会直接抛异常，而不是降级。`src/ui/runtime/pi-tui-compat.ts:107-110,203-207`
- **overlay 上限语义翻倍**：notice 和 pending 各自裁剪到上限，合并后可达配置值两倍。`src/app/session-presentation-store.ts:34,264-300,371-385`
- **隔离区没有崩溃恢复**：rename 后崩溃会留下正常扫描永远看不到的残留目录。
- **prune 删除失败仍返回 0**：`remove-failed`、`unreadable` 等结果只打印 skip，最后无条件成功退出。`scripts/prune-cli.ts:201-215`

---

# 四、设计文档本身的问题

## 1. 历史审计、目标方案和当前事实混用现在时

文档顶部已经宣布 P0–P5 全部完成，但：

- `:23-30` 仍以“当前实现”描述已经解决的问题。
- `:72-85` 仍列旧 `src/dsh`、旧测试数和无 CI/lint。
- `:176-215` 标题仍是“当前架构的真实结构问题”，内容却是重构前目录。
- `:585-600`、`:629-650` 仍把已完成事项写成后续任务和待确认项。

**建议：** 将 §1.1、§2.1–§2.3、§三整体标为 `c966880` 历史审计快照，另写一页当前架构摘要；不要只给部分 Q 项加历史说明。

## 2. “功能目录是唯一行为基线，偏差按它修代码”目前不安全

文档 `:15` 的这一规则会遇到两处真实漂移：

- 功能目录 `:120-151` 的状态栏布局没有当前 preset/token-rate 排列；当前实现和测试见 `src/ui/status-bar.ts:67-82,126-177`。
- 功能目录 `:328,1026` 仍写渐进显示历史，当前实现固定最终页单帧。

如果机械按文档修代码，反而会造成功能回归。**这里应更新功能目录，而不是改当前源码。**

## 3. 启动输入规则与已确认产品行为相反

- 文档 `:412` 要求“不保留预输入”。
- `:566` 把删除预输入列为计划变更。
- `:646` 仍说需要产品确认。

但功能目录 `:42,347`、README 和 BUG-027 都已明确：**保留预输入，但禁止提交、命令和 App 级快捷键。**

## 4. 部分目标条文与最终实现存在合法偏差，应回写设计

例如：

- 文档 `:291` 禁止适配工厂接收 Cordis Context；当前 Provider 工厂接收 Context 后立即收窄，这种实现本身合理。
- 文档 `:446` 要求单一 Provider FSM；当前 Add/Edit 是两个纯状态机，但共享 Plan/Gateway，没必要仅为文字一致再重构。
- `:142` 说 `src/shared` 已删除，`:281` 又保留该目录。
- `:398` 的 `TranscriptStore` 实际应为 `SessionPresentationStore`。
- `:617` 的“transcript 永不含秘密”过于绝对：用户消息和模型输出本来就可能合法包含秘密，应把约束限定为 Provider 草稿、旧凭证和系统诊断通道。

## 5. 信号恢复的验证闭环没有完成

文档 `:348,486,567` 要求 SIGINT/SIGTERM 和异常路径测试，但当前 PTY 冒烟发送的是终端 Ctrl+C，不是 OS 信号。

这不是已证明的运行时缺陷，但不能据此宣称全部验证完成。应明确：

- DSH 宿主 effect 负责什么；
- pi-tui `exit` 兜底负责什么；
- 哪些信号路径尚未保证。

## 6. 小型术语和导航问题

- 确定性性能计数应留在默认测试；L6 只放墙钟、内存趋势和 opt-in 冒烟。
- README 尚未按 `:633` 回链这份架构文档。
- P0–P4 路线和 §8 的待办语气应统一改为完成状态并链接验证文档。

---

# 五、建议修复顺序

1. **先封安全和跨客户端破坏：** 剪贴板控制序列、Provider 密钥泄露、borrowed cancel、Windows 回收 fail-open。
2. **再修所有权和事务：** 激活串行化、in-flight handle 跟踪、workspace attach 异步取消、Provider CAS/回滚和登出语义。
3. **统一取消收敛：** approval/question、discovery、Apply 都必须保证 abort 后 Promise、弹层和持久副作用一致。
4. **修 Provider 功能与 UI 缓存/复杂度：** no-auth、环境来源、多 flow、模型缓存、水合让出、文件补全和大图片。
5. **最后回写文档：** 以已确认行为为准更新功能目录和架构文档，并补上述异常时序回归测试。

最优先的回归测试应包括：双 host 并发 Apply、两次 secret prompt、borrowed running quit、同 sessionId 重叠激活、pending attach 后 dispose、恶意 Ctrl+V，以及 Windows 真实写者持有期间的回收。
