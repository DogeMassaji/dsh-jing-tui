# SPEC - TUI 会话已读未读状态

> Date: 2026-12-31 | Status: draft

## 1. Goal

在 TUI 进程中为顶层会话实现“已读/未读”状态语义：绿点和红点表示后台结算后尚未查看的结果，切换到该会话即清除；同时把会话状态的写入、派生与判断收敛到统一的状态管理器，避免 `/resume`、`/bg`、状态栏 `sessions` 组和各类逻辑判断各自维护一套规则。

## 2. Users and scenarios

- 用户在 TUI 中正在使用会话 A，切到会话 B 后，A 在后台完成或失败；用户随后在 `/resume`、`/bg` 的 workspace 树或状态栏 `sessions` 组看到 A 的未读绿点或红点，切回 A 后该点消失，再切走也不会重新出现。
- 用户只是打开一个旧会话（日志最后一条是完成或失败）然后切走；该会话不应因此被标记为绿点或红点。
- 用户需要退出 TUI 或切换会话时，系统判断是否存在“正在工作中的会话”只依据真实运行状态，不受未读绿点/红点影响，且与列表展示使用同一状态来源。

## 3. Scope

**References**:
- `docs/feature-catalog/zh-CN/02-interface-and-status-presentation.md` §2.4（状态栏 `sessions` 组）
- `docs/feature-catalog/zh-CN/06-session-management.md` §6.2（`/resume` 列表状态点）
- `docs/feature-catalog/zh-CN/08-background-view.md` §8.2（`/bg` workspace 树状态点）
- `docs/feature-catalog/zh-CN/02-interface-and-status-presentation.md` §2.3（退出确认的工作中判断）

**Do**:
- 顶层会话状态区分“运行中（黄）”与“已结算（完成/失败）”，并为已结算结果维护已读/未读：仅当会话在非当前会话状态下结算时，才产生未读绿点（正常完成）或未读红点（失败）；切换到该会话即标记为已读并清除绿/红点。
- 取消“只打开旧会话就用日志最后结果播种状态”的行为：打开旧会话不产生绿点/红点；只有本进程实际观察到的运行与结算才改变状态。
- 当前会话在运行中仍显示黄点；当前会话自己结算后直接视为已读，不产生绿点/红点。
- `/resume` 会话行、`/bg` workspace 会话行与工作区聚合点、状态栏 `sessions` 组统一使用同一状态管理器给出的有效状态。
- 退出确认、会话驻留（park）等关于会话状态的逻辑判断从同一状态管理器读取运行状态，不再在各处重复拼装规则。
- 同步更新上述 feature-catalog 中受影响的会话状态点说明（中文与英文对应文档）。

**Don't**:
- 不改变 `jobs`、`team`、`subagents` 标签以及 dock 的 `subagents`/`jobs` 分组的状态点含义；它们仍表示运行中或最后结果。
- 不新增手动标记已读/未读的快捷键、菜单或命令；已读只由切换到该会话触发。
- 不把已读/未读状态持久化到磁盘；不引入跨 TUI 进程共享的已读状态。
- 不接入 DSH Web 的 `dsh-client-ui-session-status` 包，不新增 Cordis 服务或 `inject` 声明。
- 不改变运行中状态的判定、`Working…`/`Interrupted` 状态提示、相对活动时间计算、`/resume` 排序与访问历史规则。
- 不改变未读状态与后台作业、子代理结果之间的既有计数关系（`sessions` 组仍排除当前会话与当前会话的子代理）。

## 4. Acceptance criteria

- A1：在一个干净进程打开一个历史日志最后为 `completed` 或 `failed` 的旧会话并切走，`/resume`、`/bg` workspace 和状态栏 `sessions` 组均不出现该会话的绿点/红点。
- A2：会话 A 运行中切到 B，A 在后台正常完成；`/resume`、`/bg` workspace 会话行显示 A 的绿点，状态栏 `sessions` 组计入一个绿点，workspace 聚合点反映该绿点。
- A3：会话 A 运行中切到 B，A 在后台失败；对应列表行与状态栏 `sessions` 组显示/计入红点，workspace 聚合点反映该红点。
- A4：A 在后台完成或失败后处于未读状态，切换到 A 后其绿点/红点立即消失；再切到其他会话时，A 不再重新出现绿点/红点，状态栏 `sessions` 组也不再计入它。
- A5：当前会话运行中在 `/resume` 或 `/bg` workspace 行显示黄点；当前会话自己完成或失败后不显示绿点/红点，之后切走也不产生未读点。
- A6：A 处于未读绿点或红点状态时若重新开始运行，显示黄点且不计入未读；若在未读状态下再次切走并结算，按最新一次后台结算结果重新标记未读绿点或红点。
- A7：在相同状态事件序列下，`/resume`、`/bg` workspace、状态栏 `sessions` 组与退出确认中的“其他会话是否运行中”给出一致结论；未读绿/红点不会触发退出确认中的工作中提示，真实运行中会触发。
- A8：会话状态只由一个统一管理器写入和派生；`/resume`、`/bg`、dock 分组、会话切换、退出确认与 park 判断均通过该管理器读取状态，不各自维护一套已读/未读或运行中规则。
- A9：现有 `jobs`、`team`、`subagents` 与 dock 的 `subagents`/`jobs` 分组状态点行为保持不变，相关测试继续通过。
- A10：受影响的 feature-catalog 中英文文档已更新为新语义。

## 5. Constraints

- 遵循现有 Cordis 插件架构与 TUI 分层：纯规则/核心模块不依赖 DSH 运行时或终端；适配器负责接入宿主事件；UI 只消费状态读取接口。
- 状态仅保存在 TUI 进程内存中，受现有会话数量上限约束；状态变化需触发已打开的 `/resume`、`/bg` 及状态栏重绘，且不重新读取会话列表或 workspace 注册表。
- 不新增运行时依赖，不修改 DSH 依赖版本。
- 需要保持 `npm run typecheck`、`npm test`、`npm run lint`（或项目现有等价检查）通过。

## 6. Assumptions and open questions

| Assumption | Basis | Status (confirmed / unverified) |
|---|---|---|
| 已读/未读仅作用于顶层会话；子代理、job、team 状态点保持原有结果语义 | 用户在范围确认中选择“只改顶层会话” | confirmed |
| 切换到某会话（成为当前会话）即清除其未读绿/红点；仅打开 `/resume` 或 `/bg` 列表、移动光标不标记已读 | 用户明确“当我切换到会话a的时候，此时的绿点就应该消失” | confirmed |
| 当前会话自己完成或失败时直接视为已读，不产生绿/红点，之后切走也不保留 | 用户第二轮澄清问题被取消，按“绿/红点只用于离开后才结算的后台会话”推断 | unverified |
| 已读/未读状态只在当前 TUI 进程内存中有效，重启后旧会话不显示绿/红点 | 用户表述“在 tui 进程中” | unverified |
| 黄点继续表示运行中，不区分当前会话与后台会话；未读状态下重新运行时黄点优先 | 用户明确“黄点不变，依旧是进行中” | confirmed |
| 工作区聚合点继续取子会话有效状态中最严重者（红 > 黄 > 绿），无状态留空 | 现有 feature-catalog §8.2 与现有实现 | confirmed |
| 会话状态统一管理器继续承担活动时间记录与子代理运行状态查询，不改变这两项既有行为 | 现有 `SessionStatusStore` 职责与 feature-catalog 约定 | confirmed |
