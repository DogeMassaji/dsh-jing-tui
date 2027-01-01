# DSH v0.2.3-alpha.1 版本改动与实现状态

> Date: 2026-12-30 | Status: draft
> 来源：[DSH v0.2.3-alpha.1 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.1)；核对基线：[dsh-v0.2.3-alpha.2.md](./dsh-v0.2.3-alpha.2.md)

---

## 结论与判定口径

当前已完成 `0.2.3-alpha.2` 的版本基线，并按官方条目核对了 `0.2.3-alpha.1` 的新增功能、体验优化、问题修复和其他变更。复核后，问题修复与其他变更多数随 DSH 宿主继承、TUI 已有正确行为或不属于 TUI 场景；新增功能和体验优化中仍有多项未实现或未验收；此前待运行态验收的 4.3、4.5、4.9.1 已完成人工验证并标为 ✅。所有官方发布说明标注为实验性，以及实现包/组合包明确以 `experimental` 提供的功能均标为 ⏸️（不做）。之前的交付只能算完成了一部分升级兼容底座，不能算“实现了文档中的功能”。

- ✅ 已完成：本项目代码/配置/测试/验收完成
- 🟨 部分完成：有部分改动，但文档要求未全部满足或未完成运行态验收
- 🟥 未完成：未实现、未接入或未验证
- ⏸️ 不做：当前项目不实现该场景，本次不改动
- 🧪 实验性：DSH 官方发布说明标注为实验性的功能，或实现包/组合包明确以 `experimental` 提供的功能（在本项目中统一标为 ⏸️ 不做）

> 章节表中的「序号」沿用官方发布说明的条目编号，不按表格行重新编号：未拆分的条目保持裸官方编号（如 `2`），同一官方条目拆分为多行时追加子序号（如表中 `1.1`、`1.2`）；正文与一览表引用时使用 `<章节>.<官方编号>.<子序号>` 三级引用（本表中拆分的官方条目为 4.1、4.9、4.14、4.18、4.20，对应引用如 `4.9.1`/`4.9.2`）。

---

## 版本基线（`0.2.3-alpha.2`）

`alpha.2` 本身无新增用户功能，无需单独适配产品功能。

| 改动项 | 状态 | 当前实际情况 |
|---|---|---|
| Node.js 要求改为 `^24.22.3 \|\| >=26.13.1` | ✅ | 已更新 `package.json`、README、功能目录、CI；真实验证环境为 Node `v24.22.3` |
| DSH 与 Cordis 依赖对齐 | ✅ | `package.json`、`package-lock.json`、`@deepseek-ai/cordis`（4.2.1）及全部 `@deepseek-ai/dsh-*` 已对齐 `0.2.3-alpha.2` |
| 使用可启动的 `alpha.2` 作为基线 | ✅ | 已用隔离安装的 `dsh-0.2.3-alpha.2` 跑通 contract、PTY smoke 和 `--dump-config` |
| 文档 / README / CI 同步 Node 与 DSH 版本 | ✅ | 已完成 |
| `alpha.2` 升级影响整体 | ✅ | Node / DSH / Cordis / 启动基线已完成；`alpha.1` 的破坏性变更与需验收项（含 4.3、4.5、4.9.1）已人工验证通过（见 4. 其他变更） |

### 实验性功能一览

官方发布说明中明确写有“实验性”的条目，以及发布说明未写“实验性”字样、但实现包/组合包明确为 `experimental` 的条目（后者在“官方标注”列注明）：

