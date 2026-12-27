# DSH 0.2.3-alpha.1 / alpha.2 功能实现状态清单

> Date: 2026-12-27 | Status: draft

---

## 一、判定口径

本清单按 `docs/version-changes/v0.1.1/v0.2.3-alpha.1.md` 与 `v0.2.3-alpha.2.md` 逐项核对当前仓库的实际代码、测试和验收记录：

- ✅ 已完成：本项目代码/配置/测试/验收完成
- 🟡 部分完成：有部分改动，但文档要求未全部满足或未完成运行态验收
- ❌ 未完成：未实现、未接入或未验证
- ⚪ 无对应实现：当前项目没有该场景，本次未改动

结论先行：**当前只完成了 alpha.2 的版本基线和 alpha.1 的部分接口兼容；alpha.1 的新增功能主体未实现。**

---

## 二、`v0.2.3-alpha.2` 内容清单

| 文档条目 | 状态 | 说明 |
|---|---|---|
| 无新增用户功能 | ⚪ | alpha.2 本身没有新增产品功能 |
| Node.js 要求改为 `^24.22.3 \|\| >=26.13.1` | ✅ | 已更新 `package.json`、README、功能目录、CI；真实验证环境为 Node `v24.22.3` |
| Cordis 与全部 `@deepseek-ai/dsh-*` 对齐 `0.2.3-alpha.2` / `4.2.1` | ✅ | `package.json`、`package-lock.json`、`@deepseek-ai/cordis` 已同步 |
| 使用可启动的 `alpha.2` 作为基线 | ✅ | 已用隔离安装的 `dsh-0.2.3-alpha.2` 跑通 contract、PTY smoke 和 `--dump-config` |
| 文档/README/CI 同步 Node 与 DSH 版本 | ✅ | 已完成 |
| alpha.2 的“无新功能、无需单独适配产品功能” | ✅ | 无新功能遗漏 |
| alpha.2 的本项目影响表 | 🟡 | Node/DSH/Cordis/启动基线已完成；其中“必须同时处理 alpha.1 的破坏性变更”只完成了一部分（见下一节） |

**小结：alpha.2 本身的版本、Node、依赖、启动基线和文档同步已完成。**

---

## 三、`v0.2.3-alpha.1` 内容清单

### 3.1 新增功能详解（文档第二节）

| 编号 | 功能 | 状态 | 当前实际情况 |
|---|---|---|---|
| 1 | 插件市场支持 Git 仓库作为插件来源 | ⚪ | TUI 没有插件市场页面、索引源管理、Git 插件安装/详情交互 |
| 2 | 实验性时间线插件 | ❌ | 无 `/timeline`、任务树、进度条、报告、导入导出、时间线工具接入 |
| 3 | 代码审阅页面、GitHub PR、GitLab MR、Forge 扩展机制 | ⚪ | TUI 没有代码审阅页面/视图/操作 |
| 4 | 会话状态区域与已读/未读状态 | ❌ | TUI 仍只有原有本地运行状态点；未接入 DSH 新会话状态包，无已读/未读提醒与快捷键 |
| 5 | Web 远程登录与设备配对 | ⚪ | 未实现 |
| 6 | 插件页连接器账号管理与 MCP OAuth | ⚪ | 未实现；Linear、Notion、腾讯文档、飞书、企业微信、腾讯会议、钉钉连接器也没有 TUI 管理入口 |
| 7.1 | 跨 Session 消息工具 `session_send_message` | ❌ | 未在 TUI profile 启用，也没有 UI/验证 |
| 7.2 | 只读工作区与会话列表工具 | ❌ | 未接入、未适配、未验证 |
| 7.3 | Computer Use：`cua-mcp`、`cua_run_code`、Windows 实验支持 | ⚪ | 未做专门支持、配置或验收 |
| 7.4 | `cordis_inspect` 合并并默认启用 | 🟡 | 已补齐 TUI-only profile 的 `cordis-host-runner` 与 `cordis-inspect-providers` 行，standard 预设已含 `tool-cordis`，`--dump-config`/contract 通过；未做真实模型调用 `cordis_inspect` 查询的端到端验收 |
| 7.5 | 插件配置前端读取与 `volatile` 实时同步 | ❌ | 未实现 |
| 7.6 | `--patch` 覆盖文件热更新 | ❌ | 未做 |
| 7.7 | 实验性 SQLite 会话存储 | ❌ | 宿主包存在，默认仍是 JSONL；TUI 的 prune/reclaim 仍只支持 JSONL，没有 SQLite 检测、跳过或适配 |
| 7.8 | 实验性持久终端启停与详情入口 | ❌ | 未实现 |
| 7.9 | Agent 团队与模型接口（`list_agents` 返回 `agents`/并发占用/上限；SDK `permissionMode`） | ❌ | TUI 不解析 `list_agents` 结构化结果，`/team`、`/subagents` 未展示新并发/上限字段；SDK 接口未接入 |
| 7.10 | 输入框扩展接口（插件行内提示） | ❌ | 未实现 |
| 7.11 | 个性化推荐插件默认开启 | ⚪ | 未实现 |

