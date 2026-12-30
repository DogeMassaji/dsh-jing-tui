# 8. 后台视图（`/bg`、`/jobs`、`/team`、`/subagents`）

[← 返回目录](README.md)

## 8.1 通用结构

- `/bg` 打开 `Background` 弹层，标题右侧紧贴标签栏 `Workspace` / `Jobs` / `Subagents` / `Team`，用竖线 `│` 分隔：`Background │ Workspace  Jobs  Subagents  Team`；当前标签用强调色加粗，非活动标签弱色，窄屏时先截断/隐藏标签栏以保住列表。
- `/jobs`、`/team`、`/subagents` 复用同一个弹层并直接落在对应标签；默认打开 `/bg` 落在 `Workspace`。
- `Tab`（下一个）与 `Shift+Tab`（上一个）在四个标签间循环；切换标签会重新读取该标签数据、清空该标签搜索/展开/光标状态。
- 每个标签独立显示加载中、读取失败、服务不可用、无当前会话、空列表、无搜索结果等状态；切换标签或关闭弹层会取消旧读取，旧响应不会覆盖当前视图。
- 列表统一使用窗口滚动、`↑` / `↓`、`PgUp` / `PgDn` 和 `(当前/总数)` 页码；每行前置静态状态点（绿 / 黄 / 红 / 空），不闪烁。
- `F1` 不再隐藏或显示底部提示区；`/bg` 底部提示始终渲染。
- `Esc` / `Ctrl+C` 关闭。切换会话会关闭所有弹层。
- 文本过滤集中在 `workspace` 与 `team` 两个标签；`jobs` 与 `subagents` 作为纯键盘列表，普通字符键入不改变列表。
- 当当前标签存在运行中的行时，只读标签会每秒重新读取一次状态；运行结束后停止定时刷新。`workspace` 标签改为每秒重绘相对时间，不重新读取工作区结构。

## 8.2 `workspace` 标签：工作区与会话树

数据接入 DSH 原生工作区注册表（与 DSH Web 共用同一份数据）；工作区是父行，会话缩进为子行。

**工作区父行**

- 显示：光标列 + 折叠列 + 状态点 + `工作区名 [状态标签] · 工作区路径`，行尾右对齐 `N sessions`（1 条显示 `1 session`，0 条也显示 `0 sessions`，统计不含已归档会话）。
- 工作区名优先用注册表标题；没有标题时用路径末段；有状态标签时紧跟名称：`[current]` 表示当前会话所属工作区，`(unregistered)` 表示未登记的当前目录合成行（弱色）。
- 工作区路径把 `$HOME` 缩短为 `~` 并以弱色显示；没有可见会话的工作区仍显示但不可折叠。
- 状态点取该工作区下已观察到的子会话的最坏状态：红 > 黄 > 绿；无已知状态时留空。
- 工作区行不显示时间。
- 窄屏时先截路径再截标题，尽量保留状态标签、折叠标记与行尾会话数；路径与计数始终保持弱色，选中行整行进入强调色加粗样式（状态点保留语义色）。

**会话子行**

- 相对工作区缩进两列，无折叠标记；显示状态点、可选置顶星标 `★`、会话标题（缺失显示 `(untitled)`）、状态标签 `[current]` / `[archived]`（弱色紧跟标题）、行尾右对齐相对活动时间。
- 状态点含义：绿 = 最后正常完成，黄 = 运行中，红 = 异常结束，空 = 冷会话或未观察；时间取本进程观察到的事件时间，其次持久化日志修改时间，再次创建时间；超过 7 天显示日期。
- 标题过长时先截标题并加 `…`，尽量保留 `[current]` / `[archived]` 与时间。
- 已归档会话默认隐藏，`Alt+A` 才显示；归档会话显示 `[archived]`。

**搜索与展开**

- 搜索只按会话标题匹配，不区分大小写；不匹配工作区名称/路径或会话 id：
  - 会话命中时保留其工作区父行作为不可折叠标题，并只列出命中的会话；
  - 没有命中会话时不显示任何工作区行（包括只命中工作区名称/路径的查询）；
  - 降级只读板同样只按会话标题筛选所属工作区父行；
  - 清空搜索后恢复之前的展开集合与光标位置。
- 打开标签时自动展开当前会话所在工作区并把光标放到当前会话；后续刷新保留用户展开的集合与光标所在行（按行 id 保持，不按数组下标），行消失时回退到相邻可见行。
- `←` / `→`：工作区行收起/展开；`→` 在已展开工作区上进入第一个会话子行；`←` 在会话子行上回到父工作区。
- `↑` / `↓` 与 `PgUp` / `PgDn` 在可见行间移动。

**工作区与会话操作**