| 所在章节 | 条目 | 官方标注 | 状态 |
|---|---|---|---|
| 1.1 | 插件市场 Git 仓库来源 | 发布说明未写“实验性”；由 `@deepseek-ai/dsh-experimental-plugin-market-bundle` 提供（实验性自定义插件索引，默认禁用） | ⏸️ |
| 1.2 | 时间线插件 | 新增实验性时间线插件 | ⏸️ |
| 1.3 | 代码审阅页面 | 发布说明未写“实验性”；由 `@deepseek-ai/dsh-experimental-forge-bundle` / `dsh-experimental-client-ui-forge` 提供 | ⏸️ |
| 1.4 | 代码审阅扩展与 GitLab | 发布说明未写“实验性”；审阅扩展由实验性 Forge 包提供（GitLab 提供方为 `dsh-forge-gitlab`） | ⏸️ |
| 2.9 | 代码审阅与工作树体验 | 发布说明未写“实验性”；由 `dsh-experimental-forge-bundle` 与工作树实验包提供 | ⏸️ |
| 2.19 | 共享会话改进 | 发布说明未写“实验性”；由 `@deepseek-ai/dsh-experimental-liveshare` 提供（默认 Web profile 不包含） | ⏸️ |
| 3.4 | PTC 中 PR 出现在代码审阅面板 | 发布说明未写“实验性”；属实验性 Forge/代码审阅组合包 | ⏸️ |
| 3.14 | 个性化页面后台创建 | 修复实验性个性化页面无法在后台创建的问题 | ⏸️ |
| 4.7 | Computer Use | Windows 新增实验性支持（macOS 部分不是实验性）；整个 CUA bundle 在实验性插件列表中 | ⏸️ |
| 4.8 | Computer Use MCP 接入 | 发布说明未写“实验性”；`dsh-cua-mcp` README 称其为实验性组合包 | ⏸️ |
| 4.14.2 | 工作树工具 `enter_worktree` / `exit_worktree` | 发布说明未写“实验性”；由 `@deepseek-ai/dsh-experimental-tool-worktree` / `@deepseek-ai/dsh-experimental-worktree` 提供，属 `dsh-experimental-forge-bundle` | ⏸️ |
| 4.16 | 持久终端 | 恢复实验性「持久终端」的启停与详情入口 | ⏸️ |
| 4.17 | SQLite 会话存储 | 支持实验性 SQLite 后端 | ⏸️ |

---

## 1. 新增功能

| 序号 | 官方条目 | 状态 | 当前实际情况 |
|---|---|---|---|
| 1 | 🧪 插件市场支持添加 Git 仓库作为插件来源，私有仓库中的插件也能浏览和安装 | ⏸️ | 由实验性 `@deepseek-ai/dsh-experimental-plugin-market-bundle` 提供（实验性自定义插件索引，默认禁用）；TUI 没有插件市场页面、索引源管理、Git 插件安装/详情交互 |
| 2 | 🧪 新增实验性时间线插件，可查看智能体任务树、阻塞事项和进展报告，点击进度条可展开任务树，任务与报告语言可选跟随对话 | ⏸️ | 无 `/timeline`、任务树、进度条、报告、导入导出、时间线工具接入 |
| 3 | 🧪 新增代码审阅页面，可集中查看本人相关的 GitHub PR，浏览描述和变更，并在页内与智能体协作审阅 | ⏸️ | 由实验性 `@deepseek-ai/dsh-experimental-forge-bundle` / `dsh-experimental-client-ui-forge` 提供；TUI 没有代码审阅页面/视图/操作 |
| 4 | 🧪 代码审阅插件新增扩展机制，插件可添加自己的审阅视图和行注解，并在工具栏、文件菜单和评论框中加入自定义操作；同时支持评审和合并 GitLab | ⏸️ | 审阅扩展由实验性 Forge 包提供，GitLab 提供方为 `dsh-forge-gitlab`；TUI 没有代码审阅页面/视图/操作，未接入 Forge 扩展机制或 GitLab MR |
| 5 | 新增会话状态区域，可集中查看工作目录、变更请求、子智能体、任务和插件状态，支持在较窄窗口停靠及拖动调整分区顺序 | ⏸️ | TUI 仍只有原有本地运行状态点；未接入 DSH 新会话状态包 |
| 6 | 新增会话已读/未读状态，完成后提醒未读，可用菜单或快捷键切换；改善最近会话切换并保留侧栏状态 | ⏸️ | 无已读/未读提醒与快捷键；TUI 继续使用自己的 `SessionStatusStore`，不接入 DSH 新包 |
| 7 | Web 连接模式新增远程登录，可使用独立登录链接或设备配对方式访问，并提供标准化连接鉴权 API 供插件注册 | ⏸️ | 未实现 |
| 8 | 插件页支持统一管理连接器账号，MCP 支持 OAuth 授权与凭据自动刷新；CLI 应用插件共用账号管理和上游技能下载能力 | ⏸️ | 未实现；无 TUI 连接器账号 / MCP OAuth 管理入口 |
| 9 | 新增可选的 Linear、Notion、腾讯文档、飞书、企业微信、腾讯会议和钉钉连接器插件，可在插件页连接或授权后在对话中使用相应服务 | ⏸️ | 未实现；上述连接器也没有 TUI 管理入口 |