### 3.2 体验优化（文档第三节）

| 分组 | 文档条目 | 状态 |
|---|---|---|
| 对话、子智能体与分支会话 | 简化模型菜单团队入口、开关/开销说明移至二级面板 | ❌ |
|  | 子智能体模型选择、消息来源识别、授权及时生效、结果汇报/关键发现通知 | ❌ |
|  | 子代理/分支会话阅读与创建、继承历史与新消息分隔线 | ❌ |
|  | 空白输入框 `↑` 召回已发送消息 | ❌ |
|  | 文件右键菜单“添加到对话” | ❌ |
|  | 会话拖入右侧栏继续对话 | ❌ |
|  | 共享会话支持改进 | ❌ |
| 搜索、列表与界面交互 | 加快列表与 `@` 候选加载 | ❌ |
|  | 搜索模糊/跨语言匹配、按名称或目录搜索工作区 | ❌ |
|  | 图标/对齐/间距、侧栏滚动与拖动排序 | ❌ |
|  | 桌面版应用菜单直接打开设置、同步快捷键 | ❌ |
| 会话、工作树与代码审阅 | 自动化任务推荐/删除确认/标记、每周回顾 | ❌ |
|  | 代码审阅与工作树体验改进 | ❌ |
|  | 工作树自定义分支名、远端分支创建、首条消息后创建 | ❌ |
|  | 右侧栏预览上下文压缩摘要 | ❌ |
| 模型、图片与网络 | DeepSeek 多图并发上传与限流重试 | ❌ |
|  | `web_fetch` 网络失败提示优化 | ❌ |
|  | 模型设置中自定义内置模型推理档位 | ❌ |
| Office 与文档处理 | `/office` 统一 Word/PPT/Excel 指引、旧格式命令迁移 | ⚪ |
|  | 内置 Python `pypdf`、Office PDF 处理指引 | ⚪ |
| 性能与长会话 | 长会话流式输出、轮次导航、拖拽右侧栏响应优化 | ⚪ |
|  | 大型 Markdown 表格/列表卡顿优化 | ⚪ |

> 说明：以上部分属于 DSH 宿主/Web/Desktop 侧优化，升级依赖后宿主侧可能已具备相应代码；但本项目没有在 TUI 中实现对应交互，也没有逐项接入和验收，按“未完成”计。

### 3.3 问题修复（文档第四节）

| 分组 | 状态 | 说明 |
|---|---|---|
| 模型与上下文（切换模型上下文溢出、`/compact` 用最近回答模型、pi 图片缩图、自动化任务时钟、模型菜单关闭） | ❌ | 未在 TUI 中实现/验证；多为宿主或 Web 菜单问题 |
| 图片上传与会话恢复（DeepSeek 上传无响应/取消退出、单文件运行时恢复、切换会话草稿附件、PTC 中 PR 显示） | ❌ | 未针对 TUI 做实现/验收 |
| 输入框、文件引用与复制（macOS Home/End、`@` 不存在路径、手动 `@` 路径乱序、切换工作目录后文件引用、剪贴板复制按钮） | ❌ | 未针对 TUI 做实现/验收 |
| 桌面版与安装卸载（Windows 安装/卸载、VS Code/Cursor 打开、桌面 Cmd+W、诊断历史、Web 安装图标） | ⚪ | Web/Desktop/安装器功能，TUI 未实现 |
| 插件、团队与资源占用（插件管理重启指引、个性化页面后台创建、团队任务领取/写范围提示、`read`/`glob` 内存占用） | ⚪ | 未在 TUI 中实现/验收，多为宿主/Web 侧 |
| Web 登录（多端口登录状态累积） | ⚪ | Web 功能，TUI 未实现 |

### 3.4 其他变更与迁移重点（文档第五节）