| 键 | 作用在 | 行为 |
|---|---|---|
| `Enter` | 会话子行 | 打开该会话（当前会话除外） |
| `Ctrl+N` | 任意行 | 在光标所在工作区（或会话所属工作区）新建会话并切换过去 |
| `Ctrl+R` | 工作区父行 | 打开文本输入弹层重命名工作区；对未登记目录命名时会同时将其登记为工作区 |
| `Ctrl+R` | 会话子行 | 打开文本输入弹层重命名会话；只对当前会话生效，其他会话提示 `Only the current session can be renamed.` |
| `Ctrl+D` | 会话子行 | 未归档会话先二次确认再归档（从列表隐藏、保留日志、停止其活动）；已归档会话直接取消归档；当前会话不允许归档 |
| `Ctrl+P` | 会话子行 | 置顶 / 取消置顶；置顶后标题前显示 `★` 并排在列表前部 |
| `Alt+N` | 任意行 | 打开文本输入弹层登记新工作区，要求输入已存在目录的绝对路径；已登记则提示已存在 |
| `Alt+D` | 工作区父行 | 二次确认后移除工作区登记（保留目录与会话日志）；当前工作区不允许移除；仅已登记的真实工作区可移除 |
| `Alt+A` | 任意行 | 显示 / 隐藏归档会话 |
| `Esc` | 任意 | 关闭弹层 |

- 操作成功/失败均以 notice 反馈确认；失败时弹层保持打开并刷新。
- 当部署未提供工作区注册表时，标签降级为只读的按目录聚合工作区列表，仅支持浏览、过滤与翻页，底部提示说明只读原因。

## 8.3 `jobs` 标签：后台作业

- 列表合并两个来源：当前进程可见的 live job 与当前会话持久日志中的 `job/registered` / `job/settled` 历史；同一 jobId 只显示一行，live 行以 live registry 的状态与 `progress` 为准，历史补齐 registry 已丢弃的已结束行。
- 只保留 owner 为当前会话的历史行，fork 复制来的父会话 job 不显示；普通前台 bash 调用不出现在列表与 dock 中；只有以后台方式运行或超时转入后台的 bash 才显示。
- 每行显示：状态点 + `id · 状态 · label`，有 progress 或 detail 时追加 ` · <内容>`；行尾弱色显示时间：
  - 运行中（`running` / `stopping`）：已运行时长 `M:SS`（超过 1 小时为 `H:MM:SS`）；
  - 已结束：完成时间（同日 `HH:MM`，同年跨日 `MM-DD HH:MM`，跨年 `YYYY-MM-DD HH:MM`）；
  - `interrupted`：显示开始时间。
- 状态映射：
  - 绿色 = `completed`；
  - 黄色 = `running` / `stopping`；
  - 红色 = `failed` / `killed`（界面文案 `cancelled`）/ `interrupted`；
  - 空 = 未知状态。
- 状态文案：`running`、`stopping`、`completed`、`cancelled`、`failed`、`interrupted`。
- 历史中只有 `registered`、没有对应 `settled` 的记录（例如进程崩溃或强退）在历史加载完成后显示为 `interrupted`（红点），不会伪装成 `running`；退出 TUI 时仍在运行的 job 由 DSH 结算为 `cancelled`。
- 排序：运行中/stopping 行在前，按开始时间升序；已结束行在后，按完成时间降序；刷新后按 jobId 保持光标。
- 全部历史行都会保留，超出一屏后通过窗口滚动、`↑` / `↓`、`PgUp` / `PgDn` 与 `(n/N)` 浏览；列表只显示作业摘要，不展开输出。
- 操作（控制面可用时）：
  - `k`：停止当前选中的 live job（`running` / `stopping`），不弹确认；选中历史行时无操作并提示 `Only running jobs can be stopped.`；执行后光标尽量保持在该 job 上并刷新；
  - `Ctrl+X`：停止当前标签页列表中的全部 live job（包含当前会话可见的无主 job）；先弹出二次确认，取消则不做任何请求；确认后逐个请求停止，单个失败不中止其余，最后给出一条汇总 notice（成功/失败数量）并刷新；
  - 控制面不可用时隐藏 `k` / `Ctrl+X` 提示，底部改为降级提示，不伪造成功；
  - 停止请求发送后保留历史行，并刷新到宿主返回的最新状态。
- 历史/实时刷新：运行中行存在时每秒重读该标签，结束后停表。
- 服务缺失时显示 `The background job service is not available.`；无当前会话时显示 `No live session yet.`；无数据时显示 `No background jobs in this session.`。

## 8.4 `subagents` 标签：子代理

- 显示当前会话的全部子代理后代（递归目录），每行显示状态点 + 路径/名称 + 模式 + 活动状态；`one-shot` 与可继续子代理都包含。
- 状态点：
  - 运行中（`running`）为黄点，优先于历史结果；
  - 非运行子代理会读取其持久化最后轮结果：正常完成绿点、失败红点；没有结果时留空；
  - diagnostic 行（某个子代理分支无法读取）显示 `⚠ <名称> · <原因>`，弱色且无状态点。