---

## 2. 体验优化

| 序号 | 官方条目 | 状态 | 当前实际情况 |
|---|---|---|---|
| 1 | 简化模型菜单中的智能体团队入口，开关与开销说明移到二级面板 | ⏸️ | 未做 TUI 对应调整 |
| 2 | 修复子智能体模型选择与消息来源识别，授权设置及时生效，并完善结果汇报和关键发现通知 | ⏸️ | 未做 TUI 对应调整 |
| 3 | 改善子代理、分支会话阅读与创建体验，继承历史与新消息之间显示分隔线 | ⏸️ | 未做 TUI 对应调整 |
| 4 | 加快会话列表与 `@` 引用候选的加载 | ⏸️ | 未做 |
| 5 | 优化搜索列表的模糊与跨语言匹配，例如输入 `cpt` 可找到 `/compact`；新建会话时可按名称或目录路径搜索工作区 | ⏸️ | 未做 |
| 6 | 优化自动化任务的推荐、删除确认和会话标记，新增「每周回顾」推荐 | ⏸️ | 未做 |
| 7 | 优化 DeepSeek 图片上传，多张图片并发上传，遇到限流时自动重试 | ✅ | 由 DSH 宿主 `dsh-llm-deepseek` 实现：`fileUploadConcurrency` 默认 3、`fileUploadMaxRetries` 默认 2，HTTP 429 按 `Retry-After` 重试，超时回退内联图片。TUI 只通过 `ctx.attachments` 提交图片并交由 Agent 上传，无自有上传逻辑，无需 TUI 兼容；未另做真实限流网络验收 |
| 8 | 改善 `web_fetch` 网络失败时的提示，显示可读的失败原因和处理建议 | ✅ | 宿主 `dsh-web-fetch-http` 已将网络故障分类为 7 种 `WEB_FETCH_*` 错误码；TUI 在普通与 PTC 工具卡中保留结构化错误码，对失败的 `web_fetch` 在标题行状态词后以错误色显示对应本地化“原因 + 处理建议”摘要（折叠行单行截断，展开行完整显示），展开结果区保留原始诊断/错误码；未知码与其他工具不显示该摘要 |
| 9 | 🧪 优化代码审阅与工作树体验，变更请求列表更紧凑、可折叠，GitHub PR 状态更新更及时，变更浏览更清晰；工作树可自定义分支名、从远端分支创建，并在首条消息发出后创建 | ⏸️ | 由实验性 `dsh-experimental-forge-bundle` 与 `dsh-experimental-worktree` / `dsh-experimental-tool-worktree` 提供；代码审阅体验改进与工作树分支/创建时机调整本次不做 |
| 10 | 改善长会话中流式输出、轮次导航和拖动右侧栏时的响应，减少大型 Markdown 表格和列表在对话与文档预览中的卡顿 | ⏸️ | 未做 |
| 11 | 优化界面显示与列表交互，统一图标、对齐和间距，改善侧栏滚动与拖动排序，修复多处显示问题 | ⏸️ | 未做 |
| 12 | Office 技能统一通过 `/office` 提供 Word、PowerPoint 和 Excel 指引，旧格式命令和自定义配置需迁移；内置 Python 提供 `pypdf`，Office 指引也说明如何用它处理已有 PDF | ⏸️ | 未做 TUI 专门适配与验收，旧命令迁移不做 |
| 13 | 可从对话中的压缩记录在右侧栏预览手动或自动生成的上下文压缩摘要 | ⏸️ | 未实现 |
| 14 | 桌面版可从应用菜单直接打开「设置」，菜单同步显示当前生效的单步快捷键 | ⏸️ | 未做 |
| 15 | 在空白输入框按 `↑` 可召回本会话已发送的消息文本，再用 `↑`/`↓` 浏览，不覆盖正在编辑的草稿 | ⏸️ | 未做 |
| 16 | 文件右键菜单新增「添加到对话」，可直接插入引用并继续编辑，不会自动发送 | ⏸️ | 未做 |
| 17 | 可将普通会话从列表拖到右侧栏打开并继续对话，无需离开当前会话 | ⏸️ | 未做 |
| 18 | 可在「模型」设置中自定义内置目录模型的推理档位，关闭自定义后沿用目录默认档位 | ⏸️ | TUI 未实现模型级推理档位自定义：`/model`、`/effort` 只能选择宿主 `resolveModelInfo` 返回的档位并保存默认模型选择；`/provider` 编辑模型只改模型 id，会保留已有的 `reasoningEfforts` 字段但不提供编辑入口，也没有“关闭自定义回退目录默认档位”的开关 |
| 19 | 🧪 优化共享会话在各功能中的支持度，读者可以参与更多操作 | ⏸️ | 由实验性 `@deepseek-ai/dsh-experimental-liveshare` 提供（默认 Web profile 不包含）；TUI 未做 |