| 条目 | 状态 | 说明 |
|---|---|---|
| 1. 系统提示词按来源增量更新、压缩后重建；SDK 时区 | ❌ | 未针对 TUI 做适配/验证 |
| 2. Cordis Core 同步到 4.2.x、Loader/Include 变化 | ✅ | Cordis 4.2.1、Include `parseEntryYaml` 已适配 |
| 2. `cordis_inspect` 合并、标准模式默认启用 | 🟡 | 已接宿主 runner/providers 行与预设，未做运行态真实查询验收 |
| 2. 插件配置前端读取、`volatile` 实时同步 | ⚪ | 未实现 |
| 2. `--patch` 覆盖文件热更新 | ❌ | 未实现/未验证 |
| 2. 插件设置与启停入口重整 | ⚪ | 未实现 TUI 对应入口 |
| 3. 结构化工具错误名/错误码 | ✅ | TUI 原有展示已读取 `error.name`/`error.code`；本地附件错误码已补 `IMAGE_REQUEST_TOO_LARGE` 并通过宿主对照测试 |
| 3. 规范模块导出入口 | ✅ | 当前依赖版本下 `typecheck` 通过，无旧子路径破坏 |
| 4. 会话状态包拆分到 `dsh-client-ui-session-status` | ❌ | TUI 使用自己的 `SessionStatusStore`，未接入 DSH 包，无未读状态 |
| 4. 客户端插件产物结构调整/CSS Modules | ⚪ | TUI 没有 Web 客户端插件产物，无对应改动 |
| 5. 会话 cwd 调整、文件视图与 `workspace-write` 边界随 cwd 切换 | 🟡 | TUI 已监听 `workspace-root/change` 并更新当前 cwd、`@` 补全 scope 与位置绑定；宿主 sandbox 边界由宿主处理，未做完整工作树场景验收 |
| 5. 移除 `working_directory` 和委派 `cwd`，改用 `enter_worktree` / `exit_worktree` | ❌ | TUI 中没有 `working_directory` 引用；但未实现工作树创建/切换/退出交互与专门授权展示 |
| 5. 会话存储新增实验性 SQLite 后端 | ❌ | 未适配 TUI 的 prune/reclaim 和存储假设 |
| 5. 分支会话创建接口 `parentSource` | ✅ | 已实现并测试：非空分支传 `seed` + `inheritedEventCount` + `parentSource`，空分支不传 |
| 6. DeepSeek API 密钥提供方显示为“DeepSeek API” | 🟡 | 宿主侧已变更，TUI Provider 列表透传显示名；未做真实 `/provider` 人工验收 |
| 6. `ctx.deepseekAuth` 统一 DeepSeek 授权 | ❌ | TUI 未做该服务的迁移/接入，仍使用既有 `settings`/`credentials`/`authorization`/`deepseekAccount` 服务 |
| 6. 个性化推荐插件默认开启 | ⚪ | 未实现 |
| 7. Computer Use MCP 化、Windows 实验支持、`cua_run_code` 默认可用 | ⚪ | 未实现/未验收 |
| 7. PTC：Node PTC 保留变量、`inspect` 展示、输出截断 | ❌ | TUI 仅保留既有 PTC 事件折叠，未针对这些新行为做适配/验收 |
| 7. 移除 Python PTC 支持 | ⚪ | TUI 本来就没有 Python PTC 实现，无需删除；也未做替代功能验收 |
| 8. 扩展会话工具：只读工作区/会话列表；Web 跨会话消息默认关闭 | ❌ | 未接入/未启用/未验证 |
| 8. SDK 恢复会话 `permissionMode` | ❌ | TUI 未涉及 SDK 恢复接口 |
| 8. `list_agents` 返回并发占用、上限和成员列表，调用方从 `agents` 读取 | ❌ | TUI 未消费该结构化结果 |
| 8. 输入框插件行内提示接口 | ❌ | 未实现 |
| 8. MCP 工具按需加载模式 | ❌ | 未实现/未验证 |

### 3.5 第六节“对本项目影响与升级建议”对照

| 影响项 | 状态 |
|---|---|
| DSH 依赖整体升级 | ✅ |
| Cordis 版本 | ✅ |
| `ctx.deepseekAuth` | ❌ 未迁移/未接入 |
| 工作目录与工作树工具 | 🟡 只做了 `workspace-root/change` cwd 跟踪，未实现工作树交互 |
| 结构化工具错误 | ✅（现有展示兼容 + 附件错误码补齐） |
| 会话状态包拆分 | ❌ 未接入 DSH 新包/无未读状态 |
| `list_agents` 返回结构 | ❌ 未适配 |
| `fileAddressFor` 相对地址 | ❌ 未使用也未适配/验证 |
| Office `/office` | ⚪ 未做 TUI 专门适配与验收 |
| PTC Python 移除 | ⚪ 无相关实现 |
| 会话 `parentSource` | ✅ |
| Node.js 版本 | ✅ |
| 新功能对齐（时间线、未读、代码审阅、远程登录、连接器等） | ❌ 全部未实现 |

---

## 四、总体结论

**已完成：**

- alpha.2 的 Node、DSH、Cordis、lockfile、CI、文档基线；
- alpha.1 里的少量破坏性接口适配：预设同步、`parseEntryYaml`、`cordis-host-runner`/`cordis-inspect-providers`、`parentSource`、`workspace-root/change` cwd、附件错误码镜像；
- 对应测试和离线/真实宿主验证。

**未完成：**

- alpha.1 文档中新增功能主体全部（时间线、未读状态、代码审阅/GitLab、远程登录、连接器账号/MCP OAuth、跨 Session 消息、Computer Use、持久终端、Office、工作树交互、SQLite 适配等）；
- 文档第三、四节绝大部分体验优化和问题修复在 TUI 侧没有实现或没有验收；
- 其他迁移项中没有接入或验证的部分（`ctx.deepseekAuth`、会话状态包、`list_agents`、`fileAddressFor`、插件配置同步、`--patch` 热更新、MCP 按需加载等）。

之前的交付不能算“实现了文档中的功能”，只能算完成了一部分升级兼容底座。