- 列表只显示子代理摘要与状态；停止请求只是中断当前激活，子会话本身保留。
- 操作：
  - `Enter`（提示 `enter open`）：进入当前选中的 `child` 子代理并关闭弹层；diagnostic 行不可进入并提示 `Only readable subagent sessions can be opened.`；进入动作与停止控制解耦，缺少 `subagents.interrupt` 时仍可进入只读查看；
  - `k`（控制面可用时）：中断当前选中的 `running` 子代理；`inactive` 行或 diagnostic 行不操作并提示 `Only running subagents can be stopped.`；
  - `Ctrl+X`（控制面可用时）：中断本标签页全部 running 子代理，先二次确认；逐个执行，单个失败不影响其余，最后汇总提示；
  - 停止操作后不在本地乐观改写活动状态，等待下次列表刷新或状态事件更新，因此状态可能短暂仍显示 `running`；失败时只记 notice；
  - 控制面缺失时隐藏 `k` / `Ctrl+X` 提示并显示降级提示。
- 进入子代理：
  - 运行中/驻留子代理只借用宿主已有的 live Agent（`owned=false`）；冷子代理通过 `sessionQuery` 只读历史快照打开，不激活 Agent，也不调用通用 `agents.resume` / `agents.create`；普通会话恢复入口拒绝 `origin: 'subagent'` 的会话。
  - 进入后主界面显示子代理路径/名称与只读说明；底部提示显示 `↳ <path>`（只读含 `read-only`）与 `ctrl+q parent · /parent`，运行中/压缩中合并为 `ctrl+q parent · /parent · esc interrupt`。运行/压缩中按 `esc` 中断当前子代理（保留编辑器草稿；只读子代理不触发中断接口）。当前子代理内再次打开 `/subagents` 以该子代理为根列出其后代；支持直接进入孙代理时按目录 `parentId` 构建祖先链，逐层返回。
  - 无弹层且已进入子代理时，按 `ctrl+q` 或输入 `/parent` 返回直接父 agent；有弹层时 `ctrl+q` 不触发返回。根会话中输入 `/parent` 只提示 `Not inside a subagent.` 且不切换会话，而 `ctrl+q` 会退出当前空闲且非新的会话（见 §6.3），不会触发出子代理返回路径，也不改写 `/resume` 历史。普通会话切换（`/new`、`/resume`、`/fork`、`/bg` workspace 打开会话等）成功后清空返回链。
  - `one-shot` 与未知模式子代理只读：普通文本提交被拦截并保留草稿，提示 `This subagent is read-only; only a continuable subagent accepts follow-ups.`，不调用任何 Agent/续聊/中断接口。
  - `continuable` 子代理允许文本续聊：通过 DSH 的 `subagents.prompt` 投递（`interject` 映射 `steer`，`queue` 映射 `queue`），不直接写入 Agent inbox；冷子代理首次续聊被接受后重绑 live 视图并继续显示更新。子代理续聊不接受图片/文件附件，给出明确提示。
  - 进入/退出沿用普通会话切换事务：先加载成功才提交，失败保留原会话/链路/草稿并提示；父会话仍有运行中工作或子代理时按现有 park 规则驻留，退出只 detach 借用的子代理，不 dispose/drain 子代理树；父会话挂起的 approval/question 不泄漏到子代理界面，后台路由与返回后的行为与普通会话切换一致。
- 列表保留全部子代理条目，通过窗口滚动、翻页与 `(n/N)` 浏览；运行中行存在时每秒刷新。
- 服务缺失显示 `The subagent service is not available.`；无当前会话显示 `No live session yet.`；空列表显示 `No subagents in this session.`；所需只读/续聊能力缺失时降级并明确提示，不把未知模式当成 continuable。

## 8.5 `team` 标签：Agent Teams 任务板

- 只读展示当前会话启用 Team 模式后的任务板；每行显示状态点 + `id · 状态 · subject`。
- 状态文案：`pending`、`in progress`、`completed`、`deleted`；状态点映射：
  - 绿 = `completed`；
  - 黄 = `pending` / `in_progress`；
  - 红 = `failed` / `cancelled`（若宿主返回）；
  - 空 = `deleted` 或其他未知状态。
- 搜索框按任务行文本（id / 状态 / 主题）过滤；任务板只读，提供滚动、翻页与过滤浏览。
- 存在进行中的任务（`in_progress`）时每秒刷新，结束后停止刷新。
- 服务缺失显示 `The Team service is not available.`；无当前会话显示 `No live session yet.`；空列表显示 `No Team tasks in this session.`。

---