---

## 3. 问题修复

| 序号 | 官方条目 | 状态 | 当前实际情况 |
|---|---|---|---|
| 1 | 修复切换模型后首个请求超出上下文时会话卡住的问题，自动恢复和 `/compact` 改用最近回答的模型生成摘要 | ✅ | 宿主 Agent Loop / `dsh-compaction-basic` 处理（已含 answered-route 逻辑）；TUI 只调用 `agent.model.select` 并渲染事件，随 DSH 升级继承，无需 TUI 适配 |
| 2 | 修复 DeepSeek 图片上传问题：服务无响应时不再每次请求都长时间等待，取消上传不再导致运行时退出 | ✅ | 宿主 `dsh-llm-deepseek` 修复 Files API 上传超时/取消行为；TUI 只调用 `agent.cancel`，无自有上传逻辑，随 DSH 升级继承，无需 TUI 适配 |
| 3 | 修复在 Python wheel 等单文件运行时中恢复旧版会话失败的问题 | ✅ | 宿主会话持久化/运行时路径修复；TUI 通过 DSH 会话服务恢复会话，无单文件运行时打包代码，随 DSH 升级继承 |
| 4 | 🧪 修复在 PTC 程序中通过 `gh` 或 `git push` 操作的 PR 不出现在代码审阅面板的问题 | ⏸️ | 属实验性 Forge/代码审阅组合包；TUI 没有代码审阅面板，无此场景 |
| 5 | 修复 macOS 上输入框按 `Home`/`End` 会滚动对话的问题，现在移到当前行首或行末 | ✅ | TUI 编辑器基于 pi-tui，`Home`/`End` 默认映射为当前行首/行尾（`tui.editor.cursorLineStart` / `cursorLineEnd`），不会滚动对话；已验证无此问题 |
| 6 | 修复浏览器拒绝剪贴板写入时复制按钮无效的问题 | ✅ | TUI 的 `[copy]` 经终端 / OSC 52 写入，失败时显示 `transcript.copy.failed` 提示；不依赖浏览器 Clipboard API，无“按钮无效”问题 |
| 7 | 修复 Windows 安装完成时拖动导致输入卡住和关闭按钮失效，以及卸载后残留系统登记、清理失败未报告的问题 | ⏸️ | Windows 安装/卸载器问题，TUI 无安装器 |
| 8 | 修复 Windows 桌面版用「在应用中打开」启动 VS Code、Cursor 等编辑器失败的问题 | ⏸️ | Windows 桌面版功能，TUI 无“在应用中打开” |
| 9 | 修复桌面版打开用量、充值页面后 `Cmd+W` 无法关闭窗口的问题 | ⏸️ | 桌面版窗口快捷键，TUI 无桌面窗口 |
| 10 | 修复只创建或编辑过自动化任务的会话也显示时钟标记的问题 | ⏸️ | 自动化任务时钟标记属于 Web 会话列表界面，TUI 无此标记 |
| 11 | 修复切换会话时草稿附件丢失的问题，上传和图片预览也会保留 | ⏸️ | TUI 有同类问题：`onSwitchStart` 会执行 `setPendingImages([])` 清空待发图片，切换会话会丢失附件与预览；文本草稿也未按会话保存。需实现会话级草稿/附件保留 |
| 12 | 修正插件管理的重启指引，变更已生效时不再要求重启 | ⏸️ | 插件管理页与重启指引为 Web 侧功能，TUI 无插件管理入口 |
| 13 | 修复不存在的 `@` 路径被显示为文件引用的问题 | ⏸️ | TUI 不把 `@` 路径解析/渲染为文件引用；补全只返回存在的文件，手动 `@` 保持普通文本，无此场景 |
| 14 | 🧪 修复实验性个性化页面无法在后台创建的问题 | ⏸️ | 🧪 实验性个性化页面功能，TUI 不做 |
| 15 | 修复 `read` 和 `glob` 在处理大文件或大量结果后持续占用过多内存的问题 | ✅ | 宿主 `dsh-tool-fs` / `dsh-tool-fs-search` 已修复内存占用（流式读取、结果/元数据保留上限）；TUI 只展示宿主截断后的结果，随 DSH 升级继承 |
| 16 | 修复新建文件引用和文件标签在会话切换工作目录后可能指向错误文件的问题；依赖 `fileAddressFor` 返回相对地址的插件需适配 | ⏸️ | TUI 没有文件标签/文件引用实体，也未使用 `fileAddressFor`；不存在相对地址指向错误文件的场景 |
| 17 | 修复智能体团队任务领取失败时提示不明确的问题，已完成或删除的任务不再提示写入范围重叠 | ✅ | 宿主 `dsh-agent-team` / `dsh-tool-agent-team` 已修复任务领取提示与写范围重叠判断；TUI Team 页只读取任务投影，工具错误文本随宿主继承 |
| 18 | 修复 Web 应用通用安装图标显示为直角方块的问题，改用透明圆角 | ⏸️ | Web 应用 PWA/安装图标问题，TUI 无 Web 应用安装图标 |
| 19 | 修复桌面诊断历史因文件身份误判或 Windows 临时打开失败而遗漏部分操作记录的问题 | ⏸️ | 桌面版诊断历史属于 Desktop，TUI 无桌面诊断日志 |
| 20 | 修复手动输入 `@` 路径时字符顺序打乱、光标位置错误的问题 | ✅ | TUI 使用 pi-tui 文本光标模型与 `applyFileCompletion` 纯函数插入，已有 `@` token/光标位置测试，不存在 Web contenteditable 的字符乱序/光标错位问题 |
| 21 | 修复经 `pi` 接入的模型发送超限图片时未正确缩图的问题，发送前按尺寸和字节上限缩图，原始附件不变；自定义图片配置需按升级指南适配 | ✅ | 宿主 `dsh-llm-pi-ai` 在发送前按尺寸/字节上限缩图；TUI 只提交原始附件，不做 provider 侧缩图，随 DSH 升级继承（自定义图片配置由宿主配置处理） |
| 22 | 修复在同一主机的多个端口登录 Web 版后，旧登录状态累积可能导致页面打不开的问题 | ⏸️ | Web 登录多端口 cookie 状态问题，TUI 无 Web 登录 |
| 23 | 修复点击模型选择菜单里的分组标题或空白处时，菜单意外关闭的问题 | ✅ | TUI 模型选择器是独立键盘弹层，没有 Web 菜单的分组标题/点击空白关闭逻辑，无此问题 |

---

## 4. 其他变更

| 序号 | 官方条目 | 状态 | 当前实际情况 |
|---|---|---|---|
| 1.1 | 调整系统提示词：系统指令按来源增量更新，压缩后重建 | ✅ | 由宿主 `dsh-system-prompt` / `dsh-agent-loop` 负责增量更新与压缩后重建；TUI 不组装系统提示词、不消费系统章节，只渲染会话事件，随 DSH 升级继承 |
| 1.2 | SDK 时区处理：普通提示可逐条指定时区，未指定时使用可识别的运行时时区，自定义集成需按升级指南适配 | ✅ | TUI 提交普通消息（空闲 followup、运行中 steer/queue、图片消息）与子代理续聊时已上报规范本地时区：消息 `source` 携带唯一 `rpcId` 与 `clientTimeZone`，子代理请求携带 `clientTimeZone`；本地时区不可用时省略且不阻塞提交。标准/PTC/Creator preset 的 `dsh-time-context` 可按请求时区输出，不再显示 `Browser time zone ... unavailable`；单元测试与全量门禁已覆盖，未另做真实模型端到端验收 |
| 2 | 同步 Cordis 上游至 4.0.0-rc.12，并更新 Loader 与 Include；调整相关 API、YAML 解析和配置校验，插件与自定义配置需按升级指南迁移 | ✅ | 实际依赖为 `@deepseek-ai/cordis` 4.2.1；Include `parseEntryYaml` 已适配，`0.2.3-alpha.2` 预设与 `--dump-config` 已验证 |
| 3 | 调整 Cordis 检查工具，将创造模式的多个工具合并为 `cordis_inspect`，并在标准模式默认启用，支持查询运行中的 DSH 版本 | ✅ | 已补齐 TUI-only profile 的 `cordis-host-runner` 与 `cordis-inspect-providers` 行，standard/creator 预设均含 `tool-cordis`，`--dump-config`/contract 通过；已在 `dsh-0.2.3-alpha.2` 上通过真实模型调用 `cordis_inspect` 验证 provider 目录与 `Runtime.getVersion` 返回运行中的 `0.2.3-alpha.2` |
| 4 | 原 Cordis 插件配置由仅支持后端读取调整为同时支持前端读取，并对 `volatile` 类型配置支持实时同步 | ⏸️ | 该能力面向 Web/Cordis 前端插件；TUI 不是前端插件，不读取前端 Cordis 配置，也没有 volatile 配置界面，不做对应适配 |
| 5 | 启用 HMR 时，`--patch` 覆盖文件修改后无需重启即可生效 | ✅ | TUI profile 的 `dsh-hmr` 随 base 启用，overlay 监听与重组合由宿主 HMR 负责，TUI 无额外实现；已在 `dsh-0.2.3-alpha.2` 上人工验证运行中修改 `--patch` overlay 后配置生效，TUI 进程无需重启 |
| 6 | 调整插件设置与启停入口，插件页可直接打开设置，「内置插件」设置跳转到插件管理 | ⏸️ | 插件页入口属于 Web/Desktop；TUI 没有插件管理页，继续通过 profile patch 与模型侧 `plugin_manager` 工具管理，不做 Web 入口 |
| 7 | 🧪 调整 Computer Use，macOS 统一系统键鼠输入授权，Windows 新增实验性支持；并改善操作稳定性与设置指引 | ⏸️ | Computer Use 组合包为 Web/Desktop 可选实验性插件，TUI profile 未挂载、没有相关设置页；Windows 部分按官方标注记为实验性 ⏸️ |
| 8 | 🧪 调整 Computer Use 的接入方式，可通过 `cua-mcp` 以 MCP 服务器形式提供外部调用，标准模式以及 SDK、headless 等接入也默认可用 `cua_run_code` | ⏸️ | `dsh-cua-mcp` README 明确称其为实验性组合包，Computer Use bundle 也在实验性插件列表中；`cua-mcp` 是独立 profile，`cua_run_code` 仅在挂载 CUA 组合包时注册，TUI 标准/PTC/Creator preset 未包含，不做 |
| 9.1 | 调整 PTC 运行与结果展示：Node PTC 默认在调用间保留变量，支持重复声明、用 `inspect` 展示文本、图片和工具结果，并截断超限输出 | ✅ | 宿主 `dsh-ptc-runtime-node` 已随 base 挂载，TUI PTC preset 启用 `tool-executor-ptc`；已在 `dsh-0.2.3-alpha.2` 上通过真实 PTC 会话人工验证变量跨调用保留、重复声明、`inspect` 展示文本/工具结果/图片、输出超限截断，以及 TUI 的 PTC 子调用与图片展示 |
| 9.2 | 移除 Python PTC 支持 | ⏸️ | TUI 本来就没有 Python PTC 实现，无需删除；也未做替代功能验收 |
| 10 | 调整各类工具的失败结果，统一携带结构化错误名与错误码，部分已有错误码按升级指南改名 | ✅ | TUI 原有展示已读取 `error.name`/`error.code`；本地附件错误码已补 `IMAGE_REQUEST_TOO_LARGE` 并通过宿主对照测试 |
| 11 | 规范模块的导出入口，移除仅供测试的导出和旧子路径，类型改从 `/types` 或包根导入 | ✅ | 当前依赖版本下 `typecheck` 通过，无旧子路径破坏 |
| 12 | 调整会话状态迁到新包 `dsh-client-ui-session-status`，读取会话状态的插件需在 `inject` 中声明 | ⏸️ | 该包属于 Web 客户端插件体系；TUI 不接入 `dsh-client-ui-session-status`，继续使用自有 `SessionStatusStore`（由宿主 `agent/status`、`session/event` 驱动），不需要额外 `inject` |
| 13 | 调整客户端插件产物结构，样式改由框架在挂载时安装，CSS Modules 类名格式变化 | ⏸️ | TUI 没有 Web 客户端插件产物，不涉及样式挂载/CSS Modules 类名变化 |
| 14.1 | 调整会话 cwd，文件视图与 `workspace-write` 边界随之切换，工作树 Git 写操作需额外授权 | ✅ | TUI 已监听 `workspace-root/change` 并更新当前 cwd、`@` 补全 scope 与 session browser 位置（`session-adapter` 测试覆盖）；宿主负责 sandbox 边界，工作树 Git 写授权由宿主工作树/权限处理；TUI 无文件视图/工作树面板需改 |
| 14.2 | 🧪 移除 `working_directory` 和委派 `cwd` 参数，工作树改用 `enter_worktree` / `exit_worktree`，旧会话恢复到原项目 | ⏸️ | `enter_worktree` / `exit_worktree` 由实验性包 `@deepseek-ai/dsh-experimental-tool-worktree` / `@deepseek-ai/dsh-experimental-worktree` 提供，属于 `dsh-experimental-forge-bundle`（包描述明确标注 Experimental），按实验性功能不做。TUI 没有 `working_directory` 引用，委派 `cwd` 参数由宿主 preset 处理，旧会话按 header cwd 恢复（宿主行为）；TUI profile 未接入该 bundle，模型调不到这两个工具（TUI 无“新建工作树”面板） |
| 15 | 默认开启个性化推荐插件，推荐直接显示在智能体回答中 | ⏸️ | 个性化推荐由 `dsh-web-app` 组合包挂载六行，依赖 action-cards Web UI；TUI profile 不包含该组合包，也没有 action-cards 渲染，不做 |
| 16 | 🧪 恢复实验性「持久终端」的启停与详情入口，安装后默认关闭 | ⏸️ | 实验性持久终端组合包是 Web/Desktop 侧栏终端，默认关闭；TUI 不挂载该 bundle。TUI minimal preset 自带的持久 shell 与该侧栏组合包是两套能力，不受此项影响 |
| 17 | 🧪 调整会话存储，支持实验性 SQLite 后端，需手动配置启用，默认仍使用 JSONL | ⏸️ | 实验性功能不做；宿主包存在，默认仍是 JSONL，TUI 的 prune/reclaim 仍只支持 JSONL |
| 18.1 | DeepSeek 的 API 密钥提供方现显示为「DeepSeek API」，以区别于 DeepSeek 账号 | ✅ | 宿主 `dsh-llm-deepseek-api-key` 已将 providerName/displayName 改为 `DeepSeek API`（账号提供方为 `DeepSeek Account`）；TUI Provider 列表直接透传 `provider.name`，无需代码改动 |
| 18.2 | 模型、搜索和网页抓取统一通过 `ctx.deepseekAuth` 获取授权，自定义组合与相关插件需按升级指南迁移 | ✅ | TUI 不发起 DeepSeek 模型/搜索/抓取请求，也不挂载这些路由插件；base 已挂载 `dsh-deepseek-auth`，模型、搜索、抓取均由宿主消费；TUI 的 Provider 管理仍使用 base 保留的 `settings`/`credentials`/`authorization`/`deepseekAccount` 服务，未使用被移除的辅助函数，无需改为 `ctx.deepseekAuth` |
| 19 | 调整分支会话创建接口，自定义分支调用需同时提供完整历史和父会话来源（`parentSource`） | ✅ | 已实现并测试：非空分支传 `seed` + `inheritedEventCount` + `parentSource`，空分支不传 |
| 20.1 | 扩展会话工具，提供可选的只读工作区和会话列表 | ⏸️ | 可选 `@deepseek-ai/dsh-tool-session-list`（`list_workspace`、`list_session`）未加入 TUI profile/preset，模型目前调不到；TUI 自身的工作区/会话列表直接走 `workspaceRegistry`/`sessionQuery`，不依赖该工具 |
| 20.2 | Web 的跨会话消息工具默认关闭，启用后智能体可按用户要求向同一运行时的其他普通会话发送文本，支持跨工作区 | ⏸️ | `session_send_message` 仅存在于 Web 组合（`dsh-web-app` 的禁用行）并依赖 Web Session controller；TUI 没有 Web Session controller，也未启用该工具，按 Web 专属处理 |
| 21 | 调整 SDK 恢复会话接口，支持指定 `permissionMode` 覆盖原有权限 | ⏸️ | 仅 SDK JSON-RPC 恢复接口；TUI 使用 Agent `resume`，不涉及 `permissionMode` 覆盖 |
| 22 | 调整 `list_agents`，同时返回子智能体并发占用、上限和成员列表；读取结构化结果的调用方需改从 `agents` 字段查找成员 | ✅ | TUI 不解析 `list_agents` 的工具结构化结果，`/team`、`/subagents` 直接读 `ctx.subagents.listDescendants` / `ctx.agentTeams.listTasks`，返回结构变化无破坏；新 `running`/`limit` 容量字段未在 TUI 展示 |
| 23 | 扩展输入框接口，插件可为不同会话的空白输入框提供行内提示，不改动用户草稿 | ⏸️ | TUI 输入框没有插件行内提示扩展点，不接入该 Web 客户端接口；用户草稿由 TUI 自己管理 |
| 24 | 新增可选的 MCP 工具按需加载模式，减少模型请求的上下文占用 | ⏸️ | TUI profile 未挂载 MCP 管理器/客户端（仅 base 的 `mcp-resources`），没有 MCP 管理页；连接器账号也不做 |
